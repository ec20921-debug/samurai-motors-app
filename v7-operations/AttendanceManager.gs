/**
 * AttendanceManager.gs — 勤怠打刻（GPS付き）
 *
 * 【責務】
 *   - 出勤 / 退勤 打刻を「勤怠記録」シートに記録
 *   - 同日重複打刻を防止（出勤が既にあれば拒否、退勤も同様）
 *   - GPS 座標と精度を記録、Google Maps リンクを自動生成
 *   - 管理グループの「勤怠ログ」トピックへ通知（シンプル1行）
 *
 * 【シート列（勤怠記録）】
 *   日付 / スタッフID / 氏名(JP) / Chat ID /
 *   出勤時刻 / 退勤時刻 / 勤務分数 /
 *   出勤緯度 / 出勤経度 / 出勤マップリンク /
 *   退勤緯度 / 退勤経度 / 退勤マップリンク /
 *   位置精度(m) / メモ
 */

// ====== 公開 API ======

/**
 * 出勤打刻
 * @param {string} chatId - Telegram chat_id（ミニアプリから取得）
 * @param {Object} gps - { lat, lng, accuracy } または null
 * @return {Object} { ok, time, error }
 */
function punchIn(chatId, gps, opts) {
  return doPunch_('in', chatId, gps, opts);
}

/**
 * 退勤打刻
 */
function punchOut(chatId, gps, opts) {
  return doPunch_('out', chatId, gps, opts);
}

/**
 * 本日の打刻状況取得
 * @return {Object} { ok, clockIn, clockOut, workMinutes }
 */
function getTodayAttendance(chatId) {
  const staff = findStaffByChatId(chatId);
  if (!staff) return { ok: false, error: 'STAFF_NOT_FOUND' };

  const today = todayStr_();
  const row = findTodayRow_(today, staff.staffId);

  if (!row) {
    return { ok: true, clockIn: null, clockOut: null, workMinutes: 0 };
  }

  return {
    ok: true,
    clockIn:     formatTimeCell_(row.data['出勤時刻']),
    clockOut:    formatTimeCell_(row.data['退勤時刻']),
    workMinutes: Number(row.data['勤務分数']) || 0
  };
}

// ====== 内部実装 ======

/**
 * 打刻共通処理
 */
// 2026-10-09 レビュー M2: 送り直しが同時に2本届いても出勤行が2つできないよう、確認→書き込みをロックで囲む
function doPunch_(type, chatId, gps, opts) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'BUSY', message: '混雑中。あとで自動で送り直します' };
  try {
    return doPunchLocked_(type, chatId, gps, opts);
  } finally {
    lock.releaseLock();
  }
}

