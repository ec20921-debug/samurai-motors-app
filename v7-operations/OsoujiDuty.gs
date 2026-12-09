/**
 * OsoujiDuty.gs — おそうじ当番（シートの表から、今日の当番を自動で組む）と、1か所ぶんの完了の受け取り（2026-12-09）
 *
 * Daisuke（12/8〜12/9 プノンペン）:
 *   「掃除は月〜土。場所ごとに種類（毎日／順番／来る前）を決め、シートの表だけで変えられるように」
 *   「当番に入る人のチェックで自動で分ける」「順番は、実際に終わった記録で進める」
 *   「おそうじは本番の車のビフォーアフターの練習。完了したら、お客さんに届くのと同じ形で Telegram グループへ」
 *
 *   osouji_duty … 今日の当番（場所の表・自分の分・来る前の分・今日もう終わった所）を返す。読むだけ
 *   osouji_done … 1か所ぶんの完了（前の写真・後の写真・そうじの時間・ひとこと）を1通にまとめて管理グループへ送り、
 *                 「おそうじ記録」に1行（種類＝後）残す。日報の「そうじ」欄と、順番の進み具合はこの行を読む
 *
 * 表は経費・勤務関連シートのタブ「おそうじ当番」。無ければ最初に読む時に、下書きを入れて作る（osoujiDutySheet_）
 *   A〜G 場所の表：番号 / 場所の名前 / 種類 / やること / 場所の名前（クメール語）/ やること（クメール語）/ 写真の枚数
 *   I〜K 当番に入る人：スタッフID / 名前 / 当番に入る（チェック）
 *   M〜N 設定：「日本人が来る日」（行を足せば何日でも）・「何日前から出す」
 * 誰の送信かの確かめ方は OsoujiRelay.gs と同じ（FIELD の専用リンクの鍵 → だめなら認めたスマホ）
 */

const OSJ_DUTY_SHEET_ = 'おそうじ当番';
const OSJ_DUTY_HEAD_ = ['番号', '場所の名前', '種類', 'やること', '場所の名前（クメール語）', 'やること（クメール語）', '写真の枚数', '',
  'スタッフID', '名前', '当番に入る', '', '設定', '値'];
// 毎週金曜＝そうじではなく「確かめて写真を撮る」もの（純水器の pH など）。金曜だけ、当番の人みんなに出る（2026-12-09 Daisuke）
const OSJ_KIND_ = { '毎日': 'daily', '順番': 'rot', '来る前': 'pre', '毎週金曜': 'fri' };
const OSJ_SET_VISIT_ = '日本人が来る日';
const OSJ_SET_LEAD_ = '何日前から出す';
const OSJ_LEAD_DEFAULT_ = 3;
const OSJ_SHOTS_DEFAULT_ = 1;                // 前・後 1枚ずつ（2026-12-09 Daisuke「前、あとは1枚づつでいいや」）。場所ごとに G 列で 1〜4 に変えられる
const OSJ_SHOTS_MAX_ = 4;                  // 前・後それぞれの上限（1通にまとめて送れるのは10枚まで）
const OSJ_DUTY_TTL_ = 60;                  // 表のキャッシュ（秒）。シートを直してからアプリに出るまで、長くて1分
// 下書き（12/7 の決まり。番号は 12/8 にドアへ貼った番号に Daisuke が読み替える）。クメール語は Panha の校閲を通したものだけ
const OSJ_SEED_PLACES_ = [
  ['①・②', '1階 ①・② の拭き掃除', '毎日', '床と机を拭く', 'ជូតជាន់ទី 1 ①/②', 'ជូតកម្រាលឥដ្ឋ និងតុ', 1],
  ['店の前', '店の前', '毎日', '掃く・ごみを拾う', 'មុខហាង', 'បោស និងរើសសម្រាម', 1],
  ['階段', '⑤から下の階段', '毎日', '上から下へ掃く', 'ជណ្តើរពី ⑤ ចុះក្រោម', 'បោសពីលើចុះក្រោម', 1],
  ['①トイレ', '①の部屋のトイレ', '順番', '水を流す', 'បង្គន់ក្នុងបន្ទប់ ①', 'ចាក់ទឹកបង្គន់', 1],
  ['5階', '5階 01・02', '順番', '掃く・洗面台をふく・部屋の外も掃く・トイレの水を流す', 'ជាន់ទី 5 បន្ទប់ 01/02', 'បោស, ជូតអាងលាងមុខ, បោសខាងក្រៅបន្ទប់ និងចាក់ទឹកបង្គន់', 1],
  ['③', '③', '順番', '掃く・拭く', '③', 'បោស, ជូត', 1],
  ['⑧', '⑧ 事務所', '順番', '掃く・机を拭く・ごみを捨てる', 'ការិយាល័យ ⑧', 'បោស, ជូតតុ, យកសម្រាមទៅចោល', 1],
  ['④・⑥', '④・⑥ リビング（外も）', '来る前', '掃く・拭く・外（ベランダ）も掃く', 'បន្ទប់ទទួលភ្ញៀវ ④/⑥ (រួមទាំងខាងក្រៅ)', 'បោស, ជូត, បោសខាងក្រៅ (រានហាល)', 1],
  ['pH', '純水器の pH を確認', '毎週金曜', '金曜の夕方に、純水器の水の pH を測って、数字が見えるように写真を撮る', 'ពិនិត្យ pH ម៉ាស៊ីនទឹកបរិសុទ្ធ', 'ល្ងាចថ្ងៃសុក្រ សូមវាស់ pH នៃទឹកក្នុងម៉ាស៊ីនទឹកបរិសុទ្ធ រួចថតរូបឱ្យឃើញលេខច្បាស់។', 1]
];

