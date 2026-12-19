# DEPLOY.md — GAS デプロイ運用（clasp）

> CLAUDE.md から移設（2026-07-03 コンテキストダイエット）。デプロイの正式手順書。

## 前提

- 2026-04-23 から **clasp（Google 公式 CLI）** で v7 / v7-operations を自動デプロイ。**手動コピペは廃止**
- `clasp` v3.3.0 が `C:\nodejs-global\clasp.cmd` にインストール済み
- ログイン済みアカウント: `ec20921@gmail.com`（GAS 開発系の所有者。Apps Script API 有効化済み）
- 作業ディレクトリは本リポジトリ（`C:\Users\drymp\dev\samurai-motors-app\`）が**唯一の作業場所**
- `C:\Users\drymp\OneDrive\Desktop\samurai-motors-app\` は**旧スナップショット**（保険。編集禁止）

## push コマンド

```bash
# v7（顧客系）を反映
cd "C:/Users/drymp/dev/samurai-motors-app/v7"
"C:/nodejs-global/clasp.cmd" push --force

# v7-operations（社内業務系）を反映
cd "C:/Users/drymp/dev/samurai-motors-app/v7-operations"
"C:/nodejs-global/clasp.cmd" push --force
```

- `--force` は manifest 変更時のプロンプトをスキップする用。通常運用で常用してよい
- コード変更後は必ず `git add` → `git commit` → `git push`（GitHub バックアップ）

## ⚠️ Web アプリ（doGet/doPost）変更時の本番反映 — push だけでは反映されない

- `clasp push` はスクリプト本体を更新するだけで、**公開 Web アプリ（/exec）は固定バージョンのまま動き続ける**
- **v7 は `v7/deploy.cmd` を使う（2026-08-25〜・標準手順）**。push → 本番 deploy → ping 反映確認まで一発:

```bash
cmd //c "C:/Users/drymp/dev/samurai-motors-app/v7/deploy.cmd"
```

  - BuildVersion.gs を自動更新 → push → 本番 deploymentId へ deploy → `/exec?action=ping` の `build` が新版数を返すことを機械確認（一致しなければ exit 1）
  - 「push だけして deploy を忘れる」事故（2026-07-25 / 2026-08-24 の再発原因）を物理的に防ぐ
- v7-operations は従来通り手動で（Web アプリ action を触った時のみ deploy 必要。時間トリガー系は push だけで HEAD が走る）:

```bash
cd "C:/Users/drymp/dev/samurai-motors-app/v7-operations"
"C:/nodejs-global/clasp.cmd" deployments   # 本番 deploymentId を確認（@HEAD ではない方）
"C:/nodejs-global/clasp.cmd" deploy --deploymentId <本番ID> --description "<変更内容>"
```

- 反映確認は匿名 curl で新 action を叩く（`UNKNOWN_ACTION` が返れば未反映）。curl は `-X POST` を付けない（GAS の 302 リダイレクトに POST が強制されて 411 になる）
- 2026-07-25 の営業ログ追加で顕在化（push 後も旧 @18 が `UNKNOWN_ACTION` → `clasp deploy` で @19 更新して解消）。2026-08-24 に v7 側でも再発（手動売上 $10 計上漏れ）→ deploy.cmd 化 + 毎時安全網 `syncMissingManualJobSales()`（v7/ManualSales.gs・send24HoursFeedback 相乗り）+ 日報未計上チェックの三段対策。**フロント HTML だけの変更なら Pages 同期のみで足りる**

## .claspignore ポリシー

- v7 の `Setup.gs` / `SetupProperties.gs` / `GetGroupId.gs` / `WebhookSetup.gs` は **`.claspignore` で除外**（リモート GAS に残さない。肥大化防止）
- v7-operations の `Setup.gs` は本番ファイル扱い（毎回 push される）
- **勤務Bot のトリガー（2026-12-19〜）**: `processInternalQueue` の毎分トリガーは無い（`pollInternalBot` の中で処理する。残っていれば自動で外れる）。**それより前の版のコードへ戻す時は、戻した直後に GAS エディタで `setupInternalBotTriggers` を実行する**（実行しないと、届いたメッセージが処理されないまま貯まる）
- `.txt` ペアファイルは廃止（`.claspignore` でも除外、ローカルにも置かない）
- ⚠️ **既知の除外漏れ（2026-07-03 検出・未対応）**: `Setup_CampaignBooking.gs` / `Setup_MenuV2.gs` / `Setup_MenuV3.gs` / `Migration_ServiceType.gs` が push 対象に残っている。整理する場合は .claspignore 追記＋リモート GAS 側からの削除をセットで行うこと

## ミニアプリ / 静的アセットの配信（GitHub Pages — 2026-07-03 分離）

- 配信リポジトリ: **`ec20921-debug/samurai-motors-miniapp`**（ローカル: `C:\Users\drymp\dev\samurai-motors-miniapp`）
- 配信URL: `https://ec20921-debug.github.io/samurai-motors-miniapp/`
- 背景: 2026-07-03、本体リポジトリを private 化 → 無料プランでは private の GitHub Pages が使えずミニアプリ全404の障害。配信ファイルだけを public 専用リポジトリに分離した
- **配信リポジトリは必ず public を維持**（private 化するとミニアプリ・チラシが全停止）。逆に本体リポジトリは分離後 private 化してよい
- **開発（SoT）は本体リポジトリ**。ミニアプリ・チラシを変更したら以下で配信側へ同期する:

