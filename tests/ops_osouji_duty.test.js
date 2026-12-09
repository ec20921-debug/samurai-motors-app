/**
 * v7-operations: 朝のおそうじ当番の表（OsoujiDuty.gs）と、1か所ぶんの完了の送信（2026-12-09）
 *
 * 実行: node --test tests/ops_osouji_duty.test.js
 *
 * ShopProfile.gs（画像の読み取りだけ使う）・OsoujiRelay.gs・OsoujiDuty.gs を Node の vm に読み込み、
 * シート・Telegram・ロック・キャッシュ・時計はにせ物（本番には触れない）。
 * 名前・スタッフID・チャットIDはすべて架空（STAFF-T1 / テスト太郎 / 1110001 など）。
 * クメール語の欄には、本物の文ではなく目印の文字（km-…）を入れている。
 *
 * 下の方の4本は、はじめの作りで通らなかった境界（日曜をはさむ入れ替え・来る前と日曜・順番は日付で見る・同じ人の2行）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const OPS = path.join(__dirname, '..', 'v7-operations');
const TZ = 'Asia/Phnom_Penh';

// 時計は 2026-12-09（水）7:30（プノンペン）に止める。日曜かどうかで結果が変わるため
const FIXED = Date.UTC(2026, 11, 9, 0, 30, 0);
const TODAY = '2026-12-09';
const YEST = '2026-12-08';

function fmt(d, tz, f) {
  const p = {};
  new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
    .formatToParts(d).forEach((x) => { p[x.type] = x.value; });
  if (p.hour === '24') p.hour = '00';
  return f.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day)
    .replace('HH', p.hour).replace(/\bH\b/, String(Number(p.hour))).replace('mm', p.minute).replace('ss', p.second);
}

class FakeSheet {
  constructor(headers) { this.rows = [headers.slice()]; this.checkboxes = 0; }
  getDataRange() { return { getValues: () => this.rows.map((r) => r.slice()) }; }
  appendRow(r) { this.rows.push(r.slice()); }
  getLastRow() { return this.rows.length; }
  getMaxRows() { return 1000; }
  deleteRow(r) { this.rows.splice(r - 1, 1); }
  getRange(r, c, nr, nc) {
    const self = this;
    return {
      setValue: (v) => { self.rows[r - 1][c - 1] = v; },
      setNumberFormat: () => {},
      insertCheckboxes: () => { self.checkboxes++; },
      setValues: (vals) => {
        vals.forEach((row, i) => {
          while (self.rows.length < r + i) self.rows.push([]);
          const tgt = self.rows[r - 1 + i];
          row.forEach((v, j) => { while (tgt.length < c + j) tgt.push(''); tgt[c - 1 + j] = v; });
        });
      },
      getValues: () => self.rows.slice(r - 1, r - 1 + nr).map((row) => row.slice(c - 1, c - 1 + nc))
    };
  }
}

const REC_HEAD = ['受信日時', '日付', '端末', '名前', 'スタッフID', '場所', '種類', '時刻', '分', 'できた数', '全部の数', '写真ID', '記録ID', 'コメント'];
const DUTY_HEAD = ['番号', '場所の名前', '種類', 'やること', '場所の名前（クメール語）', 'やること（クメール語）', '写真の枚数', '',
  'スタッフID', '名前', '当番に入る', '', '設定', '値'];

/** 当番タブの見本（毎日2・順番3・来る前1。当番に入るのは STAFF-T1 だけ。来る日は 12/11・3日前から） */
function dutySheet(over) {
  const s = new FakeSheet(DUTY_HEAD);
  const rows = [
    ['D1', 'テストの床', '毎日', '拭く', 'km-D1', 'km-todo-D1', 2, '', 'STAFF-T1', 'テスト太郎', true, '', '日本人が来る日', '2026-12-11'],
    ['D2', 'テストの店先', '毎日', '掃く', 'km-D2', 'km-todo-D2', 3, '', 'STAFF-T2', 'テスト花子', false, '', '何日前から出す', 3],
    ['R1', 'テストの部屋1', '順番', '掃く', 'km-R1', 'km-todo-R1', '', '', '', '', '', '', '', ''],
    ['R2', 'テストの部屋2', '順番', '掃く', 'km-R2', 'km-todo-R2', 9, '', '', '', '', '', '', ''],
    ['R3', 'テストの部屋3', '順番', '掃く', 'km-R3', 'km-todo-R3', 1, '', '', '', '', '', '', ''],
    ['P1', 'テストの居間', '来る前', '掃く・拭く', 'km-P1', 'km-todo-P1', 2, '', '', '', '', '', '', '']
  ];
  (over ? over(rows) || rows : rows).forEach((r) => s.appendRow(r));
  return s;
}

