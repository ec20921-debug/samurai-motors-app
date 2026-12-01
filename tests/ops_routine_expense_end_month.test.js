/**
 * v7-operations: ルーティン経費の自動計上（RoutineExpense.gs）— 終了月と計上方法
 *
 * 実行: node --test "tests/*.test.js"
 *
 *   - 終了月 = 当月 → 計上する／終了月 = 前月 → 計上しない／継続中・空欄 → 計上する
 *   - 終了月はシートが日付に変えていても（Date）、文字でも、同じ結果になる
 *     （2026-12-01、日付になっていた終了月を読めず、終了した行を計上した）
 *   - 日付はシートのタイムゾーンで読む（別のタイムゾーンで読むと月が1つずれる）
 *   - 読めない終了月は計上しない
 *   - 計上方法が「⏹ 終了（2026-11）」「🖐 手動」の行は計上しない
 *   - 元ID が経費マスターにあれば計上しない（二重計上防止は元のまま）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const OPS = path.join(__dirname, '..', 'v7-operations');
const PP = 'Asia/Phnom_Penh';

/** tz での 年・月・日 を返す（Utilities.formatDate の代わり） */
function fmt(d, tz, f) {
  const p = {};
  new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(d).forEach((x) => { p[x.type] = x.value; });
  if (f === 'yyyy-MM') return p.year + '-' + p.month;
  if (f === 'yyyy-MM-dd') return p.year + '-' + p.month + '-' + p.day;
  throw new Error('unexpected format ' + f);
}

/** シートの日付セル（tz の 0 時）を GAS が返す Date にする */
function cellDate(ymd, offsetHours) {
  return new Date(ymd + 'T00:00:00' + (offsetHours === 9 ? '+09:00' : '+07:00'));
}

/** 定義 1 行（A:M）。end = J列、method = L列 */
function def(id, end, method) {
  return [id, id + ' item', 10, 'USD', '', 'システム・IT費', '飯泉', 'ABA', '2026-04', end,
    '', method === undefined ? '🤖 自動' : method, ''];
}

function makeCtx(opts) {
  opts = Object.assign({ now: '2026-12-01T06:00:00+07:00', sheetTz: PP, defs: [], postedOids: [] }, opts || {});
  const written = [];      // 経費マスターに書いた行
  const lastPosted = {};   // ルーティン経費 M列に書いた値（行番号 → 値）
  // 経費マスター: 1〜3 行目は見出し、4 行目からデータ（O列 = 15 列目が元ID）
  const master = [[], [], []].concat(opts.postedOids.map((o) => { const r = new Array(17).fill(''); r[14] = o; return r; }));
  const msSheet = {
    getLastRow: () => master.length,
    getRange: (r, c, nr, nc) => ({
      getValues: () => master.slice(r - 1, r - 1 + nr).map((row) => row.slice(c - 1, c - 1 + nc)),
      copyTo: () => {}
    }),
    setRowHeight: () => {}
  };
  // ルーティン経費: 1〜4 行目は見出し、5 行目から定義
  const rtRows = [[], [], [], []].concat(opts.defs);
  const rtSheet = {
    getLastRow: () => rtRows.length,
    getRange: (r, c, nr, nc) => ({
      getValues: () => rtRows.slice(r - 1, r - 1 + nr).map((row) => {
        const out = row.slice(c - 1, c - 1 + nc); while (out.length < nc) out.push(''); return out;
      }),
      setValue: (v) => { lastPosted[r] = v; }
    })
  };
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(opts.now); }
  }
  const ctx = {
    console,
    Date: FakeDate,
    Logger: { log: () => {} },
    OPS_TZ: PP,
    EXPENSE_MASTER_SHEET_: '経費マスター',
    Utilities: { formatDate: fmt },
    getConfig: () => ({ operationsSpreadsheetId: 'x' }),
    SpreadsheetApp: {
      CopyPasteType: { PASTE_FORMAT: 'f' },
      openById: () => ({
        getSpreadsheetTimeZone: () => opts.sheetTz,
        getSheetByName: (n) => (n === 'ルーティン経費' ? rtSheet : n === '経費マスター' ? msSheet : null)
      })
    },
    nextMasterId_: () => master.length - 2,
    writeMasterRow_: (sheet, newRow, rows) => { master[newRow - 1] = rows[0]; written.push(rows[0]); }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(OPS, 'RoutineExpense.gs'), 'utf8'), ctx, { filename: 'RoutineExpense.gs' });
  return { ctx, written, lastPosted, oids: () => written.map((r) => r[14]) };
}

test('終了月 = 当月 → 計上する（日付のセルでも、文字でも）', () => {
  const t = makeCtx({ defs: [def('RT-101', cellDate('2026-12-01')), def('RT-102', '2026-12')] });
  assert.equal(t.ctx.autoPostRoutineExpenses(), 2);
  assert.deepEqual(t.oids(), ['RT-101-2026-12', 'RT-102-2026-12']);
});

