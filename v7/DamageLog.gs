/**
 * DamageLog.gs — 作業前の傷を「1か所1行」で残す（v7 Database「傷の記録」タブ・2026-12-10）
 *
 * 背景（2026-12-10 Daisuke「車のどこを押してから写真とったかを後で座標みたいなので追えるんだっけ？
 *   …データ利活用できそうであればしっかり履歴とっといて」）:
 *   現場アプリで車の絵を押した場所（x, y）と傷の写真は、作業記録の v2記録(JSON) と Before写真URL に入っているが、
 *   写真との対応は「Before写真URL の何番目か」でしか取れない（写真の届き方によって順番がずれうる）。
 *   探す・数えるのも JSON を開かないとできない。
 *
 * やること:
 *   - 作業開始の配信が終わったら、傷1か所ごとに1行を「傷の記録」タブへ書く（傷なしの作業は書かない）
 *   - 写真は「枠の名前（D1, D2…）」で結び付ける。順番では結ばない（先に受け取った写真は jobPrePhotos_ の枠の名前を使う）。
 *     作業記録の写真の数と photo_slots の数が合う時だけ、順番からも補う
 *   - 開始より後に届いた傷の写真（late）は、写真の送信ID（アプリの v2.damage[].photo_cid）で同じ行に入れる
 *   - 同じ作業・同じ番号は1行だけ（送り直しや手で2回実行しても増えない）
 *   - 書けなくても作業開始の配信には影響させない（ここで起きた失敗はログだけ）
 *   - 過去分は damageLogBackfill() をエディタから1回実行（作業記録の v2記録(JSON) から作る）
 *
 * 絵の座標: x, y は車の絵（現場アプリ CAR_TOP・横2:縦1・左が前 F・右が後ろ R）の中の % 位置。セダンも SUV も同じ絵。
 *   絵の版は「top_v1」（絵を描き替えたら版を上げ、古い行と混ぜないで読む）。
 *   絵の上側・下側が車の右・左のどちらかは現場で確かめていないので、場所の言葉は「絵の上側／下側」にしてある。
 */

var DAMAGE_SHEET_NAME_ = '傷の記録';
var DAMAGE_MAP_DEFAULT_ = 'top_v1';
var DAMAGE_HEADERS_ = [
  '記録ID',            // ジョブID-番号（例 JOB-20261205-003-D1）
  'ジョブID',
  '作業client_id',
  '開始時刻',
  'スタッフID',
  'スタッフ名',
  '車種・ナンバー',
  '顧客ID',             // アプリでナンバーの候補から選んだお客さん（customer_ref）
  '顧客チャットID',
  '提携店ID',           // 始める前に選んだ店（v2 start.shop_id）
  '予約ID',
  '番号',               // D1, D2 …（アプリの絵の番号と同じ）
  '横(x%)',
  '縦(y%)',
  '絵の版',
  'おおよその場所',
  'メモ',
  '写真URL',
  '写真ファイルID',
  '押した時刻',         // アプリで絵を押した時刻（2026-12-10 以降のアプリだけ）
  '写真の時刻',         // 傷の写真を撮った時刻（同上）
  '印ID(端末)',         // アプリが傷1か所ごとに付けた ID（同上）
  '写真送信ID',         // 傷の写真の送信 ID（開始より後に届いた写真をこの行に入れるため）
  '受信日時'            // この行を書いた時刻
];

// ====== タブ ======

function damageSheet_(create) {
  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName(DAMAGE_SHEET_NAME_);
  if (sheet || !create) return sheet;
  sheet = ss.insertSheet(DAMAGE_SHEET_NAME_);
  sheet.getRange(1, 1, 1, DAMAGE_HEADERS_.length).setValues([DAMAGE_HEADERS_]).setFontWeight('bold');
  sheet.setFrozenRows(1);
  Logger.log('🗂 傷の記録タブを作成: ' + DAMAGE_SHEET_NAME_);
  return sheet;
}