function makeCtx(opts) {
  opts = Object.assign({ tgOk: true, props: { OSOUJI_THREAD_ID: '900' }, duty: dutySheet() }, opts || {});
  const sheets = {};
  if (opts.duty) sheets['おそうじ当番'] = opts.duty;
  const fetches = [], texts = [];
  const cacheStore = {};
  const ss = { getSheetByName: (n) => sheets[n] || null };
  const ctx = {
    console, Logger: { log: () => {} }, OPS_TZ: TZ, BOT_TYPE: { INTERNAL: 'internal' },
    Utilities: {
      formatDate: fmt,
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, text) => Array.from(require('node:crypto').createHash('sha256').update(text, 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b)),
      sleep: () => {},
      base64Decode: (s) => Array.from(Buffer.from(s, 'base64')),
      newBlob: (bytes, mime, name) => ({ bytes, mime, name })
    },
    CacheService: { getScriptCache: () => ({ get: (k) => (k in cacheStore ? cacheStore[k] : null), put: (k, v) => { cacheStore[k] = v; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => !opts.busy, releaseLock: () => {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => opts.props[k] || null, setProperty: (k, v) => { opts.props[k] = v; } }) },
    // Telegram のにせ物。アルバム（sendMediaGroup）は送った枚数ぶんのメッセージを返す
    UrlFetchApp: { fetch: (url, o) => {
      fetches.push({ url, payload: o.payload });
      let data;
      if (!opts.tgOk) data = { ok: false, description: 'boom' };
      else if (/sendMediaGroup/.test(url)) {
        const n = JSON.parse(o.payload.media).length;
        const result = [];
        for (let i = 0; i < n; i++) result.push({ photo: [{ file_id: 's' + i }, { file_id: i === n - 1 ? 'FILE-ALBUM' : 'F' + i }] });
        data = { ok: true, result };
      } else data = { ok: true, result: { photo: [{ file_id: 'small' }, { file_id: 'FILE-BIG' }] } };
      return { getResponseCode: () => (opts.tgOk ? 200 : 500), getContentText: () => JSON.stringify(data) };
    } },
    SpreadsheetApp: { openById: () => ({ getSheetByName: () => null }) },
    getConfig: () => ({ adminGroupId: '-100', adminDailyReportThreadId: '77' }),
    getBotToken: () => 'TOKEN',
    getOpsSs_: () => ss,
    createHeaderedSheet_: (s, name, headers) => (sheets[name] = new FakeSheet(headers)),
    sheetCellValue_: (v) => v,
    escapeHtml_: (s) => String(s),
    sendMessage: (bot, chatId, text, o) => { if (opts.textFail) return { ok: false }; texts.push({ chatId, text, o }); return { ok: true }; },
    callTelegramApi: () => ({ ok: false }),
    LanguageApp: { translate: (text) => { if (opts.trFail) throw new Error('x'); return '訳:' + text; } },
    // 現場アプリ（FIELD）の専用リンク。鍵も名簿も架空
    fieldLinkKeyOk_: (chatId, k) => (String(chatId) === '1110001' || String(chatId) === '1110002') && k === 'KEY-OK',
    findStaffByChatId: (chatId) => (String(chatId) === '1110001' ? { staffId: 'STAFF-T1', nameEn: '', nameJp: 'テスト太郎' }
      : String(chatId) === '1110002' ? { staffId: 'STAFF-T2', nameEn: '', nameJp: 'テスト花子' } : null),
    getActiveStaff: () => [
      { staffId: 'STAFF-T0', nameJp: 'テスト管理者', nameEn: '', role: 'admin' },
      { staffId: 'STAFF-T1', nameJp: 'テスト太郎', nameEn: '', role: 'field' },
      { staffId: 'STAFF-T2', nameJp: 'テスト花子', nameEn: '', role: 'field' },
      { staffId: '', nameJp: 'IDなし', nameEn: '', role: 'field' }]
  };
  vm.createContext(ctx);
  // vm の中の時計を止める（new Date() と Date.now() だけ。日付を渡した時はそのまま）
  vm.runInContext('(function (fixed) { const R = Date; class D extends R { constructor(...a) { if (a.length === 0) super(fixed); else super(...a); } static now() { return fixed; } } globalThis.Date = D; })(' + FIXED + ');', ctx);
  ['ShopProfile.gs', 'OsoujiRelay.gs', 'OsoujiDuty.gs'].forEach((f) =>
    vm.runInContext(fs.readFileSync(path.join(OPS, f), 'utf8'), ctx, { filename: f }));
  const clearCache = () => Object.keys(cacheStore).forEach((k) => delete cacheStore[k]);
  // 記録タブに「終わった」行を直接置く（順番・今日終わった所の読み取り用）
  const addRec = (date, room, o) => {
    o = Object.assign({ kind: '後', staffId: 'STAFF-T1', hash: 'otherhash', done: 1, total: 4, recId: 'seed_' + date + '_' + room }, o || {});
    if (!sheets['おそうじ記録']) sheets['おそうじ記録'] = new FakeSheet(REC_HEAD);
    sheets['おそうじ記録'].appendRow([date + ' 07:00:00', date, o.hash, 'テスト太郎', o.staffId, room, o.kind, '7:00', 3, o.done, o.total, 'FID', o.recId, '']);
  };
  return { ctx, sheets, fetches, texts, cacheStore, clearCache, addRec, opts };
}

// vm の中で作られたオブジェクトは deepEqual で型が合わないので、中身だけ比べる
function plain(o) { return JSON.parse(JSON.stringify(o)); }

// ───────────────────────── osoujiDutyPlan_（シートも時計も読まない）─────────────────────────

const P = (no, kind) => ({ no, name: no, kind, todo: '', nameKm: '', todoKm: '', shots: 2 });
function tbl(over) {
  return Object.assign({
    places: [P('D1', 'daily'), P('D2', 'daily'), P('D3', 'daily'), P('R1', 'rot'), P('R2', 'rot'), P('R3', 'rot'), P('P1', 'pre')],
    people: [{ staffId: 'STAFF-T1', name: 'テスト太郎' }],
    visits: [], lead: 3
  }, over || {});
}
const TWO = [{ staffId: 'STAFF-T1', name: 'テスト太郎' }, { staffId: 'STAFF-T2', name: 'テスト花子' }];
const R = (date, room, staffId) => ({ date, room, staffId: staffId || 'STAFF-T1' });
const planCtx = makeCtx().ctx;
const plan = (t, recs, today, staffId) => plain(planCtx.osoujiDutyPlan_(t, recs, today, staffId));

test('当番: 日曜は休み（rest=true・当番なし・来る前も出さない）', () => {
  ['2026-12-06', '2026-12-13'].forEach((d) => {
    assert.equal(new Date(d + 'T00:00:00Z').getUTCDay(), 0, d + ' は日曜');
    const r = plan(tbl({ visits: ['2026-12-14'] }), [R('2026-12-12', 'R1')], d, 'STAFF-T1');
    assert.deepEqual(r, { rest: true, inDuty: false, mine: [], pre: null, done: [], rot: '' });
  });
  assert.equal(plan(tbl(), [], '2026-12-12', 'STAFF-T1').rest, false, '土曜はある');
  assert.equal(plan(tbl(), [], '2026-12-14', 'STAFF-T1').rest, false, '月曜はある');
});

test('当番: 1人なら「毎日」ぜんぶ＋「順番」の今日の1か所がその人に入る', () => {
  const r = plan(tbl(), [], TODAY, 'STAFF-T1');
  assert.equal(r.rest, false); assert.equal(r.inDuty, true);
  assert.deepEqual(r.mine, ['D1', 'D2', 'D3', 'R1']);
  assert.equal(r.rot, 'R1');
  assert.equal(r.pre, null);
  assert.deepEqual(r.done, []);
  // 日が変わっても、1人なら毎日ぜんぶ
  ['2026-12-07', '2026-12-08', '2026-12-10', '2026-12-11', '2026-12-12'].forEach((d) =>
    assert.deepEqual(plan(tbl(), [], d, 'STAFF-T1').mine, ['D1', 'D2', 'D3', 'R1'], d));
});

test('当番: 「順番」が無い表・「毎日」が無い表でも落ちない', () => {
  assert.deepEqual(plan(tbl({ places: [P('D1', 'daily')] }), [], TODAY, 'STAFF-T1').mine, ['D1']);
  const r = plan(tbl({ places: [P('R1', 'rot'), P('R2', 'rot')] }), [R(YEST, 'R1')], TODAY, 'STAFF-T1');
  assert.deepEqual(r.mine, ['R2']); assert.equal(r.rot, 'R2');
  assert.deepEqual(plan(tbl({ places: [] }), [], TODAY, 'STAFF-T1').mine, []);
});

test('順番: 記録が無ければ表の一番上・きのうまでの最後の完了の次へ進む', () => {
  assert.equal(plan(tbl(), [], TODAY, 'STAFF-T1').rot, 'R1');
  assert.equal(plan(tbl(), [R(YEST, 'R1')], TODAY, 'STAFF-T1').rot, 'R2');
  assert.equal(plan(tbl(), [R('2026-12-07', 'R1'), R(YEST, 'R2')], TODAY, 'STAFF-T1').rot, 'R3');
  // 「毎日」「来る前」の完了や、表に無い場所の完了では進まない
  assert.equal(plan(tbl(), [R('2026-12-07', 'R1'), R(YEST, 'D1'), R(YEST, 'P1'), R(YEST, 'どこか')], TODAY, 'STAFF-T1').rot, 'R2');
  // ほかの人が終わらせた分でも進む（場所はみんなで1本の順番）
  assert.equal(plan(tbl({ people: TWO }), [R(YEST, 'R1', 'STAFF-T2')], TODAY, 'STAFF-T1').rot, 'R2');
});

test('順番: やらなかった日は翌日も同じ場所・今日終わらせても今日の表示は変わらない・最後まで行ったら最初へ', () => {
  const recs = [R(YEST, 'R1')];
  // 12/9 は R2。やらなかった → 12/10 も 12/11 も R2
  assert.equal(plan(tbl(), recs, '2026-12-09', 'STAFF-T1').rot, 'R2');
  assert.equal(plan(tbl(), recs, '2026-12-10', 'STAFF-T1').rot, 'R2');
  assert.equal(plan(tbl(), recs, '2026-12-11', 'STAFF-T1').rot, 'R2');
  // 12/10 に R2 を終わらせた → その日のうちは R2 のまま（done に入る）・次の日に R3
  recs.push(R('2026-12-10', 'R2'));
  const d10 = plan(tbl(), recs, '2026-12-10', 'STAFF-T1');
  assert.equal(d10.rot, 'R2'); assert.deepEqual(d10.done, ['R2']); assert.ok(d10.mine.includes('R2'));
  assert.equal(plan(tbl(), recs, '2026-12-11', 'STAFF-T1').rot, 'R3');
  // 12/11 に R3（表の最後）→ 12/12 は最初の R1 に戻る
  recs.push(R('2026-12-11', 'R3'));
  assert.equal(plan(tbl(), recs, '2026-12-12', 'STAFF-T1').rot, 'R1');
  // 日曜をはさんでも続きから（12/12 土に R1 → 12/14 月は R2）
  recs.push(R('2026-12-12', 'R1'));
  assert.equal(plan(tbl(), recs, '2026-12-14', 'STAFF-T1').rot, 'R2');
});

test('今日終わった所（done）は表の順で・今日の分だけ', () => {
  const r = plan(tbl(), [R(YEST, 'D2'), R(TODAY, 'R1'), R(TODAY, 'D1'), R(TODAY, 'D1'), R(TODAY, '表に無い')], TODAY, 'STAFF-T1');
  assert.deepEqual(r.done, ['D1', 'R1']);
});

test('当番: 2人なら毎日＋順番が2人に分かれる（漏れも重なりも無い）', () => {
  const t = tbl({ people: TWO });
  ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'].forEach((d) => {
    const a = plan(t, [], d, 'STAFF-T1').mine, b = plan(t, [], d, 'STAFF-T2').mine;
    assert.deepEqual(a.concat(b).sort(), ['D1', 'D2', 'D3', 'R1'], d + ' 漏れなし');
    assert.equal(a.filter((x) => b.includes(x)).length, 0, d + ' 重なりなし');
    assert.equal(a.length, 2, d + ' 4か所は2か所ずつ'); assert.equal(b.length, 2);
  });
});

