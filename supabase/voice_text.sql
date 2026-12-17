-- 提携店グループの音声を文字にする（2026-12-17）。customer_ledger.sql のあとに流す。何度実行しても同じ結果になる。
-- 考え方: v7/VoiceText.gs ／ 手順: docs/CUSTOMER_LEDGER.md「音声を文字にする」
-- このファイルに実際のグループの番号・店名は書かない（公開リポ）。

-- 音声を外のサービスで文字にすると相手に伝えた日。空のグループの音声は送らない
alter table public.ledger_groups add column if not exists voice_told_on date;

alter table public.group_messages
  add column if not exists voice_original   text,                         -- 話した言葉のまま（クメール語など）
  add column if not exists voice_ja         text,                         -- 日本語の訳（機械）
  add column if not exists voice_lang       text,
  add column if not exists voice_unclear    boolean,                      -- 聞き取りにくい所がある
  add column if not exists voice_model      text,
  add column if not exists voice_attempts   integer not null default 0,
  add column if not exists voice_started_at timestamptz,
  add column if not exists voice_done_at    timestamptz,
  add column if not exists voice_error      text;

create index if not exists group_messages_voice_pending_idx
  on public.group_messages (sent_at)
  where kind = 'voice' and voice_done_at is null and voice_error is null;

-- GAS（PostgREST）に新しい列をすぐ知らせる
notify pgrst, 'reload schema';