/** 見出しを読んで { 見出し: 列番号(1〜) }。足りない見出しは右に足す */
function damageHeaderMap_(sheet) {
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var head = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var map = {};
  head.forEach(function(h, i) { if (h !== '' && h !== null && h !== undefined) map[String(h)] = i + 1; });
  var missing = DAMAGE_HEADERS_.filter(function(h) { return !map[h]; });
  if (missing.length) {
    var start = Object.keys(map).length ? sheet.getLastColumn() + 1 : 1;
    sheet.getRange(1, start, 1, missing.length).setValues([missing]);
    missing.forEach(function(h, i) { map[h] = start + i; });
  }
  return map;
}

/** すでに書いた行 { 記録ID: 行番号 } と { 作業client_id + '|' + 写真送信ID: 行番号 } */
function damageExisting_(sheet, map) {
  var out = { ids: {}, photos: {} };
  var last = sheet.getLastRow();
  if (last < 2) return out;
  var width = sheet.getLastColumn();
  var values = sheet.getRange(2, 1, last - 1, width).getValues();
  values.forEach(function(r, i) {
    var id = String(r[map['記録ID'] - 1] || '');
    if (id) out.ids[id] = i + 2;
    var pc = String(r[map['写真送信ID'] - 1] || '');
    if (pc) out.photos[String(r[map['作業client_id'] - 1] || '') + '|' + pc] = { row: i + 2, url: String(r[map['写真URL'] - 1] || '') };
  });
  return out;
}

// ====== 1行の中身 ======

/** 絵の上の位置をおおよその言葉に（x: 左が前・y: 絵の上側／下側） */
function damageArea_(x, y) {
  if (typeof x !== 'number' || typeof y !== 'number') return '';
  var fr = x < 37 ? '前' : (x > 63 ? '後ろ' : '真ん中');
  var side = y < 35 ? '絵の上側' : (y > 65 ? '絵の下側' : '中央（屋根・ボンネット等）');
  return fr + '・' + side;
}

function damageNum_(v) {
  if (v === null || v === undefined || v === '') return '';   // 空を 0%（左上の隅）にしない（2026-12-11 レビュー）
  var n = Number(v);
  if (!isFinite(n)) return '';
  return Math.max(0, Math.min(100, Math.round(n * 10) / 10));
}

function damageIso_(v) {
  var s = String(v || '');
  if (!s) return '';
  var d = new Date(s);
  return isNaN(d.getTime()) ? '' : d;
}

/** Drive の URL から file ID（読めなければ空） */
function damageFileIdFromUrl_(url) {
  var m = String(url || '').match(/\/d\/([A-Za-z0-9_-]{10,100})/) || String(url || '').match(/[?&]id=([A-Za-z0-9_-]{10,100})/);
  return m ? m[1] : '';
}

/**
 * 写真の対応 { 'D1': url, … } を作る。
 *   pre（jobPrePhotos_ の結果・無ければ null）の枠の名前が最優先。
 *   作業記録の Before写真URL の数と photo_slots の数が合う時だけ、順番からも補う（古いアプリ・本文に入った写真）
 */
function damagePhotoMap_(rowData, startV2, pre) {
  var map = {};
  var urls = String((rowData && rowData['Before写真URL']) || '').split('\n').map(function(s) { return s.trim(); }).filter(Boolean);
  var slots = (startV2 && Array.isArray(startV2.photo_slots)) ? startV2.photo_slots.map(String) : [];
  if (slots.length && slots.length === urls.length && !(pre && pre.byName)) {   // 名前で結べた時は順番では結ばない
    slots.forEach(function(s, i) { if (/^D\d+$/.test(s)) map[s] = urls[i]; });
  }
  if (pre && Array.isArray(pre.slots)) {
    pre.slots.forEach(function(s, i) { if (/^D\d+$/.test(String(s)) && pre.urls[i]) map[String(s)] = pre.urls[i]; });
  }
  return map;
}

