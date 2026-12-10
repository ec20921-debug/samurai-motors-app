/**
 * v7-operations: 教育アプリ（NYUMON・DOJO）を「さわらなくなって20分」で「学習」トピックへ1通（TrainingDone.gs・2026-12-10）
 *
 * 実行: node --test "tests/*.test.js"   （見本の文面を見る: SAMPLE=1 node --test tests/ops_training_done.test.js）
 *
 *   - 記録を受けると「いまの回」の最初と最後が残る（受け口 training_log を通して確かめる）
 *   - 使った時刻と届いた時刻の両方から20分たったら1通。まだ使っている・まとめて遅れて届く間は送らない
 *   - 同じ回は1回だけ。遅れて届いた古い記録で新しい回にしない。開いただけの回は送らない
 *   - 送れなければ3回まで。止める・文面だけ見る
 * 名前は架空。番号・スタッフID も架空（実在のスタッフの記録は使わない）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const OPS = path.join(__dirname, '..', 'v7-operations');
const HEAD = ['受信日時', '番号', 'スタッフID', '種類', '対象', '起きた日時', '版', '言語', '記録ID'];

function fmt(d, tz, f) {
  const p = {};
  new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
    .formatToParts(d).forEach((x) => { p[x.type] = x.value; });
  if (p.hour === '24') p.hour = '00';
  return f.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day).replace('HH', p.hour).replace(/\bH\b/, String(Number(p.hour))).replace('mm', p.minute).replace('ss', p.second);
}
class Sheet {
  constructor(rows) { this.rows = rows; }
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

function makeCtx(opts) {
  opts = opts || {};
  const props = Object.assign({ STUDY_TOPIC_ID: '55', TRAINING_LINK_SECRET: 'test-secret' }, opts.props || {});
  const sheets = {
    '人': new Sheet([['番号', 'スタッフID', '名前', '有効', '教える人', 'メモ', 'DOJO'], ['1', 'STAFF-901', 'はる', 'TRUE', 'TRUE', '', 'TRUE'], ['3', 'STAFF-903', 'そら', 'TRUE', '', '', '']]),
    '記録': new Sheet([HEAD])
  };
  const sent = [], logs = [];
  const state = { now: new Date(opts.now || '2026-12-10T08:00:00+07:00'), lockBusy: false };
  const RealDate = Date;
  class FakeDate extends RealDate { constructor(...a) { if (a.length) super(...a); else super(state.now.getTime()); } static now() { return state.now.getTime(); } }
  const ctx = {
    Date: FakeDate, console, BOT_TYPE: { INTERNAL: 'internal' }, OPS_TZ: 'Asia/Phnom_Penh',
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
    LanguageApp: { translate: (t) => (opts.noTranslate ? t : 'やく:' + t) },
    LockService: { getScriptLock: () => ({ tryLock: () => !state.lockBusy, waitLock: () => {}, releaseLock: () => {} }) },
    SpreadsheetApp: { openById: () => ({ getSheetByName: (n) => sheets[n] || null }) },
    findStaffById: (id) => ({ staffId: id, nameJp: id }),
    getConfig: () => ({ adminGroupId: '-100999', adminDailyReportThreadId: '77' }),
    sendMessage: (bot, chatId, text, o) => { sent.push({ bot, chatId, text, o }); return { ok: !(opts.failThreads || []).includes(String(o.message_thread_id)) }; },
    callTelegramApi: () => ({ ok: true })
  };
  vm.createContext(ctx);
  ['TrainingLog.gs', 'TrainingFeedback.gs', 'StudyDigest.gs', 'TrainingDone.gs'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(OPS, f), 'utf8'), ctx, { filename: f }));
  const key = (no) => ctx.trainingKey_(no);
  // アプリからの送信（受け口 training_log を通す）
  const send = (no, events, v) => ctx.trainingLog_({ s: no, k: key(no), v: v || '0.27', lang: 'km', events });
  const at = (hm) => new RealDate('2026-12-10T' + hm + ':00+07:00').toISOString();
  const tick = (hm) => { state.now = new RealDate('2026-12-10T' + hm + ':00+07:00'); return ctx.maybeSendTrainingDone_(); };
  return { ctx, sent, logs, props, state, sheets, send, at, tick };
}
// 1分ごとの印を from〜to まで
const minutes = (t, from, to) => { const out = []; for (let m = from; m <= to; m++) out.push({ type: 'view', ref: 'TIME-1m', at: t.at('08:' + String(m).padStart(2, '0')) }); return out; };

test('使っている間は送らない。最後の印と最後に届いた時から20分で1通（NYUMON・時間・問題）', () => {
  const t = makeCtx();
  t.state.now = new Date('2026-12-10T08:05:00+07:00');
  assert.equal(t.send('3', minutes(t, 0, 4).concat([{ type: 'correct', ref: 'Q-1', at: t.at('08:02') }, { type: 'incorrect', ref: 'Q-2', at: t.at('08:03') }])).ok, true);
  t.state.now = new Date('2026-12-10T08:12:00+07:00');
  t.send('3', minutes(t, 5, 11).concat([{ type: 'retry_correct', ref: 'Q-2', at: t.at('08:10') }]));
  assert.equal(t.tick('08:30').length, 0, '最後の印 8:11・届いたのは 8:12 → 8:30 はまだ');
  const out = t.tick('08:32');
  assert.equal(out.length, 1);
  if (process.env.SAMPLE) console.log(out[0]);
  const m = t.sent[0];
  assert.equal(m.o.message_thread_id, 55);
  assert.ok(m.text.includes('<b>そら</b>が、NYUMON を終えました'));
  assert.ok(m.text.includes('12/10（木） 8:00〜8:11'));
  assert.ok(m.text.includes('🧽 12分・3問（正解 2）'));
  assert.equal(t.tick('08:33').length, 0, '同じ回は1回だけ');
  assert.equal(t.sent.length, 1);
});

test('まとめて遅れて届く間（使った時刻は新しい）は送らない', () => {
  const t = makeCtx();
  t.state.now = new Date('2026-12-10T08:03:00+07:00');
  t.send('3', minutes(t, 0, 2));
  // 8:03〜8:14 に使っていたが、アプリが 8:14 にまとめて送った
  t.state.now = new Date('2026-12-10T08:14:00+07:00');
  t.send('3', minutes(t, 3, 13));
  assert.equal(t.tick('08:23').length, 0);
  assert.equal(t.tick('08:30').length, 0, '最後の印 8:13 から 20分たっていない');
  assert.equal(t.tick('08:34').length, 1);
  assert.ok(t.sent[0].text.includes('14分'));
});

test('DOJO：本番テストの点・テストを終えた・アイデアは訳つき（HTML として通さない）', () => {
  const t = makeCtx();
  t.state.now = new Date('2026-12-10T08:10:00+07:00');
  const ev = minutes(t, 0, 9).concat([
    { type: 'exam_correct', ref: 'DB-1', at: t.at('08:04') }, { type: 'exam_correct', ref: 'DB-2', at: t.at('08:05') }, { type: 'exam_incorrect', ref: 'DB-3', at: t.at('08:06') },
    { type: 'exam_done', ref: 'DOJO-GLASS', at: t.at('08:07') }, { type: 'idea', ref: '<b>ល្អ</b>', at: t.at('08:08') }, { type: 'unclear', ref: 'DB-3', at: t.at('08:08') }
  ]);
  t.send('1', ev, 'dojo-0.13');
  const out = t.tick('08:30');
  assert.equal(out.length, 1);
  if (process.env.SAMPLE) console.log(out[0]);
  const x = t.sent[0].text;
  assert.ok(x.includes('<b>はる</b>が、DOJO を終えました'));
  assert.ok(x.includes('🥋 10分・本番テスト 2/3'));
  assert.ok(x.includes('🏁 テストを最後まで終えました'));
  assert.ok(x.includes('「わかりにくい」1件'));
  assert.ok(x.includes('💡 アイデア：&lt;b&gt;ល្អ&lt;/b&gt;') && x.includes('（訳）やく:&lt;b&gt;'));
});

test('開いただけ（1分・問題なし）は送らずに済みにする。次に使った回はまた数える', () => {
  const t = makeCtx();
  t.state.now = new Date('2026-12-10T08:01:00+07:00');
  t.send('3', [{ type: 'view', ref: 'PAGE-home', at: t.at('08:00') }, { type: 'view', ref: 'TIME-1m', at: t.at('08:01') }]);
  assert.equal(t.tick('08:25').length, 0);
  assert.equal(t.sent.length, 0);
  assert.equal(JSON.parse(t.props.TRN_SESSION_3).sent, true);
  t.state.now = new Date('2026-12-10T08:40:00+07:00');
  t.send('3', minutes(t, 30, 39));
  assert.equal(t.tick('09:00').length, 1);
  assert.ok(t.sent[0].text.includes('8:30〜8:39') && t.sent[0].text.includes('10分'), '前の回の分は入らない');
});

test('送ったあとに遅れて届いた古い記録では、新しい回にしない', () => {
  const t = makeCtx();
  t.state.now = new Date('2026-12-10T08:06:00+07:00');
  t.send('3', minutes(t, 0, 5));
  assert.equal(t.tick('08:26').length, 1);
  t.state.now = new Date('2026-12-10T08:30:00+07:00');
  t.send('3', [{ type: 'correct', ref: 'Q-9', at: t.at('08:04') }]);   // 8:04 の分が今ごろ届いた
  assert.equal(JSON.parse(t.props.TRN_SESSION_3).sent, true);
  assert.equal(t.tick('08:55').length, 0);
  assert.equal(t.sent.length, 1);
});

test('2人が別々に終えたら、それぞれ1通', () => {
  const t = makeCtx();
  t.state.now = new Date('2026-12-10T08:06:00+07:00');
  t.send('3', minutes(t, 0, 5));
  t.send('1', minutes(t, 1, 4), 'dojo-0.13');
  assert.equal(t.tick('08:26').length, 2);
  assert.ok(t.sent.some((m) => m.text.includes('そら')) && t.sent.some((m) => m.text.includes('はる')));
});

test('「学習」トピックへ送れなければ日報のトピックへ。どちらもだめなら3回でやめる（朝のまとめには出る）', () => {
  const a = makeCtx({ failThreads: ['55'] });
  a.state.now = new Date('2026-12-10T08:06:00+07:00');
  a.send('3', minutes(a, 0, 5));
  assert.equal(a.tick('08:26').length, 1);
  assert.deepEqual(a.sent.map((m) => m.o.message_thread_id), [55, 77]);
  const b = makeCtx({ failThreads: ['55', '77'] });
  b.state.now = new Date('2026-12-10T08:06:00+07:00');
  b.send('3', minutes(b, 0, 5));
  b.tick('08:26'); assert.equal(JSON.parse(b.props.TRN_SESSION_3).sent, false);
  b.tick('08:27'); assert.equal(JSON.parse(b.props.TRN_SESSION_3).sent, false);
  b.tick('08:28'); assert.equal(JSON.parse(b.props.TRN_SESSION_3).sent, true);
  b.tick('08:29');
  assert.equal(b.sent.length, 6, '3回 × 2つのトピック');
});

test('ロックが取れない時は送らず、次の1分で送る', () => {
  const t = makeCtx();
  t.state.now = new Date('2026-12-10T08:06:00+07:00');
  t.send('3', minutes(t, 0, 5));
  t.state.lockBusy = true;
  assert.equal(t.tick('08:26').length, 0);
  t.state.lockBusy = false;
  assert.equal(t.tick('08:27').length, 1);
});

test('止める（TRAINING_DONE_ON=0）・文面だけ見る（送らない・印も付けない）・待つ回が無ければシートを読まない', () => {
  const a = makeCtx({ props: { TRAINING_DONE_ON: '0' } });
  a.state.now = new Date('2026-12-10T08:06:00+07:00');
  a.send('3', minutes(a, 0, 5));
  assert.equal(a.tick('08:26').length, 0);
  assert.equal(a.sent.length, 0);
  const b = makeCtx();
  b.state.now = new Date('2026-12-10T08:06:00+07:00');
  b.send('3', minutes(b, 0, 5));
  b.state.now = new Date('2026-12-10T08:26:00+07:00');
  const r = b.ctx.maybeSendTrainingDone_(b.state.now.getTime(), true);
  assert.equal(r.length, 1); assert.ok(r[0].includes('NYUMON を終えました'));
  assert.equal(b.sent.length, 0);
  assert.equal(JSON.parse(b.props.TRN_SESSION_3).sent, false);
  const c = makeCtx();
  c.ctx.trainingSs_ = () => { throw new Error('読んではいけない'); };
  assert.deepEqual(Array.from(c.tick('08:26')), []);
});

test('鍵の合わない送信・ほかの人の番号の記録では、回が始まらない', () => {
  const t = makeCtx();
  t.state.now = new Date('2026-12-10T08:06:00+07:00');
  assert.equal(t.ctx.trainingLog_({ s: '3', k: '0'.repeat(24), events: minutes(t, 0, 5) }).ok, false);
  t.send('3', minutes(t, 0, 5).map((e) => Object.assign({ s: '1' }, e)));
  assert.equal(t.props.TRN_SESSION_3, undefined);
  assert.equal(t.props.TRN_SESSION_1, undefined);
});

test('ひとことが長くて記号だらけでも、1通の長さをこえない', () => {
  const t = makeCtx({ noTranslate: true });
  t.state.now = new Date('2026-12-10T08:06:00+07:00');
  t.send('3', minutes(t, 0, 5).concat([1, 2, 3].map((i) => ({ type: 'today', ref: '<&'.repeat(250) + i, at: t.at('08:0' + i) }))));
  assert.equal(t.tick('08:26').length, 1);
  assert.ok(t.sent[0].text.length < 3800);
  assert.ok(t.sent[0].text.includes('本人の書いたこと 3件'));
});

test('NYUMON の本番テスト：正解の印が無ければ点にせず「まちがい」の数だけ', () => {
  const t = makeCtx();
  t.state.now = new Date('2026-12-10T08:06:00+07:00');
  t.send('3', minutes(t, 0, 5).concat([{ type: 'exam_incorrect', ref: 'Q-9', at: t.at('08:03') }, { type: 'exam_done', ref: 'NYUMON-FINAL', at: t.at('08:05') }]));
  assert.equal(t.tick('08:26').length, 1);
  assert.ok(t.sent[0].text.includes('本番テストのまちがい 1問') && !t.sent[0].text.includes('0/1'));
  assert.ok(t.sent[0].text.includes('20分さわっていません'));
});

test('途中で16分休んでも1回の勉強として1通（20分で区切る）', () => {
  const t = makeCtx();
  t.state.now = new Date('2026-12-10T08:05:00+07:00');
  t.send('3', minutes(t, 0, 4));
  assert.equal(t.tick('08:20').length, 0, '8:04 から16分＝まだ区切らない');
  t.state.now = new Date('2026-12-10T08:30:00+07:00');
  t.send('3', minutes(t, 21, 29));
  assert.equal(t.tick('08:45').length, 0);
  assert.equal(t.tick('08:50').length, 1);
  assert.ok(t.sent[0].text.includes('8:00〜8:29') && t.sent[0].text.includes('14分'));
});

test('使った時刻は古くても、届いたばかりの間は送らない（あとから続きが届くかもしれない）', () => {
  const t = makeCtx();
  t.state.now = new Date('2026-12-10T08:30:00+07:00');
  t.send('3', minutes(t, 0, 5));   // 8:00〜8:05 の分が、8:30 にまとめて届いた
  assert.equal(t.tick('08:40').length, 0, '最後の印から35分・届いてから10分＝まだ');
  assert.equal(t.tick('08:50').length, 1, '届いてから20分で送る');
});

test('端末の時計が進んでいても、回が止まらない（5分以上先の記録は数えない・少し先は受けた時刻にそろえる）', () => {
  const t = makeCtx();
  t.state.now = new Date('2026-12-10T08:06:00+07:00');
  t.send('3', minutes(t, 0, 5).concat([{ type: 'view', ref: 'TIME-1m', at: t.at('10:00') }, { type: 'correct', ref: 'Q-1', at: t.at('08:08') }]));
  const s = JSON.parse(t.props.TRN_SESSION_3);
  assert.equal(s.last, new Date('2026-12-10T08:06:00+07:00').getTime(), '8:08 は受けた 8:06 にそろえる・10:00 は数えない');
  assert.equal(t.tick('08:26').length, 1);
  assert.ok(t.sent[0].text.includes('6分・1問'));
  t.state.now = new Date('2026-12-10T09:00:00+07:00');
  t.send('3', minutes(t, 50, 59));
  assert.equal(JSON.parse(t.props.TRN_SESSION_3).sent, false, '送ったあとも、次の正しい記録で新しい回になる');
});

test('送る直前に、回の中の時刻の遅れ記録が届いたら、今回は送らず読み直してから送る', () => {
  const t = makeCtx();
  t.state.now = new Date('2026-12-10T08:06:00+07:00');
  t.send('3', minutes(t, 0, 5));
  t.state.now = new Date('2026-12-10T08:26:00+07:00');
  const real = t.ctx.trainingDoneRecords_;
  t.ctx.trainingDoneRecords_ = function (no, a, b, n) {   // シートを読んでいる間に遅れ記録が届いた
    const out = real(no, a, b, n);
    t.ctx.trainingDoneRecords_ = real;
    t.send('3', [{ type: 'correct', ref: 'Q-5', at: t.at('08:03') }]);
    return out;
  };
  assert.equal(t.ctx.maybeSendTrainingDone_(t.state.now.getTime()).length, 0);
  assert.equal(t.tick('08:47').length, 1, '届いてから20分で送る');
  assert.ok(t.sent[0].text.includes('1問'), '遅れ記録も入る');
});

test('「わかりにくい」だけの短い回も送る。管理グループの設定が無い時は回数に数えず待つ', () => {
  const t = makeCtx();
  t.state.now = new Date('2026-12-10T08:01:00+07:00');
  t.send('3', [{ type: 'unclear', ref: 'Q-3', at: t.at('08:00') }]);
  t.ctx.getConfig = () => ({ adminGroupId: '', adminDailyReportThreadId: '77' });
  for (const hm of ['08:21', '08:22', '08:23', '08:24']) t.tick(hm);
  const s = JSON.parse(t.props.TRN_SESSION_3);
  assert.equal(s.sent, false); assert.equal(s.tries, 0);
  t.ctx.getConfig = () => ({ adminGroupId: '-100999', adminDailyReportThreadId: '77' });
  assert.equal(t.tick('08:25').length, 1);
  assert.ok(t.sent[0].text.includes('「わかりにくい」1件'));
});

test('見回りが止まっていた間に次の回が始まったら、くっつけずに区切る', () => {
  const t = makeCtx({ props: { TRAINING_DONE_ON: '0' } });
  t.state.now = new Date('2026-12-10T08:06:00+07:00');
  t.send('3', minutes(t, 0, 5));
  t.state.now = new Date('2026-12-10T08:50:00+07:00');
  t.send('3', minutes(t, 40, 49));
  const s = JSON.parse(t.props.TRN_SESSION_3);
  assert.equal(s.first, new Date('2026-12-10T08:40:00+07:00').getTime());
  t.props.TRAINING_DONE_ON = '1';
  assert.equal(t.tick('09:10').length, 1);
  assert.ok(t.sent[0].text.includes('8:40〜8:49'));
});

test('長いひとことは絵文字の途中で切らない', () => {
  const t = makeCtx({ noTranslate: true });
  t.state.now = new Date('2026-12-10T08:06:00+07:00');
  t.send('3', minutes(t, 0, 5).concat([{ type: 'today', ref: 'a'.repeat(299) + '😄😄', at: t.at('08:02') }]));
  t.tick('08:26');
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(t.sent[0].text));
});
