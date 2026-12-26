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
 *   - 2026-12-14〜 1日1通：人ごとに「まちがえた問題と正しい答え」「わかりにくい」（3問まで・ほか○問）／3日ごとのふりかえりもこの1通に／長い時はまちがえた問題から数だけに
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
    '人': new Sheet([['番号', 'スタッフID', '名前', '有効', '教える人', 'メモ', 'DOJO', '休暇中'], ['1', 'STAFF-901', 'はる', 'TRUE', 'TRUE', '', opts.dojo ? 'TRUE' : ''], ['2', 'STAFF-006', 'あおい', true, '', '', '', (opts.leave || []).includes('STAFF-006') ? 'TRUE' : ''], ['3', 'STAFF-008', 'そら', 'TRUE', '', '', '', (opts.leave || []).includes('STAFF-008')]]),
    '記録': new Sheet(rows), '問題': new Sheet([['ID', '単元', '問題（日本語）', '問題（クメール語）', '正しい答え（日本語）', '正しい答え（クメール語）', '版', 'アプリ']].concat(opts.qRows || []))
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
    CacheService: { getScriptCache: () => ({ get: (k) => (opts.cache && opts.cache[k]) || null, put: () => {} }) },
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
  ['TrainingLog.gs', 'TrainingFeedback.gs', 'StudyDigest.gs', 'TrainingNames.gs', 'StudyNightly.gs'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(OPS, f), 'utf8'), ctx, { filename: f }));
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

// ---- 2026-12-14 1日1通（夜の通知の大事な所と、3日ごとのふりかえりを朝のまとめへ） ----

// はる（番号1）：まちがえた 5問（表にある Q-S2-1・Q-S6-1、「問題」タブだけにある Q-X1、どこにも無い Q-ZZ、DOJO の DB-GLASS-2）・わかりにくい 1問
function sampleWrong() {
  const s = sample();
  const at = '2026-12-09T21:0';
  ['Q-S2-1', 'Q-S6-1', 'Q-X1', 'Q-ZZ'].forEach((id, i) => s.recs.push(rec('1', 'STAFF-901', 'incorrect', id, at + i + ':00')));
  s.recs.push(rec('1', 'STAFF-901', 'unclear', 'Q-S6-2', at + '5:00'));
  const d = rec('1', 'STAFF-901', 'exam_incorrect', 'DB-GLASS-2', at + '6:00'); d[6] = 'dojo-0.14'; s.recs.push(d);
  for (let i = 0; i < 3; i++) s.recs.push(rec('1', 'STAFF-901', 'view', 'TIME-1m', at + (7 + i) + ':00'));
  s.qRows = [['Q-X1', 'u', 'タブだけの問題', 'km', 'タブの答え', 'km', '0.29', 'NYUMON']];
  return s;
}

test('人ごとに、まちがえた問題と正しい答え（3問まで・ほか○問）と「わかりにくい」が出る', () => {
  const { ctx } = makeCtx(sampleWrong());
  const html = ctx.studyDigestSend_(new Date('2026-12-09T09:05:00+09:00'), true);
  if (process.env.SAMPLE) console.log(html);
  const h = html.split('👤')[1];
  assert.ok(h.includes('❌ まちがえた問題（5）'));
  const q = vm.runInContext('TRAINING_Q_JA_', ctx);
  assert.ok(h.includes(q['Q-S2-1'][0].substring(0, 20)), '問題文は名前の表から');
  assert.ok(h.includes('→ 正しい答え：'));
  assert.ok(h.includes('タブだけの問題') && h.includes('タブの答え'), '表に無ければ「問題」タブから');
  assert.ok(h.includes('・ほか 2問'));
  assert.ok(h.includes('🤔 「わかりにくい」を押した問題（1）') && h.includes(q['Q-S6-2'][0].substring(0, 15)));
  const a = html.split('👤')[2];
  assert.ok(a.includes('❌ まちがえた問題（1）') && a.includes('Q-2'), '問題文が見つからない時は番号のまま');
  assert.ok(!html.split('👤')[3].includes('❌'), 'まちがいが無い人には出さない');
});

