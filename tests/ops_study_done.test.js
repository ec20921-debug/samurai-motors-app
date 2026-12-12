/**
 * v7-operations: 日本語アプリの「今日はここまで」→「学習」トピックへすぐ1通（StudyDone.gs・2026-12-09）
 *
 * 実行: node --test "tests/*.test.js"   （見本の文面を見る: SAMPLE=1 node --test tests/ops_study_done.test.js）
 *
 *   - 受け取るのはスタッフID だけ。文面はその人の記録のシートから作る
 *   - 同じ「今日はここまで」は1回だけ・古い分は送らない・対象でない人は断る
 *   - 「学習」トピックへ。送れなければ日報のトピックへ送り直す。送れなかった時は印を付けない（次で送り直せる）
 * 名前は架空。スタッフID は TRAINING_NIHONGO_SHEETS_ と合わせるため本物の番号（実在のスタッフの記録は使わない）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const OPS = path.join(__dirname, '..', 'v7-operations');
const NH_A = '1ggs8knh6S1RCcQ2Sg-eqD_yTEPe2CxIu2hVoWzAhc9w', NH_B = '1yBs0y1bVw99LBRheXVDsPG1F0kpbDJ1opIa8l0JqvYQ';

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
}
const VOICE = ['日時', 'きもち', '項目', '本人のことば（原文）', '日本語訳（自動）', '今日の分', '返事・対応メモ（自由に）'];
const DAILY = ['日付', '勉強した分', '回答数', '正解数', '正答率', 'XP', 'ミッション(0-3)', 'ミッション達成', '現場で言えた', '連続日数', 'ランク', '更新'];
const SELF = ['記録した日時', '勉強した日', '分', 'やり方', '中身', 'メモ（原文）', '日本語訳（自動）', 'コース'];
const EXAM = ['日時', 'コース', '段階（N5 だけ）', '点', '問題数', '正答率'];
const PEOPLE_NH = [['番号', '名前', 'スタッフID', '登録スマホ', 'シートID（空＝このシート）', 'メモ', 'コース'], ['1', 'あおい', 'STAFF-006', 'dev-x', '', '', 'N5'], ['2', 'そら', 'STAFF-008', 'dev-y', NH_B, '', 'N4']];

function makeCtx(opts) {
  opts = opts || {};
  const books = opts.books || {};
  const props = Object.assign({ STUDY_TOPIC_ID: '55', STUDY_DONE_ON: '1' }, opts.props || {});   // 2026-12-12〜 既定は送らない。ここでは送る設定で確かめる
  const cacheMap = {};
  const sent = [], logs = [], locks = [];
  const state = { now: new Date(opts.now || '2026-12-09T16:02:00+07:00') };
  const RealDate = Date;
  class FakeDate extends RealDate { constructor(...a) { if (a.length) super(...a); else super(state.now.getTime()); } static now() { return state.now.getTime(); } }
  const ctx = {
    Date: FakeDate, console, BOT_TYPE: { INTERNAL: 'internal' },
    Logger: { log: (s) => logs.push(String(s)) }, Utilities: { formatDate: fmt },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; } }) },
    CacheService: { getScriptCache: () => ({ get: (k) => (opts.noCache ? null : cacheMap[k] || null), put: (k, v) => { cacheMap[k] = v; } }) },
    LanguageApp: { translate: (t) => t },
    LockService: { getScriptLock: () => ({ tryLock: (ms) => { locks.push(ms); return !opts.lockBusy; }, releaseLock: () => { locks.push('release'); } }) },
    SpreadsheetApp: { openById: (id) => {
      const b = books[id];
      if (b === 'ERROR') throw new Error('no access');
      const tabs = (id === NH_A ? [new Sheet('人', PEOPLE_NH)] : []).concat(b || []);
      locks.push('open');
      return { getSheets: () => tabs, getSheetByName: (n) => tabs.filter((s) => s.getName() === n)[0] || null, getSpreadsheetTimeZone: () => 'Asia/Tokyo' };   // シートの時刻帯がちがっても、プノンペンの時刻で出す
    } },
    findStaffById: (id) => ({ staffId: id, nameJp: id === 'STAFF-008' ? 'そら' : 'あおい' }),
    getConfig: () => ({ adminGroupId: '-100999', adminDailyReportThreadId: '77' }),
    sendMessage: (bot, chatId, text, o) => { sent.push({ bot, chatId, text, o }); return { ok: !(opts.failThreads || []).includes(String(o.message_thread_id)) }; },
    callTelegramApi: () => ({ ok: true })
  };
  vm.createContext(ctx);
  ['TrainingLog.gs', 'TrainingFeedback.gs', 'StudyDigest.gs', 'StudyDone.gs'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(OPS, f), 'utf8'), ctx, { filename: f }));
  return { ctx, sent, logs, props, state, cacheMap, locks };
}

// そら（N4）：12/9 16:01 に「今日はここまで」。アプリ27分・22問（正解16）・力だめし 6/12・自分の勉強 30分
function sample() {
  return { [NH_B]: [
    new Sheet('💬 そらさんの声', [VOICE, ['2026/12/08 20:10', '🙂 ふつう', '', '', '', '10分', ''], ['2026/12/09 16:01', '😄 たのしかった', '🤔 わからない所があった', '<b>ខ្ញុំ</b>', 'わたし', '23分', '']]),
    new Sheet('日別', [DAILY, ['2026-12-08', 10, 5, 4, 0.8, 50, 1, '', '', 1], ['2026-12-09', 27.3, 22, 16, 0.73, 260, 1, '', '○', 2]]),
    new Sheet('📚 自分の勉強', [SELF, ['2026/12/09 12:00', '2026-12-09', 30, '動画・YouTube、書く', '文法', '', '', 'N4'], ['2026/12/08 12:00', '2026-12-08', 99, '本', '', '', '', 'N4']]),
    new Sheet('📝 力だめし', [EXAM, ['2026/12/09 15:53', 'N4', '', 6, 12, 0.5], ['2026/12/08 15:00', 'N4', '', 1, 12, 0.08]])
  ] };
}

test('「今日はここまで」→ その日の分を記録のシートから作って「学習」トピックへ1通', () => {
  const { ctx, sent, props } = makeCtx({ books: sample() });
  const r = ctx.studyDone_({ staffId: 'STAFF-008', text: '来た文字は使わない' });
  assert.deepEqual(JSON.parse(JSON.stringify(r)), { ok: true, sent: true });
  assert.equal(sent.length, 1);
  const m = sent[0];
  if (process.env.SAMPLE) console.log(m.text);
  assert.equal(m.chatId, '-100999');
  assert.equal(m.o.message_thread_id, 55);
  assert.ok(m.text.includes('<b>そら</b>（目標 N4）が、今日の日本語を終えました'));
  assert.ok(m.text.includes('12/9（水） 16:01'));
  assert.ok(m.text.includes('アプリ 27分・22問（正解 16）・力だめし 6/12'), 'その日の分だけ（前の日の力だめしは出さない）');
  assert.ok(m.text.includes('自分の勉強 30分（動画・YouTube・書く）'));
  assert.ok(m.text.includes('きもち：😄 たのしかった') && m.text.includes('項目：🤔 わからない所があった'));
  assert.ok(m.text.includes('ひとこと：&lt;b&gt;ខ្ញុំ&lt;/b&gt;') && m.text.includes('日本語訳（自動）：わたし'), 'シートの文字は HTML として通さない');
  assert.ok(m.text.includes('2日つづけています'));
  assert.ok(!m.text.includes('来た文字'));
  assert.equal(props['STUDY_DONE_LAST_STAFF-008'], '2026-12-09 16:01#3', '印＝日時と行の番号');
});

test('同じ「今日はここまで」は1回だけ。新しいのが来たらまた送る', () => {
  const books = sample();
  const { ctx, sent } = makeCtx({ books, noCache: true });
  assert.equal(ctx.studyDone_({ staffId: 'STAFF-008' }).sent, true);
  const again = ctx.studyDone_({ staffId: 'STAFF-008' });
  assert.equal(again.sent, false); assert.equal(again.why, 'same');
  books[NH_B][0].rows.push(['2026/12/09 16:02', '😓 むずかしかった', '', '', '', '28分', '']);
  assert.equal(ctx.studyDone_({ staffId: 'STAFF-008' }).sent, true);
  assert.equal(sent.length, 2);
});

test('同じ分にもう1回押しても、行がちがえば別の1件として送る', () => {
  const books = sample();
  const { ctx, sent } = makeCtx({ books });
  assert.equal(ctx.studyDone_({ staffId: 'STAFF-008' }).sent, true);
  books[NH_B][0].rows.push(['2026/12/09 16:01', '🙂 ふつう', '', '', '', '23分', '']);
  assert.equal(ctx.studyDone_({ staffId: 'STAFF-008' }).sent, true);
  assert.equal(sent.length, 2);
});

test('シートを読むのはロックの外。ロックが取れなければ送らず、印も付けない（次で送れる）', () => {
  const a = makeCtx({ books: sample() });
  a.ctx.studyDone_({ staffId: 'STAFF-008' });
  const firstLock = a.locks.findIndex((x) => typeof x === 'number');
  assert.ok(a.locks.lastIndexOf('open') < firstLock, 'シートを開くのは全部ロックの前');
  assert.equal(a.locks[firstLock], 5000);
  assert.equal(a.locks[a.locks.length - 1], 'release');
  const b = makeCtx({ books: sample(), lockBusy: true });
  assert.equal(b.ctx.studyDone_({ staffId: 'STAFF-008' }).why, 'busy');
  assert.equal(b.sent.length, 0);
  assert.equal(b.props['STUDY_DONE_LAST_STAFF-008'], undefined);
});

test('何も送らない呼び出しが続いても、そのあとの本物の1件は送る（先に来た呼び出しで止めない）', () => {
  const books = sample();
  const { ctx, sent } = makeCtx({ books });
  assert.equal(ctx.studyDone_({ staffId: 'STAFF-008' }).sent, true);
  for (let i = 0; i < 5; i++) assert.equal(ctx.studyDone_({ staffId: 'STAFF-008' }).why, 'same');
  books[NH_B][0].rows.push(['2026/12/09 16:02', '😓 むずかしかった', '', '', '', '28分', '']);
  assert.equal(ctx.studyDone_({ staffId: 'STAFF-008' }).sent, true);
  assert.equal(sent.length, 2);
});

test('ひとことが長くて記号だらけでも、1通の長さをこえない（ひとことを省いて送る）', () => {
  const books = sample();
  books[NH_B][0].rows.push(['2026/12/09 16:03', '🙂 ふつう', '', '<'.repeat(400), '&'.repeat(600), '28分', '']);
  const { ctx, sent } = makeCtx({ books });
  assert.equal(ctx.studyDone_({ staffId: 'STAFF-008' }).sent, true);
  assert.ok(sent[0].text.length < 3800);
  assert.ok(sent[0].text.includes('ひとこと：（長いので') && sent[0].text.includes('アプリ 27分'));
});

test('古い分（24時間より前）・声が無い人は送らない', () => {
  const a = makeCtx({ books: sample(), now: '2026-12-10T16:02:00+07:00' });
  assert.equal(a.ctx.studyDone_({ staffId: 'STAFF-008' }).why, 'old');
  assert.equal(a.sent.length, 0);
  const b = makeCtx({ books: { [NH_A]: [new Sheet('💬 ナビン君の声', [VOICE]), new Sheet('日別', [DAILY])] } });
  assert.equal(b.ctx.studyDone_({ staffId: 'STAFF-006' }).why, 'none');
  assert.equal(b.sent.length, 0);
});

test('対象でない人・形のちがう ID は断る（シートを開かない）', () => {
  const { ctx, sent } = makeCtx({ books: { [NH_A]: 'ERROR', [NH_B]: 'ERROR' } });
  ['STAFF-999', '', 'x', '=1+1', null].forEach((id) => {
    const r = ctx.studyDone_({ staffId: id });
    assert.equal(r.ok, false); assert.equal(r.error, 'STAFF');
  });
  assert.equal(ctx.studyDone_(null).error, 'STAFF');
  assert.equal(sent.length, 0);
});

test('シートを読めない時は SERVER を返して送らない', () => {
  const { ctx, sent } = makeCtx({ books: { [NH_B]: 'ERROR' } });
  const r = ctx.studyDone_({ staffId: 'STAFF-008' });
  assert.equal(r.ok, false); assert.equal(r.error, 'SERVER');
  assert.equal(sent.length, 0);
});

test('「学習」トピックへ送れなければ日報のトピックへ。どちらもだめなら印を付けない', () => {
  const a = makeCtx({ books: sample(), failThreads: ['55'] });
  assert.equal(a.ctx.studyDone_({ staffId: 'STAFF-008' }).sent, true);
  assert.deepEqual(a.sent.map((m) => m.o.message_thread_id), [55, 77]);
  const b = makeCtx({ books: sample(), failThreads: ['55', '77'], noCache: true });
  assert.equal(b.ctx.studyDone_({ staffId: 'STAFF-008' }).why, 'send');
  assert.equal(b.props['STUDY_DONE_LAST_STAFF-008'], undefined);
});

test('止める（STUDY_DONE_ON=0）・文面だけ見る（送らない・印も付けない）', () => {
  const a = makeCtx({ books: sample(), props: { STUDY_DONE_ON: '0' } });
  assert.equal(a.ctx.studyDone_({ staffId: 'STAFF-008' }).why, 'off');
  assert.equal(a.sent.length, 0);
  const b = makeCtx({ books: sample() });
  const r = b.ctx.studyDone_({ staffId: 'STAFF-008' }, true);
  assert.ok(r.html.includes('今日の日本語を終えました'));
  assert.equal(b.sent.length, 0);
  assert.equal(b.props['STUDY_DONE_LAST_STAFF-008'], undefined);
  assert.equal(b.ctx.studyDone_({ staffId: 'STAFF-008' }).sent, true, '見たあとでも本番の1通は送れる');
});

test('日別に行が無い時は、声の「今日の分」を使う', () => {
  const books = { [NH_B]: [new Sheet('💬 そらさんの声', [VOICE, ['2026/12/09 16:01', '🙂 ふつう', '', '', '', '23分', '']])] };
  const { ctx, sent } = makeCtx({ books });
  assert.equal(ctx.studyDone_({ staffId: 'STAFF-008' }).sent, true);
  assert.ok(sent[0].text.includes('アプリ 23分'));
  assert.ok(!sent[0].text.includes('つづけています'));
});