function doPunchLocked_(type, chatId, gps, opts) {
  opts = opts || {};
  const staff = findStaffByChatId(chatId);
  if (!staff) {
    return { ok: false, error: 'STAFF_NOT_FOUND', message: 'スタッフ未登録' };
  }
  // GPS はミニアプリの JSON がそのまま届く（文字・配列・オブジェクトも送れる）→ 数値だけにする。
  // 数値でなければ「GPS不可」と同じ扱い（シートの数式・管理グループの通知のリンクに変な文字を入れない・2026-10-27）
  if (gps) {
    const lat = Number(gps.lat), lng = Number(gps.lng);
    gps = (isFinite(lat) && isFinite(lng)) ? { lat: lat, lng: lng, accuracy: Number(gps.accuracy) || 0 } : null;
  }

  // 2026-10-08: 現場アプリ v2 は圏外でも端末に保存して後から送る → 「押した時刻」(opts.at) で記録する。
  //   受け付けるのは受信時刻の 72 時間前〜2 分後まで（未来・不正値は受信時刻。72 時間より前は holdOldPunch_。圏外が長い日もあるため 72h）
  const received = new Date();
  let now = received;
  let late = false;
  if (opts.at) {
    const a = new Date(opts.at);
    // 2026-12-23: 72 時間より前の打刻を受信時刻で記録すると、昔の退勤が「今日の退勤」になる → 記録せず管理グループへ回す
    if (!isNaN(a.getTime()) && a.getTime() < received.getTime() - 72 * 3600000) {
      return holdOldPunch_(type, staff, a, opts.clientId);
    }
    if (!isNaN(a.getTime()) && a.getTime() <= received.getTime() + 2 * 60000 &&
        a.getTime() >= received.getTime() - 72 * 3600000) {
      now = a;
      late = (received.getTime() - a.getTime()) > 5 * 60000;
    }
  }
  const today = Utilities.formatDate(now, getSheetTz_(), 'yyyy-MM-dd');
  const timeStr = Utilities.formatDate(now, OPS_TZ, 'HH:mm');
  const lateNote = late ? ('端末時刻で記録・受信 ' + Utilities.formatDate(received, OPS_TZ, 'MM/dd HH:mm')) : '';

  const existing = findTodayRow_(today, staff.staffId);

  if (type === 'in') {
    // 既に出勤打刻済み
    if (existing && existing.data['出勤時刻']) {
      // 現場アプリ v2 の送り直し（client_id 付き）は「処理済み」として扱う
      if (opts.clientId) return { ok: true, status: 'duplicate', type: 'in', time: formatTimeCell_(existing.data['出勤時刻']) };
      return {
        ok: false,
        error: 'ALREADY_PUNCHED_IN',
        message: '既に出勤打刻済みです（' + formatTimeCell_(existing.data['出勤時刻']) + '）'
      };
    }

    const payload = {
      '日付':           today,
      'スタッフID':     staff.staffId,
      '氏名(JP)':       staff.nameJp,
      'Chat ID':        staff.chatId,
      '出勤時刻':       timeStr,
      '退勤時刻':       '',
      '勤務分数':       '',
      '出勤緯度':       gps ? gps.lat : '',
      '出勤経度':       gps ? gps.lng : '',
      '出勤マップリンク': gps ? mapLink_(gps.lat, gps.lng) : '',
      '退勤緯度':       '',
      '退勤経度':       '',
      '退勤マップリンク': '',
      '位置精度(m)':    gps ? Math.round(gps.accuracy || 0) : '',
      'メモ':           [gps ? '' : 'GPS不可', lateNote].filter(String).join(' / ')
    };

    appendRow(SHEET_NAMES.ATTENDANCE, payload);
    notifyAdminSimple_('🟢 ' + timeStr + ' ' + staff.nameJp + ' 出勤' + (late ? '（圏外から後送）' : ''), gps);

    return { ok: true, type: 'in', time: timeStr };
  }

  // 退勤
  if (!existing || !existing.data['出勤時刻']) {
    return {
      ok: false,
      error: 'NOT_PUNCHED_IN',
      message: '本日の出勤打刻がありません'
    };
  }
  if (existing.data['退勤時刻']) {
    if (opts.clientId) return { ok: true, status: 'duplicate', type: 'out', time: formatTimeCell_(existing.data['退勤時刻']) };
    return {
      ok: false,
      error: 'ALREADY_PUNCHED_OUT',
      message: '既に退勤打刻済みです（' + formatTimeCell_(existing.data['退勤時刻']) + '）'
    };
  }

  // 勤務分数計算
  const clockInStr = formatTimeCell_(existing.data['出勤時刻']);
  const workMinutes = diffMinutes_(clockInStr, timeStr);

  const updates = {
    '退勤時刻':       timeStr,
    '勤務分数':       workMinutes,
    '退勤緯度':       gps ? gps.lat : '',
    '退勤経度':       gps ? gps.lng : '',
    '退勤マップリンク': gps ? mapLink_(gps.lat, gps.lng) : ''
  };
  // 精度は上書きしない（出勤時のを保持）。GPS不可メモは追記
  if (!gps || lateNote) {
    const prevMemo = String(existing.data['メモ'] || '');
    const add = [gps ? '' : '退勤GPS不可', lateNote ? '退勤は' + lateNote : ''].filter(String).join(' / ');
    updates['メモ'] = prevMemo ? prevMemo + ' / ' + add : add;
  }

  updateRow(SHEET_NAMES.ATTENDANCE, existing.row, updates);
  notifyAdminSimple_('🔴 ' + timeStr + ' ' + staff.nameJp + ' 退勤' + (late ? '（圏外から後送）' : ''), gps);

  return { ok: true, type: 'out', time: timeStr, workMinutes: workMinutes };
}

/**
 * 72 時間より前の打刻: 勤怠記録には書かず、管理グループ（勤怠のトピック）に「いつの打刻か」を知らせる
 *   知らせが届いた時だけ ok を返す（スマホの赤い帯が消える）。届かなければ ok:false＝スマホに残り、あとで送り直される
 */
