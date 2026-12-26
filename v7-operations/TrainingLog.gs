/**
 * TrainingLog.gs — 教育アプリ（五木田さん作の SAMURAI NYUMON・DOJO）の記録の受け口と、自分専用のリンク（2026-11-30）
 *
 * Daisuke「作り始めて」（五木田さんの確認事項への返事のあと・2026-11-30）
 *
 * 【流れ】
 *   教育アプリ → POST（Content-Type は text/plain・CORS の事前確認を出さないため）
 *     送り先 = この Web アプリの URL に ?action=training_log を付けたもの（本文の action でもよい）
 *     本文   = { s: 番号, k: 鍵, v: 版, lang: 言語, events: [{ s, ref, type, at, ...}] }
 *   → 番号と鍵が合えば、記録のシート（別のスプレッドシート・見られるのは鈴木・五木田・飯泉の3人）の「記録」タブに1件1行
 *
 * 【本人の見分け】
 *   アプリの番号（?s=1 ロン・2 ナビン・3 ティムン …）と、番号ごとの鍵（?k=）。
 *   鍵 = HMAC-SHA256(秘密, 'training-link-v1:' + 番号) の先頭 24 文字
 *   秘密は Script Property「TRAINING_LINK_SECRET」（無ければ初回に自動で作る・コードとシートには書かない）。
 *   FIELD の鍵とは別（片方を作り直しても、もう片方は止まらない）。全員の鍵を作り直す＝この Property を消す
 *   番号とスタッフの対応＝記録のシートの「人」タブ。「有効」を FALSE にすると、その番号の記録を受けない
 *
 * 【リンクを本人へ送る】
 *   「アプリと鍵」タブで、その人の NYUMON の行の「鍵・リンク・ログインを出した日」に「送る」→ trainingLinkSendMarked を実行
 *   アプリの公開先は Script Property「TRAINING_APP_URL」（まだ公開していなければ送らない）。鍵は実行ログに出さない
 *
 * 【ほかの機能を巻き込まない】
 *   鍵の合わない送信はロックを取らずに返す。1回に受ける記録は 200 件まで、1つの番号で1日 3000 件まで（記録のシートで数える）。
 *   同じ記録の送り直しは記録ID（番号・種類・対象・時刻から作る）で1回だけにする（記録のシートの下 3200 行と照らす）。時刻 at の無い記録は受けない
 *   鍵は番号だけで決まり期限なし。漏れたら全員分を作り直す（TRAINING_LINK_SECRET を消す → 新しいリンクを送り直す）。1人だけ止める＝「人」タブの有効を FALSE（5分以内に効く）
 */

const TRAINING_LOG_SS_ID_ = '12Eml7qHYX-Geksc42-zvcrZPfT03JbDfbJog6MP_SP0';   // SAMURAI 教育アプリの記録（Motors の Drive 01_管理シート）
const TRAINING_LOG_SS_PROP_ = 'TRAINING_LOG_SS_ID';                           // 置き換えたいときだけ Property に入れる
const TRAINING_REC_SHEET_ = '記録';
const TRAINING_REC_HEADERS_ = ['受信日時', '番号', 'スタッフID', '種類', '対象', '起きた日時', '版', '言語', '記録ID'];
const TRAINING_PEOPLE_SHEET_ = '人';
const TRAINING_SECRET_PROP_ = 'TRAINING_LINK_SECRET';
const TRAINING_APP_URL_PROP_ = 'TRAINING_APP_URL';
const TRAINING_MAX_BATCH_ = 200;
const TRAINING_MAX_PER_DAY_ = 3000;
const TRAINING_DUP_TTL_ = 6 * 3600;   // CacheService の上限（6時間）。前ふるいだけに使う
const TRAINING_PEOPLE_TTL_ = 300;
const TRAINING_PEOPLE_CACHE_ = 'trn_people_v2';   // v2＝休暇中（leave）を足した形（2026-12-26）

function trainingSs_() {
  const id = PropertiesService.getScriptProperties().getProperty(TRAINING_LOG_SS_PROP_) || TRAINING_LOG_SS_ID_;
  return SpreadsheetApp.openById(id);
}

function trainingSecret_() {
  const props = PropertiesService.getScriptProperties();
  let s = props.getProperty(TRAINING_SECRET_PROP_);
  if (s) return s;
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    s = props.getProperty(TRAINING_SECRET_PROP_);
    if (!s) {
      s = Utilities.getUuid() + Utilities.getUuid();
      props.setProperty(TRAINING_SECRET_PROP_, s);
    }
    return s;
  } finally {
    lock.releaseLock();
  }
}