test('3日ごとのふりかえり：その日に当たる朝だけ、まとめの中に入る（どちらが先に動いても）・別の1通は送らない', () => {
  // 最後のふりかえり 12/6 → 12/9 の分を送る朝（12/10）が当たり
  const a = makeCtx(Object.assign(sampleWrong(), { props: { STUDY_TOPIC_ID: '55', TRAINING_FEEDBACK_ON: '1', TRAINING_FB_REVIEW_PROP: '', TRAINING_FB_LAST_REVIEW: '2026-12-06' } }));
  a.ctx.maybeSendTrainingFeedback_();   // ふりかえりが先（印＝12/9 を付ける）
  a.ctx.maybeSendStudyDigest_();
  const toGroup = a.sent.filter((s) => s.chatId === '-100999');
  assert.equal(toGroup.length, 1, '管理グループへは1通だけ');
  assert.ok(toGroup[0].text.includes('🗓 <b>教育アプリ 3日ごとのふりかえり</b>（12/7〜12/9）'));
  assert.ok(toGroup[0].text.includes('・はる：やった日 1/3日'));
  assert.ok(toGroup[0].text.includes('・そら：記録なし'));
  // まとめが先に動いても同じ
  const b = makeCtx(Object.assign(sampleWrong(), { props: { STUDY_TOPIC_ID: '55', TRAINING_FEEDBACK_ON: '1', TRAINING_FB_LAST_REVIEW: '2026-12-06' } }));
  b.ctx.maybeSendStudyDigest_();
  b.ctx.maybeSendTrainingFeedback_();
  const g2 = b.sent.filter((s) => s.chatId === '-100999');
  assert.equal(g2.length, 1);
  assert.ok(g2[0].text.includes('3日ごとのふりかえり'));
  // 当たらない朝（最後が 12/8）は入れない
  const c = makeCtx(Object.assign(sampleWrong(), { props: { STUDY_TOPIC_ID: '55', TRAINING_FEEDBACK_ON: '1', TRAINING_FB_LAST_REVIEW: '2026-12-08' } }));
  c.ctx.maybeSendStudyDigest_();
  assert.ok(!c.sent[0].text.includes('ふりかえり'));
  // 「学習」トピックが無い時は、今までどおり日報のトピックへ別の1通
  const d = makeCtx(Object.assign(sampleWrong(), { props: { TRAINING_FEEDBACK_ON: '1', TRAINING_FB_LAST_REVIEW: '2026-12-06' } }));
  d.ctx.maybeSendTrainingFeedback_();
  assert.ok(d.sent.some((s) => s.chatId === '-100999' && s.o.message_thread_id === 77 && s.text.includes('ふりかえり')));
});

test('長い時：まちがえた問題から先に数だけにする・4096字に収める', () => {
  const s = sampleWrong();
  const long = 'とても長い問題文'.repeat(20);
  s.qRows = [];
  for (let i = 0; i < 40; i++) { s.qRows.push(['Q-L' + i, 'u', long + i, '', '長い答え'.repeat(20), '', '0.29', 'NYUMON']); }
  ['STAFF-901', 'STAFF-006', 'STAFF-008'].forEach((id, k) => {
    for (let i = 0; i < 40; i++) {
      s.recs.push(rec(String(k + 1), id, 'incorrect', 'Q-L' + i, '2026-12-09T22:' + String(i).padStart(2, '0') + ':00'));
      s.recs.push(rec(String(k + 1), id, 'unclear', 'Q-L' + i, '2026-12-09T22:' + String(i).padStart(2, '0') + ':30'));
    }
  });
  const { ctx } = makeCtx(s);
  const b = ctx.studyDigestBuild_(new Date('2026-12-09T09:05:00+09:00'));
  // 人が多い日（同じ人を2回ならべる）
  b.rows = [].concat(b.rows, b.rows);
  const html = ctx.studyDigestHtml_(b);
  if (process.env.DEBUG) console.log(html.length, b.rows.length, html);
  assert.ok(html.length <= 3800, '4096字に収める');
  assert.ok(html.includes('（長いので省きました）'));
  assert.ok(/❌ まちがえた問題 \d+問（長いので省きました）/.test(html), 'まちがえた問題が数だけになる');
  assert.ok(html.includes('🤔 「わかりにくい」を押した問題（'), '「わかりにくい」は、まだ残る（削るのはまちがえた問題が先）');
  // もっと多い日（4回）＝「わかりにくい」も数だけ。それでも収める
  b.rows = [].concat(b.rows, b.rows);
  const h2 = ctx.studyDigestHtml_(b);
  assert.ok(h2.length <= 3800 && h2.includes('🤔 「わかりにくい」 '));
});

test('ふりかえりの取りこぼし防止：まとめを3回送れなかった朝・ふりかえりを作れなかった朝は、ふりかえりだけ別に1通（1回だけ）', () => {
  // まとめが送れない（学習・日報どちらも失敗）→ 3回であきらめ → ふりかえりだけ単独で
  const a = makeCtx(Object.assign(sampleWrong(), { props: { STUDY_TOPIC_ID: '55', TRAINING_FEEDBACK_ON: '1', TRAINING_FB_LAST_REVIEW: '2026-12-06' } }));
  a.ctx.maybeSendTrainingFeedback_();
  let fail = true;
  a.ctx.sendMessage = (bot, chatId, text, o) => { a.sent.push({ chatId, text, o }); return { ok: !fail }; };
  for (let i = 0; i < 3; i++) a.ctx.maybeSendStudyDigest_();
  fail = false;
  a.ctx.maybeSendStudyDigest_(); a.ctx.maybeSendStudyDigest_();
  const alone = a.sent.filter((s) => s.text.includes('日ごとのふりかえり</b>（12/7〜12/9）') && !s.text.includes('学習のようす'));
  assert.equal(alone.length, 1, 'ふりかえりだけの1通');
  // ふりかえりを作るところで落ちる → まとめは送る・ふりかえりは別に1通
  const b = makeCtx(Object.assign(sampleWrong(), { props: { STUDY_TOPIC_ID: '55', TRAINING_FEEDBACK_ON: '1', TRAINING_FB_LAST_REVIEW: '2026-12-06' } }));
  b.ctx.maybeSendTrainingFeedback_();
  vm.runInContext('studyDigestReview_ = function () { throw new Error("boom"); };', b.ctx);
  b.ctx.maybeSendStudyDigest_();
  const g = b.sent.filter((s) => s.chatId === '-100999');
  assert.equal(g.length, 2);
  assert.ok(g[0].text.includes('学習のようす') && !g[0].text.includes('🗓'));
  assert.ok(g[1].text.includes('ふりかえり'));
});

