/**
 * PlateCustomer.gs — 車のナンバーとお客さんの結び付き（「車と顧客」タブ）
 *
 * 【背景】2026-12-02 Daisuke 指示
 *   チャットで頼んでくる常連さんの車は「予約なしの作業」になり、誰の車か分からないので
 *   Before/After がお客さんに届いていなかった（12/1 の常連さんの例）。名前で探すのは大変なので、
 *     初回 … 作業の画面の QR を読んでもらう（ManualCustomerLink.gs）→ ナンバーとお客さんを覚える
 *     2回目から … 現場アプリでナンバーを打つと候補が出る → 押すと写真が自動でそのお客さんに届く
 *   QR を読んでもらえない時は、管理グループのお客さんのトピックで /photo（TopicPhotoSend.gs）。
 *
 * 【守ること】
 *   - 現場アプリへ返すのは ナンバー・車種・名前・前回の日付・顧客ID だけ（チャットID・電話番号は返さない）
 *   - アプリから来た顧客IDはそのまま信じない。「そのナンバーに覚えているお客さん」と一致した時だけ送り先にする
 *   - サーバーはナンバーだけでは送らない。アプリが顧客ID（customer_ref）を付けた時だけ。アプリは候補を押した時か、
 *     ナンバーが全部一致した時に付け、画面にお客さんの名前を出す（違えば「違う人」で外せる）
 *   - 提携店の仕事・レジデンス等の作業には使わない（呼び出し側 JobIdempotency.gs で外す）
 */

var PLATE_SHEET_ = '車と顧客';
var PLATE_HEADERS_ = ['ナンバー(照合用)', 'ナンバー', '車種', '顧客ID', 'チャットID', '氏名', '最終作業日', '登録日時', '更新日時', '登録元'];
var PLATE_MIN_LEN_ = 3;          // これより短いもの（「No」など）は覚えない
var PLATE_BOOK_MAX_ = 400;       // 現場アプリへ返す上限（新しい順）
var PLATE_BOOK_DAYS_ = 365;      // 最後の作業からこれより経った車は候補に出さない（持ち主が変わっているかもしれない。もう一度 QR から）

/** ナンバーの照合用の形: 大文字にして、英数字とクメール文字だけ残す（空白・点・ハイフンの違いを吸収） */
function plateNorm_(s) {
  return String(s == null ? '' : s).toUpperCase().replace(/[^0-9A-Zក-៿]/g, '');
}

function plateUsable_(norm) {
  return String(norm || '').length >= PLATE_MIN_LEN_;
}

/** 作業記録の「車種」セル（"車種 / ナンバー"）を分ける */
function plateSplitCarCell_(cell) {
  var parts = String(cell || '').split(' / ');
  return { car: (parts[0] || '').trim(), plate: (parts.length > 1 ? parts.slice(1).join(' / ') : '').trim() };
}

/** 「車と顧客」タブ（create=true の時は無ければ作る） */
function plateSheet_(create) {
  var ss = getSpreadsheet();
  var sh = ss.getSheetByName(PLATE_SHEET_);
  if (!sh && create) {
    sh = ss.insertSheet(PLATE_SHEET_);
    // ナンバー・ID・日付は文字のまま持つ（「0123」「2E123」が数に化けると照合がずれて行が増える）
    sh.getRange(1, 1, sh.getMaxRows(), PLATE_HEADERS_.length).setNumberFormat('@');
    sh.getRange(1, 1, 1, PLATE_HEADERS_.length).setValues([PLATE_HEADERS_]);
    sh.setFrozenRows(1);
  }
  return sh;
}

/** タブの全行を {rowIndex, data} で返す（タブが無ければ空） */
function plateReadAll_() {
  var sh = plateSheet_(false);
  if (!sh) return [];
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  var vals = sh.getRange(1, 1, lastRow, Math.max(sh.getLastColumn(), PLATE_HEADERS_.length)).getValues();
  var head = vals[0].map(function(h) { return String(h || '').trim(); });
  var out = [];
  for (var i = 1; i < vals.length; i++) {
    var d = {};
    head.forEach(function(h, c) { if (h) d[h] = vals[i][c]; });
    out.push({ rowIndex: i + 1, data: d });
  }
  return out;
}

/** 1行を書く（rowIndex が 0 なら追記）。見出しの順で並べる */
function plateWriteRow_(rowIndex, data) {
  var sh = plateSheet_(true);
  var head = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), PLATE_HEADERS_.length)).getValues()[0]
    .map(function(h) { return String(h || '').trim(); });
  var row = head.map(function(h) { return (h && data[h] !== undefined) ? data[h] : ''; });
  if (rowIndex > 0) sh.getRange(rowIndex, 1, 1, row.length).setValues([row]);
  else sh.appendRow(row);
}

