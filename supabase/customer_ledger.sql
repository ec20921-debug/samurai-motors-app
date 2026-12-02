-- 顧客ごとの台帳・段階1「貯める」用の表（2026-12-02）
-- Supabase の SQL Editor に全部貼り付けて Run を1回押す。何度実行しても同じ結果になる。
-- 手順と考え方: docs/CUSTOMER_LEDGER.md / 書く側: v7/GroupLedger.gs
--
-- しくみ:
--   ledger_groups   … 貯めてよいグループの一覧。enabled=true・shop_id・told_partner_on が揃った行のグループの投稿だけを貯める
--                      （行が無いグループは1文字も貯めない。行を足す・ON にするのは Supabase の画面で人がやる）
--   group_messages  … グループの投稿（文字・送り主・時刻・写真の file_id）。写真の実体は Drive（drive_file_id）
--
-- 守り方: RLS を有効にしてポリシーを1つも作らない → 公開してよい鍵では読めも書けもしない。読み書きは GAS（秘密の鍵）だけ。
-- このファイルに実際のグループの番号・店名は書かない（公開リポ）。

create table if not exists public.ledger_groups (
  chat_id          bigint primary key check (chat_id < 0),   -- Telegram のグループの番号（マイナスの数。個人の番号は入れられない）
  shop_id          text,                         -- 店マスターの shop_id（SHOP-…）
  label            text not null,                -- 台帳と Drive のフォルダに出す名前
  enabled          boolean not null default false,
  started_on       date,                         -- 貯め始めた日
  told_partner_on  date,                         -- 相手に「記録します」と伝えた日（伝える前は空）
  note             text,
  updated_at       timestamptz not null default now(),
  -- ON にできるのは、shop_id があり、相手に伝えた日が入っている行だけ（伝えてから貯める）
  constraint ledger_groups_enabled_needs_shop_and_told
    check (not enabled or (shop_id is not null and btrim(shop_id) <> '' and told_partner_on is not null))
);

create table if not exists public.group_messages (
  chat_id             bigint not null check (chat_id < 0),
  message_id          bigint not null,
  shop_id             text,
  sent_at             timestamptz not null,
  edited_at           timestamptz,
  from_id             bigint,
  from_name           text,
  from_username       text,
  from_is_bot         boolean not null default false,
  kind                text not null check (kind in ('text', 'photo', 'document', 'voice', 'audio', 'video', 'other')),
  body                text,                      -- 本文（写真は説明文）
  reply_to_message_id bigint,
  media_group_id      text,                      -- まとめて送った写真は同じ値
  file_id             text,                      -- Telegram のファイルの番号（予約Bot 専用）
  file_unique_id      text,
  file_name           text,
  file_mime           text,
  file_size           bigint,
  drive_file_id       text,                      -- Drive に写した後に入る
  drive_saved_at      timestamptz,
  file_attempts       integer not null default 0,
  file_error          text,                      -- 写せなかった理由（入ったら自動ではやり直さない）
  created_at          timestamptz not null default now(),
  primary key (chat_id, message_id)
);

-- 「まだ Drive に写していない写真」を探す用
create index if not exists group_messages_file_pending_idx
  on public.group_messages (sent_at)
  where file_id is not null and drive_file_id is null and file_error is null;

-- 顧客ごとの時系列用
create index if not exists group_messages_shop_time_idx
  on public.group_messages (shop_id, sent_at desc);

alter table public.ledger_groups enable row level security;
alter table public.group_messages enable row level security;
revoke all on table public.ledger_groups from anon, authenticated;
revoke all on table public.group_messages from anon, authenticated;
grant usage on schema public to service_role;
grant select, insert, update, delete on table public.ledger_groups to service_role;
grant select, insert, update, delete on table public.group_messages to service_role;