function holdOldPunch_(type, staff, at, clientId) {
  const cache = CacheService.getScriptCache(), ck = 'old_punch_' + String(clientId || '');
  if (clientId && cache.get(ck)) return { ok: true, status: 'duplicate', type: type, held: true };
  const cfg = getConfig();
  const options = {};
  if (cfg.attendanceTopicId) options.message_thread_id = parseInt(cfg.attendanceTopicId, 10);
  const res = cfg.adminGroupId ? sendMessage(BOT_TYPE.INTERNAL, cfg.adminGroupId,
    '⚠️ 3日より前の打刻が、今スマホから届きました\n' +
    '👤 ' + staff.nameJp + '\n' +
    '🕘 ' + Utilities.formatDate(at, OPS_TZ, 'yyyy-MM-dd HH:mm') + ' の' + (type === 'in' ? '出勤' : '退勤') + '\n' +
    '勤怠記録には入れていません。必要なら、本人に確かめてシート「勤怠記録」を直してください。', options) : null;
  if (!res || !res.ok) return { ok: false, error: 'OLD_PUNCH_NOTIFY_FAILED', message: '管理グループへの知らせに失敗しました' };
  if (clientId) cache.put(ck, '1', 21600);
  return { ok: true, status: 'held', type: type, held: true };
}

/**
 * 指定日・スタッフIDの行を検索
 */
function findTodayRow_(dateStr, staffId) {
  const sheet = getSheet(SHEET_NAMES.ATTENDANCE);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;

  const headers = getHeaders(SHEET_NAMES.ATTENDANCE);
  const dateIdx = headers.indexOf('日付');
  const idIdx   = headers.indexOf('スタッフID');
  if (dateIdx < 0 || idIdx < 0) {
    throw new Error('❌ 勤怠記録シートに「日付」または「スタッフID」列がありません');
  }

  const values = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  Logger.log('🔍 findTodayRow_ target=' + dateStr + '/' + staffId + ' rows=' + values.length);
  for (let i = 0; i < values.length; i++) {
    const d = formatDateCell_(values[i][dateIdx]);
    const id = String(values[i][idIdx]);
    Logger.log('  row=' + (i+2) + ' date=' + d + ' id=' + id);
    if (d === dateStr && id === String(staffId)) {
      const data = {};
      headers.forEach(function(h, j) { data[h] = values[i][j]; });
      Logger.log('  ✅ match row=' + (i+2));
      return { row: i + 2, data: data };
    }
  }
  Logger.log('  ❌ no match');
  return null;
}

/**
 * Admin 勤怠ログトピックへシンプル通知
 */
function notifyAdminSimple_(text, gps) {
  const cfg = getConfig();
  if (!cfg.adminGroupId) {
    Logger.log('⚠️ notifyAdminSimple_: adminGroupId 未設定');
    return;
  }

  let body = text;
  if (gps && gps.lat && gps.lng) {
    body += ' 📍<a href="' + mapLink_(gps.lat, gps.lng) + '">マップ</a>';
  } else {
    body += ' 📍GPS不可';
  }

  const options = {
    parse_mode: 'HTML',
    disable_web_page_preview: true
  };
  if (cfg.attendanceTopicId) {
    options.message_thread_id = parseInt(cfg.attendanceTopicId, 10);
  }

  const res = sendMessage(BOT_TYPE.INTERNAL, cfg.adminGroupId, body, options);
  if (!res || !res.ok) {
    Logger.log('❌ notifyAdminSimple_ 失敗 chat=' + cfg.adminGroupId
             + ' topic=' + (cfg.attendanceTopicId || '（なし）')
             + ' res=' + JSON.stringify(res));
  } else {
    Logger.log('✅ notifyAdminSimple_ 送信OK ' + body);
  }
}

/**
 * Admin通知を単独でテストするデバッグ関数
 * GAS エディタで実行して、勤怠ログトピックにテストメッセージが飛ぶか確認する
 */
function debugNotifyAdmin() {
  const testGps = { lat: 35.758238, lng: 140.028751, accuracy: 7 };
  notifyAdminSimple_('🧪 テスト通知（debugNotifyAdmin）', testGps);
}

// ====== ヘルパー ======

/**
 * 「今日」の yyyy-MM-dd
 * ★スプレッドシートの TZ を優先（Sheets が Date に変換する際の TZ と一致させる）
 */
function todayStr_() {
  return Utilities.formatDate(new Date(), getSheetTz_(), 'yyyy-MM-dd');
}

/**
 * シートのタイムゾーンを取得（失敗時は OPS_TZ にフォールバック）
 *
 * ★ v7-ops はスタンドアロン GAS のため getActiveSpreadsheet() は null。
 *    必ず openById() で取得すること。
 *    結果は script scope でキャッシュ（1回の実行中に毎回 openById しない）。
 */