test('ふりかえり側が途中で止まった朝も、まとめが印を付ける（次の朝にまた入れない）', () => {
  const a = makeCtx(Object.assign(sampleWrong(), { props: { STUDY_TOPIC_ID: '55', TRAINING_FEEDBACK_ON: '1', TRAINING_FB_LAST_REVIEW: '2026-12-06' } }));
  a.ctx.maybeSendStudyDigest_();   // ふりかえり側は動かなかった
  assert.equal(a.props.TRAINING_FB_LAST_REVIEW, '2026-12-09');
  assert.ok(a.sent[0].text.includes('🗓'));
});

test('まとめの中のふりかえりにも、DOJO がメインの人は DOJO の日数・分が出る（やっていない時も）', () => {
  const props = () => ({ STUDY_TOPIC_ID: '55', TRAINING_FEEDBACK_ON: '1', TRAINING_FB_LAST_REVIEW: '2026-12-06' });
  const s = Object.assign(sample(), { dojo: true, props: props() }); s.recs.push(...dojoRecs());
  let h = makeCtx(s).ctx.studyDigestSend_(new Date('2026-12-09T09:05:00+09:00'), true);
  assert.ok(h.includes('🥋 DOJO：3分やりました') && h.includes('・はる：やった日 1/3日・🥋 DOJO 1日・3分・2問（正解 1）'), h);
  const n = Object.assign(sample(), { dojo: true, props: props() });
  h = makeCtx(n).ctx.studyDigestSend_(new Date('2026-12-09T09:05:00+09:00'), true);
  assert.ok(h.includes('・はる：🥋 DOJO やっていません（ほかの記録もなし）') && h.includes('・そら：記録なし'), h);
});

test('休暇中の人：「休暇中」とだけ出す・「記録なし」も ⚠️ も出さない／ほかの人は今までどおり', () => {
  const { ctx } = makeCtx(Object.assign(sample(), { leave: ['STAFF-008'] }));
  const html = ctx.studyDigestSend_(new Date('2026-12-09T09:05:00+09:00'), true);
  if (process.env.SAMPLE) console.log(html);
  const s = html.split('👤')[3];
  assert.ok(s.includes('そら') && s.includes('目標 N4') && s.includes('🌴 休暇中'));
  assert.ok(!s.includes('記録なし') && !s.includes('NYUMON') && !s.includes('そら：'), s);
  assert.ok(html.includes('はる：この14日、記録がありません') && !html.split('👤')[1].includes('休暇中'), 'ほかの人の ⚠️ はそのまま');
});

test('休暇中でも、やった日はふつうに出す（休暇中の印は付ける）・⚠️ は付けない', () => {
  const { ctx } = makeCtx(Object.assign(sample(), { leave: ['STAFF-006'] }));
  const a = ctx.studyDigestSend_(new Date('2026-12-09T09:05:00+09:00'), true).split('👤')[2];
  assert.ok(a.includes('🌴 休暇中') && a.includes('アプリ 12分') && a.includes('NYUMON：3分'));
});

test('休暇中：3日ごとのふりかえりでも「休暇中」・日報のトピックへ送る別の1通でも同じ', () => {
  const a = makeCtx(Object.assign(sampleWrong(), { leave: ['STAFF-008'], props: { STUDY_TOPIC_ID: '55', TRAINING_FEEDBACK_ON: '1', TRAINING_FB_LAST_REVIEW: '2026-12-06' } }));
  a.ctx.maybeSendStudyDigest_();
  assert.ok(a.sent[0].text.includes('・そら：🌴 休暇中') && !a.sent[0].text.includes('・そら：記録なし'));
  const d = makeCtx(Object.assign(sampleWrong(), { leave: ['STAFF-008'], props: { TRAINING_FEEDBACK_ON: '1', TRAINING_FB_LAST_REVIEW: '2026-12-06' } }));
  d.ctx.maybeSendTrainingFeedback_();
  assert.ok(d.sent.some((s) => s.chatId === '-100999' && s.text.includes('<b>そら</b>：🌴 休暇中')));
});

test('名簿のキャッシュ：古い版（休暇中が入っていない形）が残っていても、それを使わない', () => {
  const old = JSON.stringify({ 3: { staffId: 'STAFF-008', name: 'そら', active: true, teach: false, dojo: false } });
  const { ctx } = makeCtx(Object.assign(sample(), { leave: ['STAFF-008'], cache: { trn_people: old } }));
  const html = ctx.studyDigestSend_(new Date('2026-12-09T09:05:00+09:00'), true);
  assert.ok(html.includes('はる') && html.split('👤')[3].includes('🌴 休暇中'));
});