function trainingKey_(no) {
  const sig = Utilities.computeHmacSha256Signature('training-link-v1:' + String(no), trainingSecret_());
  return sig.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('').slice(0, 24);
}

function trainingKeyOk_(no, key) {
  if (!key || !/^[0-9a-f]{24}$/.test(String(key))) return false;
  if (!PropertiesService.getScriptProperties().getProperty(TRAINING_SECRET_PROP_)) return false;   // まだ一度も鍵を出していない
  const a = trainingKey_(no), b = String(key);
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % b.length);   // 途中でやめない（時間差を出さない）
  return diff === 0;
}

/**
 * 「人」タブ → { 番号: { staffId, name, active, leave } }（5分キャッシュ）
 * leave＝「休暇中」の列が TRUE（長い休みの人・2026-12-26）。アプリは使えるまま、学習のまとめで「記録なし」や ⚠️ を出さない
 * キャッシュの名前は、返す中身を変えたら必ず変える（公開中の Web アプリは古い版で動き、同じキャッシュを使うため）
 */
function trainingPeople_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get(TRAINING_PEOPLE_CACHE_);
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  const out = {};
  const sheet = trainingSs_().getSheetByName(TRAINING_PEOPLE_SHEET_);
  if (sheet) {
    const vals = sheet.getDataRange().getValues();
    const head = (vals[0] || []).map(function (h) { return String(h).trim(); });
    const cNo = head.indexOf('番号'), cId = head.indexOf('スタッフID'), cName = head.indexOf('名前'), cOn = head.indexOf('有効'), cTeach = head.indexOf('教える人'), cDojo = head.indexOf('DOJO'), cLeave = head.indexOf('休暇中');
    for (let r = 1; r < vals.length; r++) {
      const no = String(vals[r][cNo] == null ? '' : vals[r][cNo]).trim();
      if (!/^\d{1,3}$/.test(no)) continue;
      const on = cOn < 0 ? true : (vals[r][cOn] === true || String(vals[r][cOn]).trim().toUpperCase() === 'TRUE');
      out[no] = { leave: cLeave >= 0 && (vals[r][cLeave] === true || String(vals[r][cLeave]).trim().toUpperCase() === 'TRUE'),
        staffId: cId < 0 ? '' : String(vals[r][cId]).trim(), name: cName < 0 ? '' : String(vals[r][cName]).trim(), active: on,
        teach: cTeach >= 0 && (vals[r][cTeach] === true || String(vals[r][cTeach]).trim().toUpperCase() === 'TRUE'),
        dojo: cDojo >= 0 && (vals[r][cDojo] === true || String(vals[r][cDojo]).trim().toUpperCase() === 'TRUE') };   // DOJO（技術編）を渡してよい人   // 教える人（まちがえた所の知らせを受ける・TrainingFeedback.gs）
    }
  }
  try { cache.put(TRAINING_PEOPLE_CACHE_, JSON.stringify(out), TRAINING_PEOPLE_TTL_); } catch (e) {}
  return out;
}

/** ref を 500字まで受ける種類（本人が書く自由な文）。ほかの種類は 120字 */
const TRAINING_LONG_TYPES_ = { idea: true, question: true, today: true };

/** 記録の中の文字を、シートで式として動かない短い文字にする（文字と数だけ受ける） */
function trainingText_(v, max) {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  let s = String(v).replace(/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, max);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return s;
}

function trainingRecId_(no, ev) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
    ['training-rec-v1', no, ev.type, ev.ref, ev.at].join('|'), Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('').substring(0, 20);
}