/**
 * 過去分用: 写真を「先に送った写真のファイル名の枠の文字」と「作業の記録の photo_slots の並び」の両方で確かめてから結ぶ（2026-12-12）。
 *   先に送った傷の写真は、ファイル名の枠が番号なしの「D」（pre_<作業>_before_D_xxxx.jpg）。番号はファイル名に無い。
 *   そこで、写真の数と photo_slots の数が同じで、1枚ずつ枠の文字（F・B・D…）が並びと合い、
 *   かつ作業開始より後に作られた傷の写真（遅れて届いた写真）が無い時だけ、並びで結ぶ。合わない時は写真を空にする（ちがう傷に付けない）。
 *   先に送った写真が1枚も無い（古いアプリ）時は null を返し、今までどおり数が合う時だけ順番で結ぶ
 */
function damageNamedPhotos_(rowData) {
  var urls = String((rowData && rowData['Before写真URL']) || '').split('\n').map(function(s) { return s.trim(); }).filter(Boolean);
  var json = {};
  try { json = JSON.parse(String((rowData && rowData['v2記録(JSON)']) || '{}')) || {}; } catch (e) { json = {}; }
  var ps = (json.start && Array.isArray(json.start.photo_slots)) ? json.start.photo_slots.map(String) : [];
  var start = rowData && rowData['開始時刻'] ? new Date(rowData['開始時刻']) : null;
  var startMs = (start && !isNaN(start.getTime())) ? start.getTime() : 0;
  var info = urls.map(function(u) {
    var id = damageFileIdFromUrl_(u), f = null, nm = '';
    if (id && typeof DriveApp !== 'undefined') { try { f = DriveApp.getFileById(id); nm = String(f.getName()); } catch (e) { f = null; nm = ''; } }
    var m = nm.match(/^pre_.+_before_([A-Z0-9]{1,4})_[A-Za-z0-9-]{4,}\.(jpe?g|png)$/i);
    var made = 0;
    if (f && m) { try { made = new Date(f.getDateCreated()).getTime() || 0; } catch (e2) { made = 0; } }
    return { url: u, slot: m ? m[1].toUpperCase() : '', made: made };
  });
  if (!info.some(function(x) { return x.slot; })) return null;   // 先に送った写真が無い＝古いアプリ
  var empty = { slots: [], urls: [], byName: true };
  if (!ps.length || ps.length !== info.length) return empty;
  var out = { slots: [], urls: [], byName: true };
  for (var i = 0; i < info.length; i++) {
    var want = ps[i].replace(/\d+$/, '').toUpperCase();   // D1 → D
    if (info[i].slot !== want) return empty;               // 本文で届いた写真が混ざる・並びがちがう
    if (/^D\d+$/.test(ps[i])) {
      if (startMs && info[i].made && info[i].made > startMs + 60000) return empty;   // 開始より後に届いた傷の写真＝並びがずれうる
      out.slots.push(ps[i]); out.urls.push(info[i].url);
    }
  }
  return out;
}