test('当番: 2人のとき、日が変わると入れ替わる', () => {
  const t = tbl({ people: TWO });
  const a9 = plan(t, [], '2026-12-09', 'STAFF-T1').mine, b9 = plan(t, [], '2026-12-09', 'STAFF-T2').mine;
  const a10 = plan(t, [], '2026-12-10', 'STAFF-T1').mine, b10 = plan(t, [], '2026-12-10', 'STAFF-T2').mine;
  assert.notDeepEqual(a9, a10);
  assert.deepEqual(a10, b9); assert.deepEqual(b10, a9);
  // 2日後は元に戻る
  assert.deepEqual(plan(t, [], '2026-12-11', 'STAFF-T1').mine, a9);
});

test('当番: 3人でも漏れも重なりも無い', () => {
  const people = TWO.concat([{ staffId: 'STAFF-T3', name: 'テスト次郎' }]);
  const t = tbl({ people });
  ['2026-12-09', '2026-12-10', '2026-12-11'].forEach((d) => {
    const all = [].concat.apply([], people.map((p) => plan(t, [], d, p.staffId).mine));
    assert.deepEqual(all.sort(), ['D1', 'D2', 'D3', 'R1'], d);
  });
});

test('当番に入っていない人は mine が空（inDuty=false）・来る前も出ない', () => {
  const t = tbl({ visits: ['2026-12-11'] });
  ['STAFF-T9', '', undefined, null].forEach((sid) => {
    const r = plan(t, [R(TODAY, 'D1')], TODAY, sid);
    assert.equal(r.inDuty, false); assert.deepEqual(r.mine, []); assert.equal(r.pre, null);
    assert.equal(r.rest, false);
    assert.deepEqual(r.done, ['D1'], '今日終わった所と今日の順番は返る');
    assert.equal(r.rot, 'R1');
  });
  // 当番の人が1人もいない表
  const none = plan(tbl({ people: [] }), [], TODAY, 'STAFF-T1');
  assert.equal(none.inDuty, false); assert.deepEqual(none.mine, []);
});

test('来る前: 来る日の「何日前から」〜前日だけ出る（当日・範囲外・来る日が空なら null）', () => {
  // 来る日 12/18（金）・3日前から → 12/15・12/16・12/17 だけ
  const t = tbl({ visits: ['2026-12-18'], lead: 3 });
  const want = { by: '2026-12-17', visit: '2026-12-18', nos: ['P1'] };
  assert.equal(plan(t, [], '2026-12-14', 'STAFF-T1').pre, null, '4日前はまだ');
  assert.deepEqual(plan(t, [], '2026-12-15', 'STAFF-T1').pre, want, '3日前から');
  assert.deepEqual(plan(t, [], '2026-12-16', 'STAFF-T1').pre, want);
  assert.deepEqual(plan(t, [], '2026-12-17', 'STAFF-T1').pre, want, '前の日まで');
  assert.equal(plan(t, [], '2026-12-18', 'STAFF-T1').pre, null, '当日は出さない');
  assert.equal(plan(t, [], '2026-12-19', 'STAFF-T1').pre, null, '過ぎたら出さない');
  assert.equal(plan(tbl({ visits: [] }), [], '2026-12-16', 'STAFF-T1').pre, null, '来る日が空');
  // 1日前からにすると前の日だけ
  const t1 = tbl({ visits: ['2026-12-18'], lead: 1 });
  assert.equal(plan(t1, [], '2026-12-16', 'STAFF-T1').pre, null);
  assert.deepEqual(plan(t1, [], '2026-12-17', 'STAFF-T1').pre, want);
  // 「来る前」の場所は、ふだんの自分の分（mine）には入らない
  assert.ok(!plan(t, [], '2026-12-16', 'STAFF-T1').mine.includes('P1'));
  // 「来る前」の場所が表に無ければ出さない
  assert.equal(plan(tbl({ places: [P('D1', 'daily')], visits: ['2026-12-18'] }), [], '2026-12-16', 'STAFF-T1').pre, null);
  // 月をまたぐ（来る日 1/2・3日前から → 12/30 から）
  const ny = tbl({ visits: ['2027-01-02'], lead: 3 });
  assert.equal(plan(ny, [], '2026-12-29', 'STAFF-T1').pre, null);
  assert.deepEqual(plan(ny, [], '2026-12-30', 'STAFF-T1').pre, { by: '2027-01-01', visit: '2027-01-02', nos: ['P1'] });
});