/** 記録のタブ（無ければ作る・ロックの中で呼ぶ） */
function trainingRecSheet_(ss) {
  let sheet = ss.getSheetByName(TRAINING_REC_SHEET_);
  if (!sheet) sheet = ss.insertSheet(TRAINING_REC_SHEET_);
  if (sheet.getLastRow() < 1) {
    sheet.getRange(1, 1, 1, TRAINING_REC_HEADERS_.length).setValues([TRAINING_REC_HEADERS_]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/**
 * 記録を受ける
 *   - 鍵が合わない・番号がない送信はロックを取らずに返す
 *   - 送り直しの重複と1日の上限は、ロックの中で記録の下のほうを読んで決める（キャッシュは前ふるいだけ）
 * @return {{ok:boolean, n?:number, dup?:number, skipped?:number, error?:string}}
 */
function trainingLog_(body) {
  try {
    body = body || {};
    const no = String(typeof body.s === 'number' || typeof body.s === 'string' ? body.s : '').trim();
    if (!/^[1-9]\d{0,2}$/.test(no)) return { ok: false, error: 'INVALID_STAFF' };
    if (typeof body.k !== 'string' || !trainingKeyOk_(no, body.k)) return { ok: false, error: 'BAD_KEY' };
    const who = trainingPeople_()[no];
    if (!who || !who.active) return { ok: false, error: 'NOT_ACTIVE' };
    const events = Array.isArray(body.events) ? body.events : [];
    if (!events.length) return { ok: true, n: 0 };
    if (events.length > TRAINING_MAX_BATCH_) return { ok: false, error: 'TOO_MANY' };

    const v = trainingText_(body.v, 20), lang = trainingText_(body.lang, 10);
    const received = Utilities.formatDate(new Date(), OPS_TZ, 'yyyy-MM-dd HH:mm:ss');
    const today = received.substring(0, 10);
    const cand = [], seen = {};
    let skipped = 0, dup = 0;
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      if (!e || typeof e !== 'object' || Array.isArray(e)) { skipped++; continue; }
      if (e.s != null && String(e.s).trim() !== no) { skipped++; continue; }    // ほかの人の番号の記録は受けない
      const type = trainingText_(e.type, 20);
      // 本人が書く自由な文（アイデア・質問・今日のひと言）だけ 500字まで。ほかは 120字（2026-12-01）
      const ev = { type: type, ref: trainingText_(e.ref, TRAINING_LONG_TYPES_[type] === true ? 500 : 120), at: trainingText_(e.at, 40) };
      if (!/^[a-z_]{2,20}$/.test(ev.type) || !ev.at) { skipped++; continue; }
      const id = trainingRecId_(no, ev);
      if (seen[id]) { dup++; continue; }
      seen[id] = true;
      cand.push([received, no, who.staffId, ev.type, ev.ref, ev.at, trainingText_(e.v, 20) || v, trainingText_(e.lang, 10) || lang, id]);
    }
    // キャッシュで前ふるい（ロックの外・一括）
    const cache = CacheService.getScriptCache();
    let hits = {};
    try { hits = cand.length ? cache.getAll(cand.map(function (r) { return 'trn_r_' + r[8]; })) || {} : {}; } catch (e) {}
    let rows = cand.filter(function (r) { return !hits['trn_r_' + r[8]]; });
    dup += cand.length - rows.length;
    if (!rows.length) return { ok: true, n: 0, dup: dup, skipped: skipped };

    const ss = trainingSs_();
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(15000)) return { ok: false, error: 'BUSY' };
    try {
      const sheet = trainingRecSheet_(ss);
      const last = sheet.getLastRow();
      // ② 重複と1日の上限：記録の下のほうだけ読む（受信日時・番号・記録ID）
      const look = TRAINING_MAX_PER_DAY_ + TRAINING_MAX_BATCH_;
      const from = Math.max(2, last - look + 1);
      const n = last - from + 1;
      const have = {};
      let todayCount = 0;
      if (n > 0) {
        const ab = sheet.getRange(from, 1, n, 2).getValues();
        const ids = sheet.getRange(from, 9, n, 1).getValues();
        for (let i = 0; i < n; i++) {
          have[String(ids[i][0])] = true;
          if (String(ab[i][1]) === no && String(ab[i][0]).substring(0, 10) === today) todayCount++;
        }
      }
      const fresh = rows.filter(function (r) { return !have[r[8]]; });
      dup += rows.length - fresh.length;
      rows = fresh;
      if (!rows.length) return { ok: true, n: 0, dup: dup, skipped: skipped };
      if (todayCount + rows.length > TRAINING_MAX_PER_DAY_) return { ok: false, error: 'RATE_LIMIT' };
      // ③ 行が足りなければ足してから書く（新しいスプレッドシートは 1000 行）
      const need = last + rows.length;
      const max = sheet.getMaxRows();
      if (max < need) sheet.insertRowsAfter(max, need - max + 1000);
      const rng = sheet.getRange(last + 1, 1, rows.length, TRAINING_REC_HEADERS_.length);
      rng.setNumberFormat('@');     // 日付・番号を勝手に変換させない
      rng.setValues(rows);
    } finally {
      lock.releaseLock();
    }
    try {
      const put = {};
      rows.forEach(function (r) { put['trn_r_' + r[8]] = '1'; });
      cache.putAll(put, TRAINING_DUP_TTL_);
    } catch (e) {}
    return { ok: true, n: rows.length, dup: dup, skipped: skipped };
  } catch (err) {
    Logger.log('❌ training_log: ' + String(err).substring(0, 200));
    return { ok: false, error: 'SERVER' };
  }
}

// ── 自分専用のリンクを、勤務Bot から本人の Telegram へ送る（FieldLink.gs の fieldLinkSendMarked と同じ形） ──
// クメール語は FIELD の送信文（11/19 の A3 で Panha 校閲済み）の文をそのまま使う（言いかえない）
const TRAINING_LINK_APP_PREFIX_ = 'NYUMON';
const TRAINING_LINK_DOJO_PREFIX_ = 'DOJO';          // 「アプリと鍵」のアプリの列が DOJO で始まる行（2026-12-07）
const TRAINING_DOJO_URL_PROP_ = 'TRAINING_DOJO_URL';
const TRAINING_LINK_SENT_BY_ = '勤務Bot（本人の Telegram へ）';

function trainingLinkMessage_(url, no, staff, appName) {
  const link = url + (url.indexOf('?') < 0 ? '?' : '&') + 's=' + encodeURIComponent(no) + '&k=' + trainingKey_(no);
  const title = appName === 'dojo' ? 'DOJO' : 'NYUMON';
  return '📚 SAMURAI ' + title + ' — ' + (staff.nameEn || staff.nameJp) + '\n' + link + '\n\n' +
    'យើងចុចតំណដែលមកក្នុង Telegram ឱ្យជាប់ រួចជ្រើស “Open in Safari”\n' +
    'យើងចុចប៊ូតុងចែករំលែកខាងក្រោម (ការ៉េ មានព្រួញឡើងលើ)\n' +
    'យើងចុច “Add to Home Screen” រួចចុច “Add” ខាងលើស្ដាំ\n' +
    'តំណ ID ពាក្យសម្ងាត់ខ្លួន យើងមិនប្រាប់ មិនឱ្យអ្នកដទៃខ្ចី\n\n' +
    '（教育アプリ ' + title + '。リンクを長押し →「Safari で開く」→ 共有 →「ホーム画面に追加」。このリンクは人に教えない）';
}

function trainingLinkSendMarked() {
  const props0 = PropertiesService.getScriptProperties();
  const urlOf = { nyumon: String(props0.getProperty(TRAINING_APP_URL_PROP_) || '').trim(), dojo: String(props0.getProperty(TRAINING_DOJO_URL_PROP_) || '').trim() };
  const urlOk = function (u) { return /^https:\/\/[^\s#]+$/.test(u); };
  if (!urlOk(urlOf.nyumon)) throw new Error('❌ 教育アプリの公開先（Script Property「TRAINING_APP_URL」）がまだありません');
  const sheet = getSheet(FIELD_LINK_SHEET_);
  const values = sheet.getDataRange().getValues();
  if (!values.length) throw new Error('❌ 「アプリと鍵」が空です');
  clearStaffMasterCache();
  const head = values[0].map(function (h) { return String(h).trim(); });
  const cId = head.indexOf('スタッフID'), cApp = head.indexOf('アプリ'),
        cDay = head.indexOf('鍵・リンク・ログインを出した日'), cBy = head.indexOf('出した人'), cUpd = head.indexOf('最終更新');
  if (cId < 0 || cApp < 0 || cDay < 0 || cBy < 0) throw new Error('❌ 「アプリと鍵」の見出しが見つかりません');
  // スタッフID → 教育アプリの番号（「人」タブ）
  const people = trainingPeople_(), noOf = {};
  Object.keys(people).forEach(function (no) { if (people[no].active && people[no].staffId) noOf[people[no].staffId] = no; });
  const today = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
  const done = {};
  let sent = 0, skipped = 0;
  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    if (String(row[cDay]).trim() !== FIELD_LINK_SEND_MARK_) continue;
    const appCell = String(row[cApp]).trim().toUpperCase();
    const appName = appCell.indexOf(TRAINING_LINK_APP_PREFIX_) === 0 ? 'nyumon' : appCell.indexOf(TRAINING_LINK_DOJO_PREFIX_) === 0 ? 'dojo' : '';
    if (!appName) continue;
    const staffId = String(row[cId]).trim();
    if (done[staffId + '|' + appName]) continue;
    const s = findStaffById(staffId), no = noOf[staffId];
    if (appName === 'dojo' && (!urlOk(urlOf.dojo) || !no || !people[no].dojo)) {
      Logger.log('— ' + staffId + '：DOJO は送れません（公開先がまだ無い・「人」タブの DOJO が TRUE でない）');
      skipped++;
      continue;
    }
    if (!s || !/^\d+$/.test(String(s.chatId)) || !no) {
      Logger.log('— ' + staffId + '：送れません（名簿で有効でない・Chat ID が無い・「人」タブに番号が無い）');
      skipped++;
      continue;
    }
    const res = sendMessage(BOT_TYPE.INTERNAL, s.chatId, trainingLinkMessage_(urlOf[appName], no, s, appName), { link_preview_options: { is_disabled: true } });
    if (!res || !res.ok) {
      Logger.log('⚠️ ' + staffId + '：送信に失敗（本人が勤務Bot に START していない・ブロックしている等）');
      skipped++;
      continue;
    }
    done[staffId + '|' + appName] = true;
    try {
      sheet.getRange(r + 1, cDay + 1).setValue(today);
      sheet.getRange(r + 1, cBy + 1).setValue(TRAINING_LINK_SENT_BY_);
      if (cUpd >= 0) sheet.getRange(r + 1, cUpd + 1).setValue(today);
    } catch (e) {
      Logger.log('⚠️ ' + staffId + '：送信はできたが、シートへの書き戻しに失敗（「送る」を手で消してください）' + e);
    }
    Logger.log('✅ ' + staffId + '：教育アプリ（' + appName + '）のリンクを本人の Telegram へ送りました');   // リンクはログに出さない
    sent++;
  }
  Logger.log('📚 trainingLinkSendMarked: 送った=' + sent + ' 送れなかった=' + skipped);
  return { sent: sent, skipped: skipped };
}

/** 本番の受け口を、鍵を表に出さずに1回試す（GAS エディタから実行・テストの行は消す） */
function trainingLogSelfTest() {
  const ppl = trainingPeople_(), no = Object.keys(ppl).filter(function (k) { return ppl[k].active; })[0];
  if (!no) throw new Error('❌ 「人」タブに有効な番号がありません');
  const marker = 'selftest-' + Utilities.getUuid().slice(0, 8);
  const res = trainingLog_({ s: no, k: trainingKey_(no), v: 'selftest', events: [{ s: no, type: 'view', ref: marker, at: new Date().toISOString() }] });
  const bad = trainingLog_({ s: no, k: '000000000000000000000000', events: [{ s: no, type: 'view', ref: marker, at: 'x' }] });
  // テストの行を消す
  const sheet = trainingSs_().getSheetByName(TRAINING_REC_SHEET_);
  let removed = 0;
  if (sheet) {
    const vals = sheet.getDataRange().getValues();
    for (let r = vals.length - 1; r >= 1; r--) {
      if (String(vals[r][4]) === marker) { sheet.deleteRow(r + 1); removed++; }
    }
  }
  Logger.log('🧪 training_log selftest: 正しい鍵=' + JSON.stringify(res) + ' ／ 違う鍵=' + JSON.stringify(bad) + ' ／ 消したテスト行=' + removed);
  return { good: res, bad: bad, removed: removed };
}

// ── アプリ本体を、鍵が合った人にだけ返す（2026-11-30 夜・Daisuke「この案で進める」）──
// 公開の場所には中身の無い「入口」だけを置く。入口が番号と鍵をここへ送り、合えば非公開の Drive のファイル（五木田さんの1ファイルのまま）を返す。
// 版を出し直す＝同じファイルの中身を入れ替える（ファイルの ID は変えない）。SAMURAI MAGIC などの手順は、鍵の合わない人には1文字も返さない。
const TRAINING_APP_FILE_ID_ = '19v_q2llDU8b9f5SxwltTxO_eBVSchkhJ';   // Motors の Drive「09_教育アプリの版（非公開・受け口が読む）」NYUMON_current.html
const TRAINING_APP_FILE_PROP_ = 'TRAINING_APP_FILE_ID';              // 置き換えたいときだけ Property に入れる
const TRAINING_APP_VER_TTL_ = 60;          // 版の印を覚える秒数（入れ替えは1分以内に効く）
const TRAINING_APP_MAX_PER_HOUR_ = 40;     // 1つの番号が1時間に丸ごと受け取れる回数（ふつうは版が変わった時の1回だけ）
const TRAINING_APP_MIN_CHARS_ = 1000;

/** 今のファイルの版の印（更新時刻と大きさ）。60秒だけ覚える */
function trainingAppVer_(file) {
  return String(file.getLastUpdated().getTime()) + '-' + String(file.getSize());
}

/** ファイルが「リンクを知っている人ならだれでも」などの開いた共有になっていないか（開いていたら配らない＝鍵の意味が無くなるため） */
function trainingAppPrivate_(file) {
  return String(file.getSharingAccess()) === String(DriveApp.Access.PRIVATE);
}

// ── DOJO（技術編）も同じ受け口で配る（2026-12-07）──
//   body.app が 'dojo' のとき：「人」タブの DOJO が TRUE の人にだけ返す（アプリの中では止まらないので、ここで止める）。
//   あわせて、その人の承諾ずみのサービス（記録のシートの「免許」タブ）を lic で返す → 入口が端末の st-lic-番号 に書き、アプリは読むだけ。
//   「免許」タブ：番号 | 名前 | サービス | ロン君の承諾の日 | 五木田さんのOK | 有効 | メモ
//   有効な行＝サービスが決まった名前・承諾の日が入っている・五木田さんの OK が TRUE・有効が FALSE でない
const TRAINING_APPS_ = {
  nyumon: { fileId: TRAINING_APP_FILE_ID_, fileProp: TRAINING_APP_FILE_PROP_, vKey: 'trn_app_v', nKey: 'trn_app_n_' },
  dojo: { fileId: '1Img5eEVS2hQ2Proc9ypWnYZOghOltIQC', fileProp: 'TRAINING_DOJO_FILE_ID', vKey: 'trn_dojo_v', nKey: 'trn_dojo_n_' }   // Drive「09_教育アプリの版」DOJO_current.html（2026-12-07）
};
const TRAINING_LICENSE_SHEET_ = '免許';
const TRAINING_LICENSE_SERVICES_ = { 'GLASS': true, 'HEADLIGHT': true, 'MAGIC': true, 'POLISH': true, 'DEEP-POLISH': true };
const TRAINING_LICENSE_TTL_ = 60;

function trainingLicense_(no) {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('trn_lic_' + no);
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  const out = { ok: [], at: '' };
  const sheet = trainingSs_().getSheetByName(TRAINING_LICENSE_SHEET_);
  if (sheet) {
    const vals = sheet.getDataRange().getValues();
    const head = (vals[0] || []).map(function (h) { return String(h).trim(); });
    const cNo = head.indexOf('番号'), cSvc = head.indexOf('サービス'), cDay = head.indexOf('ロン君の承諾の日'), cOk = head.indexOf('五木田さんのOK'), cOn = head.indexOf('有効');
    const yes = function (v) { return v === true || String(v).trim().toUpperCase() === 'TRUE'; };
    if (cNo >= 0 && cSvc >= 0 && cDay >= 0 && cOk >= 0) {
      for (let r = 1; r < vals.length; r++) {
        if (String(vals[r][cNo]).trim() !== no) continue;
        const svc = String(vals[r][cSvc]).trim().toUpperCase();
        if (TRAINING_LICENSE_SERVICES_[svc] !== true || out.ok.indexOf(svc) >= 0) continue;
        const d = vals[r][cDay];
        const day = Object.prototype.toString.call(d) === '[object Date]' ? Utilities.formatDate(d, OPS_TZ, 'yyyy-MM-dd') : String(d || '').trim();
        if (!day || !yes(vals[r][cOk])) continue;
        if (cOn >= 0 && String(vals[r][cOn]).trim().toUpperCase() === 'FALSE') continue;
        out.ok.push(svc);
        if (day > out.at) out.at = day;
      }
    }
  }
  try { cache.put('trn_lic_' + no, JSON.stringify(out), TRAINING_LICENSE_TTL_); } catch (e) {}
  return out;
}

function trainingApp_(body) {
  try {
    body = body || {};
    const appName = body.app == null || body.app === '' || body.app === 'nyumon' ? 'nyumon' : body.app === 'dojo' ? 'dojo' : '';
    if (!appName) return { ok: false, error: 'UNKNOWN_APP' };
    const APP = TRAINING_APPS_[appName];
    const no = String(typeof body.s === 'number' || typeof body.s === 'string' ? body.s : '').trim();
    if (!/^[1-9]\d{0,2}$/.test(no)) return { ok: false, error: 'INVALID_STAFF' };
    if (typeof body.k !== 'string' || !trainingKeyOk_(no, body.k)) return { ok: false, error: 'BAD_KEY' };
    const who = trainingPeople_()[no];
    if (!who || !who.active) return { ok: false, error: 'NOT_ACTIVE' };
    if (appName === 'dojo' && !who.dojo) return { ok: false, error: 'NOT_ALLOWED' };   // DOJO は、渡してよい人にだけ
    const extra = function (o) { if (appName === 'dojo') o.lic = trainingLicense_(no); return o; };

    const cache = CacheService.getScriptCache();
    const id = String(PropertiesService.getScriptProperties().getProperty(APP.fileProp) || APP.fileId).trim();
    if (!id) return { ok: false, error: 'NOT_READY' };
    let file = null, v = cache.get(APP.vKey);
    if (!v) {
      file = DriveApp.getFileById(id);
      if (!trainingAppPrivate_(file)) {
        Logger.log('❌ training_app: アプリのファイルの共有が「制限付き」ではありません。配るのを止めています');
        return { ok: false, error: 'NOT_READY' };
      }
      v = trainingAppVer_(file);
      try { cache.put(APP.vKey, v, TRAINING_APP_VER_TTL_); } catch (e) {}
    }
    if (typeof body.have === 'string' && body.have === v) return extra({ ok: true, same: true, v: v });
    // 版だけ聞く（2026-12-01）：入口は、覚えた分があるとき先に版だけ聞き、違うときだけ時間をかけて丸ごと受け取る。
    // 前は「8秒で切って古い版を開く」作りで、3MB の受け取り（十数秒）が間に合わず、新しい版が端末に入らなかった
    if (body.check === true) return extra({ ok: true, same: false, v: v });

    // 丸ごと返す回数をしぼる（鍵を持つ人が何度も取りに来ても、ほかの機能を止めない）
    const hk = APP.nKey + no + '_' + Utilities.formatDate(new Date(), OPS_TZ, 'yyyyMMddHH');
    const n = parseInt(cache.get(hk) || '0', 10) || 0;
    if (n >= TRAINING_APP_MAX_PER_HOUR_) return { ok: false, error: 'RATE_LIMIT' };
    try { cache.put(hk, String(n + 1), 3900); } catch (e) {}

    if (!file) {
      file = DriveApp.getFileById(id);
      if (!trainingAppPrivate_(file)) return { ok: false, error: 'NOT_READY' };
    }
    const v1 = trainingAppVer_(file);                       // 版の印は読む前に取る（中身と組みにする）
    const html = file.getBlob().getDataAsString('UTF-8');
    if (!html || html.length < TRAINING_APP_MIN_CHARS_ || html.indexOf('<') < 0) return { ok: false, error: 'NOT_READY' };
    if (v1 !== v) { try { cache.put(APP.vKey, v1, TRAINING_APP_VER_TTL_); } catch (e) {} }
    return extra({ ok: true, v: v1, html: html });
  } catch (err) {
    Logger.log('❌ training_app: ' + String(err).substring(0, 200));
    return { ok: false, error: 'SERVER' };
  }
}

/** GAS エディタから：アプリ本体が読めるか・鍵が違う人に返さないかを確かめる（中身と鍵はログに出さない） */
function trainingAppSelfTest() {
  const ppl = trainingPeople_(), no = Object.keys(ppl).filter(function (k) { return ppl[k].active; })[0];
  if (!no) throw new Error('❌ 「人」タブに有効な番号がありません');
  const t0 = Date.now();
  const res = trainingApp_({ s: no, k: trainingKey_(no) });
  const ms = Date.now() - t0;
  const same = res.ok ? trainingApp_({ s: no, k: trainingKey_(no), have: res.v }) : {};
  const bad = trainingApp_({ s: no, k: '000000000000000000000000' });
  Logger.log('🧪 training_app selftest: 正しい鍵 ok=' + res.ok + (res.error ? ' error=' + res.error : '') + ' 文字数=' + (res.html ? res.html.length : 0) + ' 版=' + (res.v || '') + ' かかった時間=' + ms + 'ms ／ 同じ版=' + JSON.stringify({ ok: same.ok, same: same.same }) + ' ／ 違う鍵=' + JSON.stringify(bad));
  return { ok: res.ok, chars: res.html ? res.html.length : 0, ms: ms, same: !!same.same, bad: bad };
}

/** GAS エディタから：Web アプリの入口（本番の URL）経由で、アプリ本体が最後まで届くか・何秒かかるかを確かめる（鍵と中身はログに出さない） */
const TRAINING_APP_WEB_URL_ = 'https://script.google.com/macros/s/AKfycbxHLCD6vhnNZhSywyWmpaUuwt1goC4n9pwLNNlVzo-3gp9eSwAIMU_EXWPVdbt9Vw/exec';
function trainingAppWebTest() {
  const ppl = trainingPeople_(), no = Object.keys(ppl).filter(function (k) { return ppl[k].active; })[0];
  if (!no) throw new Error('❌ 「人」タブに有効な番号がありません');
  const post = function (k) {
    const t0 = Date.now();
    const r = UrlFetchApp.fetch(TRAINING_APP_WEB_URL_, { method: 'post', contentType: 'text/plain;charset=utf-8', payload: JSON.stringify({ action: 'training_app', s: no, k: k }), followRedirects: true, muteHttpExceptions: true });
    const text = r.getContentText('UTF-8');
    let j = {};
    try { j = JSON.parse(text); } catch (e) {}
    return { http: r.getResponseCode(), bytes: r.getContent().length, ms: Date.now() - t0, ok: j.ok === true, error: j.error || '', chars: j.html ? j.html.length : 0, end: j.html ? /<\/html>\s*$/i.test(j.html) : false };
  };
  const good = post(trainingKey_(no)), bad = post('000000000000000000000000');
  Logger.log('🧪 training_app webtest: 正しい鍵=' + JSON.stringify(good) + ' ／ 違う鍵=' + JSON.stringify(bad));
  return { good: good, bad: bad };
}

/**
 * GAS エディタから：リンクの送り先（公開した入口）を Script Property「TRAINING_APP_URL」に入れる（2026-12-01）
 * 入れる値は下の定数だけ（鍵は入っていない）。ほかの Property は読まない・ログに出さない
 */
const TRAINING_APP_SHELL_URL_ = 'https://ec20921-debug.github.io/samurai-motors-miniapp/nyumon/';
function trainingAppUrlSet() {
  if (!/^https:\/\/[^\s#]+$/.test(TRAINING_APP_SHELL_URL_)) throw new Error('❌ 入口の URL の形がおかしい');
  PropertiesService.getScriptProperties().setProperty(TRAINING_APP_URL_PROP_, TRAINING_APP_SHELL_URL_);
  Logger.log('📚 TRAINING_APP_URL を入れました: ' + TRAINING_APP_SHELL_URL_);
  return TRAINING_APP_SHELL_URL_;
}

/** GAS エディタから：DOJO が、渡してよい人に最後まで届くか・渡さない人には返さないか・何秒かかるかを確かめる（鍵と中身はログに出さない） */
function trainingDojoWebTest() {
  const ppl = trainingPeople_();
  const yes = Object.keys(ppl).filter(function (k) { return ppl[k].active && ppl[k].dojo; })[0];
  const no = Object.keys(ppl).filter(function (k) { return ppl[k].active && !ppl[k].dojo; })[0];
  if (!yes) throw new Error('❌ 「人」タブに DOJO が TRUE の人がいません');
  const post = function (n, extra) {
    const t0 = Date.now();
    const r = UrlFetchApp.fetch(TRAINING_APP_WEB_URL_, { method: 'post', contentType: 'text/plain;charset=utf-8', payload: JSON.stringify(Object.assign({ action: 'training_app', app: 'dojo', s: n, k: trainingKey_(n) }, extra || {})), followRedirects: true, muteHttpExceptions: true });
    let j = {};
    try { j = JSON.parse(r.getContentText('UTF-8')); } catch (e) {}
    return { http: r.getResponseCode(), bytes: r.getContent().length, ms: Date.now() - t0, ok: j.ok === true, error: j.error || '', chars: j.html ? j.html.length : 0, end: j.html ? /<\/html>\s*$/i.test(j.html) : false, lic: j.lic ? j.lic.ok : null };
  };
  const check = post(yes, { check: true, have: 'x' }), full = post(yes), denied = no ? post(no) : null;
  Logger.log('🧪 training_app dojo webtest: 版だけ=' + JSON.stringify(check) + ' ／ 丸ごと=' + JSON.stringify(full) + ' ／ 渡さない人=' + JSON.stringify(denied));
  return { check: check, full: full, denied: denied };
}

/** GAS エディタから：DOJO の入口の URL を Script Property「TRAINING_DOJO_URL」に入れる */
const TRAINING_DOJO_SHELL_URL_ = 'https://ec20921-debug.github.io/samurai-motors-miniapp/dojo/';
function trainingDojoUrlSet() {
  PropertiesService.getScriptProperties().setProperty(TRAINING_DOJO_URL_PROP_, TRAINING_DOJO_SHELL_URL_);
  Logger.log('📚 TRAINING_DOJO_URL を入れました: ' + TRAINING_DOJO_SHELL_URL_);
  return TRAINING_DOJO_SHELL_URL_;
}