/** 作業記録の1行（readRow の形）から、傷の記録の行（オブジェクト）の一覧を作る。傷が無ければ空 */
function damageRowsFromJob_(rowData, pre, now) {
  var json = {};
  try { json = JSON.parse(String((rowData && rowData['v2記録(JSON)']) || '{}')) || {}; } catch (e) { return []; }
  var st = json.start || {};
  var list = Array.isArray(st.damage) ? st.damage : [];
  if (!list.length) return [];
  var jobId = String(rowData['ジョブID'] || '');
  if (!jobId) return [];   // ジョブID が空の行は作らない（記録ID が「-D1」でぶつかって別の作業の行が捨てられるため・2026-12-11 レビュー）
  var photos = damagePhotoMap_(rowData, st, pre);
  var carMap = /^[a-z0-9_]{1,20}$/.test(String(st.car_map || '')) ? String(st.car_map) : DAMAGE_MAP_DEFAULT_;
  return list.slice(0, 30).map(function(d, i) {
    d = d || {};
    var no = 'D' + (i + 1);
    var x = damageNum_(d.x), y = damageNum_(d.y);
    var url = d.photo ? (photos[String(d.photo)] || photos[no] || '') : '';
    return {
      '記録ID':         jobId + '-' + no,
      'ジョブID':       jobId,
      '作業client_id':  String(rowData['client_id'] || ''),
      '開始時刻':       rowData['開始時刻'] || '',
      'スタッフID':     String(rowData['スタッフID'] || ''),
      'スタッフ名':     String(rowData['スタッフ名'] || ''),
      '車種・ナンバー': String(rowData['車種'] || ''),
      '顧客ID':         String(st.customer_ref || '').slice(0, 60),
      '顧客チャットID': String(rowData['顧客チャットID'] || ''),
      '提携店ID':       String(st.shop_id || '').slice(0, 40),
      '予約ID':         String(rowData['予約ID'] || ''),
      '番号':           no,
      '横(x%)':         x,
      '縦(y%)':         y,
      '絵の版':         carMap,
      'おおよその場所': damageArea_(x, y),
      'メモ':           String(d.memo || '').slice(0, 300),
      '写真URL':        url,
      '写真ファイルID': damageFileIdFromUrl_(url),
      '押した時刻':     damageIso_(d.at),
      '写真の時刻':     damageIso_(d.photo_at),
      '印ID(端末)':     String(d.id || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 40),
      '写真送信ID':     String(d.photo_cid || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 64),
      '受信日時':       now || new Date()
    };
  });
}

/** 行（オブジェクト）を見出しの順の配列に（文字は数式にならないようにする） */
function damageRowValues_(obj, map, width) {
  var row = new Array(width).fill('');
  Object.keys(obj).forEach(function(k) {
    if (!map[k]) return;
    var v = obj[k];
    row[map[k] - 1] = (typeof v === 'string') ? sheetSafeText_(v) : v;
  });
  return row;
}

/** まだ書いていない行だけを書く。書いた行数を返す */
function damageWriteRows_(rows) {
  if (!rows.length) return 0;
  // 2人がほぼ同時に作業を始めた時に、同じ行へ書いて片方が消えないように（タブを作る所も含めて）1つずつ書く（2026-12-11 レビュー）。
  //   作業開始のロックは呼ぶ前に外れている。取れない時は書かずにログだけ（後で damageLogBackfill で作れる）
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) { Logger.log('⚠️ damageWriteRows_: ロックが取れず書かなかった ' + rows.length + '行（damageLogBackfill で作れる）'); return 0; }
  try { return damageWriteRowsLocked_(rows); } finally { lock.releaseLock(); }
}
function damageWriteRowsLocked_(rows) {
  var sheet = damageSheet_(true);
  var map = damageHeaderMap_(sheet);
  var have = damageExisting_(sheet, map);
  var width = Math.max(sheet.getLastColumn(), DAMAGE_HEADERS_.length);
  // すでにある行で写真URL が空のものは、写真URL・写真ファイルID だけを書き足す（ほかの列は変えない・2026-12-12）
  var urlCol = map['写真URL'], fidCol = map['写真ファイルID'];
  rows.forEach(function(r) {
    var at = have.ids[r['記録ID']];
    if (!at || !r['写真URL'] || !urlCol) return;
    var cur = String(sheet.getRange(at, urlCol, 1, 1).getValues()[0][0] || '');
    if (cur) return;
    sheet.getRange(at, urlCol, 1, 1).setValues([[r['写真URL']]]);
    if (fidCol) sheet.getRange(at, fidCol, 1, 1).setValues([[r['写真ファイルID'] || '']]);
    damageWriteRowsLocked_.filled = (damageWriteRowsLocked_.filled || 0) + 1;
  });
  var fresh = rows.filter(function(r) { return !have.ids[r['記録ID']]; });
  if (!fresh.length) return 0;
  var values = fresh.map(function(r) { return damageRowValues_(r, map, width); });
  sheet.getRange(sheet.getLastRow() + 1, 1, values.length, width).setValues(values);
  return values.length;
}