let _sheetTzCache_ = null;
function getSheetTz_() {
  if (_sheetTzCache_) return _sheetTzCache_;
  try {
    const id = getConfig().operationsSpreadsheetId;
    const tz = SpreadsheetApp.openById(id).getSpreadsheetTimeZone();
    _sheetTzCache_ = tz || OPS_TZ;
  } catch (e) {
    Logger.log('⚠️ getSheetTz_ failed: ' + e);
    _sheetTzCache_ = OPS_TZ;
  }
  return _sheetTzCache_;
}

/**
 * 現在のシート TZ をログに出す（診断用）
 */
function debugShowSheetTz() {
  Logger.log('📅 sheet TZ = ' + getSheetTz_() + ' / OPS_TZ = ' + OPS_TZ);
  Logger.log('📅 todayStr_ = ' + todayStr_());
}

/**
 * スプレッドシートの TZ を OPS_TZ (Asia/Phnom_Penh) に強制設定
 * 勤怠シートの日付が1日ズレる問題の根本治療用。一度実行すればOK
 */
function fixSpreadsheetTimezone() {
  const id = getConfig().operationsSpreadsheetId;
  const ss = SpreadsheetApp.openById(id);
  const before = ss.getSpreadsheetTimeZone();
  ss.setSpreadsheetTimeZone(OPS_TZ);
  _sheetTzCache_ = null;  // キャッシュ破棄
  const after = ss.getSpreadsheetTimeZone();
  Logger.log('🔧 spreadsheet TZ: ' + before + ' → ' + after);
}

function mapLink_(lat, lng) {
  return 'https://www.google.com/maps?q=' + lat + ',' + lng;
}

/**
 * シートセルの日付を yyyy-MM-dd に正規化
 * ★Sheets が Date に変換したセルはシートの TZ で解釈する（todayStr_ と対応）
 */
function formatDateCell_(cell) {
  if (cell instanceof Date) {
    return Utilities.formatDate(cell, getSheetTz_(), 'yyyy-MM-dd');
  }
  return String(cell || '').trim();
}

/**
 * シートセルの時刻を HH:mm に正規化
 * ★ Date セルはシートの TZ で解釈（日付セルと同様、TZ ズレ対策）
 */
function formatTimeCell_(cell) {
  if (cell === '' || cell === null || cell === undefined) return '';
  if (cell instanceof Date) {
    return Utilities.formatDate(cell, getSheetTz_(), 'HH:mm');
  }
  // "HH:mm" or "HH:mm:ss"
  const s = String(cell);
  const m = s.match(/(\d{1,2}):(\d{2})/);
  if (m) return ('0' + m[1]).slice(-2) + ':' + m[2];
  return s;
}

/**
 * 2つの HH:mm 文字列の差分を分で返す（退勤 - 出勤）
 * 退勤 < 出勤 の場合は翌日扱い（深夜帯）
 */
function diffMinutes_(inStr, outStr) {
  const inM  = toMinutes_(inStr);
  const outM = toMinutes_(outStr);
  if (inM < 0 || outM < 0) return 0;
  let diff = outM - inM;
  if (diff < 0) diff += 24 * 60;
  return diff;
}

