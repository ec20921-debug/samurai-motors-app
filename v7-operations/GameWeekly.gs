/**
 * GameWeekly.gs — ゲーム「Shine Quest」の先週の No.1 発表（画像と投稿文）を、毎週月曜の朝に管理グループの日報トピックへ送る（2026-12-25 Daisuke 指示）
 *
 * 【流れ】
 *   母艦の定期タスク（dev/shine-quest の weekly/run.py・月曜 5:00）が Google ドライブの下のフォルダに「週.png」と「週.json」を置く
 *   → ここが月曜 7:30〜11:59（日本時間）に見つけて送る：① 画像＋日本語の意味　② Facebook にそのまま貼る文（コピーしやすいように別のメッセージ）
 *   Facebook に出すのは Daisuke 本人。
 * 【二重に送らない】送る前に ScriptProperties の GAME_WEEKLY_SENT に週を書く。
 * 【止め方】ScriptProperties の GAME_WEEKLY_OFF を '1' にする。
 */
const GAME_WEEKLY_FOLDER_ID_ = '12lcN9BxEsBQN6mlG-pAsEjRvTf61k7D-'; // Deliverables/ShineQuest_週の発表（秘密ではない）
const GAME_WEEKLY_SENT_ = 'GAME_WEEKLY_SENT';

/** 1分トリガー（pollInternalBot）から毎分呼ばれる。月曜の朝だけ、10分に1回ドライブを見る */
function maybeSendGameWeekly_() {
  const now = new Date();
  if (Utilities.formatDate(now, 'Asia/Tokyo', 'u') !== '1') return; // 1 = 月曜
  const hm = Utilities.formatDate(now, 'Asia/Tokyo', 'HH:mm');
  if (hm < '07:30' || hm > '11:59' || Number(hm.slice(3)) % 10 !== 0) return;
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('GAME_WEEKLY_OFF') === '1') return;
  const week = Utilities.formatDate(new Date(now.getTime() - 7 * 86400000), 'Asia/Tokyo', 'yyyy-MM-dd'); // 先週の月曜
  if (props.getProperty(GAME_WEEKLY_SENT_) === week) return;
  sendGameWeekly_(week, hm >= '11:50');
}

/** last = 今日の最後の見回り。まだ揃っていなければ、その事だけを知らせる */
function sendGameWeekly_(week, last) {
  const cfg = getConfig();
  if (!cfg.adminGroupId || !cfg.adminDailyReportThreadId) return;
  const thread = Number(cfg.adminDailyReportThreadId);
  const folder = DriveApp.getFolderById(GAME_WEEKLY_FOLDER_ID_);
  const jsonFile = gameWeeklyFile_(folder, week + '.json');
  const data = jsonFile ? JSON.parse(jsonFile.getBlob().getDataAsString('UTF-8')) : null;
  const image = data && data.image ? gameWeeklyFile_(folder, data.image) : null;
  if ((!data || (data.image && !image)) && !last) return; // ドライブに届くのを待つ
  PropertiesService.getScriptProperties().setProperty(GAME_WEEKLY_SENT_, week); // 送る前に印（多重送信の防止を優先）
  const say = function (text) { return sendMessage(BOT_TYPE.INTERNAL, cfg.adminGroupId, text, { message_thread_id: thread, disable_web_page_preview: true }); };
  if (!data) { say('🎮 Shine Quest：先週の No.1 発表がまだ出来ていません（パソコンが動いていなかった可能性）。Claude に「ゲームの週の発表を作って」と伝えてください。'); return; }
  if (!data.post) { say('🎮 Shine Quest：' + data.memo); return; }
  const head = '🎮 Shine Quest 先週の No.1 発表\n画像を保存して、次のメッセージの文と一緒に Facebook へどうぞ👇\n\n' + data.memo;
  const sent = image ? gameWeeklyPhoto_(image.getBlob(), head, cfg.adminGroupId, thread) : { ok: false };
  if (!sent || !sent.ok) say(head + '\n\n⚠️ 画像を送れませんでした。Google ドライブの「ShineQuest_週の発表」にあります。');
  const res = say(data.post);
  Logger.log((res && res.ok ? '📤' : '❌') + ' ゲームの週の発表 ' + week + ' 画像=' + !!(sent && sent.ok));
}

function gameWeeklyFile_(folder, name) {
  const it = folder.getFilesByName(name);
  return it.hasNext() ? it.next() : null;
}

/** 画像をファイルとして送る（TelegramAPI の sendPhoto は URL / file_id 用） */
function gameWeeklyPhoto_(blob, caption, chatId, thread) {
  try {
    const res = UrlFetchApp.fetch('https://api.telegram.org/bot' + getBotToken(BOT_TYPE.INTERNAL) + '/sendPhoto', { method: 'post', payload: { chat_id: String(chatId), message_thread_id: String(thread), caption: caption, photo: blob }, muteHttpExceptions: true });
    return JSON.parse(res.getContentText());
  } catch (err) {
    Logger.log('❌ ゲームの週の発表: 画像 ' + String(err).replace(/bot[^/]+\//g, 'bot***/').substring(0, 200));
    return { ok: false };
  }
}