function osjStr_(v) { return String(v === null || v === undefined ? '' : v).trim(); }
function osjTrue_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }
/** 'yyyy-MM-dd' に n 日足す */
function osjAddDays_(dateStr, n) {
  const p = String(dateStr).split('-');
  const d = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + n));
  return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
}
function osjDayNo_(dateStr) { const p = String(dateStr).split('-'); return Math.floor(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])) / 86400000); }
function osjWeekday_(dateStr) { const p = String(dateStr).split('-'); return new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]))).getUTCDay(); }

/** タブ「おそうじ当番」。無ければ下書きを入れて作る（当番に入る人は、名簿の現場スタッフを並べる） */
function osoujiDutySheet_() {
  const ss = getOpsSs_();
  let sheet = ss.getSheetByName(OSJ_DUTY_SHEET_);
  if (sheet) return sheet;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return null;
  try {
    sheet = ss.getSheetByName(OSJ_DUTY_SHEET_);
    if (sheet) return sheet;
    sheet = createHeaderedSheet_(ss, OSJ_DUTY_SHEET_, OSJ_DUTY_HEAD_);
    // 番号を「1月2日」のように勝手に変換させない
    sheet.getRange(2, 1, 200, 6).setNumberFormat('@');
    sheet.getRange(2, 1, OSJ_SEED_PLACES_.length, 7).setValues(OSJ_SEED_PLACES_);
    // 当番に入る人：名簿の現場スタッフ（管理者は並べない）。今はティムンさんだけチェック（2026-12-09 Daisuke）
    const staff = getActiveStaff().filter(function (s) { return s.role !== 'admin' && s.staffId; });
    if (staff.length) {
      sheet.getRange(2, 9, staff.length, 3).setValues(staff.map(function (s) {
        const name = s.nameEn || s.nameJp || s.staffId;
        return [s.staffId, name, /tinun|timun|ティヌン|ティムン/i.test(String(s.nameEn) + ' ' + String(s.nameJp))];
      }));
      try { sheet.getRange(2, 11, Math.max(staff.length, 10), 1).insertCheckboxes(); } catch (e) { /* チェックの形にできなくても TRUE/FALSE で読める */ }
    }
    sheet.getRange(2, 13, 2, 2).setValues([[OSJ_SET_VISIT_, ''], [OSJ_SET_LEAD_, OSJ_LEAD_DEFAULT_]]);
    sheet.getRange(5, 13, 4, 1).setValues([
      ['種類は「毎日」「順番」「来る前」の3つ。⑤（ティムンさんの部屋）は本人がやるので表に入れない'],
      ['「順番」は表の上から1日1か所ずつ。やらなかった日は、次の日に同じ場所が出る'],
      ['「日本人が来る日」は行を足せば何日でも入れられる（例 2026-12-20）'],
      ['番号はドアに貼った番号に合わせて直してよい（直した場所の順番は最初から数え直す）']]);
    return sheet;
  } finally {
    lock.releaseLock();
  }
}