function toMinutes_(hhmm) {
  const m = String(hhmm).match(/(\d{1,2}):(\d{2})/);
  if (!m) return -1;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

// ====== 勤務Bot の /start・/menu（InternalBotDispatcher.gs から呼ばれる） ======

/**
 * /start・/menu にミニアプリ起動ボタンを返す
 *   - 個人チャットだけで返す（web_app ボタンはグループに送れない。
 *     管理グループで他の Bot 宛ての /menu を拾っても反応しないように）
 *   - スタッフマスターに登録済み（有効）の人だけに返す。未登録の人には返さず、登録用に chat id をログに残す
 * ※ 2026-04-18 夕方〜2026-10-20 は handleInternalBotUpdate という名前で TaskManager.gs 側と重複しており、
 *   後に読まれる TaskManager 側が勝つため、こちらは呼ばれていなかった（docs/OPS_LESSONS.md #9）
 * @return {boolean} /start・/menu だった（ここで処理を終えた）なら true
 */
function handleInternalMenuCommand_(msg) {
  // 「/start abc」（ディープリンク）や「/menu@ボット名」も同じコマンドとして扱う
  const cmd = String(msg.text || '').trim().split(/\s+/)[0].split('@')[0];
  if (cmd !== '/start' && cmd !== '/menu') return false;

  const chat = msg.chat || {};
  if (chat.type !== 'private') return true;

  if (!findStaffByChatId(chat.id)) {
    const username = (msg.from && msg.from.username) ? '@' + msg.from.username : '（なし）';
    Logger.log('ℹ️ 勤務Bot: 未登録の人から ' + cmd + ' chat=' + chat.id + ' username=' + username);
    try { replyUnregisteredStart_(msg); } catch (e) { Logger.log('⚠️ replyUnregisteredStart_ 失敗: ' + e); }
    return true;
  }

  sendInternalMenu_(chat.id);
  return true;
}

// ── 名簿にいない人が START を押した時の返事（2026-11-20） ──
// これまで返事をせず、番号は実行ログにしか残らなかった（新人が何人か同時に押すと、だれの番号か分からない）。
//   - 本人へ：自分の番号と「この画面をロンさんに見せてください」（クメール語は Panha の校閲済み・言いかえない）
//   - 管理グループ（勤怠のトピック）へ：名前・ユーザー名・番号。スタッフマスターの Chat ID に入れれば登録できる
//   - 同じ人には10分に1回だけ（連打や、Bot を見つけた部外者のいたずら対策）。番号は鍵ではない（専用リンクの鍵は別）
var UNREG_START_REPLY_KM_ = 'លេខរបស់អ្នក៖ {id}\nសូមបង្ហាញអេក្រង់នេះឱ្យបង Ron មើល។ សូមរង់ចាំបន្តិច រហូតដល់ចុះឈ្មោះរួចរាល់។';
var UNREG_START_QUIET_SEC_ = 600;

function replyUnregisteredStart_(msg) {
  const chat = msg.chat || {}, from = msg.from || {};
  const id = String(chat.id || '');
  if (!/^\d+$/.test(id)) return false;
  const cache = CacheService.getScriptCache(), ck = 'unreg_start_' + id;
  if (cache.get(ck)) return false;
  cache.put(ck, '1', UNREG_START_QUIET_SEC_);

  sendMessage(BOT_TYPE.INTERNAL, id,
    UNREG_START_REPLY_KM_.split('{id}').join(id) + '\n\n' +
    'Your number: ' + id + '\nPlease show this screen to your manager.');

  const cfg = getConfig();
  if (!cfg.adminGroupId) return true;
  const cut = function (s) { return String(s || '').replace(/[\r\n]+/g, ' ').slice(0, 60); };
  const name = cut([from.first_name, from.last_name].filter(function (x) { return !!x; }).join(' ')) || '（なし）';
  const options = {};
  if (cfg.attendanceTopicId) options.message_thread_id = parseInt(cfg.attendanceTopicId, 10);
  sendMessage(BOT_TYPE.INTERNAL, cfg.adminGroupId,
    '🆕 勤務Bot：名簿にいない人が START を押しました\n' +
    '名前：' + name + '\n' +
    'ユーザー名：' + (from.username ? '@' + cut(from.username) : '（なし）') + '\n' +
    '番号（Chat ID）：' + id + '\n' +
    '→ 新しいスタッフなら、スタッフマスターの Chat ID にこの番号を入れると登録できます。心当たりがなければ何もしなくて大丈夫です。',
    options);
  return true;
}

/**
 * ミニアプリ起動ボタンを送信
 */
function sendInternalMenu_(chatId) {
  const cfg = getConfig();
  if (!cfg.internalMiniappUrl) {
    sendMessage(BOT_TYPE.INTERNAL, chatId,
      '⚠️ ミニアプリURLが未登録です。管理者に連絡してください。');
    return;
  }

  const text =
    '👋 សូមស្វាគមន៍មកកាន់ Samurai Motors\n' +
    'Welcome to Samurai Motors Internal\n\n' +
    '👇 ខាងក្រោមបើកមិនីកម្មវិធី / Tap below to open the app';

  const res = sendMessage(BOT_TYPE.INTERNAL, chatId, text, {
    reply_markup: {
      inline_keyboard: [[
        { text: '🚀 បើកកម្មវិធី / Open App', web_app: { url: cfg.internalMiniappUrl } }
      ]]
    }
  });
  // 失敗しても例外にはならない（URL が https でない・ブロック済み等）。誰宛てで失敗したかを残す
  if (!res || !res.ok) {
    Logger.log('❌ sendInternalMenu_ 失敗 chat=' + chatId + ' res=' + JSON.stringify(res));
  }
}

// ====== デバッグ用 ======

function debugPunchInMe() {
  // 自分の chatId でテスト打刻（ロンの chatId を使用）
  const res = punchIn('7500384947', null);
  Logger.log(JSON.stringify(res, null, 2));
}

function debugPunchOutMe() {
  const res = punchOut('7500384947', null);
  Logger.log(JSON.stringify(res, null, 2));
}

function debugTodayMe() {
  const res = getTodayAttendance('7500384947');
  Logger.log(JSON.stringify(res, null, 2));
}