function plateFindByNorm_(rows, norm) {
  for (var i = 0; i < rows.length; i++) {
    if (plateNorm_(rows[i].data['ナンバー(照合用)']) === norm) return rows[i];
  }
  return null;
}

function plateDateStr_(d) {
  try {
    return Utilities.formatDate(d || new Date(), 'Asia/Phnom_Penh', 'yyyy-MM-dd');
  } catch (e) { return ''; }
}

/**
 * ナンバーとお客さんを覚える（同じナンバーがあれば上書き＝いちばん新しい結び付きが正）
 *
 * @param {string} plate  - スタッフが打ったナンバー
 * @param {string} car    - 車種
 * @param {string} chatId - お客さんの Telegram チャットID
 * @param {string} via    - 登録元（qr / topic / job / seed）
 * @param {Date=}  when   - 最終作業日にする日（省略＝今日。seed が作業の日付を入れる）
 * @return {boolean} 書いたか
 *
 * ★スクリプトロックを自分で取る。ロックを持ったままの処理からは呼ばない（取れなければ見送るだけで、作業は止めない）
 */
function plateRemember_(plate, car, chatId, via, when) {
  var norm = plateNorm_(plate);
  chatId = String(chatId || '').trim();
  if (!plateUsable_(norm) || !chatId) return false;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) { Logger.log('⚠️ plateRemember_: ロックが取れず見送り ' + norm); return false; }
  try {
    var cust = (typeof findCustomerRow === 'function') ? findCustomerRow(chatId) : null;
    var custId = cust ? String(cust.data['顧客ID'] || '') : '';
    var name = cust ? String(cust.data['氏名'] || cust.data['ユーザー名'] || '') : '';
    var rows = plateReadAll_();
    var hit = plateFindByNorm_(rows, norm);
    var now = new Date();
    var d = hit ? hit.data : {};
    var prevChat = String(d['チャットID'] || '');
    if (hit && prevChat && prevChat !== chatId) {
      Logger.log('ℹ️ plateRemember_: ナンバー ' + norm + ' のお客さんが変わった（前の結び付きを上書き）');
    }
    var next = {
      'ナンバー(照合用)': norm,
      'ナンバー':         sheetSafeText_(String(plate || '').trim().slice(0, 40)),
      '車種':             sheetSafeText_(String(car || d['車種'] || '').trim().slice(0, 60)),
      '顧客ID':           custId,
      'チャットID':       chatId,
      '氏名':             sheetSafeText_(name.slice(0, 60)),
      '最終作業日':       plateDateStr_((when && typeof when.getTime === 'function' && !isNaN(when.getTime())) ? when : now),
      '登録日時':         (hit && prevChat === chatId && d['登録日時']) ? d['登録日時'] : now,
      '更新日時':         now,
      '登録元':           (hit && prevChat === chatId && d['登録元']) ? d['登録元'] : String(via || '')
    };
    plateWriteRow_(hit ? hit.rowIndex : 0, next);
    try { CacheService.getScriptCache().remove('field_plates_v1'); } catch (ignore) {}
    return true;
  } catch (e) {
    Logger.log('⚠️ plateRemember_ 失敗（作業の処理は続ける）: ' + e);
    return false;
  } finally {
    lock.releaseLock();
  }
}

/** 作業記録の行（複数可）から ナンバーとお客さんを覚える */
function plateRememberFromJobRows_(rows, chatId, via) {
  var done = false;
  (rows || []).forEach(function(r) {
    if (done) return;
    var cp = plateSplitCarCell_(r.data['車種']);
    if (cp.plate && plateRemember_(cp.plate, cp.car, chatId, via)) done = true;
  });
  return done;
}

/**
 * 現場アプリから来た (ナンバー, 顧客ID) を確かめて、送り先のチャットIDを返す。だめなら ''
 * 「そのナンバーに覚えているお客さん」と顧客IDが一致した時だけ。
 */
function plateResolveChat_(plate, customerRef) {
  try {
    var norm = plateNorm_(plate);
    var ref = String(customerRef || '').trim();
    if (!plateUsable_(norm) || !ref) return '';
    var hit = plateFindByNorm_(plateReadAll_(), norm);
    if (!hit) return '';
    if (String(hit.data['顧客ID'] || '') !== ref) return '';
    if (!plateBookFromRows_([hit]).length) return '';   // 候補に出さない行（1年より前など）は送り先にもしない
    return String(hit.data['チャットID'] || '').trim();
  } catch (e) {
    Logger.log('⚠️ plateResolveChat_: ' + e);
    return '';
  }
}