test('来る前: 2人の当番なら2人とも同じものが出る・来る日が2つなら近いほう', () => {
  const t = tbl({ people: TWO, visits: ['2026-12-19', '2026-12-18'], lead: 3 });
  const a = plan(t, [], '2026-12-16', 'STAFF-T1').pre, b = plan(t, [], '2026-12-16', 'STAFF-T2').pre;
  assert.deepEqual(a, { by: '2026-12-17', visit: '2026-12-18', nos: ['P1'] });
  assert.deepEqual(b, a);
  // 12/18（1つ目の当日）は、2つ目（12/19）の前の日として出る
  assert.deepEqual(plan(t, [], '2026-12-18', 'STAFF-T1').pre, { by: '2026-12-18', visit: '2026-12-19', nos: ['P1'] });
});

test('来る前: 期間の中で終わった所は消える（今日終わった分も消える）・期間より前の完了は数えない', () => {
  const places = tbl().places.concat([P('P2', 'pre')]);
  const t = tbl({ places, visits: ['2026-12-18'], lead: 3 });
  // 期間（12/15〜）より前の完了は数えない
  assert.deepEqual(plan(t, [R('2026-12-14', 'P1')], '2026-12-16', 'STAFF-T1').pre.nos, ['P1', 'P2']);
  // 期間の初日に P1 を終わらせた → 次の日は P2 だけ
  assert.deepEqual(plan(t, [R('2026-12-15', 'P1')], '2026-12-16', 'STAFF-T1').pre.nos, ['P2']);
  // 今日 P1 を終わらせた → 今のコードでは今日のうちに pre から消え、done には入る
  const now = plan(t, [R('2026-12-16', 'P1')], '2026-12-16', 'STAFF-T1');
  assert.deepEqual(now.pre, { by: '2026-12-17', visit: '2026-12-18', nos: ['P2'] });
  assert.deepEqual(now.done, ['P1']);
  // ほかの人が終わらせた分でも消える
  assert.deepEqual(plan(tbl({ places, people: TWO, visits: ['2026-12-18'] }), [R('2026-12-16', 'P2', 'STAFF-T2')], '2026-12-17', 'STAFF-T1').pre.nos, ['P1']);
  // 全部終わったら pre は null
  assert.equal(plan(t, [R('2026-12-15', 'P1'), R('2026-12-16', 'P2')], '2026-12-17', 'STAFF-T1').pre, null);
});

// ── はじめの作りで通らなかった境界（2026-12-09 に直した）──

test('【報告済み】2人の当番: 土曜と次の月曜でも入れ替わる（日曜をはさむと同じ人に同じ分が続く）', () => {
    const t = tbl({ people: TWO });
    assert.notDeepEqual(plan(t, [], '2026-12-12', 'STAFF-T1').mine, plan(t, [], '2026-12-14', 'STAFF-T1').mine);
  });

test('【報告済み】来る前: 来る日が月曜・1日前から の時も、どこかの日に出る（前の日が日曜で休み）', () => {
    const t = tbl({ visits: ['2026-12-14'], lead: 1 });
    const shown = ['2026-12-11', '2026-12-12', '2026-12-13'].some((d) => plan(t, [], d, 'STAFF-T1').pre !== null);
    assert.ok(shown);
  });

test('【報告済み】順番: 古い日付の完了が後から届いても、日付のいちばん新しい完了の次へ進む', () => {
    // 12/8 に R2 を終わらせた行が先に届き、12/7 の R1（電波が無くて送り直し）が後から届いた
    assert.equal(plan(tbl(), [R('2026-12-08', 'R2'), R('2026-12-07', 'R1')], TODAY, 'STAFF-T1').rot, 'R3');
  });

// ───────────────────────── 表の読み取り（osoujiDutyTable_）─────────────────────────

test('表: 種類・番号・写真の枚数・当番に入る人・設定を読む（おかしい行は出さない）', () => {
  const duty = dutySheet((rows) => {
    rows.push(['X1', '種類がちがう', 'ときどき', '', '', '', 2, '', 'STAFF-T3', 'テスト次郎', 'TRUE', '', '日本人が来る日', new Date('2026-12-20T03:00:00Z')]);
    rows.push(['D1', '同じ番号の2行目', '毎日', '', '', '', 2, '', '', 'IDなし', true, '', '日本人が来る日', 'あした']);
    rows.push(['<b>', '番号に記号', '毎日', '', '', '', 2, '', 'STAFF-T4', 'チェックなし', '', '', '日本人が来る日', '']);
    rows.push(['', '番号なし', '毎日', '', '', '', 2, '', '', '', '', '', '', '']);
  });
  const { ctx } = makeCtx({ duty });
  const t = plain(ctx.osoujiDutyTable_());
  assert.deepEqual(t.places.map((p) => p.no), ['D1', 'D2', 'R1', 'R2', 'R3', 'P1']);
  assert.deepEqual(t.places.map((p) => p.kind), ['daily', 'daily', 'rot', 'rot', 'rot', 'pre']);
  assert.deepEqual(t.places[0], { no: 'D1', name: 'テストの床', kind: 'daily', todo: '拭く', nameKm: 'km-D1', todoKm: 'km-todo-D1', shots: 2 });
  // 写真の枚数：1〜4 はそのまま・空や範囲外は 2
  assert.deepEqual(t.places.map((p) => p.shots), [2, 3, 1, 1, 1, 2]);
  // チェックは true でも 'TRUE' でもよい。ID が空の行・チェックの無い行は入れない
  assert.deepEqual(t.people, [{ staffId: 'STAFF-T1', name: 'テスト太郎' }, { staffId: 'STAFF-T3', name: 'テスト次郎' }]);
  // 来る日は文字でも日付でも読む（日付でないものは捨てる）
  assert.deepEqual(t.visits, ['2026-12-11', '2026-12-20']);
  assert.equal(t.lead, 3);
});

test('表: 「何日前から」は 1〜30 だけ（ほかは 3）・読んだ表は1分キャッシュ', () => {
  const mk = (v) => plain(makeCtx({ duty: dutySheet((rows) => { rows[1][13] = v; }) }).ctx.osoujiDutyTable_()).lead;
  assert.equal(mk(1), 1); assert.equal(mk(30), 30); assert.equal(mk('5'), 5);
  assert.equal(mk(0), 3); assert.equal(mk(31), 3); assert.equal(mk(''), 3); assert.equal(mk('x'), 3);
  // キャッシュがある間はシートを直しても前のまま・切れたら読み直す
  const { ctx, sheets, clearCache } = makeCtx();
  assert.equal(ctx.osoujiDutyTable_().places.length, 6);
  sheets['おそうじ当番'].rows.splice(1, 1);
  assert.equal(ctx.osoujiDutyTable_().places.length, 6);
  clearCache();
  assert.equal(ctx.osoujiDutyTable_().places.length, 5);
});