// ====== 呼び出し口 ======

/**
 * 作業開始の配信が終わった後に呼ぶ（JobIdempotency.gs）。作業記録の行を読み直して傷の行を書く。
 * 失敗しても例外を外へ出さない（配信には影響させない）
 */
function damageLogAfterStart_(cid, pre) {
  try {
    var row = findRow(SHEET_NAMES.JOBS, 'client_id', cid);
    if (!row) return 0;
    return damageWriteRows_(damageRowsFromJob_(row.data, pre, new Date()));
  } catch (e) {
    Logger.log('⚠️ damageLogAfterStart_: 傷の記録に失敗（配信は済み） ' + e);
    return 0;
  }
}

/**
 * 開始より後に届いた写真（JobPhotoPre.gs の jobPhotoLate_）。傷の写真なら、写真送信ID が同じ行の写真URLを埋める。
 * 埋めた時 true。失敗しても例外を外へ出さない
 */
function damageLogLatePhoto_(jcid, photoCid, url) {
  try {
    if (!jcid || !photoCid || !url) return false;
    var sheet = damageSheet_(false);
    if (!sheet) return false;
    var map = damageHeaderMap_(sheet);
    var hit = damageExisting_(sheet, map).photos[String(jcid) + '|' + String(photoCid)];
    if (!hit || hit.url) return false;
    sheet.getRange(hit.row, map['写真URL']).setValue(String(url));
    sheet.getRange(hit.row, map['写真ファイルID']).setValue(damageFileIdFromUrl_(url));
    return true;
  } catch (e) {
    Logger.log('⚠️ damageLogLatePhoto_: ' + e);
    return false;
  }
}

/**
 * 過去分をまとめて作る（エディタから手で実行・何回実行しても同じ結果）。
 * 作業記録の v2記録(JSON) に傷がある作業だけ。取り消した作業（作業状態＝中断）は飛ばす。
 * 写真は Before写真URL と photo_slots の数が合う時だけ順番で結ぶ（合わない時は写真URLを空にして件数をログに出す）
 */
function damageLogBackfill() {
  var sheet = getSheet(SHEET_NAMES.JOBS);
  var last = sheet.getLastRow();
  if (last < 2) return { jobs: 0, rows: 0, noPhoto: 0 };
  var width = sheet.getLastColumn();
  var head = sheet.getRange(1, 1, 1, width).getValues()[0];
  var values = sheet.getRange(2, 1, last - 1, width).getValues();
  var now = new Date(), all = [], jobs = 0, noPhoto = 0;
  values.forEach(function(r) {
    var obj = {};
    head.forEach(function(h, i) { if (h !== '' && h !== null) obj[String(h)] = r[i]; });
    if (String(obj['作業状態'] || '') === (typeof JOB_CANCEL_STATE_ !== 'undefined' ? JOB_CANCEL_STATE_ : '中断')) return;
    // 開始の配信がまだの行（知らせだけ・配信中）は飛ばす。後の本物の開始で、先に届いた写真つきで書かれる（2026-12-11 レビュー）
    if (!obj['開始配信日時']) return;
    var rows = damageRowsFromJob_(obj, damageNamedPhotos_(obj), now);
    if (!rows.length) return;
    jobs++;
    rows.forEach(function(x) { if (!x['写真URL']) noPhoto++; });
    all = all.concat(rows);
  });
  damageWriteRowsLocked_.filled = 0;
  var written = damageWriteRows_(all);
  var res = { jobs: jobs, rows: all.length, written: written, noPhoto: noPhoto, photoFilled: damageWriteRowsLocked_.filled || 0 };
  Logger.log('🩹 damageLogBackfill: ' + JSON.stringify(res));
  return res;
}
