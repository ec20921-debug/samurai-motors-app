# CLAUDE.md — Samurai Motors（本番稼働中）

カンボジア・プノンペンの**出張洗車サービス**を支える Telegram + GAS システム。
本リポジトリは2つの GAS プロジェクトを含む：

- `v7/` — **顧客対応系**（予約・洗車管理・決済・顧客チャット・キャンペーン）
- `v7-operations/` — **社内業務系**（日報・勤怠・経費・タスク。別 GAS プロジェクト）

### 3つの Telegram 要素（呼称統一）

| 呼称 | 役割 | Script Property |
|---|---|---|
| **予約Bot** | 顧客用（唯一の接点） | `BOT_TOKEN_BOOKING` |
| **業務Bot** | 現場スタッフ用（ミニアプリ主体） | `BOT_TOKEN_FIELD` |
| **管理グループ** | 日本側管理者（フォーラムトピック付き） | `BOT_TOKEN_INTERNAL` |

---

## 🌐 言語ルール（最重要 — 毎回確認）

| 画面・機能 | 使う人 | メイン言語 | 補足言語 |
|---|---|---|---|
| 予約Bot（チャット） | 🇰🇭 顧客 | クメール語 | 英語 |
| booking.html（ミニアプリ） | 🇰🇭🌏 顧客全般 | 英語 | クメール語 |
| 業務Bot / job-manager.html | 🇰🇭 現場スタッフ | クメール語 | 日本語（括弧） |
| 管理グループ通知 | 🇯🇵 日本人管理者 | 日本語 | — |
| 提携店（車屋）のグループ | 🇰🇭🇯🇵 お店＋当社スタッフ | 店マスター「グループへの通知の言語」の順（**空欄＝クメール語 → 英語**・2026-10-31 Daisuke「日本語はいらない」。それまでは＋日本語）。請求（QR）は設定に日本語があっても出さない | — |
| レジデンス等の提携先のグループ / 個人提携・飲食店のグループ | 管理側 / 紹介者・お店 | 英語（固定） / 店マスター「グループへの通知の言語」の順（空欄＝英語＋クメール語・2026-10-28〜・飲食店は 2026-10-29〜） | — |
| スプレッドシート | 🇯🇵 管理者（主） | 日本語 | 英語（列ヘッダー） |
| GASコード・コメント | 開発者 | 英語 | — |

- 例: 顧客向け `សូមជ្រើសរើស / Please select`、スタッフ向け `ចាប់ផ្តើមការងារ（作業開始）`、ヘッダー `予約番号(booking_id)`
- ❌ 顧客に日本語を見せない / スタッフUIを英語だけにしない / 管理通知をクメール語にしない
- 例外（Daisuke 決定）: レジデンス等の流入元（流入元タブ 言語=en-ja・Picasso）のお客様は歓迎文・予約確定・予約画面が英語＋日本語（住民に日本人もいる・2026-10-26 再確認）。提携先のグループの言語は「ケースバイケース」＝店マスターの設定（v7/PartnerLang.gs・2026-10-26）

---

## 👤 人名（恒久）

- 現場スタッフ「ロン君」の本名は **Run Kosal**（2026-10-20 Daisuke 指示）。コード・コメント・文言・ドキュメントでは本名を使う（旧表記「ロン君」「Ron」は触ったついでに直す）。クメール語の文言に名前を入れる時は Panha を通す（クメール文字の綴りは本人確認待ち）。スタッフマスターの名前（データ）は他の仕組みの照合に使われている可能性があるので、直す前に影響を確認する

---

## 📁 v7 実ファイル構成（2026-12-19 実測: 74ファイル・23,807行 / 本番push対象 70ファイル・23,115行。下の表は主なファイルだけ）

| グループ | ファイル | 役割 |
|---|---|---|
| 基盤 | Config / Router / QueueManager / TelegramAPI / SheetHelpers / Holidays / BotPoller / TgRelay | 設定・ルーティング・キュー・API・シートIO・祝日・ポーリング・Supabase の受付（2026-11-09・docs/TG_RELAY_SUPABASE.md） |
| 予約 | BookingBot / BookingLogic / BookingDashboard | 会話フロー・空き検索/料金・予約ダッシュボード |
| 作業管理 | JobManager / JobIdempotency / StaffLookup / DamageLog | 作業開始/完了・写真3方向配信・リピーター判定／v2 の二重処理対策／送り主→スタッフID・スタッフ名（2026-10-31）／作業前の傷を1か所1行で「傷の記録」タブへ（2026-12-10・過去分は damageLogBackfill を1回） |
| 顧客コミュ | CustomerChat / CustomerContact / CustomerNotifier / ForumTopicManager | 転送・連絡先・通知・1顧客1トピック |
| 決済 | PaymentManager | QR送信・スクショ受付・24h催促 |
| 提携先 | ShopRouting / ShopGroupGreeting / ShopInvoice / SourceGroupNotify / IndividualPartner / RestaurantPartner / PartnerLang | 店QR・グループ連携・あいさつ文・請求・レジデンス等・個人提携・飲食店（2026-10-29）・グループへの通知の言語（2026-10-26） |
| キャンペーン | Campaign / CampaignAssets / CampaignBooking / CampaignScheduler / CampaignSheets | 配信・素材・予約連動・スケジュール・シート |
| セットアップ系（本番外） | Setup / SetupProperties / GetGroupId / WebhookSetup | .claspignore で push 除外 |
| ⚠️ 整理候補 | Setup_CampaignBooking / Setup_MenuV2 / Setup_MenuV3 / Migration_ServiceType | **claspignore 漏れで push 対象に残存**（docs/DEPLOY.md 参照） |