test('表: タブが無ければ下書きつきで作る（当番に入る人は名簿の現場スタッフ・管理者と ID なしは並べない）', () => {
  const { ctx, sheets } = makeCtx({ duty: null });
  const t = plain(ctx.osoujiDutyTable_());
  const sheet = sheets['おそうじ当番'];
  assert.ok(sheet, 'タブができる');
  assert.deepEqual(plain(sheet.rows[0]), DUTY_HEAD);
  assert.equal(t.places.length, 9);
  assert.deepEqual(t.places.map((p) => p.kind), ['daily', 'daily', 'daily', 'rot', 'rot', 'rot', 'rot', 'pre', 'fri']);
  assert.ok(t.places.every((p) => p.shots === 1 && p.no && p.name && p.todo), '写真は前・後 1枚ずつ（2026-12-09）');
  assert.deepEqual(sheet.rows.slice(1).map((r) => r[8]).filter(Boolean), ['STAFF-T1', 'STAFF-T2']);
  assert.equal(sheet.checkboxes, 1);
  assert.deepEqual(t.people, [], '架空の名簿ではだれもチェックされない');
  assert.deepEqual(t.visits, []); assert.equal(t.lead, 3);
  // 作る時にロックが取れなければ null（受け口は BUSY を返す）
  assert.equal(makeCtx({ duty: null, busy: true }).ctx.osoujiDutyTable_(), null);
});

test('【報告済み】表: 同じスタッフIDが2行にチェックされていても、当番の人は1人として数える', () => {
    const duty = dutySheet((rows) => { rows[2][8] = 'STAFF-T1'; rows[2][9] = 'テスト太郎'; rows[2][10] = true; });
    const { ctx } = makeCtx({ duty });
    const t = ctx.osoujiDutyTable_();
    assert.deepEqual(plain(ctx.osoujiDutyPlan_(t, [], TODAY, 'STAFF-T1')).mine, ['D1', 'D2', 'R1']);
  });

test('記録の読み取り: 「後」の行だけを古い順に（前・気になる所は数えない）', () => {
  const { ctx, addRec } = makeCtx();
  assert.deepEqual(plain(ctx.osoujiDoneRecords_()), [], 'タブが無ければ空');
  addRec(YEST, 'R1'); addRec(YEST, 'R2', { kind: '前' }); addRec(TODAY, 'D1', { kind: '気になる所' }); addRec(TODAY, 'D2', { staffId: 'STAFF-T2' });
  assert.deepEqual(plain(ctx.osoujiDoneRecords_()), [
    { date: YEST, room: 'R1', staffId: 'STAFF-T1' }, { date: TODAY, room: 'D2', staffId: 'STAFF-T2' }]);
});

// ───────────────────────── 受け口 osoujiDuty_ ─────────────────────────

const ME = { chatId: '1110001', k: 'KEY-OK' };
const DEV = 'dev_TESTTESTTEST0001';

test('osouji_duty: 本人確認が通らなければ STAFF_NOT_FOUND', () => {
  const { ctx, fetches, texts } = makeCtx();
  [undefined, null, {}, { chatId: '1110001', k: 'WRONG' }, { chatId: '1119999', k: 'KEY-OK' }, { chatId: '1119999' },
    { chatId: 'abc' }, { device: 'short' }, { device: DEV }].forEach((b) => {
    assert.deepEqual(plain(ctx.osoujiDuty_(b)), { ok: false, error: 'STAFF_NOT_FOUND' }, JSON.stringify(b));
  });
  assert.equal(fetches.length, 0); assert.equal(texts.length, 0, '読むだけ。知らせも端末の行も作らない');
});

test('osouji_duty: 通った時の返り値の形（ok, date, rest, mine, pre, done, places[…]）', () => {
  const { ctx, sheets, addRec, fetches, texts } = makeCtx();
  addRec(YEST, 'R1'); addRec(TODAY, 'D1');
  const before = sheets['おそうじ記録'].rows.length;
  const r = plain(ctx.osoujiDuty_(ME));
  assert.deepEqual(Object.keys(r).sort(), ['date', 'done', 'inDuty', 'mine', 'ok', 'places', 'pre', 'rest', 'who']);
  assert.equal(r.ok, true); assert.equal(r.date, TODAY); assert.equal(r.rest, false); assert.equal(r.inDuty, true);
  assert.deepEqual(r.mine, ['D1', 'D2', 'R2'], '毎日2つ＋順番（きのう R1 → 今日 R2）');
  assert.deepEqual(r.pre, { by: '2026-12-10', visit: '2026-12-11', nos: ['P1'] });
  assert.deepEqual(r.done, ['D1']);
  assert.deepEqual(r.who, { name: 'テスト太郎' });
  assert.equal(r.places.length, 6);
  r.places.forEach((p) => {
    assert.deepEqual(Object.keys(p).sort(), ['kind', 'name', 'nameKm', 'no', 'shots', 'todo', 'todoKm']);
    assert.ok(['daily', 'rot', 'pre'].includes(p.kind));
    assert.equal(typeof p.shots, 'number');
  });
  assert.deepEqual(r.places[1], { no: 'D2', name: 'テストの店先', kind: 'daily', todo: '掃く', nameKm: 'km-D2', todoKm: 'km-todo-D2', shots: 3 });
  // 読むだけ
  assert.equal(fetches.length, 0); assert.equal(texts.length, 0);
  assert.equal(sheets['おそうじ記録'].rows.length, before);
  assert.ok(!JSON.stringify(r).includes('STAFF-T'), 'スタッフIDは返さない');
});

test('osouji_duty: 当番に入っていない人は ok のまま mine が空', () => {
  const { ctx } = makeCtx();
  const r = plain(ctx.osoujiDuty_({ chatId: '1110002', k: 'KEY-OK' }));
  assert.equal(r.ok, true); assert.equal(r.inDuty, false); assert.deepEqual(r.mine, []); assert.equal(r.pre, null);
  assert.equal(r.places.length, 6); assert.deepEqual(r.who, { name: 'テスト花子' });
});

test('osouji_duty: 鍵なしの chatId（名簿にいる人）・認めたスマホでも通る', () => {
  const { ctx, sheets } = makeCtx();
  // 今のコード：鍵（k）を付けずに chatId だけ送っても、名簿にいれば通る
  assert.deepEqual(plain(ctx.osoujiDuty_({ chatId: '1110001' })).mine, ['D1', 'D2', 'R1']);
  // 認めたスマホ（おそうじ端末タブに名前とスタッフID）
  const dev = new FakeSheet(['端末（照合用）', '名前', 'スタッフID', 'はじめて届いた日時', '最後に届いた日時', '確認コード', 'メモ']);
  dev.appendRow([ctx.osoujiDeviceHash_(DEV), 'テスト太郎', 'STAFF-T1', '', '', '', '']);
  sheets['おそうじ端末'] = dev;
  const r = plain(ctx.osoujiDuty_({ device: DEV }));
  assert.equal(r.ok, true); assert.deepEqual(r.who, { name: 'テスト太郎' }); assert.deepEqual(r.mine, ['D1', 'D2', 'R1']);
  // 鍵がちがっても、認めたスマホなら通る
  assert.equal(plain(ctx.osoujiDuty_({ chatId: '1110001', k: 'WRONG', device: DEV })).ok, true);
});

test('osouji_duty: 日曜は rest=true で当番なし', () => {
  const { ctx } = makeCtx();
  ctx.Utilities.formatDate = (d, tz, f) => (f === 'yyyy-MM-dd' ? '2026-12-13' : fmt(d, tz, f));
  const r = plain(ctx.osoujiDuty_(ME));
  assert.equal(r.ok, true); assert.equal(r.date, '2026-12-13'); assert.equal(r.rest, true);
  assert.deepEqual(r.mine, []); assert.equal(r.pre, null); assert.deepEqual(r.done, []);
});