/**
 * GET field_plates ★スタッフ専用（StaffGate.gs）
 * 現場アプリの「ナンバーの候補」用。チャットID・電話番号は返さない。
 * Response: { status:'ok', plates:[{ k, plate, car, name, last, ref }] }
 */
function apiFieldPlates_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('field_plates_v1');
  if (hit) {
    try { return { status: 'ok', plates: JSON.parse(hit) }; } catch (ignore) {}
  }
  var out = plateBookFromRows_(plateReadAll_());
  try { cache.put('field_plates_v1', JSON.stringify(out), 120); } catch (ignore) {}
  return { status: 'ok', plates: out };
}

/** シートの行 → アプリへ返す一覧（新しい順・顧客IDとチャットIDのある行だけ・1年より前は出さない） */
function plateBookFromRows_(rows, now) {
  var out = [];
  var oldest = plateDateStr_(new Date((now || new Date()).getTime() - PLATE_BOOK_DAYS_ * 24 * 3600 * 1000));
  (rows || []).forEach(function(r) {
    var d = r.data;
    var k = plateNorm_(d['ナンバー(照合用)']);
    var ref = String(d['顧客ID'] || '');
    if (!plateUsable_(k) || !ref || !String(d['チャットID'] || '')) return;
    var last = d['最終作業日'];
    if (last && typeof last.getTime === 'function') last = plateDateStr_(last);
    if (String(last || '') < oldest) return;
    out.push({ k: k, plate: String(d['ナンバー'] || ''), car: String(d['車種'] || ''),
               name: String(d['氏名'] || ''), last: String(last || ''), ref: ref });
  });
  out.sort(function(a, b) { return a.last < b.last ? 1 : (a.last > b.last ? -1 : 0); });
  return out.slice(0, PLATE_BOOK_MAX_);
}

/**
 * 今ある作業記録から、お客さんと結び付いている車を「車と顧客」へ入れる（GAS エディタから手で1回）
 * 対象: 作業記録に 顧客チャットID がある行／予約ID の予約行に チャットID がある行。ナンバーの無い行は入らない。
 *   - 新しい作業から見る（同じナンバーは、いちばん新しい結び付きが正）。すでにタブにあるナンバーは上書きしない
 *   - お店の仕事・レジデンス等・取り消した作業は入れない
 *   - 最終作業日は、その作業の日
 */
function seedPlateBookFromJobs() {
  var sheet = getSheet(SHEET_NAMES.JOBS);
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;
  var headers = getHeaderMap(SHEET_NAMES.JOBS);
  var vals = sheet.getRange(2, 1, lastRow - 1, sheet.getLastColumn()).getValues();
  var cell = function(v, h) { return headers[h] ? v[headers[h] - 1] : ''; };
  var known = {};
  plateReadAll_().forEach(function(r) { known[plateNorm_(r.data['ナンバー(照合用)'])] = 1; });
  var bkChat = {};
  var n = 0;
  for (var i = vals.length - 1; i >= 0; i--) {
    var v = vals[i];
    var cp = plateSplitCarCell_(cell(v, '車種'));
    var norm = plateNorm_(cp.plate);
    if (!plateUsable_(norm) || known[norm]) continue;
    if (String(cell(v, '作業状態') || '') === '中断') continue;
    if (String(cell(v, '提携店ID') || '').trim() || /^(shop|shopref)$/.test(String(cell(v, '支払区分') || ''))) continue;
    var v2 = {};
    try { v2 = JSON.parse(String(cell(v, 'v2記録(JSON)') || '{}')) || {}; } catch (e) { v2 = {}; }
    var st = v2.start || {}, en = v2.end || {};
    if (st.mode === 'shop' || st.shop_id || en.shop_id || st.residence_id || en.residence_id) continue;
    var chat = String(cell(v, '顧客チャットID') || '').trim();
    var bkId = String(cell(v, '予約ID') || '').trim();
    if (!chat && bkId) {
      if (bkChat[bkId] === undefined) {
        var bk = findRow(SHEET_NAMES.BOOKINGS, '予約ID', bkId);
        // 予約に流入元（専用QR＝レジデンス等）や提携店が付いている時は入れない
        bkChat[bkId] = (bk && !String(bk.data['流入元'] || '').trim() && !String(bk.data['提携店ID'] || '').trim())
          ? String(bk.data['チャットID'] || '').trim() : '';
      }
      chat = bkChat[bkId];
    }
    if (!chat) continue;
    var t0 = cell(v, '開始時刻');
    if (!(t0 && typeof t0.getTime === 'function')) t0 = t0 ? new Date(t0) : null;
    if (plateRemember_(cp.plate, cp.car, chat, 'seed', t0)) { known[norm] = 1; n++; }
  }
  Logger.log('seedPlateBookFromJobs: ' + n + ' 件を登録');
  return n;
}
