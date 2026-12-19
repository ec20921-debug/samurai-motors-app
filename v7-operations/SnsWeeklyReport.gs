/**
 * SnsWeeklyReport.gs — SNS 週次レビュー（Facebook）を管理グループの日報トピックへ送る（2026-11-09 Daisuke 指示）
 *
 * 【責務】
 *   本文は Day1 の tools/motors_pdca.py --post-weekly が毎週金曜の夕方に作り、
 *   FB動画量産管理 GSS のタブ「12_SNS週次」に1行入れる（A 週 / B 本文〈Telegram HTML〉/ C 作成日時 / D 送信状態 / E 送信日時）。
 *   ここでは D が「未送信」の行を、毎週金曜 20:00〜20:29 JST に日報トピックへ送り、D を「送信済」にする。
 *
 * 【なぜ GAS から送るか】
 *   日報と同じ Bot・同じトピックに届けるため。Bot のトークンは Script Properties にだけあり、PC 側には置かない。
 *
 * 【13_FB週次レポート】
 *   月曜の Facebook 週次レポート（meta_insights.py）も同じ送り方で、時刻窓なし（入ったら次の1分で送る）。
 *
 * 【止め方】
 *   D 列を「未送信」以外（例: 停止）にすれば送らない。
 */

const SNS_WEEKLY_SPREADSHEET_ID_ = '1O9b6y9hFqTzPVygqu81M80dB2Zng1WWWde3daep07fo'; // FB動画量産管理 GSS（秘密ではない）
const SNS_WEEKLY_TAB_ = '12_SNS週次';

/**
 * 1分トリガー（pollInternalBot）から毎分呼ばれる。時刻窓の外は即 return
 * 送るのは毎週金曜 20:00〜20:29 JST（2026-11-09 Daisuke「毎週金曜の夜に今週分として。日本時間20時に」）。日報（20:30）より先に届く
 */
function maybeSendSnsWeekly_() {
  const now = new Date();
  if (Utilities.formatDate(now, 'Asia/Tokyo', 'u') !== '5') return; // 5 = 金曜
  const hm = Utilities.formatDate(now, 'Asia/Tokyo', 'HH:mm');
  if (hm < '20:00' || hm > '20:29') return;
  sendPendingSnsWeekly_();
}

function sendPendingSnsWeekly_() {
  sendPendingQueue_(SNS_WEEKLY_TAB_, 'SNS 週次レビュー');
}

/**
 * GSS のキュー用タブ（A 識別 / B 本文〈Telegram HTML〉/ C 作成日時 / D 送信状態 / E 送信日時）から
 * D が「未送信」の行を日報トピックへ送り、D を「送信済」にする（12_SNS週次・13_FB週次レポート 共通）
 */
function sendPendingQueue_(tabName, label) {
  const cfg = getConfig();
  if (!cfg.adminDailyReportThreadId) return;
  const sh = SpreadsheetApp.openById(SNS_WEEKLY_SPREADSHEET_ID_).getSheetByName(tabName);
  if (!sh) return;
  const last = sh.getLastRow();
  if (last < 2) return;
  const rows = sh.getRange(2, 1, last - 1, 5).getValues();
  rows.forEach(function (r, i) {
    if (String(r[3]).trim() !== '未送信' || !String(r[1]).trim()) return;
    const rowNo = i + 2;
    sh.getRange(rowNo, 4).setValue('送信中'); // 送る前に印（多重送信の防止を優先）
    SpreadsheetApp.flush();
    const res = sendMessage(BOT_TYPE.INTERNAL, cfg.adminGroupId, String(r[1]), {
      parse_mode: 'HTML',
      message_thread_id: Number(cfg.adminDailyReportThreadId),
      disable_web_page_preview: true
    });
    const ok = res && res.ok;
    sh.getRange(rowNo, 4, 1, 2).setValues([[ok ? '送信済' : '送信失敗', Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm')]]);
    Logger.log((ok ? '📤 ' + label + '送信 ' : '❌ ' + label + '送信失敗 ') + r[0] + (ok ? '' : ' res=' + JSON.stringify(res)));
  });
}

// ---------------------------------------------------------------- Facebook 週次レポート（2026-12-01 Daisuke「管理グループの chat_id につないで」）
// Day1 の tools/meta_insights.py --report --mail（毎週月曜の定期タスク）が、Gmail と同じ要約を
// タブ「13_FB週次レポート」に「未送信」で1行入れる。ここでは時刻窓を設けず、10分に1回の確認で日報トピックへ送る。
const FB_WEEKLY_TAB_ = '13_FB週次レポート';
const FB_WEEKLY_EVERY_MIN_ = 10;

/**
 * 1分トリガー（pollInternalBot）から毎分呼ばれる。シートを開くのは10分に1回だけ（毎分開くと、それだけで1日数十分の実行時間を使う・2026-12-19）
 * ＝レポートが届くのは、行が入ってから最大10分後。未送信の行が無ければ何もしない
 */
function maybeSendFbWeekly_() {
  if (new Date().getMinutes() % FB_WEEKLY_EVERY_MIN_ !== 0) return;
  sendPendingQueue_(FB_WEEKLY_TAB_, 'FB 週次レポート');
}

/** 手動確認用: 時刻窓を無視して「未送信」の行を今すぐ送る */
function debugSendSnsWeeklyNow() {
  sendPendingSnsWeekly_();
}