test('osouji_duty: 表が作れない時は BUSY・思わぬ例外は SERVER に丸める', () => {
  assert.deepEqual(plain(makeCtx({ duty: null, busy: true }).ctx.osoujiDuty_(ME)), { ok: false, error: 'BUSY' });
  const { ctx } = makeCtx();
  ctx.osoujiDoneRecords_ = () => { throw new Error('secret detail'); };
  assert.deepEqual(plain(ctx.osoujiDuty_(ME)), { ok: false, error: 'SERVER' });
});

// ───────────────────────── 受け口 osoujiDone_ ─────────────────────────

const IMG = 'data:image/jpeg;base64,' + Buffer.from('fake-jpeg-bytes'.repeat(20)).toString('base64');
function done(o) {
  return Object.assign({ device: DEV, date: TODAY, room: 'D1', t: FIXED, total: 4, done: 1, sec: 240, label: 'テストの床', note: '',
    before: [IMG], after: [IMG] }, ME, o || {});
}

test('osouji_done: 前と後の写真が1通のアルバム（sendMediaGroup）で届く・記録に「後」の行が足される', () => {
  const { ctx, sheets, fetches, texts } = makeCtx();
  assert.deepEqual(plain(ctx.osoujiDone_(done())), { ok: true });
  assert.equal(fetches.length, 1, '送るのは1通だけ');
  assert.match(fetches[0].url, /\/botTOKEN\/sendMediaGroup$/);
  const p = fetches[0].payload;
  assert.equal(p.chat_id, '-100'); assert.equal(p.message_thread_id, '900'); assert.equal(p.disable_notification, 'true');
  const media = JSON.parse(p.media);
  assert.deepEqual(media.map((m) => m.media), ['attach://p0', 'attach://p1']);
  assert.ok(media.every((m) => m.type === 'photo'));
  assert.equal(p.p0.name, 'osouji_' + TODAY + '_before1.jpg'); assert.equal(p.p1.name, 'osouji_' + TODAY + '_after1.jpg');
  assert.equal(p.p0.mime, 'image/jpeg'); assert.ok(p.p0.bytes.length >= 100);
  // 説明は1枚目だけ
  assert.equal(media[1].caption, undefined);
  const cap = media[0].caption;
  assert.match(cap, /今日は D1（テストの床） をそうじしました/);
  assert.match(cap, /前 1枚 → 後 1枚/); assert.match(cap, /⏱ 4分/); assert.match(cap, /（7:30 まで）/); assert.match(cap, /1\/4/);
  assert.match(cap, /\nテスト太郎$/);
  // 記録
  const rec = sheets['おそうじ記録'].rows;
  assert.equal(rec.length, 2);
  const hash = ctx.osoujiDeviceHash_(DEV);
  assert.deepEqual(plain(rec[1]), ['2026-12-09 07:30:00', TODAY, hash, 'テスト太郎', 'STAFF-T1', 'D1', '後', '7:30', 4, 1, 4, 'FILE-ALBUM',
    hash.substring(0, 8) + '_' + TODAY + '_D1_d_' + FIXED, '']);
  assert.ok(!JSON.stringify(rec[1]).includes(DEV), 'スマホの番号そのものは残さない');
  assert.equal(texts.length, 0, 'まだ全部ではないので まとめは出さない');
  // この行で「今日終わった所」に入る
  assert.deepEqual(plain(ctx.osoujiDuty_(ME)).done, ['D1']);
});

test('osouji_done: 前2枚＋後2枚は4枚のアルバム（前 → 後 の順）・前が無く後1枚だけなら sendPhoto', () => {
  const a = makeCtx();
  assert.deepEqual(plain(a.ctx.osoujiDone_(done({ before: [IMG, IMG], after: [IMG, IMG] }))), { ok: true });
  const p = a.fetches[0].payload;
  assert.equal(JSON.parse(p.media).length, 4);
  assert.deepEqual([p.p0.name, p.p1.name, p.p2.name, p.p3.name].map((n) => n.replace(/^osouji_\d{4}-\d{2}-\d{2}_|\.jpg$/g, '')), ['before1', 'before2', 'after1', 'after2']);
  assert.match(JSON.parse(p.media)[0].caption, /前 2枚 → 後 2枚/);
  // 上限いっぱい（前4＋後4＝8枚）も1通
  const c = makeCtx();
  assert.deepEqual(plain(c.ctx.osoujiDone_(done({ before: [IMG, IMG, IMG, IMG], after: [IMG, IMG, IMG, IMG] }))), { ok: true });
  assert.equal(c.fetches.length, 1); assert.equal(JSON.parse(c.fetches[0].payload.media).length, 8);
  // 後だけ1枚
  const b = makeCtx();
  [undefined, []].forEach((before, i) => {
    assert.deepEqual(plain(b.ctx.osoujiDone_(done({ before, t: FIXED + i }))), { ok: true });
  });
  assert.equal(b.fetches.length, 2);
  assert.match(b.fetches[0].url, /sendPhoto$/);
  assert.match(b.fetches[0].payload.caption, /前 0枚 → 後 1枚/);
  assert.equal(b.fetches[0].payload.disable_notification, 'true');
  assert.equal(b.sheets['おそうじ記録'].rows[1][11], 'FILE-BIG');
  assert.equal(b.sheets['おそうじ記録'].rows[1][6], '後');
});

test('osouji_done: 写真なし・形のおかしい写真は INVALID_IMAGE（何も送らない・記録しない）', () => {
  const { ctx, sheets, fetches, texts } = makeCtx();
  const small = 'data:image/jpeg;base64,' + Buffer.from('tiny').toString('base64');
  [{ after: undefined }, { after: null }, { after: [] }, { after: IMG }, { after: {} }, { after: 'x' },
    { after: [IMG, IMG, IMG, IMG, IMG] }, { before: [IMG, IMG, IMG, IMG, IMG] }, { before: IMG }, { before: {} },
    { after: ['not base64 !!'] }, { before: ['not base64 !!'] }, { after: [small] }, { after: [''] }, { after: [null] },
    { after: ['data:image/jpeg;base64,' + 'A'.repeat(900 * 1024)] }].forEach((o) => {
    assert.deepEqual(plain(ctx.osoujiDone_(done(o))), { ok: false, error: 'INVALID_IMAGE' }, JSON.stringify(o).substring(0, 60));
  });
  assert.equal(fetches.length, 0); assert.equal(texts.length, 0); assert.equal(sheets['おそうじ記録'], undefined);
});

