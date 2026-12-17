/**
 * v7-operations: 夜の学習の通知（1人1日1通・毎晩23時プノンペン・StudyNightly.gs・2026-12-12）
 *
 * 実行: node --test "tests/*.test.js"   （見本の文面を見る: SAMPLE=1 node --test tests/ops_study_nightly.test.js）
 *
 *   - 23:00〜23:29（プノンペン）だけ。1人1通・同じ日に2通送らない
 *   - NYUMON・DOJO・日本語アプリを1通に。ページは日本語の名前・まちがえた問題は問題文と正しい答え・「わかりにくい」・次のおすすめ1つ
 *   - 0問なら「読むだけ」。勉強しなかった人・日は送らない。「終えました（20分さわっていません）」は使わない
 *   - 送れなければ3回まで。止める（STUDY_NIGHT_ON=0）・ふだんは止まっている（STUDY_NIGHT_ON が無い＝送らない・2026-12-14〜）
 *   - 旧の通知：記録を受けても「回」の印を付けない・日本語アプリの「今日はここまで」はふだん送らない
 * 名前・番号・スタッフID は架空（実在のスタッフの記録は使わない）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const OPS = path.join(__dirname, '..', 'v7-operations');
const HEAD = ['受信日時', '番号', 'スタッフID', '種類', '対象', '起きた日時', '版', '言語', '記録ID'];
const NH_LOG = ['受信日時', '日時(端末)', '日付', '端末', '種類', 'ゲーム', '問題の形', 'ID', '日本語', '正誤', '秒', 'XP', 'くわしく', '記録ID'];
const NH_DAILY = ['日付', '勉強した分', '回答数', '正解数', '正答率', 'XP', 'ミッション(0-3)', 'ミッション達成', '現場で言えた', '連続日数', 'ランク', '更新'];

function fmt(d, tz, f) {
  const p = {};
  new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
    .formatToParts(d).forEach((x) => { p[x.type] = x.value; });
  if (p.hour === '24') p.hour = '00';
  return f.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day).replace('HH', p.hour).replace(/\bH\b/, String(Number(p.hour))).replace('mm', p.minute).replace('ss', p.second);
}
class Sheet {
  constructor(name, rows) { this.name = name; this.rows = rows; }
  getName() { return this.name; }
  getDataRange() { return { getValues: () => this.rows.map((r) => r.slice()) }; }
  getLastRow() { return this.rows.length; }
  getMaxRows() { return 100000; }
  insertRowsAfter() {}
  getRange(r, c, nr, nc) {
    const self = this;
    const api = {
      getValues: () => self.rows.slice(r - 1, r - 1 + nr).map((row) => Array.from({ length: nc }, (_, j) => (row[c - 1 + j] === undefined ? '' : row[c - 1 + j]))),
      setNumberFormat: () => api,
      setValues: (vals) => { vals.forEach((v, i) => { self.rows[r - 1 + i] = v.slice(); }); return api; }
    };
    return api;
  }
}
const book = (sheets) => ({ getSheetByName: (n) => sheets.find((s) => s.name === n) || null, getSheets: () => sheets, getSpreadsheetTimeZone: () => 'Asia/Phnom_Penh' });

// 架空の3人：はる（NYUMON と日本語）・そら（NYUMON だけ・読むだけ）・うみ（日本語だけ・きょうは勉強なし）
function makeCtx(opts) {
  opts = opts || {};
  // 2026-12-14〜 夜の通知はふだん止まっている（STUDY_NIGHT_ON='1' の時だけ）。ここでは動く形を試す
  const props = Object.assign({ STUDY_TOPIC_ID: '55', TRAINING_LINK_SECRET: 'test-secret', STUDY_NIGHT_ON: '1' }, opts.props || {});
  const trn = [
    new Sheet('人', [['番号', 'スタッフID', '名前', '有効', '教える人', 'メモ', 'DOJO'], ['1', 'STAFF-901', 'はる', 'TRUE', '', '', 'TRUE'], ['2', 'STAFF-902', 'そら', 'TRUE', '', '', '']]),
    new Sheet('記録', [HEAD].concat(opts.trnRows || []))
  ];
  const nhBooks = {
    'NH-901': book([new Sheet('日別', [NH_DAILY].concat(opts.nh901Daily || [])), new Sheet('記録', [NH_LOG].concat(opts.nh901Log || []))]),
    'NH-903': book([new Sheet('日別', [NH_DAILY].concat(opts.nh903Daily || [])), new Sheet('記録', [NH_LOG])])
  };
  const sent = [], logs = [];
  const state = { now: new Date('2026-12-12T23:00:00+07:00'), lockBusy: false };
  const RealDate = Date;
  class FakeDate extends RealDate { constructor(...a) { if (a.length) super(...a); else super(state.now.getTime()); } static now() { return state.now.getTime(); } }
  const ctx = {
    Date: FakeDate, console, JSON, BOT_TYPE: { INTERNAL: 'internal' }, OPS_TZ: 'Asia/Phnom_Penh',
    Logger: { log: (s) => logs.push(String(s)) },
    Utilities: {
      formatDate: fmt, getUuid: () => crypto.randomUUID(),
      computeHmacSha256Signature: (msg, key) => Array.from(crypto.createHmac('sha256', key).update(msg).digest()).map((b) => (b > 127 ? b - 256 : b)),
      computeDigest: (alg, s) => Array.from(crypto.createHash('sha256').update(String(s)).digest()).map((b) => (b > 127 ? b - 256 : b)),
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' }
    },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); },
      getProperties: () => Object.assign({}, props)
    }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => {}, getAll: () => ({}), putAll: () => {} }) },
    LanguageApp: { translate: (t) => 'やく:' + t },
    LockService: { getScriptLock: () => ({ tryLock: () => !state.lockBusy, waitLock: () => {}, releaseLock: () => {} }) },
    SpreadsheetApp: { openById: (id) => nhBooks[id] || book(trn) },
    findStaffById: (id) => ({ staffId: id, nameJp: id === 'STAFF-903' ? 'うみ' : id }),
    getConfig: () => ({ adminGroupId: '-100999', adminDailyReportThreadId: '77' }),
    sendMessage: (bot, chatId, text, o) => { sent.push({ bot, chatId, text, o }); return { ok: !(opts.failThreads || []).includes(String(o.message_thread_id)) }; },
    callTelegramApi: () => ({ ok: true })
  };
  vm.createContext(ctx);
  ['TrainingLog.gs', 'TrainingFeedback.gs', 'StudyDigest.gs', 'StudyDone.gs', 'TrainingNames.gs', 'StudyNightly.gs'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(OPS, f), 'utf8'), ctx, { filename: f }));
  // 日本語アプリの対象を架空の2人に入れかえる
  vm.runInContext("TRAINING_NIHONGO_SHEETS_.splice(0, TRAINING_NIHONGO_SHEETS_.length, { staffId: 'STAFF-901', id: 'NH-901' }, { staffId: 'STAFF-903', id: 'NH-903' });", ctx);
  const tick = (iso) => { state.now = new RealDate(iso); return ctx.maybeSendStudyNightly_(); };
  return { ctx, sent, logs, props, state, trn, tick };
}

// 教育アプリの記録1行（プノンペンの時刻 'HH:mm'・12/12）
let rid = 0;
const tr = (no, type, ref, hm, v) => ['2026-12-12 ' + hm + ':30', String(no), 'STAFF-90' + no, type, ref, new Date('2026-12-12T' + hm + ':00+07:00').toISOString(), v || '0.27', 'km', 'r' + (++rid)];
const mins = (no, from, n, v) => Array.from({ length: n }, (_, i) => { const m = from + i; return tr(no, 'view', 'TIME-1m', '20:' + String(m).padStart(2, '0'), v); });
// 日本語アプリの記録1行
const nh = (type, game, id, jp, ok, more) => ['2026/12/12', '2026/12/12', '2026-12-12', 'dev-x', type, game, '', id, jp, ok === undefined ? '' : (ok ? '○' : '×'), '', '', more ? JSON.stringify(more) : '', 'n' + (++rid)];

function sample() {
  return {
    trnRows: [
      tr(1, 'view', 'PAGE-aflow-GLASS', '20:00'), tr(1, 'view', 'AF-GLASS-G4', '20:02'), ...mins(1, 0, 25),
      tr(1, 'correct', 'Q-S2-1', '20:10'), tr(1, 'incorrect', 'Q-S6-1', '20:11'), tr(1, 'unclear', 'Q-S6-2', '20:12'),
      tr(1, 'view', 'PAGE-test', '20:30', 'dojo-0.13'), ...mins(1, 30, 5, 'dojo-0.13'), tr(1, 'exam_incorrect', 'DB-GLASS-2', '20:33', 'dojo-0.13'), tr(1, 'exam_correct', 'DB-GLASS-33', '20:34', 'dojo-0.13'),
      tr(2, 'view', 'PAGE-words', '21:00'), tr(2, 'view', 'PAGE-word-pretreat', '21:01'), ...[0, 1, 2, 3].map((m) => tr(2, 'view', 'TIME-1m', '21:0' + m)),
      tr(1, 'view', 'TIME-1m', '23:59').map((x, i) => (i === 5 ? '2026-12-11T10:00:00.000Z' : x)) // きのうの分（数えない）
    ],
    nh901Daily: [['2026-12-12', '12.4', '4', '2', '50%', '30', '0', '', '', '3', 'バイク', '2026/12/12']],
    nh901Log: [
      nh('answer', 'lesson', 'g03', 'こんばんは', true, { retry: 0 }), nh('answer', 'lesson', 'g04', 'ありがとう ございます', false, { retry: 0 }),
      nh('quiz', 'lesson', '', '', true, { title: 'あいさつ ①', total: 2 }),
      nh('answer', 'exam', '4g02', 'あしたは 雨が ふる（　）です。', true, { ans: 'そう', course: 'N4', sec: 'g' }),
      nh('answer', 'exam', '4v13', '「せんたく」の 漢字は？', false, { ans: '洗濯', course: 'N4', sec: 'v' })
    ],
    nh903Daily: [['2026-12-11', '20', '10', '9', '90%', '50', '0', '', '', '1', 'バイク', '2026/12/11']]
  };
}

test('23時に1人1通：NYUMON・DOJO・日本語アプリを1通に（ページは日本語・まちがえた問題と正しい答え・わかりにくい・次のおすすめ）', () => {
  const t = makeCtx(sample());
  const out = t.tick('2026-12-12T23:00:00+07:00');
  assert.equal(out.length, 2, 'はる・そらの2通（うみはきょう勉強なし）');
  assert.equal(t.sent.length, 2);
  t.sent.forEach((s) => { assert.equal(s.o.message_thread_id, 55); assert.equal(s.o.parse_mode, 'HTML'); });
  const haru = t.sent[0].text;
  if (process.env.SAMPLE) console.log('\n----- 見本（はる）-----\n' + haru + '\n\n----- 見本（そら）-----\n' + t.sent[1].text + '\n');
  assert.match(haru, /はる/);
  assert.match(haru, /合計 <b>42分<\/b>（DOJO 5分・NYUMON 25分・日本語アプリ 12分）/);
  assert.match(haru, /NYUMON：アシストの流れ「ガラス」、アシストの流れ「ガラス」4「磨く」/);
  assert.match(haru, /DOJO：テスト/);
  assert.match(haru, /日本語アプリ：レッスン「あいさつ ①」、力だめし N4/);
  assert.match(haru, /NYUMON：2問（正解 1）/);
  assert.match(haru, /DOJO：2問（正解 1）/);
  assert.match(haru, /日本語アプリ：4問（正解 2）/);
  assert.match(haru, /\[NYUMON\] ドアに泥のかたまりが付いている。こする前に、まずすることは？\n　→ 正しい答え：ONRでやわらかくする/);
  assert.match(haru, /\[DOJO\] 油膜とウロコは、どうやって確かめる？/);
  assert.match(haru, /\[日本語・レッスン\] ありがとう ございます/);
  assert.match(haru, /\[日本語・力だめし（文字・語彙）\] 「せんたく」の 漢字は？\n　→ 正しい答え：洗濯/);
  assert.doesNotMatch(haru, /こんばんは/, '正解した問題は出さない');
  assert.match(haru, /🤔 「わかりにくい」を押した問題\n・\[NYUMON\] ONRでやわらかくしたが、まだかたい。どうする？/);
  assert.match(haru, /👉 次のおすすめ：まちがえた「ドアに泥のかたまり/);
  assert.equal((haru.match(/👉/g) || []).length, 1, 'おすすめは1つ');
  const sora = t.sent[1].text;
  assert.match(sora, /合計 <b>4分<\/b>（NYUMON 4分）/);
  assert.match(sora, /NYUMON：言葉（用語）、言葉「前処理」/);
  assert.match(sora, /NYUMON：読むだけ/);
  assert.match(sora, /👉 次のおすすめ：読んだ 言葉「前処理」 の小テストをやってみる/);
  t.sent.forEach((s) => { assert.doesNotMatch(s.text, /終えました|さわっていません/); });
});

test('同じ日に2通送らない・その日は終わり（シートを開き直さない）', () => {
  const t = makeCtx(sample());
  t.tick('2026-12-12T23:00:00+07:00');
  assert.equal(t.tick('2026-12-12T23:01:00+07:00').length, 0);
  assert.equal(t.sent.length, 2);
  assert.equal(JSON.parse(t.props.STUDY_NIGHT_SENT).done, true);
});

test('時刻の窓の外は送らない（22:59・23:30・日本時間23時＝プノンペン21時）', () => {
  const t = makeCtx(sample());
  assert.equal(t.tick('2026-12-12T22:59:00+07:00').length, 0);
  assert.equal(t.tick('2026-12-12T23:30:00+07:00').length, 0);
  assert.equal(t.tick('2026-12-12T23:00:00+09:00').length, 0);
  assert.equal(t.sent.length, 0);
});

test('だれも勉強していない日は1通も送らない', () => {
  const t = makeCtx({ nh903Daily: [['2026-12-12', '0.3', '0', '0', '', '0', '0', '', '', '0', 'バイク', '2026/12/12']] });
  assert.equal(t.tick('2026-12-12T23:00:00+07:00').length, 0);
  assert.equal(t.sent.length, 0);
});

test('送れなければ次の1分でもう一度（3回まで）', () => {
  const t = makeCtx(Object.assign(sample(), { failThreads: ['55', '77'] }));
  t.tick('2026-12-12T23:00:00+07:00');
  t.tick('2026-12-12T23:01:00+07:00');
  t.tick('2026-12-12T23:02:00+07:00');
  t.tick('2026-12-12T23:03:00+07:00');
  const st = JSON.parse(t.props.STUDY_NIGHT_SENT);
  assert.equal(st.tries['STAFF-901'], 3);
  assert.equal(st.done, true);
  // 1回ごとに「学習」→ 日報のトピックへ送り直す＝2本 × 2人 × 3回
  assert.equal(t.sent.length, 12);
});

test('止める（STUDY_NIGHT_ON=0）', () => {
  const t = makeCtx(Object.assign(sample(), { props: { STUDY_NIGHT_ON: '0' } }));
  assert.equal(t.tick('2026-12-12T23:00:00+07:00').length, 0);
  assert.equal(t.sent.length, 0);
});

test('ふだんは止まっている：STUDY_NIGHT_ON が無ければ23時に送らない（2026-12-14〜 朝9時の1通に）', () => {
  const t = makeCtx(Object.assign(sample(), { props: { STUDY_NIGHT_ON: null } }));
  assert.equal(t.tick('2026-12-12T23:00:00+07:00').length, 0);
  assert.equal(t.sent.length, 0);
});

test('日本語アプリの1問ずつの記録が足りない日は、その旨を書く（古い版のアプリ）', () => {
  const t = makeCtx({ nh903Daily: [['2026-12-12', '6', '11', '9', '82%', '0', '0', '', '', '1', 'バイク', '2026/12/12']] });
  t.tick('2026-12-12T23:00:00+07:00');
  assert.equal(t.sent.length, 1);
  assert.match(t.sent[0].text, /うみ/);
  assert.match(t.sent[0].text, /日本語アプリ：11問（正解 9）/);
  assert.match(t.sent[0].text, /11問は、1問ずつの記録が届いていません/);
});

test('まちがえた問題が多い時は10問まで書いて、ほかは数だけ（1通は4096字に収める）', () => {
  const s = sample();
  for (let i = 0; i < 60; i++) s.nh901Log.push(nh('answer', 'exam', 'x' + i, 'とても長い問題文'.repeat(8) + i, false, { ans: '答え'.repeat(20), course: 'N4', sec: 'r' }));
  const t = makeCtx(s);
  t.tick('2026-12-12T23:00:00+07:00');
  assert.ok(t.sent[0].text.length < 4096);
  assert.match(t.sent[0].text, /❌ まちがえた問題（64）/);
  assert.match(t.sent[0].text, /ほか 54問/);
});

test('旧の通知：記録を受けても「回」の印を付けない・日本語アプリの「今日はここまで」はふだん送らない', () => {
  const t = makeCtx({});
  const r = t.ctx.trainingLog_({ s: '1', k: t.ctx.trainingKey_('1'), v: '0.27', lang: 'km', events: [{ type: 'view', ref: 'TIME-1m', at: new Date('2026-12-12T20:00:00+07:00').toISOString() }] });
  assert.equal(r.ok, true);
  assert.equal(Object.keys(t.props).filter((k) => k.indexOf('TRN_SESSION_') === 0).length, 0);
  const d = t.ctx.studyDone_({ staffId: 'STAFF-901' });
  assert.deepEqual(JSON.parse(JSON.stringify(d)), { ok: true, sent: false, why: 'off' });
  assert.equal(t.sent.length, 0);
  assert.equal(typeof t.ctx.maybeSendTrainingDone_, 'undefined');
});

test('ページ名の表：PAGE-aflow-GLASS → アシストの流れ「ガラス」・表に無いものは記録の名前', () => {
  const t = makeCtx({});
  assert.equal(t.ctx.studyNightPageJa_('PAGE-aflow-GLASS'), 'アシストの流れ「ガラス」');
  assert.equal(t.ctx.studyNightPageJa_('S1'), 'WASHの手順「車のチェック」');
  assert.equal(t.ctx.studyNightPageJa_('PAGE-tool-zzz'), '道具「zzz」');
  assert.equal(t.ctx.studyNightPageJa_('PAGE-zzz'), 'zzz');
  assert.deepEqual(JSON.parse(JSON.stringify(t.ctx.studyNightQ_('Q-S2-1'))), { q: 'ONRの、ふつうのまぜ方は？', a: '水256：ONR 1' });
});

test('送る途中で止まった人（「送っている」印が残った）には、二重にしないためもう送らない', () => {
  const t = makeCtx(sample());
  t.props.STUDY_NIGHT_SENT = JSON.stringify({ day: '2026-12-12', sent: {}, tries: { 'STAFF-901': 1 }, sending: { 'STAFF-901': true } });
  t.tick('2026-12-12T23:01:00+07:00');
  assert.equal(t.sent.length, 1, 'そらだけ');
  assert.match(t.sent[0].text, /そら/);
  assert.equal(JSON.parse(t.props.STUDY_NIGHT_SENT).done, true);
});

test('1人の送信で例外が出ても、ほかの人は送る（例外の人は届いたか分からないので、二重にしないため送らない）', () => {
  const t = makeCtx(sample());
  let first = true;
  const orig = t.ctx.sendMessage;
  t.ctx.sendMessage = (b, c, text, o) => { if (first && /はる/.test(text)) { first = false; throw new Error('通信エラー'); } return orig(b, c, text, o); };
  t.tick('2026-12-12T23:00:00+07:00');
  assert.equal(t.sent.filter((s) => /そら/.test(s.text)).length, 1);
  assert.equal(JSON.parse(t.props.STUDY_NIGHT_SENT).sending['STAFF-901'], true);
  t.tick('2026-12-12T23:01:00+07:00');
  assert.equal(t.sent.filter((s) => /はる/.test(s.text)).length, 0);
  assert.equal(JSON.parse(t.props.STUDY_NIGHT_SENT).done, true);
});

test('ページや「わかりにくい」がとても多くても、4096字に収め、記号はエスケープする', () => {
  const s = sample();
  for (let i = 0; i < 400; i++) s.trnRows.push(tr(1, 'view', 'PAGE-tool-zz' + i + '<b>', '20:40'), tr(1, 'unclear', 'Q-zz-' + i, '20:41'));
  const t = makeCtx(s);
  t.tick('2026-12-12T23:00:00+07:00');
  const h = t.sent[0].text;
  assert.ok(h.length < 4096, String(h.length));
  assert.doesNotMatch(h, /zz\d+<b>/);
});

test('DOJO がメインの人（「人」タブの DOJO が TRUE）：DOJO をやっていない日は「DOJO やっていません」・ほかの人には出さない', () => {
  const s = sample();
  s.trnRows = s.trnRows.filter((r) => !/^dojo/.test(r[6]));
  const t = makeCtx(s);
  t.tick('2026-12-12T23:00:00+07:00');
  assert.match(t.sent[0].text, /合計 <b>37分<\/b>（DOJO やっていません・NYUMON 25分・日本語アプリ 12分）/);
  assert.ok(!t.sent[1].text.includes('DOJO'), 'そらは DOJO の対象ではない');
});
