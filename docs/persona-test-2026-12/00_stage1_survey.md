# 段階1：下調べの結果（2026-12-10）

本番には何も触っていません（読むだけ・手元のコピーを開いただけ）。写真は `shots/`。

## 1. 手元で開けるか

| アプリ | 開けたか | 開き方（本番につながない） | 写真 |
|---|---|---|---|
| FIELD（本番と同じ版 field-20261207） | ○ | 偽サーバー `node tests/mock_field_server.js <フォルダ> 8789` → `/field/?u=999&k=mock` | 01 |
| FIELD②（車の作業） | ○（同上） | 同上。「撮る → 開始 → 終了」は段階3で通す | — |
| 在庫 | △ まだ | 本番に無い。ブランチを別フォルダに出して偽サーバーで開く（段階3の準備で） | — |
| 朝のおそうじ（10部屋の地図） | ○ | `samurai-osouji` の `next/index.html?demo=1` | 02 |
| STAFF（スタッフ名鑑） | ○ デモ | 公開している画面のコピーから接続先を空にすると「デモ」になる（架空の人だけ） | 03 |
| NIHONGO | ○ 入口まで | 公開リポ（snh-v20）のコピーから送り先とログイン先を空にした。中まで進めるかは段階3で | 04 |
| NYUMON 0.27 | ○ | Day1 `output/2026-12-07_nyumon027_dojo013_check/in/` の本体。記録の送り先は空 | （非公開の中身なので、このリポには置かない） |
| DOJO 0.13 | ○ | 同上 | — |

撮影のあいだに外へ出た通信は、文字の形（Google フォント）・部品の配信元（jsdelivr）・Telegram の部品だけ。本番の受け口（GAS・Supabase）へは 0 件。

## 2. 開いているブランチ（samurai-motors-app・main に入っていないもの 64本のうち、現場アプリに関わる新しいもの）

`field/index.html` を触っているブランチ（＝後から入る方がぶつかる）:

| ブランチ | 最後の更新 | 中身 |
|---|---|---|
| `claude/field-damage-log` | 12/10 | 傷の場所と写真の記録 |
| `claude/study-done-notify` | 12/10 | 学習がおわった知らせ（在庫・おそうじ当番・入口のタイルも含む） |
| `claude/field-tabs-osouji-duty` | 12/9 | 下タブ4つ・おそうじ当番 |
| `feature/portal-inventory-payment` | 12/9 | 入口・在庫・入金 |
| `claude/portal-tiles` | 12/9 | 入口のタイルの数字 |
| `claude/telegram-inventory-topic-6mgiub` | 12/9 | 在庫の知らせを専用トピックへ |
| `claude/paper-sponge-inventory-audit-wxkhg1` | 12/8 | 在庫タブ（金曜の棚卸し） |
| `claude/practical-heisenberg-nbkn6u` | 12/3 | 出勤・退勤をその場で送る |

`field/outbox.js` だけ: `claude/fervent-hopper-nphk8c`（12/2）。

ほかのリポジトリ: `samurai-osouji` は `claude/duty-before-after`（main に未取り込み1本）、`samurai-staff-app` は `feature/feedback-chat` ほか（未取り込み2本）、`samurai-motors-miniapp`・`samurai-staff-web` は main だけ。

## 3. 指示文と実際の食い違い（見つけたもの）

1. **STAFF の試作画面**：指示文は `staff-app-preview.html` を STAFF の試作としているが、中身は「現場アプリ」の古い試作（下タブも今の FIELD と違う）。STAFF は名鑑の画面をデモで開く方が本物に近い。
2. **NIHONGO の場所**：手元の `dev/samurai-nihongo` は使っていない別案（v2・GitHub に無い）。本物は公開リポ `ec20921-debug/samurai-nihongo`（snh-v20）で、コードの正は Day1 のブランチ。
3. **おそうじ**：手元の `dev/samurai-osouji` は古いブランチのままで `next/` が無い（GitHub の main にはある）。12/7 から FIELD の出退勤タブの中にも入っている。
4. **FIELD が2つある**：配信リポに本番 `field/`（field-20261207）と試し用 `field-next/`（field-20261209・下タブ4つ・おそうじ当番・在庫）がある。おそうじの README では、`next/` を使うのはティムンさん・ナビンさん。
5. **配信リポの README**：`field/`・`field-next/`・`dojo/` が一覧に載っていない。
6. **休暇申請の知らせ**：指示文は「管理グループに届く」。11/19 の机上テストの記録では「日本側に知らせが行かない」。その後に直ったかは段階3で確かめる。
7. **DOJO の中の名前**：本体にスタッフの表が入っていて、番号1で開くと実在の人の呼び名が出る。写真に写らないようにする。
8. **Playwright**：Python 版がすでに入っている。付属のブラウザは新しく落とす必要があるが、PC の Chrome を使えば何も入れずに動く。

## 4. 前に同じようなテストをしている

Vault `Motors/Staff_Apps_NewHire_Test_2026-11-19.md`（新人10名の机上テスト・コードと資料を読んだだけ）。今回は実際に画面を動かす。前回の指摘が直ったかどうかも合わせて見る。