```bash
# ミニアプリ同期（Git Bash。対象ファイルを増やしたらリストに追記）
cd /c/Users/drymp/dev/samurai-motors-miniapp
for f in booking.html job-manager.html home-internal.html attendance-internal.html \
         expense-internal.html report-internal.html task-internal.html index.html \
         saleslog-internal.html saleslog-sw.js scout.webmanifest scout-icon-192.png scout-icon-512.png scout-apple-touch-icon.png tg-auth.js \
         exec-dashboard.html staff-campaign-half-free.html flyer-2026-05.jpg flyer-2026-10-08.jpg flyer-2026-10-19.jpg \
         flyer.png flyer-3services-2026-06.html logo.png; do
  cp "/c/Users/drymp/dev/samurai-motors-app/$f" .
done
git add -A && git commit -m "sync: 本体リポジトリから配信ファイル同期" && git push
```

### 現場アプリ v2（field/）の配信（2026-10-08〜）

- 配信先: `https://ec20921-debug.github.io/samurai-motors-miniapp/field/`（**配信用リポジトリ側**。開発用リポジトリが将来非公開になっても止まらない）
- 版番号を入れてから同期する（入れ忘れると端末が新しい版に切り替わらない）:

```bash
cd /c/Users/drymp/dev/samurai-motors-app && python field/stamp_build.py   # index.html と sw.js に同じ版番号
git add field && git commit -m "..." && git push
cd /c/Users/drymp/dev/samurai-motors-miniapp && mkdir -p field
cp ../samurai-motors-app/field/{index.html,outbox.js,sw.js,manifest.webmanifest,icon-192.png,icon-512.png,apple-touch-icon.png} field/
git add field && git commit -m "sync: field/" && git push
```

- 端末側は「新しい版があります」の帯をタップすると切り替わる（送信待ちの記録は端末の保管庫にあるので消えない）
- 戻すときは配信用リポジトリの field/ を前のコミットに戻して push（Service Worker は画面を毎回サーバーに確認するので、次に開いた時に戻る）
- テストで送信を試すときは本番 GAS に書き込まないよう fetch を模擬に差し替え、終わったら端末の `sm_field_v1`（IndexedDB）を削除すること

- 反映は push 後 1〜2 分（GitHub Pages ビルド）。チラシ画像の差し替えは**必ず別ファイル名**で（Telegram の URL キャッシュ対策。v7/BookingBot.gs の差替手順コメント参照）

### 配信のたびに確かめる2つ（2026-12-18 Daisuke 指示・恒久）

1. **`field/` と `field-next/` の両方に入れる**。`field-next/`（下タブ・おそうじ・在庫の版）は名前は試し用だが、ティムンさんとナビンさんが本番として使っている。`field-next/` というフォルダがあるのは**配信用リポジトリ（samurai-motors-miniapp）だけ**で、この開発用リポジトリには無い（元は枝 `claude/field-next-multi-job` の `field/`）。枝 `claude/field-next-multi-job` に main を取り込み、その枝の `field/` の中身を配信用リポジトリの `field-next/` へ写して配信する。`field/` との違いは4点（`apple-mobile-web-app-title` = "Samurai TEST"・`OSJ_URL` = `../../samurai-osouji/next/`・`manifest.webmanifest` の名前 = "Samurai TEST"・`sw.js` の保存場所の名前 = `sm-fieldnext-`）。**`sw.js` を `sm-field-` のまま出すと、`field/` と `field-next/` が互いの保存を消し合い、電波が無い時に開けなくなる**。push の前に `git diff field-next` で4点が残っているかを見る
   - 2026-12-18、`field/` だけに配信して「全員使えます」と報告した事故があった。報告の前に両方の `APP_VERSION` を見る
2. **説明動画を新しい画面で作り直す**。Day1 リポで `PYTHONUTF8=1 python tools/app_guide/update.py --check`（変わったアプリが出る）→ 台本と字幕を直す → `update.py field fieldjob`。Drive の同じ名前に上書きするのでリンクは変わらない。動画の更新が終わるまで「完了」と報告しない。紹介のお客さんの説明書も `python tools/motors_referral_sop/update.py --check` で確かめ、変わっていたら作り直す

## 万一壊れた場合の戻し方

1. `git log` で commit 履歴から復元（第一選択）
2. `clasp clone <scriptId>` でリモート GAS から再取得
3. `C:\Users\drymp\OneDrive\Desktop\samurai-motors-app\`（旧スナップショット）は最後の保険

## Script Properties（トークン等の実体）

- Bot トークンは GAS の **スクリプト プロパティ** で管理: `BOT_TOKEN_BOOKING` / `BOT_TOKEN_FIELD` / `BOT_TOKEN_INTERNAL`
- コード・リポジトリにトークンを書かない（2026-07-03 インシデント教訓。settings.local.json は gitignore 済み）
- ローテーション手順: BotFather で Revoke → 新トークンをスクリプト プロパティに設定（Webhook は再設定不要）
