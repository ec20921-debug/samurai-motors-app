/**
 * v7: 同じ予約を2台のスマホで二重に始めない（JobBookingGuard.gs・2026-12-18）の確認
 * 実行: node --test "tests/*.test.js"（v7 の実ファイルを vm に読み込む。本番には触れない）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const V7 = path.join(__dirname, '..', 'v7');
const COLS = ['ジョブID', '予約ID', '作業状態', 'client_id', 'スタッフ名', 'スタッフチャットID'];
const ME = 'aaaaaaaa-1111', OTHER = 'bbbbbbbb-2222';

function load(rows, opts) {
  opts = opts || {};
  const ctx = { console, delivered: [], sent: [], Logger: { log: () => {} }, SHEET_NAMES: { JOBS: '作業記録' }, BOT_TYPE: { BOOKING: 'b' }, JOB_CANCEL_STATE_: '中断',
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => {}, remove: () => {} }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    SpreadsheetApp: { flush: () => {} }, getConfig: () => ({ adminGroupId: '-1' }),
    getHeaderMap: () => Object.fromEntries(COLS.map((c, i) => [c, i + 1])),
    getSheet: () => { if (opts.broken) throw new Error('sheet'); return { getLastRow: () => rows.length + 1,
      getRange: (r, c, n) => ({ getValues: () => rows.slice(r - 2, r - 2 + n).map((x) => [x[COLS[c - 1]] === undefined ? '' : x[COLS[c - 1]]]) }) }; },
    findRow: (s, col, v) => { const i = rows.findIndex((r) => r[col] === v); return i < 0 ? null : { rowIndex: i + 2, data: rows[i] }; },
    updateRow: (s, i, o) => Object.assign(rows[i - 2], o), appendRow: (s, o) => rows.push(Object.assign({}, o)),
    generateDateSeqId: () => 'JOB-NEW', sheetSafeText_: (v) => v, jobCancelMarked_: () => false,
    sendMessage: (b, c, t) => { ctx.sent.push(t); return { ok: true }; },
    apiJobStart: (b) => { ctx.delivered.push(b); return { status: 'ok' }; },
    staffByChatId_: (id) => (id === '111' ? { nameJp: 'ロン', nameEn: 'Ron' } : null) };
  vm.createContext(ctx);
  ['JobIdempotency.gs', 'JobPhotoPre.gs', 'JobBookingGuard.gs'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(V7, f), 'utf8'), ctx, { filename: f }));
  vm.runInContext('ensureJobsV2Columns_ = function () {}; jobStartAdminText_ = function () { return "x"; };', ctx);
  return ctx;
}
const row = (o) => Object.assign({ 'ジョブID': 'JOB-1', '予約ID': 'BK-1', '作業状態': '作業中', client_id: OTHER, 'スタッフチャットID': '111' }, o);
const startBody = (o) => Object.assign({ client_id: ME, bookingId: 'BK-1' }, o);

test('別のスマホで作業中 → BOOKING_TAKEN。行も配信も増えない・送り直しの対象にしない', () => {
  const rows = [row()], c = load(rows), r = c.apiJobStartV2(startBody());
  assert.equal(r.error, 'BOOKING_TAKEN'); assert.equal(r.retryable, false); assert.equal(r.client_id, ME);
  assert.equal(rows.length, 1); assert.equal(c.delivered.length, 0);
});
test('終わった予約 → BOOKING_DONE／中断にした行は数えない（別のスマホでやり直せる）', () => {
  assert.equal(load([row({ '作業状態': '完了' })]).apiJobStartV2(startBody()).error, 'BOOKING_DONE');
  assert.equal(load([row({ '作業状態': '中断' })]).apiJobStartV2(startBody()).status, 'ok');
});
test('同じ作業の送り直し・予約なし・別の予約は今までどおり', () => {
  assert.equal(load([row({ client_id: ME })]).apiJobStartV2(startBody()).status, 'ok');
  assert.equal(load([row({ '予約ID': '' })]).apiJobStartV2(startBody({ bookingId: '' })).status, 'ok');
  assert.equal(load([row()]).apiJobStartV2(startBody({ bookingId: 'BK-2' })).status, 'ok');
});
test('シートが読めない時は止めない', () => {
  assert.equal(load([row()], { broken: true }).apiJobStartV2(startBody()).status, 'ok');
});
test('文字だけの知らせも、別のスマホで始まっている予約では出さない', () => {
  const rows = [row()], c = load(rows);
  const r = c.apiJobStartNoticeV2({ client_id: 'cccccccc-3333', job_client_id: ME, bookingId: 'BK-1' });
  assert.equal(r.status, 'duplicate'); assert.equal(c.sent.length, 0); assert.equal(rows.length, 1);
});
test('予約一覧に付ける「いま作業中」は作業中の行だけ・名前はスタッフマスターの英語名', () => {
  const a = load([row(), row({ '予約ID': 'BK-2', '作業状態': '完了' }), row({ '予約ID': 'BK-3', '作業状態': '中断' }), row({ '予約ID': '' })]).jobActiveByBooking_();
  assert.deepEqual(JSON.parse(JSON.stringify(a)), { 'BK-1': { cid: OTHER, cids: [OTHER], staff: 'Ron' } });
  assert.deepEqual(Array.from(load([row({ client_id: ME }), row()]).jobActiveByBooking_()['BK-1'].cids), [ME, OTHER], '二重の行は全部返す');
  assert.match(fs.readFileSync(path.join(V7, 'JobManager.gs'), 'utf8'), /b\.activeJob = active\[b\.bookingId\]/);
});
