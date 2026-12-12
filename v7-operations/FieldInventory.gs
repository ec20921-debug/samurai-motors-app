/**
 * FieldInventory.gs — 現場アプリ「在庫」タブ（棚卸し）と金曜のリマインド（2026-12-08）
 *
 * Daisuke「ペーパー、スポンジの在庫棚卸しを1週間に一回でいれたい。前に在庫管理のアプリつくって
 * めっちゃ評判よかったからそれを活用して進化させたい」→「おすすめで進めて」（枚数で正確に数える・
 * 現場アプリに在庫タブ・毎週金曜）。品目は在庫管理GSSの「在庫マスター」が正本（行を足す・直すだけで画面に出る）。
 *
 *   inventory_list   … 在庫マスターの有効な品目（品名 日本語/クメール語・単位・少ないライン・前回の数）を返す
 *   inventory_submit … 数えた結果を「棚卸履歴」に1品目1行で追記し、管理グループに1通まとめて知らせる
 *                      圏外で保存 → 電波が戻ると送り直される。同じ client_id は1回だけ登録する（G列 client_id）
 *   maybeSendInventoryReminder_ … 金曜 16:00（プノンペン）に、在庫GSS「設定」の担当へ勤務Botから「数えてね」
 *
 * 在庫GSSのIDは InventoryManager.gs の getInventorySpreadsheetId_()（業務GSS「設定」の「在庫管理GSS ID」）。
 * クメール語の文は Panha の校閲を通したものだけを使う（INV_REMINDER_KM_）。
 */

var INV_MASTER_SHEET_ = '在庫マスター';
var INV_HISTORY_SHEET_ = '棚卸履歴';
var INV_SETTINGS_SHEET_ = '設定';
var INV_ASSIGNEE_LABEL_ = '棚卸の担当（スタッフID）';
var INV_MAX_COUNT_ = 9999;
var INV_REMINDER_PROP_ = 'inventory_reminder_last';
// 金曜のリマインド（Panha 校閲済み・2026-12-08）。日本語は本人向けの括弧書き
var INV_REMINDER_KM_ = '📦 ថ្ងៃនេះជាថ្ងៃសុក្រ។ មុនចេញពីការងារ សូមរាប់ក្រដាសខាត់ អេប៉ុង កន្សែង ជាដើម នៅផ្ទាំង «ស្តុក» ក្នុងកម្មវិធី រួចផ្ញើមក។';
var INV_REMINDER_JA_ = '（今日は金曜日です。仕事を出る前に、アプリの「在庫」タブで、ペーパー・スポンジ・クロスなどの数を数えて送ってください）';

function invOpen_() {
  var id = getInventorySpreadsheetId_();
  if (!id) return null;
  return SpreadsheetApp.openById(id);
}

/** 在庫マスターの有効な品目（A〜M 列） */
function invReadItems_(ss) {
  var sh = ss.getSheetByName(INV_MASTER_SHEET_);
  if (!sh || sh.getLastRow() < 2) return [];
  var rows = sh.getRange(2, 1, sh.getLastRow() - 1, 13).getValues();
  var items = [];
  rows.forEach(function (r) {
    var id = String(r[0] || '').trim();
    var active = r[12] === true || String(r[12]).toUpperCase() === 'TRUE';
    if (!id || !active) return;
    items.push({
      id: id,
      photo: /^https:\/\//.test(String(r[2] || '')) ? String(r[2]) : '',
      nameJa: String(r[3] || ''),
      nameKm: String(r[4] || ''),
      group: String(r[5] || ''),
      unit: String(r[6] || ''),
      low: r[7] === '' || r[7] === null ? null : Number(r[7]),
      last: r[8] === '' || r[8] === null ? null : Number(r[8]),
      lastAt: invFmt_(r[10])
    });
  });
  return items;
}

function invFmt_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, OPS_TZ, 'yyyy-MM-dd HH:mm');
  return String(v || '');
}

/** 棚卸履歴（client_id 列が無ければ末尾に足す） */
function invHistory_(ss) {
  var sh = ss.getSheetByName(INV_HISTORY_SHEET_);
  if (!sh) throw new Error('棚卸履歴タブがありません');
  var width = Math.max(sh.getLastColumn(), 1);
  var head = sh.getRange(1, 1, 1, width).getValues()[0].map(function (h) { return String(h).trim(); });
  var col = head.indexOf('client_id');
  if (col < 0) {
    col = head.length;
    sh.getRange(1, col + 1).setValue('client_id');
  }
  return { sheet: sh, clientCol: col + 1 };
}