test('終了月 = 前月 → 計上しない（日付のセル = 2026-12-01 に起きた形。文字でも同じ）', () => {
  const t = makeCtx({ defs: [def('RT-101', cellDate('2026-11-01')), def('RT-102', '2026-11')] });
  assert.equal(t.ctx.autoPostRoutineExpenses(), 0);
  assert.deepEqual(t.oids(), []);
  assert.deepEqual(t.lastPosted, {}); // 「最終自動計上」も動かさない
});

test('継続中・空欄 → 計上する', () => {
  const t = makeCtx({ defs: [def('RT-101', '継続中'), def('RT-102', '')] });
  assert.equal(t.ctx.autoPostRoutineExpenses(), 2);
  assert.deepEqual(t.oids(), ['RT-101-2026-12', 'RT-102-2026-12']);
});

test('終了月が先の月 → 計上する。ずっと前の月 → 計上しない', () => {
  const t = makeCtx({ defs: [def('RT-101', cellDate('2027-03-01')), def('RT-102', cellDate('2026-06-01')), def('RT-103', '2025-12')] });
  t.ctx.autoPostRoutineExpenses();
  assert.deepEqual(t.oids(), ['RT-101-2026-12']);
});

test('文字の書き方の違い（2026/11・2026-11-30・2026年11月・2026-9）も同じに読む', () => {
  const t = makeCtx({ defs: [
    def('RT-101', '2026/11'), def('RT-102', '2026-11-30'), def('RT-103', '2026年11月'), def('RT-104', '2026-9'),
    def('RT-105', '2026/12'), def('RT-106', '2026年12月')
  ] });
  t.ctx.autoPostRoutineExpenses();
  assert.deepEqual(t.oids(), ['RT-105-2026-12', 'RT-106-2026-12']);
});

test('日付のセルはシートのタイムゾーンで読む（シートが日本時間でも、終了月 = 当月を前月と読み違えない）', () => {
  // 日本時間の 2026-12-01 0:00 は、プノンペン時間では 11-30 22:00。プノンペン時間で読むと「2026-11」になってしまう
  const t = makeCtx({ sheetTz: 'Asia/Tokyo', defs: [def('RT-101', cellDate('2026-12-01', 9)), def('RT-102', cellDate('2026-11-01', 9))] });
  t.ctx.autoPostRoutineExpenses();
  assert.deepEqual(t.oids(), ['RT-101-2026-12']);
});

test('読めない終了月（文字・数字・壊れた日付）は計上しない', () => {
  const t = makeCtx({ defs: [def('RT-101', 'たぶん来月'), def('RT-102', 46327), def('RT-103', new Date(NaN)), def('RT-104', '2026-13')] });
  assert.equal(t.ctx.autoPostRoutineExpenses(), 0);
});

test('計上方法が「⏹ 終了（2026-11）」「🖐 手動」・空欄の行は、終了月が継続中でも計上しない', () => {
  const t = makeCtx({ defs: [
    def('RT-101', '継続中', '⏹ 終了（2026-11）'), def('RT-102', '継続中', '🖐 手動'), def('RT-103', '継続中', ''),
    def('RT-104', '継続中', '自動停止'), def('RT-105', '継続中', '🤖自動'), def('RT-106', '継続中', '🤖 自動')
  ] });
  t.ctx.autoPostRoutineExpenses();
  assert.deepEqual(t.oids(), ['RT-105-2026-12', 'RT-106-2026-12']);
});

test('元ID が経費マスターにあれば計上しない。定義でない行（メモ）は飛ばす', () => {
  const t = makeCtx({
    postedOids: ['RT-101-2026-12'],
    defs: [def('RT-101', '継続中'), ['💡 月次累計の参考'], ['  - メモ'], def('RT-102', '継続中')]
  });
  assert.equal(t.ctx.autoPostRoutineExpenses(), 1);
  assert.deepEqual(t.oids(), ['RT-102-2026-12']);
  assert.deepEqual(t.lastPosted, { 8: '2026-12-01' }); // 8 行目 = RT-102
});

test('2026-12-01 の朝の再現: 終了月が日付の「2026-11」・計上方法が自動のままの行は計上されない', () => {
  const t = makeCtx({ defs: [
    def('RT-001', '継続中'), def('RT-002', '継続中'),
    def('RT-003', '継続中'),                 // この日の朝は、まだ終了にしていなかった
    def('RT-004', '継続中'),
    def('RT-005', cellDate('2026-11-01')),   // 11/26 に終了月を入れたが、シートが日付に変えていた
    ['💡 メモ'], def('RT-007', '継続中')
  ] });
  t.ctx.autoPostRoutineExpenses();
  assert.deepEqual(t.oids(), ['RT-001-2026-12', 'RT-002-2026-12', 'RT-003-2026-12', 'RT-004-2026-12', 'RT-007-2026-12']);
});

test('翌月（2027-01-01）: 終了月 2026-11 の行と、計上方法が終了の行は、どちらも計上されない', () => {
  const t = makeCtx({ now: '2027-01-01T06:00:00+07:00', defs: [
    def('RT-001', '継続中'),
    def('RT-003', cellDate('2026-11-01'), '⏹ 終了（2026-11）'),
    def('RT-005', cellDate('2026-11-01'), '🤖 自動')
  ] });
  t.ctx.autoPostRoutineExpenses();
  assert.deepEqual(t.oids(), ['RT-001-2027-01']);
});