- ミニアプリ: `booking.html` / `job-manager.html` 等（開発は本リポジトリ、**配信は別リポジトリ `samurai-motors-miniapp` の GitHub Pages**。2026-07-03 分離。同期手順: docs/DEPLOY.md）

---

## 🔒 GAS 実装の絶対ルール（コード例と背景: docs/GAS_PATTERNS.md）

1. **doPost は1秒以内に `ok` を return**。実処理はキュー投入→ `processTelegramQueue`（1分トリガー）側で。v6 崩壊の直接原因。例外は Supabase の受付だけが呼ぶ `tg_drain`（受付は結果を待たない・TgRelay.gs・2026-11-09）
2. **キュー・処理済み一覧・トークンは ScriptProperties（永続）**。返信状態・キャッシュ類は CacheService（揮発）。判断基準:「失うと業務影響が出るか」。**お客様ごと・お店ごと・予約ごとの小さな状態（紹介元・流入元・本人登録リンクの状態など）は Script Properties に置かず v7 Database「状態」タブ（`KvStore.gs` の `kvGet_/kvSet_/kvGetAll_/kvDelete_`）に置く**（2026-10-31 Daisuke 決定。Script Properties は設定だけ・20個以内。設定画面は 50 個で読み取り専用になる）。処理済み update_id は `processed_ids_v1` 1キーにまとめる
3. **トークン・ID類のハードコード禁止**。すべて PropertiesService から取得。コミット前チェック必須
4. **1顧客 = 1トピック**。`CUSTOMERS.thread_id` を先に検索、`createForumTopic` は存在しない時のみ
5. **`status`（作業進行）と `payment_status`（決済）は完全独立**。`status=paid` は使わない。全フロー完了 = `completed` かつ `清算済み`
6. **3方向配信**: 作業開始・完了・写真は必ず 顧客 / Admin / シート へ同時配信
7. **QR は1予約1回のみ**。24h催促にQR再添付しない。QRは `QR_CODES` シートの `active=TRUE` 行から
8. **設定はシート連動**（Plan_Prices、60秒キャッシュ）。料金・営業時間をコードにハードコードしない

### 常設トリガー

| 関数 | 間隔 | 役割 |
|---|---|---|
| `processTelegramQueue` | 1分 | キュー処理（Bot処理の本体）。2026-11-09〜 受付（Supabase）からの `tg_drain` でもその場で走る・1本ずつ（UserLock） |
| `pollTelegramUpdates` | 1分 | 1分ごとの受け取り（受付で受けている Bot は飛ばす）＋受付の見張り（TgRelay.gs） |
| `checkUnpaidReminders` | 1時間 | 24h未払い検知→催促 |
| `cleanupOldProcessedIds` | 1時間 | 古い処理済みマーカー削除 |

---

## 🚦 現況（2026-07-03 更新 — 旧 Phase 表は廃止）

- **v7 は本番稼働中**（2026-04〜）。当初の「12ファイル・3,500行」計画は卒業し、キャンペーン系・顧客通知系が加わって現在の実測規模に成長
- 開発は**機能単位**で進める。完了時ルール: ①デプロイ→実機確認 ②GitHub push ③ユーザー報告 ④問題は持ち越さない
- v2〜v6 は 2026-04-18 削除済み（Git 履歴に残存）。v6 シートデータ（経費・勤務関連の英語名タブ12個）は 2026-10-30 に控えファイル「【控え・旧v6データ 2026-10-30・削除しない】📒Samurai Motors 経費・勤務関連」（ID `1fRYXFaOW6uajoiwJNkmbQuRZyyyHGbBO6ScoJgCK72U`）へ移して本体から削除（Daisuke 決定）。**控えファイルは削除禁止**

## 🪶 肥大化ルール（2026-07-03 改定 — 実測基準）