/** 表を読む → { places, people, visits, lead }。読めない時は null */
function osoujiDutyTable_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('osj_duty_tbl');
  if (hit) { try { return JSON.parse(hit); } catch (e) { /* 読み直す */ } }
  const sheet = osoujiDutySheet_();
  if (!sheet) return null;
  const vals = sheet.getDataRange().getValues();
  const out = { places: [], people: [], visits: [], lead: OSJ_LEAD_DEFAULT_ };
  const seen = {};
  for (let r = 1; r < vals.length; r++) {
    const row = vals[r];
    const no = osjStr_(row[0]).substring(0, 20), kind = OSJ_KIND_[osjStr_(row[2])];
    // 送る時の決まり（OsoujiRelay の osoujiClean_）に合わない番号・同じ番号の2行目は出さない
    if (no && kind && !/[<>=\n\r]/.test(no) && !seen[no]) {
      seen[no] = true;
      const shots = Math.floor(Number(row[6]));
      out.places.push({ no: no, name: osjStr_(row[1]).substring(0, 60), kind: kind, todo: osjStr_(row[3]).substring(0, 200),
        nameKm: osjStr_(row[4]).substring(0, 80), todoKm: osjStr_(row[5]).substring(0, 300),
        shots: shots >= 1 && shots <= OSJ_SHOTS_MAX_ ? shots : OSJ_SHOTS_DEFAULT_ });
    }
    const sid = osjStr_(row[8]);
    // 同じ人が2行あっても1人として数える（2回数えると、だれにも入らない場所が出る）
    if (sid && osjTrue_(row[10]) && !out.people.some(function (p) { return p.staffId === sid; })) out.people.push({ staffId: sid, name: osjStr_(row[9]) });
    const key = osjStr_(row[12]);
    if (key === OSJ_SET_VISIT_ && row[13] !== '' && row[13] !== null) {
      const d = osoujiDateStr_(row[13]);
      if (/^\d{4}-\d{2}-\d{2}$/.test(d)) out.visits.push(d);
    } else if (key === OSJ_SET_LEAD_) {
      const n = Math.floor(Number(row[13]));
      if (n >= 1 && n <= 30) out.lead = n;
    }
  }
  cache.put('osj_duty_tbl', JSON.stringify(out), OSJ_DUTY_TTL_);
  return out;
}

/** 「おそうじ記録」から、終わった記録（種類＝後）を古い順に [{ date, room, staffId }] */
function osoujiDoneRecords_() {
  const sheet = getOpsSs_().getSheetByName(OSOUJI_REC_SHEET_);
  if (!sheet) return [];
  const last = sheet.getLastRow();
  const from = Math.max(2, last - OSOUJI_RECENT_ROWS_ + 1);
  const vals = last >= 2 ? sheet.getRange(from, 1, last - from + 1, OSOUJI_REC_HEADERS_.length).getValues() : [];
  const out = [];
  for (let r = 0; r < vals.length; r++) {
    if (String(vals[r][6]) !== '後') continue;
    out.push({ date: osoujiDateStr_(vals[r][1]), room: osjStr_(vals[r][5]), staffId: osjStr_(vals[r][4]) });
  }
  return out;
}

/** その日から、掃除のある日（月〜土）を n 日さかのぼった日 */
function osjWorkBack_(ymd, n) {
  let d = ymd;
  for (let c = 0; c < n;) { d = osjAddDays_(d, -1); if (osjWeekday_(d) !== 0) c++; }
  return d;
}

/**
 * 今日の当番を組む（シートも時計も読まない＝テストしやすい形）
 * @param {Object} tbl      osoujiDutyTable_ の結果
 * @param {Array}  recs     osoujiDoneRecords_ の結果（古い順）
 * @param {string} today    'yyyy-MM-dd'（プノンペン）
 * @param {string} staffId  たずねた人
 * @return {{rest:boolean, inDuty:boolean, mine:string[], pre:Object|null, done:string[], rot:string}}
 */