test('osouji_done: 形のおかしい入力（端末・日付・場所・時刻）は断る', () => {
  const { ctx, fetches } = makeCtx();
  assert.deepEqual(plain(ctx.osoujiDone_()), { ok: false, error: 'INVALID_DEVICE' });
  assert.deepEqual(plain(ctx.osoujiDone_(null)), { ok: false, error: 'INVALID_DEVICE' });
  assert.equal(ctx.osoujiDone_(done({ device: 'short' })).error, 'INVALID_DEVICE');
  assert.equal(ctx.osoujiDone_(done({ device: undefined })).error, 'INVALID_DEVICE', '専用リンクの鍵があっても端末の番号は要る');
  assert.equal(ctx.osoujiDone_(done({ date: '2020-01-01' })).error, 'INVALID_DATE');
  assert.equal(ctx.osoujiDone_(done({ date: '12/09' })).error, 'INVALID_DATE');
  assert.equal(ctx.osoujiDone_(done({ room: '' })).error, 'INVALID_ROOM');
  assert.equal(ctx.osoujiDone_(done({ room: '=HYPERLINK("x")' })).error, 'INVALID_ROOM');
  assert.equal(ctx.osoujiDone_(done({ room: 'あ'.repeat(21) })).error, 'INVALID_ROOM');
  assert.equal(ctx.osoujiDone_(done({ t: 0 })).error, 'INVALID_TIME');
  assert.equal(ctx.osoujiDone_(done({ t: 1e300 })).error, 'INVALID_TIME');
  assert.equal(ctx.osoujiDone_(done({ t: FIXED + 4 * 864e5 })).error, 'INVALID_TIME');
  assert.equal(fetches.length, 0);
});

test('osouji_done: 本人確認が通らない → DEVICE_PENDING（確認コードつき・写真は送らない）', () => {
  const { ctx, sheets, fetches, texts } = makeCtx();
  const r = plain(ctx.osoujiDone_(done({ chatId: '1110001', k: 'WRONG' })));
  assert.equal(r.ok, false); assert.equal(r.error, 'DEVICE_PENDING'); assert.match(r.code, /^[0-9A-F]{6}$/);
  assert.equal(fetches.length, 0);
  assert.equal(texts.length, 1); assert.ok(texts[0].text.includes(r.code));
  assert.equal(sheets['おそうじ端末'].rows.length, 2);
  assert.equal(sheets['おそうじ記録'], undefined);
  // 認めたスマホ（端末タブに名前がある）なら、鍵なしでも届く
  const b = makeCtx();
  const dev = new FakeSheet(['端末（照合用）', '名前', 'スタッフID', 'はじめて届いた日時', '最後に届いた日時', '確認コード', 'メモ']);
  dev.appendRow([b.ctx.osoujiDeviceHash_(DEV), 'テスト太郎', 'STAFF-T1', '', '', '', '']);
  b.sheets['おそうじ端末'] = dev;
  assert.deepEqual(plain(b.ctx.osoujiDone_(done({ chatId: undefined, k: undefined }))), { ok: true });
  assert.equal(b.sheets['おそうじ記録'].rows[1][4], 'STAFF-T1');
});

test('osouji_done: 同じ完了の送り直しは dup（2通目を出さない・行を足さない）', () => {
  const { ctx, sheets, fetches, clearCache } = makeCtx();
  assert.deepEqual(plain(ctx.osoujiDone_(done())), { ok: true });
  assert.deepEqual(plain(ctx.osoujiDone_(done())), { ok: true, dup: true });
  // キャッシュが切れた後も、記録の「記録ID」で見分ける
  clearCache();
  assert.deepEqual(plain(ctx.osoujiDone_(done())), { ok: true, dup: true });
  // 中身（写真・ひとこと）がちがっても、端末・日付・場所・時刻が同じなら同じ完了
  assert.deepEqual(plain(ctx.osoujiDone_(done({ note: 'べつのひとこと', after: [IMG, IMG] }))), { ok: true, dup: true });
  assert.equal(fetches.length, 1); assert.equal(sheets['おそうじ記録'].rows.length, 2);
});

test('osouji_done: 同じ場所でも時刻（t）がちがえば別の完了として、もう1通届き・行も足される（今のコードの動き）', () => {
  const { ctx, sheets, fetches } = makeCtx();
  assert.deepEqual(plain(ctx.osoujiDone_(done())), { ok: true });
  assert.deepEqual(plain(ctx.osoujiDone_(done({ t: FIXED + 1000 }))), { ok: true });
  assert.equal(fetches.length, 2); assert.equal(sheets['おそうじ記録'].rows.length, 3);
  // 写真1枚の送信（osouji_photo の「後」）とは記録IDがちがうので、同じ時刻でも別に届く
  assert.notEqual(sheets['おそうじ記録'].rows[1][12], ctx.osoujiClean_({ device: DEV, date: TODAY, room: 'D1', w: 'a', t: FIXED }).recId);
});

test('osouji_done: Telegram が失敗 → TG_FAIL（記録しない）→ 送り直せば届く', () => {
  const { ctx, sheets, fetches, opts } = makeCtx({ tgOk: false });
  assert.deepEqual(plain(ctx.osoujiDone_(done())), { ok: false, error: 'TG_FAIL' });
  assert.equal(sheets['おそうじ記録'].rows.length, 1, '見出しだけ');
  opts.tgOk = true;
  assert.deepEqual(plain(ctx.osoujiDone_(done())), { ok: true });
  assert.equal(fetches.length, 2); assert.equal(sheets['おそうじ記録'].rows.length, 2);
});

test('osouji_done: 当番ぜんぶ完了（done>=total>0）の時だけ まとめを1通', () => {
  const { ctx, texts, fetches } = makeCtx();
  ctx.osoujiDone_(done({ room: 'D1', done: 1, t: FIXED }));
  ctx.osoujiDone_(done({ room: 'D2', done: 3, t: FIXED + 1000 }));
  ctx.osoujiDone_(done({ room: 'R1', done: 0, total: 0, t: FIXED + 2000 }));
  assert.equal(texts.length, 0, '途中・全部の数が 0 の時は出さない');
  assert.deepEqual(plain(ctx.osoujiDone_(done({ room: 'R2', done: 4, t: FIXED + 3000 }))), { ok: true });
  assert.equal(texts.length, 1);
  assert.match(texts[0].text, /✅ おそうじ完了：テスト太郎　今日の当番 4\/4 か所（7:30 まで）/);
  assert.match(texts[0].text, /おつかれさまでした。今日も1日、お仕事がんばりましょう！/);
  assert.equal(texts[0].chatId, '-100'); assert.equal(texts[0].o.message_thread_id, 900);
  assert.equal(texts[0].o.disable_notification, undefined, 'まとめは通知あり');
  // そのあと「来る前」の所などをもう1か所終わらせても、2通目は出さない
  assert.deepEqual(plain(ctx.osoujiDone_(done({ room: 'P1', done: 5, total: 5, t: FIXED + 4000 }))), { ok: true });
  // 同じ完了の送り直しでも出さない
  assert.deepEqual(plain(ctx.osoujiDone_(done({ room: 'R2', done: 4, t: FIXED + 3000 }))), { ok: true, dup: true });
  assert.equal(texts.length, 1);
  assert.equal(fetches.length, 5);
});

test('osouji_done: できた数が全部の数より多く届いても、全部の数に丸めてまとめを出す・別の人は別に数える', () => {
  const { ctx, sheets, texts } = makeCtx();
  ctx.osoujiDone_(done({ done: 9, total: 2 }));
  assert.equal(texts.length, 1); assert.match(texts[0].text, /今日の当番 2\/2 か所/);
  assert.equal(sheets['おそうじ記録'].rows[1][9], 2);
  // 別のスマホ（別の人）が全部終えたら、その人の分のまとめが出る
  ctx.osoujiDone_(done({ device: 'dev_TESTTESTTEST0002', chatId: '1110002', room: 'D2', done: 1, total: 1 }));
  assert.equal(texts.length, 2); assert.match(texts[1].text, /テスト花子/);
});