function inventoryList_(chatId) {
  var staff = findStaffByChatId(chatId);
  if (!staff) return { ok: false, error: 'STAFF_NOT_FOUND' };
  var ss = invOpen_();
  if (!ss) return { ok: false, error: 'INVENTORY_NOT_CONFIGURED' };
  var items = invReadItems_(ss);
  var lastAt = '';
  items.forEach(function (it) { if (it.lastAt > lastAt) lastAt = it.lastAt; });
  return { ok: true, items: items, lastAt: lastAt };
}

/**
 * @param {string} chatId
 * @param {{counts: Array<{id:string,count:number}>, at?: string}} body
 * @param {string} clientId
 */
function inventorySubmit_(chatId, body, clientId) {
  if (!/^[0-9a-fA-F-]{36}$/.test(String(clientId || ''))) return { ok: false, error: 'INVALID_CLIENT_ID' };
  var staff = findStaffByChatId(chatId);
  if (!staff) return { ok: false, error: 'STAFF_NOT_FOUND' };
  var counts = Array.isArray(body && body.counts) ? body.counts : [];
  if (!counts.length) return { ok: false, error: 'MISSING_COUNTS' };
  var ss = invOpen_();
  if (!ss) return { ok: false, error: 'INVENTORY_NOT_CONFIGURED' };

  var items = invReadItems_(ss), byId = {};
  items.forEach(function (it) { byId[it.id] = it; });
  // 品目が使われなくなった（M列 FALSE）・数がおかしい行だけを読み飛ばし、残りは保存する
  //   （1つのせいで1週間分を捨てない。圏外で数えた分が後から着くこともある）
  var clean = [], seen = {}, skipped = [];
  for (var i = 0; i < counts.length; i++) {
    var id = String(counts[i] && counts[i].id || '').trim();
    var raw = counts[i] && counts[i].count;
    var n = typeof raw === 'number' ? raw : NaN;
    if (!byId[id] || !(n >= 0 && n <= INV_MAX_COUNT_ && Math.floor(n) === n)) { skipped.push(id); continue; }
    if (seen[id]) continue;
    seen[id] = true;
    clean.push({ item: byId[id], count: n });
  }
  if (!clean.length) return { ok: false, error: 'INVALID_COUNTS', skipped: skipped };

  var when = invPressedAt_(body && body.at);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) return { ok: false, error: 'BUSY', message: '混雑中。あとで自動で送り直します' };
  var lows = [];
  try {
    var h = invHistory_(ss);
    var last = h.sheet.getLastRow();
    if (last >= 2) {
      var ids = h.sheet.getRange(2, h.clientCol, last - 1, 1).getValues();
      for (var k = ids.length - 1; k >= 0; k--) {
        if (String(ids[k][0]) === clientId) return { ok: true, status: 'duplicate' };
      }
    }
    var who = staff.nameJp + ' (' + staff.staffId + ')';
    var rows = clean.map(function (c) {
      // 日時は「プノンペンの時刻の文字」で書く（在庫GSSのタイムゾーンは GMT。日付として入れると読み書きで 7 時間ずれる）
      var row = ["'" + when, who, c.item.id, c.count, invSafeText_(c.item.nameJa), '現場アプリ'];
      while (row.length < h.clientCol - 1) row.push('');
      row[h.clientCol - 1] = clientId;
      return row;
    });
    h.sheet.getRange(last + 1, 1, rows.length, rows[0].length).setValues(rows);
    clean.forEach(function (c) {
      if (c.item.low !== null && !isNaN(c.item.low) && c.count <= c.item.low) lows.push(c);
    });
  } finally {
    lock.releaseLock();
  }
  try { invNotifyAdmin_(staff, when, clean, lows, items.length); } catch (e) { Logger.log('⚠️ 棚卸しの通知に失敗（記録は済み）: ' + e); }
  return { ok: true, status: 'ok', saved: clean.length, skipped: skipped, low: lows.map(function (c) { return c.item.id; }) };
}