function osoujiDutyPlan_(tbl, recs, today, staffId) {
  const res = { rest: false, inDuty: false, mine: [], pre: null, done: [], rot: '' };
  // 日曜は掃除なし
  if (osjWeekday_(today) === 0) { res.rest = true; return res; }
  const daily = tbl.places.filter(function (p) { return p.kind === 'daily'; });
  const rot = tbl.places.filter(function (p) { return p.kind === 'rot'; });
  const pre = tbl.places.filter(function (p) { return p.kind === 'pre'; });
  const doneToday = {};
  recs.forEach(function (x) { if (x.date === today) doneToday[x.room] = true; });
  res.done = tbl.places.filter(function (p) { return doneToday[p.no]; }).map(function (p) { return p.no; });

  // 順番：きのうまでに最後に終わった「順番」の場所の、次。やらなかった日は進まない＝次の日も同じ場所
  let rotToday = null;
  if (rot.length) {
    // 「最後」は日付で見る（送り直しで古い日の記録が後から届いても、順番が引き戻されない）。同じ日なら後に届いた方
    let lastIdx = -1, lastDate = '';
    const rotNos = rot.map(function (p) { return p.no; });
    for (let i = 0; i < recs.length; i++) {
      if (!(recs[i].date < today) || recs[i].date < lastDate) continue;
      const k = rotNos.indexOf(recs[i].room);
      if (k >= 0) { lastIdx = k; lastDate = recs[i].date; }
    }
    rotToday = rot[(lastIdx + 1) % rot.length];
    res.rot = rotToday.no;
  }

  // 人の割り振り：1人なら全部。2人以上は「毎日」と「順番」を1つずつ交代で配り、日ごとに先頭をずらす
  const people = tbl.people;
  const me = people.map(function (p) { return p.staffId; }).indexOf(String(staffId || ''));
  res.inDuty = me >= 0;
  if (res.inDuty) {
    const tasks = daily.concat(rotToday ? [rotToday] : []);
    const fri = osjWeekday_(today) === 5 ? tbl.places.filter(function (p) { return p.kind === 'fri'; }) : [];
    // 掃除のある日（月〜土）だけを数えた通し番号でずらす（日曜をはさんでも、土曜と月曜で入れ替わる）
    const d0 = osjDayNo_(today), dayNo = d0 - Math.floor((d0 + 4) / 7);
    tasks.forEach(function (p, k) { if ((k + dayNo) % people.length === me) res.mine.push(p.no); });
    // 毎週金曜の確認は、当番の人みんなに出す（だれか1人がやれば、みんなの画面で「できた」になる）
    fri.forEach(function (p) { res.mine.push(p.no); });
  }

  // 来る前：来る日の lead 日前〜前の日まで、当番の人みんなに出す。この期間に終わった所は消える。日数は掃除のある日（月〜土）で数える
  if (pre.length && res.inDuty) {
    const visit = tbl.visits.filter(function (v) { return today < v && today >= osjWorkBack_(v, tbl.lead); }).sort()[0];
    if (visit) {
      const from = osjWorkBack_(visit, tbl.lead), doneWin = {};
      recs.forEach(function (x) { if (x.date >= from && x.date <= today) doneWin[x.room] = true; });
      const left = pre.filter(function (p) { return !doneWin[p.no]; }).map(function (p) { return p.no; });
      if (left.length) res.pre = { by: osjWorkBack_(visit, 1), visit: visit, nos: left };
    }
  }
  return res;
}

/** だれの問い合わせか：FIELD の専用リンクの鍵 → 名簿の Chat ID（FIELD を Telegram から開いた時）→ 認めたスマホ */
function osoujiDutyWho_(body) {
  const byLink = osoujiStaffByLink_(body);
  if (byLink) return byLink;
  const chatId = String(body.chatId || '');
  if (/^-?\d{4,20}$/.test(chatId) && !body.k) {
    const s = findStaffByChatId(chatId);
    if (s) return { name: String(s.nameEn || s.nameJp || s.staffId || ''), staffId: String(s.staffId || '') };
  }
  const device = String(body.device || '');
  if (/^[A-Za-z0-9_-]{16,64}$/.test(device)) return osoujiAllowed_()[osoujiDeviceHash_(device)] || null;
  return null;
}

/** 今日の当番（読むだけ） */
function osoujiDuty_(body) {
  try {
    const who = osoujiDutyWho_(body || {});
    if (!who) return { ok: false, error: 'STAFF_NOT_FOUND' };
    const tbl = osoujiDutyTable_();
    if (!tbl) return { ok: false, error: 'BUSY' };
    const today = Utilities.formatDate(new Date(), OPS_TZ, 'yyyy-MM-dd');
    const plan = osoujiDutyPlan_(tbl, osoujiDoneRecords_(), today, who.staffId);
    return { ok: true, date: today, rest: plan.rest, inDuty: plan.inDuty, mine: plan.mine, pre: plan.pre, done: plan.done,
      places: tbl.places, who: { name: who.name } };
  } catch (err) {
    Logger.log('❌ おそうじ当番: ' + String(err).substring(0, 200));
    return { ok: false, error: 'SERVER' };
  }
}