test('osouji_done: かかった時間・ひとこと・機械の訳・場所の呼び名', () => {
  const cap = (o) => { const c = makeCtx(o && o.ctx); c.ctx.osoujiDone_(done(o && o.body)); return { cap: JSON.parse(c.fetches[0].payload.media)[0].caption, row: c.sheets['おそうじ記録'].rows[1] }; };
  // 時間：0 なら出さない・1分に満たなくても 1分・四捨五入・6時間で頭打ち
  let r = cap({ body: { sec: 0 } }); assert.doesNotMatch(r.cap, /⏱/); assert.equal(r.row[8], 0);
  r = cap({ body: { sec: 20 } }); assert.match(r.cap, /⏱ 1分/); assert.equal(r.row[8], 1);
  r = cap({ body: { sec: 150 } }); assert.match(r.cap, /⏱ 3分/);
  r = cap({ body: { sec: 99999999 } }); assert.equal(r.row[8], 360);
  r = cap({ body: { sec: 'abc' } }); assert.equal(r.row[8], 0);
  // ひとこと：日本語でなければ機械の訳をそえる・日本語には付けない・訳せなくても届く
  r = cap({ body: { note: 'floor is clean' } });
  assert.match(r.cap, /\n「floor is clean」\n（機械の訳：訳:floor is clean）\nテスト太郎$/); assert.equal(r.row[13], 'floor is clean');
  r = cap({ body: { note: 'きれいになりました' } }); assert.match(r.cap, /「きれいになりました」/); assert.doesNotMatch(r.cap, /機械の訳/);
  r = cap({ ctx: { trFail: true }, body: { note: 'abc' } }); assert.match(r.cap, /「abc」/); assert.doesNotMatch(r.cap, /機械の訳/);
  r = cap({ body: { note: 'x'.repeat(900) } }); assert.equal(r.row[13].length, 500);
  // 呼び名：番号と同じ・空なら（ ）を付けない。記号は空白にする
  r = cap({ body: { label: 'D1' } }); assert.match(r.cap, /今日は D1 をそうじしました/);
  r = cap({ body: { label: '' } }); assert.match(r.cap, /今日は D1 をそうじしました/);
  r = cap({ body: { label: '<b>床</b>' } }); assert.ok(!/[<>]/.test(r.cap));
  // 全部の数が無ければ「1/4」の形を出さない
  r = cap({ body: { total: 0, done: 0 } }); assert.doesNotMatch(r.cap, /\d\/\d/);
});

test('osouji_done: ロック待ちは BUSY・1日の上限は RATE_LIMIT・思わぬ例外は SERVER', () => {
  const a = makeCtx({ busy: true });
  assert.deepEqual(plain(a.ctx.osoujiDone_(done())), { ok: false, error: 'BUSY' });
  assert.equal(a.fetches.length, 0);
  const b = makeCtx();
  const hash = b.ctx.osoujiDeviceHash_(DEV);
  for (let i = 0; i < 80; i++) b.addRec(TODAY, 'D1', { hash, recId: 'x' + i, done: 1, total: 4 });
  assert.deepEqual(plain(b.ctx.osoujiDone_(done())), { ok: false, error: 'RATE_LIMIT' });
  assert.equal(b.fetches.length, 0);
  const c = makeCtx();
  c.ctx.osoujiSendAlbum_ = () => { throw new Error('secret detail'); };
  assert.deepEqual(plain(c.ctx.osoujiDone_(done())), { ok: false, error: 'SERVER' });
});

test('osouji_done: 写真は届いたが記録に失敗 → ok のまま・静かに知らせる・同じ完了をもう一度グループへ出さない', () => {
  const { ctx, sheets, fetches, texts } = makeCtx();
  ctx.osoujiDone_(done({ room: 'D2', t: FIXED - 1000 }));            // 記録タブを作っておく
  sheets['おそうじ記録'].appendRow = () => { throw new Error('quota'); };
  assert.deepEqual(plain(ctx.osoujiDone_(done())), { ok: true });
  assert.equal(texts.length, 1);
  assert.match(texts[0].text, /記録できませんでした（D1・7:30）/); assert.equal(texts[0].o.disable_notification, true);
  assert.deepEqual(plain(ctx.osoujiDone_(done())), { ok: true, dup: true });
  assert.equal(fetches.length, 2);
});

test('osouji_done: トピックの設定が無ければ日報トピックへ', () => {
  const { ctx, fetches } = makeCtx({ props: {} });
  ctx.osoujiDone_(done());
  assert.equal(fetches[0].payload.message_thread_id, '77');
});

test('osouji_done の行は、日報の「そうじ」欄と「順番」の進み具合に使われる', () => {
  const { ctx, addRec } = makeCtx();
  addRec(YEST, 'R1');
  assert.equal(plain(ctx.osoujiDuty_(ME)).mine[2], 'R2');
  ctx.osoujiDone_(done({ room: 'R2', done: 1, total: 3, sec: 300 }));
  ctx.osoujiDone_(done({ room: 'D1', done: 2, total: 3, sec: 120, t: FIXED + 60000 }));
  assert.match(ctx.buildOsoujiSection_(TODAY), /そうじ<\/b>（テスト太郎）2\/3 か所・7分・7:30〜7:31/);
  // 今日のうちは R2 のまま。次の日は R3
  const today = plain(ctx.osoujiDuty_(ME));
  assert.deepEqual(today.done, ['D1', 'R2']); assert.equal(today.mine[2], 'R2');
  ctx.Utilities.formatDate = (d, tz, f) => (f === 'yyyy-MM-dd' ? '2026-12-10' : fmt(d, tz, f));
  assert.equal(plain(ctx.osoujiDuty_(ME)).mine[2], 'R3');
});

// ── 毎週金曜の確認（純水器の pH など・2026-12-09）──
test('毎週金曜: 金曜だけ、当番の人みんなの分に入る（ほかの曜日は出ない・当番でない人には出ない）', () => {
  const t = { places: [P('D1', 'daily'), P('R1', 'rot'), P('PH', 'fri')], people: [{ staffId: 'STAFF-T1', name: 'a' }, { staffId: 'STAFF-T2', name: 'b' }], visits: [], lead: 3 };
  const fri = '2026-12-11', thu = '2026-12-10';
  assert.ok(plan(t, [], fri, 'STAFF-T1').mine.includes('PH'));
  assert.ok(plan(t, [], fri, 'STAFF-T2').mine.includes('PH'));
  assert.ok(!plan(t, [], thu, 'STAFF-T1').mine.includes('PH'));
  assert.deepEqual(plan(t, [], fri, 'STAFF-T9').mine, []);
  // 金曜の確認は「順番」の進み方に関わらない
  assert.equal(plan(t, [{ date: fri, room: 'PH', staffId: 'STAFF-T1' }], '2026-12-12', 'STAFF-T1').rot, 'R1');
});
