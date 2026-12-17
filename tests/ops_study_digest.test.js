/**
 * v7-operations: 「学習」トピックへの毎朝のまとめ（StudyDigest.gs・2026-12-09）
 *
 * 実行: node --test "tests/*.test.js"   （見本の文面を見る: SAMPLE=1 node tests/ops_study_digest.test.js）
 *
 *   - きのうの分を人ごとに：日本語（アプリ・自分の勉強・力だめし）と NYUMON（分・問題）
 *   - 日曜は休みの日：だれもやっていなければ送らない・「あいた日数」に数えない
 *   - 2日あいた人に ⚠️・14日なにも無い人は「記録がありません」
 *   - トピックが無ければ送らない・同じ日に2回送らない・時刻窓の外は送らない
 *   - NYUMON のふりかえりは、トピックがあれば「学習」へ、無ければ日報のトピックへ
 * 名前は架空。スタッフID は TRAINING_NIHONGO_SHEETS_ と合わせるため本物の番号（実在のスタッフの記録は使わない）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const OPS = path.join(__dirname, '..', 'v7-operations');
const HEAD = ['受信日時', '番号', 'スタッフID', '種類', '対象', '起きた日時', '版', '言語', '記録ID'];
const NH_A = '1ggs8knh6S1RCcQ2Sg-eqD_yTEPe2CxIu2hVoWzAhc9w', NH_B = '1yBs0y1bVw99LBRheXVDsPG1F0kpbDJ1opIa8l0JqvYQ';

function fmt(d, tz, f) {
  const p = {};
  new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
    .formatToParts(d).forEach((x) => { p[x.type] = x.value; });
  if (p.hour === '24') p.hour = '00';
  return f.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day).replace('HH', p.hour).replace('mm', p.minute).replace('ss', p.second);
}
class Sheet {
  constructor(rows) { this.rows = rows; }
  getDataRange() { return { getValues: () => this.rows.map((r) => r.slice()) }; }
  getLastRow() { return this.rows.length; }
  getRange(r, c, nr, nc) { return { getValues: () => this.rows.slice(r - 1, r - 1 + nr).map((row) => Array.from({ length: nc }, (_, j) => (row[c - 1 + j] === undefined ? '' : row[c - 1 + j]))) }; }
}
const rec = (no, id, type, ref, at, v) => [at.replace('T', ' ').substring(0, 19), no, id, type, ref, new Date(at + '+07:00').toISOString(), v || '0.27', 'km', 'x'];
const DAILY = ['日付', '勉強した分', '回答数', '正解数', '正答率', 'XP', 'ミッション(0-3)', 'ミッション達成', '現場で言えた', '連続日数', 'ランク', '更新'];
const SELF = ['記録した日時', '勉強した日', '分', 'やり方', '中身', 'メモ（原文）', '日本語訳（自動）', 'コース'];
const EXAM = ['日時', 'コース', '段階（N5 だけ）', '点', '問題数', '正答率'];
const PEOPLE_NH = [['番号', '名前', 'スタッフID', '登録スマホ', 'シートID（空＝このシート）', 'メモ', 'コース'], ['1', 'あおい', 'STAFF-006', 'dev-x', '', '', 'N5'], ['2', 'そら', 'STAFF-008', 'dev-y', NH_B, '', 'N4']];

function makeCtx(opts) {
  opts = opts || {};
  const rows = [HEAD].concat(opts.recs || []);
  const sheets = {
    '人': new Sheet([['番号', 'スタッフID', '名前', '有効', '教える人', 'メモ', 'DOJO'], ['1', 'STAFF-901', 'はる', 'TRUE', 'TRUE', '', opts.dojo ? 'TRUE' : ''], ['2', 'STAFF-006', 'あおい', true, '', ''], ['3', 'STAFF-008', 'そら', 'TRUE', '', '']]),
    '記録': new Sheet(rows), '問題': new Sheet([['ID', '単元', '問題（日本語）', '問題（クメール語）', '正しい答え（日本語）', '正しい答え（クメール語）']])
  };
  const nh = Object.assign({}, opts.nihongo || {});
  const props = Object.assign({}, opts.props || {});
  const sent = [], logs = [], api = [];
  const state = { now: new Date(opts.now || '2026-12-10T09:05:00+09:00') };
  const RealDate = Date;
  class FakeDate extends RealDate { constructor(...a) { if (a.length) super(...a); else super(state.now.getTime()); } static now() { return state.now.getTime(); } }
  const ctx = {
    Date: FakeDate, console, BOT_TYPE: { INTERNAL: 'internal' },
    Logger: { log: (s) => logs.push(String(s)) }, Utilities: { formatDate: fmt },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; } }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => {} }) },
    LanguageApp: { translate: (t) => t },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    SpreadsheetApp: { openById: (id) => {
      if (id === NH_A || id === NH_B) {
        const b = nh[id];
        if (b === 'ERROR') throw new Error('no access');
        const tabs = Object.assign(id === NH_A ? { '人': new Sheet(PEOPLE_NH) } : {}, b || {});
        return { getSheetByName: (n) => tabs[n] || null, getSpreadsheetTimeZone: () => 'Asia/Phnom_Penh' };
      }
      return { getSheetByName: (n) => sheets[n] || null };
    } },
    findStaffById: (id) => ({ staffId: id, chatId: '1', nameJp: id, nameEn: id }),
    getConfig: () => ({ adminGroupId: '-100999', adminDailyReportThreadId: '77' }),
    sendMessage: (bot, chatId, text, o) => { sent.push({ bot, chatId, text, o }); return { ok: !(opts.failThread && String(o.message_thread_id) === String(opts.failThread)) }; },
    callTelegramApi: (bot, method, payload) => { api.push({ method, payload }); return opts.apiFail ? { ok: false } : { ok: true, result: { message_thread_id: 4321 } }; }
  };
  vm.createContext(ctx);
  ['TrainingLog.gs', 'TrainingFeedback.gs', 'StudyDigest.gs'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(OPS, f), 'utf8'), ctx, { filename: f }));
  return { ctx, sent, logs, props, state, api };
}

// きのう＝12/9（水）。あおい：アプリ12分＋自分の勉強20分＋力だめし9/12・NYUMON 3分2問。そら：12/5（土）が最後
function sample() {
  const recs = [];
  for (let i = 0; i < 3; i++) recs.push(rec('2', 'STAFF-006', 'view', 'TIME-1m', '2026-12-09T20:0' + i + ':00'));
  recs.push(rec('2', 'STAFF-006', 'correct', 'Q-1', '2026-12-09T20:01:00'), rec('2', 'STAFF-006', 'incorrect', 'Q-2', '2026-12-09T20:02:00'));
  return { recs, nihongo: {
    [NH_A]: { '日別': new Sheet([DAILY, ['2026-12-08', 15], [new Date('2026-12-09T03:00:00Z'), 12]]),
      '📚 自分の勉強': new Sheet([SELF, ["2026/12/09 21:00", '2026-12-09', 20, '動画・YouTube、書く', '文法', '<b>x</b>', '', 'N5']]),
      '📝 力だめし': new Sheet([EXAM, ['2026/12/09 21:30', 'N5', 'STEP 1', 9, 12, 0.75]]) },
    [NH_B]: { '日別': new Sheet([DAILY, ['2026-12-05', 30]]) } } };
}

test('きのうの分：日本語（アプリ・自分の勉強・力だめし）と NYUMON が人ごとに出る', () => {
  const { ctx } = makeCtx(sample());
  const html = ctx.studyDigestSend_(new Date('2026-12-09T09:05:00+09:00'), true);
  if (process.env.SAMPLE) console.log(html);
  assert.ok(html.includes('12/9（水）'));
  assert.ok(html.includes('あと 206日'));
  const a = html.split('👤')[2];
  assert.ok(a.includes('あおい') && a.includes('目標 N5'));
  assert.ok(a.includes('アプリ 12分') && a.includes('自分の勉強 20分（動画・YouTube・書く）') && a.includes('力だめし 9/12'));
  assert.ok(a.includes('直近6日で 2日'), '12/8 と 12/9・日曜をのぞいた6日');
  assert.ok(a.includes('NYUMON：3分・2問（正解 1）'));
  const s = html.split('👤')[3];
  assert.ok(s.includes('そら') && s.includes('目標 N4') && s.includes('日本語：記録なし') && s.includes('NYUMON：記録なし'));
  const h = html.split('👤')[1];
  assert.ok(h.includes('はる') && !h.includes('日本語'), '日本語アプリの対象ではない人に日本語の行は出さない');
});

test('⚠️：日曜は数えない・2日あいたら出る・14日なにも無い人は「記録がありません」', () => {
  const { ctx } = makeCtx(sample());
  const html = ctx.studyDigestSend_(new Date('2026-12-09T09:05:00+09:00'), true);
  assert.ok(html.includes('そら：3日あいています'), '12/5（土）のあと＝月火水の3日（日曜は数えない）');
  assert.ok(html.includes('はる：この14日、記録がありません'));
  assert.ok(!html.includes('あおい：'));
});

test('日曜：だれもやっていなければ送らない・やった人がいれば送る', () => {
  const s = sample();
  const a = makeCtx(Object.assign({}, s, { props: { STUDY_TOPIC_ID: '55' } }));
  assert.equal(a.ctx.studyDigestSend_(new Date('2026-12-06T09:05:00+09:00'), false), '');
  assert.equal(a.sent.length, 0);
  s.nihongo[NH_B]['日別'] = new Sheet([DAILY, ['2026-12-06', 10]]);
  const b = makeCtx(Object.assign({}, s, { props: { STUDY_TOPIC_ID: '55' } }));
  const html = b.ctx.studyDigestSend_(new Date('2026-12-06T09:05:00+09:00'), false);
  assert.ok(html.includes('12/6（日）＝休みの日') && html.includes('アプリ 10分'));
  assert.ok(html.includes('NYUMON：休み'));
  assert.equal(b.sent.length, 1);
});

test('送る：トピックがあれば朝9時台（JST）に1回だけ・「学習」トピックへ', () => {
  const { ctx, sent, state, props } = makeCtx(Object.assign(sample(), { props: { STUDY_TOPIC_ID: '55' }, now: '2026-12-10T08:59:00+09:00' }));
  ctx.maybeSendStudyDigest_();
  assert.equal(sent.length, 0, '窓の前');
  state.now = new Date('2026-12-10T09:00:30+09:00');
  ctx.maybeSendStudyDigest_(); ctx.maybeSendStudyDigest_();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, '-100999');
  assert.equal(sent[0].o.message_thread_id, 55);
  assert.ok(sent[0].text.includes('12/9（水）'), '送るのは「きのう」の分');
  assert.equal(props.STUDY_DIGEST_LAST, '2026-12-09');
  state.now = new Date('2026-12-10T09:30:00+09:00');
  props.STUDY_DIGEST_LAST = '';
  ctx.maybeSendStudyDigest_();
  assert.equal(sent.length, 1, '窓の後');
});

test('送らない：トピックが無い・止めてある', () => {
  const a = makeCtx(sample());
  a.ctx.maybeSendStudyDigest_();
  assert.equal(a.sent.length, 0);
  const b = makeCtx(Object.assign(sample(), { props: { STUDY_TOPIC_ID: '55', STUDY_DIGEST_ON: '0' } }));
  b.ctx.maybeSendStudyDigest_();
  assert.equal(b.sent.length, 0);
});

test('シートを読めない人は「読めませんでした」と出す（0分と書かない）・メモの HTML は出さない', () => {
  const s = sample(); s.nihongo[NH_B] = 'ERROR';
  const { ctx } = makeCtx(s);
  const html = ctx.studyDigestSend_(new Date('2026-12-09T09:05:00+09:00'), true);
  assert.ok(html.split('👤')[3].includes('記録のシートを読めませんでした'));
  assert.ok(!html.includes('<b>x</b>'));
});

test('トピックを作る：1回だけ・番号を残す・作れない時は残さない', () => {
  const a = makeCtx(sample());
  a.ctx.studyTopicCreate();
  assert.equal(a.api.length, 1);
  assert.equal(a.api[0].method, 'createForumTopic');
  assert.equal(a.api[0].payload.name, '📚 学習');
  assert.equal(a.props.STUDY_TOPIC_ID, '4321');
  assert.equal(a.sent.length, 1);
  assert.equal(a.sent[0].o.message_thread_id, 4321);
  a.ctx.studyTopicCreate();
  assert.equal(a.api.length, 1, '2回目は作らない');
  const b = makeCtx(Object.assign(sample(), { apiFail: true }));
  b.ctx.studyTopicCreate();
  assert.equal(b.props.STUDY_TOPIC_ID, undefined);
  assert.equal(b.sent.length, 0);
});

test('NYUMON のふりかえりの送り先：トピックがあれば「学習」・無ければ日報のトピック', () => {
  const a = makeCtx(sample());
  a.ctx.trainingFbSendReview_(new Date('2026-12-09T09:05:00+09:00'), false);
  assert.equal(a.sent.filter((s) => s.chatId === '-100999')[0].o.message_thread_id, 77);
  const b = makeCtx(Object.assign(sample(), { props: { STUDY_TOPIC_ID: '55' } }));
  b.ctx.trainingFbSendReview_(new Date('2026-12-09T09:05:00+09:00'), false);
  assert.equal(b.sent.filter((s) => s.chatId === '-100999')[0].o.message_thread_id, 55);
});

test('送れなかった朝：印を付けず次の1分でもう一度・3回でやめる／「学習」トピックが消えていたら日報のトピックへ送り直す', () => {
  const a = makeCtx(Object.assign(sample(), { props: { STUDY_TOPIC_ID: '55' }, failThread: '55' }));
  a.ctx.maybeSendStudyDigest_();
  assert.deepEqual(a.sent.map((s) => s.o.message_thread_id), [55, 77], '学習 → だめ → 日報のトピックへ');
  assert.equal(a.props.STUDY_DIGEST_LAST, '2026-12-09', '日報のトピックに届いたので印を付ける');
  const b = makeCtx(Object.assign(sample(), { props: { STUDY_TOPIC_ID: '55' } }));
  b.ctx.getConfig = () => ({ adminGroupId: '-100999', adminDailyReportThreadId: '' });
  b.ctx.sendMessage = (bot, chatId, text, o) => { b.sent.push({ o }); return { ok: false }; };
  b.ctx.maybeSendStudyDigest_(); b.ctx.maybeSendStudyDigest_(); b.ctx.maybeSendStudyDigest_();
  assert.equal(b.sent.length, 3);
  assert.equal(b.props.STUDY_DIGEST_LAST, undefined, '届くまで印を付けない');
  b.ctx.maybeSendStudyDigest_(); b.ctx.maybeSendStudyDigest_();
  assert.equal(b.sent.length, 3, '4回目からは送らない');
  assert.equal(b.props.STUDY_DIGEST_LAST, '2026-12-09');
});

test('「日別」タブが無い・列が無い人は「読めませんでした」・⚠️ を付けない／NYUMON はスタンプだけの日を「やった」に数えない', () => {
  const s = sample();
  s.nihongo[NH_B] = { '日別': new Sheet([['ひづけ', 'ふん'], ['2026-12-09', 30]]) };
  s.recs.push(rec('1', 'STAFF-901', 'stamp', 'GLASS', '2026-12-09T20:00:00'));
  const { ctx } = makeCtx(s);
  const html = ctx.studyDigestSend_(new Date('2026-12-09T09:05:00+09:00'), true);
  assert.ok(html.split('👤')[3].includes('記録のシートを読めませんでした'));
  assert.ok(!html.includes('そら：'), '読めなかった人に ⚠️ を出さない');
  assert.ok(html.split('👤')[1].includes('NYUMON：記録なし'), 'スタンプだけの日は 0分 と出さない');
  assert.ok(html.includes('はる：この14日、記録がありません'));
});

// はる＝DOJO がメイン（「人」タブの DOJO が TRUE）。12/9：DOJO 3分・2問（正解1）＋ NYUMON 1分
const dojoRecs = () => [0, 1, 2].map((i) => rec('1', 'STAFF-901', 'view', 'TIME-1m', '2026-12-09T21:0' + i + ':00', 'dojo-0.14')).concat([
  rec('1', 'STAFF-901', 'exam_correct', 'DB-1', '2026-12-09T21:01:00', 'dojo-0.14'), rec('1', 'STAFF-901', 'exam_incorrect', 'DB-2', '2026-12-09T21:02:00', 'dojo-0.14')]);
const haruOf = (html) => html.split('👤')[1];

test('DOJO がメインの人：DOJO の分と問題を出す・NYUMON に足さない・NYUMON はやった日だけ', () => {
  const s = sample(); s.dojo = true; s.recs.push(...dojoRecs());
  let h = haruOf(makeCtx(s).ctx.studyDigestSend_(new Date('2026-12-09T09:05:00+09:00'), true));
  if (process.env.SAMPLE) console.log(h);
  assert.ok(h.includes('🥋 DOJO：3分やりました・2問（正解 1）'));
  assert.ok(!h.includes('NYUMON'));
  s.recs.push(rec('1', 'STAFF-901', 'view', 'TIME-1m', '2026-12-09T22:00:00'));
  h = haruOf(makeCtx(s).ctx.studyDigestSend_(new Date('2026-12-09T09:05:00+09:00'), true));
  assert.ok(h.includes('DOJO：3分やりました') && h.includes('NYUMON：1分'));
});

test('DOJO がメインの人：やっていない日は「やっていません」・日曜は「休み」・開いただけは数えない／ほかの人に DOJO の行は出ない', () => {
  const s = sample(); s.dojo = true;
  s.recs.push(rec('1', 'STAFF-901', 'view', 'PAGE-home', '2026-12-09T21:00:00', 'dojo-0.14'));
  const html = makeCtx(s).ctx.studyDigestSend_(new Date('2026-12-09T09:05:00+09:00'), true);
  assert.ok(haruOf(html).includes('🥋 DOJO：やっていません') && !haruOf(html).includes('NYUMON'));
  assert.equal(html.split('DOJO').length, 2, 'DOJO の行は、はるの1行だけ');
  s.nihongo[NH_B]['日別'] = new Sheet([DAILY, ['2026-12-06', 10]]);
  assert.ok(haruOf(makeCtx(s).ctx.studyDigestSend_(new Date('2026-12-06T09:05:00+09:00'), true)).includes('DOJO：休み'));
});

test('DOJO だけやった日も「あいた日」に数えない', () => {
  const s = sample(); s.dojo = true; s.recs.push(...dojoRecs());
  assert.ok(!makeCtx(s).ctx.studyDigestSend_(new Date('2026-12-09T09:05:00+09:00'), true).includes('はる：'));
});

test('3日ごとのふりかえり：DOJO がメインの人は DOJO の日数・分を出す／やっていなければそう書く', () => {
  const s = sample(); s.dojo = true; s.recs.push(...dojoRecs(), rec('1', 'STAFF-901', 'view', 'TIME-1m', '2026-12-08T22:00:00'));
  const at = new Date('2026-12-09T09:05:00+09:00');
  let r = makeCtx(s).ctx.trainingFbSendReview_(at, true).review;
  assert.ok(r.includes('やった日 2/3日・🥋 DOJO 1日・3分・2問（正解 1）・NYUMON 1分'), r);
  assert.ok(/あおい<\/b>：やった日 1\/3日・3分・問題 2問/.test(r), 'NYUMON の人は今までどおり');
  s.recs.push(rec('1', 'STAFF-901', 'correct', 'DQ-1', '2026-12-09T21:03:00', 'dojo-0.14'));
  r = makeCtx(s).ctx.trainingFbSendReview_(at, true).review;
  assert.ok(r.includes('3問（正解 2）') && !/はる<\/b>.*・問題 /.test(r), 'DOJO の練習問題を2回出さない');
  s.recs = s.recs.filter((x) => !/^dojo/.test(x[6]));
  r = makeCtx(s).ctx.trainingFbSendReview_(at, true).review;
  assert.ok(r.includes('🥋 DOJO やっていません・NYUMON 1分'));
  s.recs = s.recs.filter((x) => x[1] !== '1');
  r = makeCtx(s).ctx.trainingFbSendReview_(at, true).review;
  assert.ok(r.includes('はる</b>：🥋 DOJO やっていません（ほかの記録もなし）') && r.includes('そら</b>：記録なし'));
});