// ── 一覧に無い物の知らせ（2026-12-09 Daisuke「これが在庫にありません、とか送れるようにして。Telegram で届けて、それを見て品目を足す」）──
//   inventory_request … 書いた文を在庫GSS「在庫の要望」に1行（状態＝未対応）残し、管理グループに1通知らせる。同じ client_id は1回だけ
//   足す側の流れ：「在庫の要望」の未対応を見る → 在庫マスターに行を足す → 状態を「足した」にする
var INV_REQUEST_SHEET_ = '在庫の要望';
var INV_REQUEST_HEAD_ = ['日時', 'スタッフ', '書いた文', '日本語（機械の訳）', '状態', '対応メモ', 'client_id'];
function inventoryRequest_(chatId, body, clientId) {
  if (!/^[0-9a-fA-F-]{36}$/.test(String(clientId || ''))) return { ok: false, error: 'INVALID_CLIENT_ID' };
  var staff = findStaffByChatId(chatId);
  if (!staff) return { ok: false, error: 'STAFF_NOT_FOUND' };
  var text = String(body && body.text || '').replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim().substring(0, 500);
  if (!text) return { ok: false, error: 'INVALID_TEXT' };
  var ss = invOpen_();
  if (!ss) return { ok: false, error: 'INVENTORY_NOT_CONFIGURED' };
  var when = invPressedAt_(body && body.at), ja = '';
  try { ja = osoujiNoteJa_(text); } catch (e) { ja = ''; }
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) return { ok: false, error: 'BUSY', message: '混雑中。あとで自動で送り直します' };
  try {
    var sh = ss.getSheetByName(INV_REQUEST_SHEET_);
    if (!sh) {
      sh = ss.insertSheet(INV_REQUEST_SHEET_);
      sh.getRange(1, 1, 1, INV_REQUEST_HEAD_.length).setValues([INV_REQUEST_HEAD_]);
      try { sh.setFrozenRows(1); } catch (e) { /* 見た目だけ */ }
    }
    var last = sh.getLastRow();
    if (last >= 2) {
      var ids = sh.getRange(2, INV_REQUEST_HEAD_.length, last - 1, 1).getValues();
      for (var k = ids.length - 1; k >= 0; k--) if (String(ids[k][0]) === clientId) return { ok: true, status: 'duplicate' };
    }
    sh.getRange(last + 1, 1, 1, INV_REQUEST_HEAD_.length).setValues([["'" + when, staff.nameJp + ' (' + staff.staffId + ')', invSafeText_(text), invSafeText_(ja), '未対応', '', clientId]]);
  } finally {
    lock.releaseLock();
  }
  try {
    var cfg = getConfig();
    if (cfg.adminGroupId) {
      var msg = '📦 <b>在庫の一覧に無い物の知らせ</b>（' + when + '・' + invEsc_(staff.nameJp) + '）\n「' + invEsc_(text) + '」' +
        (ja ? '\n（機械の訳：' + invEsc_(ja) + '）' : '') + '\n→ 在庫マスターに足すかどうかを決めてください（記録＝在庫GSS「' + INV_REQUEST_SHEET_ + '」）';
      invSendAdmin_(cfg, msg);
    }
  } catch (e) { Logger.log('⚠️ 在庫の要望の通知に失敗（記録は済み）: ' + e); }
  return { ok: true, status: 'ok' };
}

/** 押した時刻（7日以内・未来でない）。それ以外は今 */
function invPressedAt_(at) {
  var now = new Date();
  var d = at ? new Date(String(at)) : null;
  if (!d || isNaN(d.getTime()) || d.getTime() > now.getTime() + 5 * 60000 || d.getTime() < now.getTime() - 7 * 86400000) d = now;
  return Utilities.formatDate(d, OPS_TZ, 'yyyy-MM-dd HH:mm');
}

function invNotifyAdmin_(staff, when, clean, lows, total) {
  var cfg = getConfig();
  if (!cfg.adminGroupId) return;
  var text = '📦 <b>棚卸し</b>（' + when + '・' + invEsc_(staff.nameJp) + '）\n数えた: ' + clean.length + ' / ' + total + ' 品目';
  if (lows.length) {
    text += '\n🔴 少ない ' + lows.length + '件 → 補充の手配を';
    lows.forEach(function (c) {
      text += '\n・' + invEsc_(c.item.nameJa) + '：' + c.count + invEsc_(c.item.unit) + '（ライン ' + c.item.low + '）';
    });
  } else {
    text += '\n🟢 少ない品目はありません';
  }
  var res = invSendAdmin_(cfg, text);
  // 少ない品目の写真を、同じトピックに続けて送る（2026-12-12 Daisuke「棚卸しの Telegram の知らせにも在庫の写真を付けて」）
  try { invSendLowPhotos_(cfg, res, lows); } catch (e) { Logger.log('⚠️ 棚卸し: 写真を送れませんでした（文の知らせは済み）: ' + e); }
}

