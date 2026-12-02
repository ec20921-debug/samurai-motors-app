/**
 * v7-operations: 出勤・退勤が届いていない時の知らせ（AttendanceWatch.gs・2026-12-02）
 *              ＋ 出勤・退勤の送信の様子のメモ（AttendanceManager.gs punchSendTryNote_）
 *
 * 実行: node --test "tests/*.test.js"
 * シート・設定・送信・キャッシュはスタブ（本番には触れない）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const OPS = path.join(__dirname, '..', 'v7-operations');

// プノンペン（UTC+7）の時刻で Date を作る
function pp(dateStr, hm) { return new Date(dateStr + 'T' + hm + ':00+07:00'); }

function fmt(d, tz, f) {
  const off = tz === 'Asia/Tokyo' ? 9 : 7;
  const x = new Date(d.getTime() + off * 3600000);
  const p2 = (n) => String(n).padStart(2, '0');
  const ymd = x.getUTCFullYear() + '-' + p2(x.getUTCMonth() + 1) + '-' + p2(x.getUTCDate());
  const hm = p2(x.getUTCHours()) + ':' + p2(x.getUTCMinutes());
  if (f === 'HH:mm') return hm;
  if (f === 'yyyy-MM-dd') return ymd;
  if (f === 'MM/dd HH:mm') return ymd.slice(5).replace('-', '/') + ' ' + hm;
  throw new Error('fmt ' + f);
}

const STAFF = [
  { staffId: 'STAFF-001', chatId: '111', nameJp: 'ロン', role: 'field' },
  { staffId: 'STAFF-006', chatId: '222', nameJp: 'ナビン', role: 'field' },   // 出勤を一度も使っていない
  { staffId: 'STAFF-003', chatId: '333', nameJp: '鈴木', role: 'admin' }
];
const HEAD = ['日付', 'スタッフID', '氏名(JP)', 'Chat ID', '出勤時刻', '退勤時刻'];

function makeCtx(opts) {
  opts = Object.assign({ rows: [], sendOk: true }, opts || {});
  const sent = [];
  const store = {};
  let reads = 0;
  const ctx = {
    console,
    Logger: { log: () => {} },
    OPS_TZ: 'Asia/Phnom_Penh',
    BOT_TYPE: { INTERNAL: 'internal' },
    SHEET_NAMES: { ATTENDANCE: '勤怠記録' },
    Utilities: { formatDate: fmt },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    getConfig: () => ({ adminGroupId: '-100', attendanceTopicId: '55' }),
    getActiveStaff: () => STAFF,
    getHeaders: () => HEAD,
    getSheet: () => ({
      getLastRow: () => opts.rows.length + 1,
      getRange: (r, c, n) => { reads++; return { getValues: () => opts.rows.slice(r - 2, r - 2 + n) }; }
    }),
    formatDateCell_: (v) => String(v || ''),
    formatTimeCell_: (v) => String(v || ''),
    sendMessage: (bot, chatId, text, o) => { sent.push({ bot, chatId, text, o }); return { ok: opts.sendOk }; },
    CacheService: { getScriptCache: () => ({
      get: (k) => store[k] || null, put: (k, v) => { store[k] = v; }, remove: (k) => { delete store[k]; }
    }) }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(OPS, 'AttendanceWatch.gs'), 'utf8'), ctx, { filename: 'AttendanceWatch.gs' });
  return { ctx, sent, store, reads: () => reads };
}

// 12/2 は水曜。同じ曜日（11/18）にも出勤がある＝水曜は決まった休みではない
const PAST = [
  ['2026-11-18', 'STAFF-001', 'ロン', '111', '08:38', ''],
  ['2026-11-30', 'STAFF-001', 'ロン', '111', '08:53', ''],
  ['2026-12-01', 'STAFF-001', 'ロン', '111', '08:55', '18:02']
];

test('09:30 に今日の出勤が無い → 勤怠トピックへ1回だけ知らせる（ふだん出勤している人だけ）', () => {
  const { ctx, sent } = makeCtx({ rows: PAST });
  assert.equal(ctx.attendanceWatch_(pp('2026-12-02', '09:30')), 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].bot, 'internal');
  assert.equal(sent[0].chatId, '-100');
  assert.equal(sent[0].o.message_thread_id, 55);
  assert.match(sent[0].text, /出勤がまだ届いていません/);
  assert.match(sent[0].text, /ロン/);
  assert.match(sent[0].text, /プノンペン 09:30（日本 11:30）/);
  assert.match(sent[0].text, /お休みの日なら/);
  assert.doesNotMatch(sent[0].text, /ナビン|鈴木/);
  // 次の1分では出さない
  assert.equal(ctx.attendanceWatch_(pp('2026-12-02', '09:31')), 0);
  assert.equal(sent.length, 1);
});

test('窓の外（09:29・12:00・20:29・23:30）はシートを読まずに戻る', () => {
  const t = makeCtx({ rows: PAST });
  ['09:29', '12:00', '20:29', '23:30', '03:00'].forEach((hm) => assert.equal(t.ctx.attendanceWatch_(pp('2026-12-02', hm)), 0));
  assert.equal(t.reads(), 0);
  assert.equal(t.sent.length, 0);
});

test('今日の出勤が届いていれば知らせず、しばらくシートを読まない', () => {
  const rows = PAST.concat([['2026-12-02', 'STAFF-001', 'ロン', '111', '08:50', '']]);
  const t = makeCtx({ rows });
  assert.equal(t.ctx.attendanceWatch_(pp('2026-12-02', '09:30')), 0);
  const r1 = t.reads();
  assert.equal(t.ctx.attendanceWatch_(pp('2026-12-02', '09:31')), 0);
  assert.equal(t.reads(), r1);
  assert.equal(t.sent.length, 0);
});

test('直近14日に出勤が無い人（長いお休み・まだ使っていない人）には知らせない', () => {
  const old = [['2026-11-11', 'STAFF-001', 'ロン', '111', '08:53', '18:00']];
  const t = makeCtx({ rows: old });
  assert.equal(t.ctx.attendanceWatch_(pp('2026-12-02', '10:00')), 0);
  assert.equal(t.sent.length, 0);
});

test('20:30 に出勤はあって退勤が無い → 退勤の知らせ（出勤時刻つき）', () => {
  const rows = PAST.concat([['2026-12-02', 'STAFF-001', 'ロン', '111', '08:50', '']]);
  const t = makeCtx({ rows });
  assert.equal(t.ctx.attendanceWatch_(pp('2026-12-02', '20:30')), 1);
  assert.match(t.sent[0].text, /退勤がまだ届いていません/);
  assert.match(t.sent[0].text, /ロン（出勤 08:50）/);
  assert.match(t.sent[0].text, /未送信/);
});

test('退勤の窓: 退勤まで届いている・出勤も無い（お休み）日は知らせない', () => {
  const done = PAST.concat([['2026-12-02', 'STAFF-001', 'ロン', '111', '08:50', '18:10']]);
  assert.equal(makeCtx({ rows: done }).ctx.attendanceWatch_(pp('2026-12-02', '21:00')), 0);
  assert.equal(makeCtx({ rows: PAST }).ctx.attendanceWatch_(pp('2026-12-02', '21:00')), 0);
});

test('送れなかった時は印を外し、10分は送り直さない', () => {
  const t = makeCtx({ rows: PAST, sendOk: false });
  assert.equal(t.ctx.attendanceWatch_(pp('2026-12-02', '09:30')), 0);
  assert.equal(t.sent.length, 1);
  assert.equal(t.store['attwatch:in:2026-12-02:STAFF-001'], undefined);
  assert.equal(t.ctx.attendanceWatch_(pp('2026-12-02', '09:31')), 0);
  assert.equal(t.sent.length, 1);
});

test('知らせた人が窓の間ずっと来なくても、次の回からはシートを読み直さない', () => {
  const t = makeCtx({ rows: PAST });
  assert.equal(t.ctx.attendanceWatch_(pp('2026-12-02', '09:30')), 1);
  const r1 = t.reads();
  assert.equal(t.ctx.attendanceWatch_(pp('2026-12-02', '09:31')), 0);   // 知らせ済みだけ → 印を付けて読まなくなる
  assert.equal(t.ctx.attendanceWatch_(pp('2026-12-02', '09:32')), 0);
  assert.equal(t.reads(), r1 + 1);
  assert.equal(t.sent.length, 1);
});

test('退勤の窓でも同じ人は1回だけ', () => {
  const rows = PAST.concat([['2026-12-02', 'STAFF-001', 'ロン', '111', '08:50', '']]);
  const t = makeCtx({ rows });
  assert.equal(t.ctx.attendanceWatch_(pp('2026-12-02', '20:30')), 1);
  assert.equal(t.ctx.attendanceWatch_(pp('2026-12-02', '20:45')), 0);
  assert.equal(t.sent.length, 1);
});

test('同じ曜日が3週続けて出勤なし（決まった休み）の人は、その曜日は見ない', () => {
  // 12/6（日）。直近14日に出勤はあるが、11/15・11/22・11/29 の日曜は3週とも出勤なし（この表の中では）
  const rows = [
    ['2026-11-26', 'STAFF-001', 'ロン', '111', '08:50', '18:00'],
    ['2026-12-05', 'STAFF-001', 'ロン', '111', '08:50', '18:00']
  ];
  const t = makeCtx({ rows });
  assert.equal(t.ctx.attendanceWatch_(pp('2026-12-06', '09:30')), 0);
  assert.equal(t.sent.length, 0);
});

test('届いていない人が何人いても1通にまとめる', () => {
  const rows = PAST.concat([
    ['2026-11-18', 'STAFF-006', 'ナビン', '222', '08:40', ''],
    ['2026-12-01', 'STAFF-006', 'ナビン', '222', '08:40', '18:00']
  ]);
  const t = makeCtx({ rows });
  assert.equal(t.ctx.attendanceWatch_(pp('2026-12-02', '09:30')), 2);
  assert.equal(t.sent.length, 1);
  assert.match(t.sent[0].text, /ロン/);
  assert.match(t.sent[0].text, /ナビン/);
});

test('勤怠記録の列が見つからない時は知らせない（落ちない）', () => {
  const t = makeCtx({ rows: PAST });
  t.ctx.getHeaders = () => ['日付', 'スタッフID'];
  assert.equal(t.ctx.attendanceWatch_(pp('2026-12-02', '09:30')), 0);
  assert.equal(t.sent.length, 0);
});

test('送信の戻り値に ok が無い時は失敗として扱う', () => {
  const t = makeCtx({ rows: PAST });
  t.ctx.sendMessage = () => ({});
  assert.equal(t.ctx.attendanceWatch_(pp('2026-12-02', '09:30')), 0);
  assert.equal(t.store['attwatch:in:2026-12-02:STAFF-001'], undefined);
});

// ── 送信の様子のメモ（AttendanceManager.gs） ──
function loadManager() {
  const ctx = { console, Logger: { log: () => {} } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(OPS, 'AttendanceManager.gs'), 'utf8'), ctx, { filename: 'AttendanceManager.gs' });
  return ctx;
}

test('punchSendTryNote_: 1回目・無し・形ちがいは空、2回目以上は回数と前回のエラー', () => {
  const m = loadManager();
  assert.equal(m.punchSendTryNote_(null), '');
  assert.equal(m.punchSendTryNote_({ n: 1, e: '' }), '');
  assert.equal(m.punchSendTryNote_({ n: 'x' }), '');
  assert.equal(m.punchSendTryNote_('3'), '');
  assert.equal(m.punchSendTryNote_({ n: 3, e: 'Failed to fetch' }), '送信3回目で届いた（前回: Failed to fetch）');
  assert.equal(m.punchSendTryNote_({ n: 2 }), '送信2回目で届いた');
  // 数式にならない・改行を入れない・長さを切る
  const s = m.punchSendTryNote_({ n: 5, e: '=HYPERLINK("x")\n' + 'a'.repeat(100) });
  assert.doesNotMatch(s, /\(前回: =/);
  assert.doesNotMatch(s, /\n/);
  assert.ok(s.length < 70);
});