/** 前と後の写真を1通にまとめて送る（通知なし）。1枚だけの時は sendPhoto */
function osoujiSendAlbum_(blobs, caption) {
  caption = String(caption || '').substring(0, 1000);   // Telegram の写真の説明は 1024 字まで（超えると何度送っても通らない）
  if (blobs.length === 1) { const one = osoujiSendPhotoBlob_(blobs[0], caption, true); return one && one.ok ? { ok: true, result: [one.result] } : one; }
  const token = getBotToken(BOT_TYPE.INTERNAL);
  const tg = osoujiSendTarget_();
  if (!token || !tg.chatId) return { ok: false, error: 'NO_TARGET' };
  const payload = { chat_id: String(tg.chatId), disable_notification: 'true' };
  const media = blobs.map(function (b, i) {
    payload['p' + i] = b;
    const m = { type: 'photo', media: 'attach://p' + i };
    if (i === 0) m.caption = caption;
    return m;
  });
  payload.media = JSON.stringify(media);
  if (tg.threadId) payload.message_thread_id = String(tg.threadId);
  try {
    const res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendMediaGroup', { method: 'post', payload: payload, muteHttpExceptions: true });
    const data = JSON.parse(res.getContentText());
    if (!data.ok) Logger.log('⚠️ おそうじ: sendMediaGroup 失敗 code=' + res.getResponseCode() + ' ' + String(data.description || ''));
    return data;
  } catch (err) {
    Logger.log('❌ おそうじ: sendMediaGroup 例外 ' + String(err).replace(/bot[^/]+\//g, 'bot***/').substring(0, 200));
    return { ok: false, error: 'TG_FAIL' };
  }
}

/** 写真の並び（前 or 後）を読む。形がおかしければ null */
function osoujiDoneImages_(list, tag, date) {
  if (!Array.isArray(list) || list.length > OSJ_SHOTS_MAX_) return null;
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const img = shopPhotoDecode_(list[i]);
    if (!img || img.tooBig || !img.bytes || img.bytes.length > OSOUJI_MAX_BYTES_ || img.bytes.length < 100) return null;
    out.push(Utilities.newBlob(img.bytes, img.mime, 'osouji_' + date + '_' + tag + (i + 1) + '.jpg'));
  }
  return out;
}

/**
 * 1か所ぶんの完了を受け取る
 * @return {{ok:boolean, error?:string, dup?:boolean, code?:string}}
 *   DEVICE_PENDING・TG_FAIL・BUSY・SERVER はアプリが後で送り直す。INVALID_*・RATE_LIMIT は送り直さない
 */
function osoujiDone_(body) {
  try {
    body = body || {};
    // 形の点検は写真1枚の時と同じ決まり（端末・日付・場所・時刻）。種類は「後」として記録する
    const c = osoujiClean_({ device: body.device, date: body.date, room: body.room, w: 'a', t: body.t, total: body.total, done: body.done });
    if (c.error) return { ok: false, error: c.error };
    const before = osoujiDoneImages_(body.before || [], 'before', c.date), after = osoujiDoneImages_(body.after, 'after', c.date);
    if (!before || !after || !after.length) return { ok: false, error: 'INVALID_IMAGE' };
    const sec = Math.max(0, Math.min(6 * 3600, Math.floor(Number(body.sec) || 0)));
    const label = String(body.label || '').replace(/[\u0000-\u001f<>]/g, ' ').trim().substring(0, 60);
    const note = String(body.note || '').replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim().substring(0, 500);
    const recId = c.hash.substring(0, 8) + '_' + c.date + '_' + c.room + '_d_' + Math.floor(c.t);

    const who = osoujiStaffByLink_(body) || osoujiAllowed_()[c.hash];
    if (!who) return osoujiRegisterPending_(c.hash);

    const cache = CacheService.getScriptCache();
    if (cache.get('osj_r_' + recId)) return { ok: true, dup: true };

    const lock = LockService.getScriptLock();
    if (!lock.tryLock(15000)) return { ok: false, error: 'BUSY' };
    try {
      const recSheet = osoujiSheet_(OSOUJI_REC_SHEET_, OSOUJI_REC_HEADERS_);
      const last = recSheet.getLastRow();
      const from = Math.max(2, last - OSOUJI_RECENT_ROWS_ + 1);
      const recVals = last >= 2 ? recSheet.getRange(from, 1, last - from + 1, OSOUJI_REC_HEADERS_.length).getValues() : [];
      let today = 0, finishedBefore = false;
      for (let r = 0; r < recVals.length; r++) {
        if (String(recVals[r][12]) === recId) return { ok: true, dup: true };
        if (String(recVals[r][2]) === c.hash && osoujiDateStr_(recVals[r][1]) === c.date) {
          today++;
          if (Number(recVals[r][10]) > 0 && Number(recVals[r][9]) >= Number(recVals[r][10])) finishedBefore = true;
        }
      }
      if (today >= OSOUJI_MAX_PER_DAY_) return { ok: false, error: 'RATE_LIMIT' };

      // お客さんに届くのと同じ形：前の写真 → 後の写真を1通に。ひとこと・かかった時間をそえる
      const hm = Utilities.formatDate(new Date(c.t), OPS_TZ, 'H:mm');
      const min = sec ? Math.max(1, Math.round(sec / 60)) : 0;
      const ja = note ? osoujiNoteJa_(note) : '';
      // 毎週金曜の確認（種類＝毎週金曜）は、そうじの文にしない
      const tblNow = osoujiDutyTable_();
      const isCheck = !!(tblNow && tblNow.places.some(function (p) { return p.no === c.room && p.kind === 'fri'; }));
      const caption = isCheck
        ? '🔎 ' + c.room + (label && label !== c.room ? '（' + label + '）' : '') + ' を確認しました\n📷 ' + after.length + '枚（' + hm + '）' +
          (note ? '\n「' + note + '」' : '') + (ja ? '\n（機械の訳：' + ja + '）' : '') + '\n' + who.name
        : '🧹 今日は ' + c.room + (label && label !== c.room ? '（' + label + '）' : '') + ' をそうじしました\n' +
        '📷 前 ' + before.length + '枚 → 後 ' + after.length + '枚' + (min ? '　⏱ ' + min + '分' : '') + '（' + hm + ' まで）' +
        (c.total ? '　' + c.done + '/' + c.total : '') +
        (note ? '\n「' + note + '」' : '') + (ja ? '\n（機械の訳：' + ja + '）' : '') + '\n' + who.name;
      const res = osoujiSendAlbum_(before.concat(after), caption);
      if (!res || !res.ok) return { ok: false, error: 'TG_FAIL' };
      cache.put('osj_r_' + recId, '1', 21600);
      let fileId = '';
      try { const ph = res.result[res.result.length - 1].photo; fileId = ph[ph.length - 1].file_id; } catch (e) { /* 無くても続ける */ }

      const nowStr = Utilities.formatDate(new Date(), OPS_TZ, 'yyyy-MM-dd HH:mm:ss');
      const row = [nowStr, c.date, c.hash, sheetCellValue_(who.name), sheetCellValue_(who.staffId), sheetCellValue_(c.room), '後', hm, min,
        c.done, c.total, sheetCellValue_(fileId), sheetCellValue_(recId), sheetCellValue_(note)];
      try {
        recSheet.appendRow(row);
      } catch (e1) {
        try { Utilities.sleep(800); recSheet.appendRow(row); } catch (e2) {
          Logger.log('❌ おそうじ: 記録に失敗（写真は送信済み）' + String(e2).substring(0, 200));
          osoujiSendText_('⚠️ おそうじ：写真は届きましたが、シート「' + OSOUJI_REC_SHEET_ + '」に記録できませんでした（' + c.room + '・' + hm + '）', true);
        }
      }

      // 今日の自分の当番が全部できたら、まとめを1通（その日1回だけ・通知あり）
      if (c.total > 0 && c.done >= c.total && !finishedBefore) {
        osoujiSendText_('✅ おそうじ完了：' + who.name + '　今日の当番 ' + c.done + '/' + c.total + ' か所（' + hm + ' まで）\n' +
          'おつかれさまでした。今日も1日、お仕事がんばりましょう！', false);
      }
      return { ok: true };
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    Logger.log('❌ おそうじ完了: ' + String(err).replace(/bot[^/]+\//g, 'bot***/').substring(0, 200));
    return { ok: false, error: 'SERVER' };
  }
}

/** 今日の当番の組まれ方を確かめる（送らない・ログに出すだけ）。タブが無ければ、ここで下書きつきで作られる */
function debugPreviewOsoujiDuty() {
  const tbl = osoujiDutyTable_();
  const today = Utilities.formatDate(new Date(), OPS_TZ, 'yyyy-MM-dd');
  (tbl ? tbl.people : []).forEach(function (p) {
    Logger.log(p.name + ' → ' + JSON.stringify(osoujiDutyPlan_(tbl, osoujiDoneRecords_(), today, p.staffId)));
  });
}