/**
 * 少ない品目のうち写真（在庫マスター C 列・https）がある物を、文の知らせと同じトピックへまとめて送る。
 * 10枚ずつのアルバム（sendMediaGroup）。アルバムが送れない時は1枚ずつ送り、送れない写真は飛ばす（文の知らせは済んでいるため）。
 * @param {Object} cfg getConfig()
 * @param {Object} sent 文の知らせの返り値（送れたトピックの番号を使う）
 * @param {Array<{item:Object,count:number}>} lows
 */
function invSendLowPhotos_(cfg, sent, lows) {
  if (!sent || !sent.ok || !cfg.adminGroupId) return;
  var thread = sent.result && sent.result.message_thread_id ? Number(sent.result.message_thread_id) : null;
  var photos = (lows || []).filter(function (c) {
    var u = String(c.item.photo || '');
    return /^https:\/\/[^\s"'<>]+$/.test(u) && u.length <= 500;
  }).map(function (c) {
    return { type: 'photo', media: c.item.photo, caption: '🔴 ' + String(c.item.nameJa || '').substring(0, 120) + '：' + c.count + String(c.item.unit || '') + '（ライン ' + c.item.low + '）' };
  });
  if (!photos.length) return;
  var base = function () { var o = { chat_id: cfg.adminGroupId, disable_notification: true }; if (thread) o.message_thread_id = thread; return o; };
  for (var i = 0; i < photos.length; i += 10) {
    var chunk = photos.slice(i, i + 10);
    var r;
    if (chunk.length === 1) {
      r = callTelegramApi(BOT_TYPE.INTERNAL, 'sendPhoto', Object.assign(base(), { photo: chunk[0].media, caption: chunk[0].caption }));
    } else {
      r = callTelegramApi(BOT_TYPE.INTERNAL, 'sendMediaGroup', Object.assign(base(), { media: chunk }));
    }
    if (r && r.ok) continue;
    // アルバムが1枚の失敗で全部断られた時は、1枚ずつ送り直す
    chunk.forEach(function (m) {
      if (chunk.length === 1) return;
      var one = callTelegramApi(BOT_TYPE.INTERNAL, 'sendPhoto', Object.assign(base(), { photo: m.media, caption: m.caption }));
      if (!(one && one.ok)) Logger.log('⚠️ 棚卸し: 写真を1枚送れませんでした（' + m.caption + '）');
    });
  }
}

/** 先頭が = + - @ の文字は式にならないよう ' を付ける */
function invSafeText_(s) {
  s = String(s || '');
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function invEsc_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** 在庫GSS「設定」の担当（スタッフID・カンマ区切り） */
function invAssignees_(ss) {
  var sh = ss.getSheetByName(INV_SETTINGS_SHEET_);
  if (!sh || sh.getLastRow() < 1) return [];
  var vals = sh.getRange(1, 1, sh.getLastRow(), 2).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0]).trim() === INV_ASSIGNEE_LABEL_) {
      return String(vals[i][1] || '').split(/[,、\s]+/).map(function (x) { return x.trim(); }).filter(function (x) { return x; });
    }
  }
  return [];
}

/**
 * 金曜 16:00〜16:59（プノンペン）に、担当ごとに1回だけ「数えてね」（BotPoller から毎分）。
 * 送れた人にだけ印を付ける（一時的な失敗は次の1分でやり直す）。その日にもう数えていれば送らない。
 * クメール語の文が未設定なら送らない（校閲前の文を出さない）
 */