- **基準線 = 本番 push 対象 10,374行（2026-07-03 実測）**。**約12,000行（基準線+15%）を超える前に機能追加を止めて整理**。※ 2026-12-19 の実測は 23,115行で、この線をすでに大きく超えている（線の引き直しか整理かは未決）
- 1ファイル 500行超で責務分割を検討。**新機能は既存ファイルへの追記でなく新モジュールで**
- セットアップ・移行・デバッグコードは本番に混ぜない（.claspignore 運用。詳細: docs/GAS_PATTERNS.md §4-5）

---

## 🚫 絶対にやってはいけないこと

1. トークン・機密のハードコード（→ PropertiesService。docs/GAS_PATTERNS.md §3）
2. CacheService でキュー管理（v6 で通知消失の実績あり）
3. doPost 内での重い処理（重複スパム発生）
4. 同一顧客のトピック複数作成
5. `status` 列に `paid` を入れる
6. 無許可のファイル削除・本番データ変更（v6 シートデータの控えファイルは削除禁止・`rm -rf` 系は確認必須）
7. main への force push（原則禁止・必要時は事前確認）

---

## 🚀 デプロイ（正式手順: docs/DEPLOY.md）

- `clasp push --force` を `v7/` と `v7-operations/` の各ディレクトリで実行（アカウント: `ec20921@gmail.com`）
- コード変更後は必ず git add → commit → push
- **本番に反映したら「システム変更」タブに1行書く（2026-10-31 Daisuke 要望・毎回必須）**: 経費・勤務関連 GSS（ID は下記）のタブ `システム変更` に `日付(yyyy-MM-dd) | 時刻(HH:mm) | 絵文字1つ | ひとこと | 対象 | 記録者 | 補足（内部）` で追記（Sheets MCP の append_values・`user_google_email` は ec20921@gmail.com）。日報（20:30 JST）が当日分を「🛠 本日のシステム変更」として出す（`v7-operations/SystemChangeLog.gs`）。**「ひとこと」は日本側の管理者が読む＝日本語・日常の言葉・1変更1行**（例: 「作業記録に、作業をした人のスタッフIDと名前が自動で入るようになりました」）。版番号・ファイル名・commit は「補足（内部）」へ。対象は 予約Bot／業務Bot／現場アプリ／シート／日報 のどれか。内部だけの整理（コメント・テスト）は書かない
- 旧 OneDrive フォルダ（`OneDrive/Desktop/samurai-motors-app`）は保険スナップショット。**編集禁止**

### 📱 スタッフのアプリを変えたら（恒久・2026-12-18 Daisuke 指示）
- **アプリの画面や操作が変わる変更は、説明動画の更新まで終えて完了**。Day1 リポで `PYTHONUTF8=1 python tools/app_guide/update.py --check` → 変わったアプリを作り直す（手順: Day1 `tools/app_guide/README.md`・クメール語の字幕は Panha 校閲）
- **紹介のお客さんの説明書（PDF・名鑑の「動画・マニュアル」）も同じ決まり**（2026-12-19 Daisuke 指示）。`PYTHONUTF8=1 python tools/motors_referral_sop/update.py --check` → 変わっていたら作り直す（同じファイルに上書き）。個人提携のお礼・支払いの決まりを変えた時も対象
- 現場アプリは `field/`（ロンさん）と `field-next/`（ティムンさん・ナビンさん）の**2つが本番**。直したら両方に入れる（手順: docs/DEPLOY.md）

## 📊 メインスプシ『📒Samurai Motors 経費・勤務関連』

- ID: `1-5rMJW21t4PnpXnDAYdrNXzz672kL2cd4mOSti3Yfc0`（操作は ec20921@gmail.com、`user_google_email` に必ず指定）
- 主要タブ: 経費（Bot入力先）/ 経費マスター（SoT・GAS自動転記）/ 前払い管理 / ルーティン経費 / 経費ダッシュボード / 設定
- 担当エージェント: 日次記帳=**加藤 (choba)**、月次P&L・$50超承認=**金子 (kaneko)**

## 🏢 Picasso の契約（恒久・2026-11-02 Daisuke 指示）

Picasso（流入元 `picasso_*`・Picasso のグループ通知・住民割引）に触れる変更は、確定する前に `picasso-constitution` スキルを通す。正典は Vault の Picasso 憲法（`04_Projects/Samurai/04_Businesses/Motors/02_Relations/Picasso/`）。
**このリポは公開なので、契約の本文と Picasso 側の特典の率をコード・ドキュメント・コミットメッセージに書かない。**

## 📎 関連ドキュメント

- `docs/DEPLOY.md` — clasp デプロイ正式手順・戻し方・claspignore ポリシー
- `docs/GAS_PATTERNS.md` — doPost/Properties/Cache のコード例・v6 教訓・自問ルール
- `docs/SPEC_v7_CustomerSystem.md` — 完全仕様書 / `docs/SPEC_v7.5.md` 等 — 増分仕様
- `docs/manual_admin_jp.md` / `docs/manual_staff_km.md` — 運用マニュアル