function maybeSendInventoryReminder_() {
  var now = new Date();
  if (Utilities.formatDate(now, OPS_TZ, 'u') !== '5') return;   // 5 = 金曜
  var hm = Utilities.formatDate(now, OPS_TZ, 'HH:mm');
  if (hm < '16:00' || hm > '16:59') return;
  var today = Utilities.formatDate(now, OPS_TZ, 'yyyy-MM-dd');
  if (!INV_REMINDER_KM_) return;
  var props = PropertiesService.getScriptProperties();
  var done = String(props.getProperty(INV_REMINDER_PROP_) || '');   // 「日付|STAFF-001,STAFF-006」＝その日に送れた人
  if (done.indexOf(today + '|') !== 0) done = today + '|';
  var sentIds = done.substring(today.length + 1).split(',').filter(function (x) { return x; });

  var ss = invOpen_();
  if (!ss) return;
  var todo = invAssignees_(ss).filter(function (id) { return sentIds.indexOf(id) < 0; });
  if (!todo.length) return;
  var countedToday = invReadItems_(ss).some(function (it) { return it.lastAt.substring(0, 10) === today; });
  if (countedToday) { props.setProperty(INV_REMINDER_PROP_, today + '|' + sentIds.concat(todo).join(',')); return; }
  todo.forEach(function (staffId) {
    try {
      var s = findStaffById(staffId);
      if (!s || !/^\d+$/.test(String(s.chatId))) {
        Logger.log('— 在庫リマインド: ' + staffId + ' に送れません（Chat ID 未登録）');
        sentIds.push(staffId);   // 直さない限り送れないので、この日はもう試さない
        return;
      }
      var res = sendMessage(BOT_TYPE.INTERNAL, s.chatId, INV_REMINDER_KM_ + '\n\n' + INV_REMINDER_JA_, {});
      if (res && res.ok === false) { Logger.log('⚠️ 在庫リマインド: ' + staffId + ' への送信に失敗（次の1分でやり直す）'); return; }
      sentIds.push(staffId);
    } catch (e) {
      Logger.log('⚠️ 在庫リマインド: ' + staffId + ' ' + e);
    }
  });
  props.setProperty(INV_REMINDER_PROP_, today + '|' + sentIds.join(','));
}

// ---------- 管理グループの「在庫」トピック（2026-12-09 Daisuke「まだ管理マスターに在庫タブがないね」）----------
// 棚卸しの知らせ・一覧に無い物の知らせを「📦 在庫」トピックへ。トピックが無い・送れない時は、今までどおり日報のトピックへ。
var INV_TOPIC_PROP_ = 'INVENTORY_TOPIC_ID';
var INV_TOPIC_NAME_ = '📦 在庫';

/** 管理グループへ1通（「在庫」トピック → だめなら日報のトピック） */
function invSendAdmin_(cfg, html) {
  var opt = function (thread) { var o = { parse_mode: 'HTML', disable_web_page_preview: true }; if (thread) o.message_thread_id = Number(thread); return o; };
  var inv = String(PropertiesService.getScriptProperties().getProperty(INV_TOPIC_PROP_) || '').trim();
  var daily = String((cfg && cfg.adminDailyReportThreadId) || '');
  if (/^\d+$/.test(inv)) {
    var res = sendMessage(BOT_TYPE.INTERNAL, cfg.adminGroupId, html, opt(inv));
    if (res && res.ok) return res;
    Logger.log('⚠️ 「在庫」トピックへ送れませんでした（トピックが消えた・閉じた可能性）→ 日報のトピックへ送り直します');
  }
  return sendMessage(BOT_TYPE.INTERNAL, cfg.adminGroupId, html, opt(daily));
}

/** GAS エディタで1回だけ実行：管理グループに「📦 在庫」トピックを作り、番号を Script Property に入れて、はじめの案内を送る */
function inventoryTopicCreate() {
  var props = PropertiesService.getScriptProperties();
  var have = String(props.getProperty(INV_TOPIC_PROP_) || '').trim();
  if (/^\d+$/.test(have)) { Logger.log('📦 「在庫」トピックは、もうあります（もう一度は作りません）'); return; }
  var cfg = getConfig();
  if (!cfg.adminGroupId) { Logger.log('❌ 管理グループが設定されていません'); return; }
  var res = callTelegramApi(BOT_TYPE.INTERNAL, 'createForumTopic', { chat_id: cfg.adminGroupId, name: INV_TOPIC_NAME_ });
  var id = res && res.ok && res.result ? res.result.message_thread_id : null;
  if (!id) { Logger.log('❌ トピックを作れませんでした。勤務Bot に「トピックの管理」の権限が無い可能性があります'); return; }
  props.setProperty(INV_TOPIC_PROP_, String(id));
  var hello = '📦 <b>在庫</b>\n\nここに、現場アプリの「在庫」タブの知らせが届きます。\n'
    + '・棚卸し（毎週金曜に数える）の結果。少ない品目には 🔴 と補充の手配が付きます。\n'
    + '・スタッフが送った「一覧に無い物」の知らせ（在庫マスターに足すかを決める）。\n'
    + '記録は在庫GSSの「' + INV_HISTORY_SHEET_ + '」「' + INV_REQUEST_SHEET_ + '」です。';
  var sent = sendMessage(BOT_TYPE.INTERNAL, cfg.adminGroupId, hello, { parse_mode: 'HTML', message_thread_id: Number(id) });
  Logger.log('📦 「在庫」トピックを作りました' + (sent && sent.ok ? '（はじめの案内も送りました）' : '（はじめの案内は送れませんでした）'));
}
