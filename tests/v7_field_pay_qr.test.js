/**
 * v7: 支払い画面の ABA QR（FieldPayQr.gs・2026-12-19）の確認。番号・チャットIDはすべて架空
 * 実行: node --test "tests/*.test.js"
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const V7 = path.join(__dirname, '..', 'v7');
const JOB = 'aaaaaaaa-1111';

function load(row, o) {
  o = o || {};
  const store = {}, sent = [];
  const ctx = { console, Logger: { log() {} }, SHEET_NAMES: { JOBS: 'J', BOOKINGS: 'B' }, BOT_TYPE: { BOOKING: 'b' },
    CacheService: { getScriptCache: () => ({ get: (k) => (k in store ? store[k] : null), put: (k, v) => { store[k] = v; }, remove: (k) => { delete store[k]; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => !o.busy, releaseLock() {} }) },
    Utilities: { base64Encode: () => 'QUJD' },
    DriveApp: { getFileById: () => { if (o.driveDown) throw new Error('x'); return { getBlob: () => ({ getBytes: () => ({ length: o.big ? 9e6 : 3 }), getContentType: () => o.type || 'image/jpeg' }) }; } } };
  vm.createContext(ctx);
  ['JobIdempotency.gs', 'FieldPayment.gs', 'ManualCustomerLink.gs', 'FieldPayQr.gs'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(V7, f), 'utf8'), ctx, { filename: f }));
  Object.assign(ctx, {
    findRow: (s, col, v) => (s === 'J' ? (row && row[col] === v ? { rowIndex: 2, data: row } : null) : (o.booking && v === 'BK-1' ? { rowIndex: 3, data: { 'チャットID': o.booking } } : null)),
    getActiveQR: () => (o.noQr ? null : { imageUrl: 'https://drive.google.com/file/d/FAKEFILE/view', bank: 'ABA' }),
    getValidShopRef_: () => !!o.shopRef,
    sendQRImage: (chat, url, cap) => { if (o.tgThrow) throw new Error('tg'); sent.push({ chat, cap }); return { ok: true }; }, sendMessage: () => ({ ok: true })
  });
  return { ctx, sent, store };
}
const row = (x) => Object.assign({ client_id: JOB, '予約ID': '', '作業状態': '作業中', '顧客チャットID': '' }, x);
let n = 0;
const body = (x) => Object.assign({ client_id: 'cccccccc-' + String(++n).padStart(4, '0'), job_client_id: JOB, amount: 35 }, x);

test('画像: 有効な QR を返す。端末が同じものを持っていれば画像は返さない。無い・読めない・大きすぎる', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(load().ctx.apiFieldPayQr_(''))), { status: 'ok', id: 'FAKEFILE', img: 'data:image/jpeg;base64,QUJD' });
  assert.equal(load().ctx.apiFieldPayQr_('FAKEFILE').same, true);
  assert.equal(load(null, { noQr: true }).ctx.apiFieldPayQr_('FAKEFILE').none, true);
  for (const o of [{ driveDown: true }, { big: true }, { type: 'text/html' }]) assert.equal(load(null, o).ctx.apiFieldPayQr_('').status, 'error');
});
test('もうつながっているお客様: その場で1回だけ。金額を直したら直した金額でもう一度', () => {
  const x = load(row({ '顧客チャットID': 'C1' }));
  assert.equal(x.ctx.apiJobPayQrV2(body()).result, 'sent');
  assert.equal(x.ctx.apiJobPayQrV2(body()).result, 'duplicate');
  assert.equal(x.ctx.apiJobPayQrV2(body({ amount: 30 })).result, 'sent');
  assert.deepEqual(x.sent.map((s) => s.chat), ['C1', 'C1']);
  assert.match(x.sent[0].cap, /Total: 35\$/); assert.match(x.sent[1].cap, /Total: 30\$/);
});
test('まだつながっていないお客様: 写真用の QR を読んだ時に届く', () => {
  const r = row(), x = load(r);
  assert.equal(x.ctx.apiJobPayQrV2(body()).result, 'not_linked'); assert.equal(x.sent.length, 0);
  x.ctx.payQrAfterLink_([{ data: r }], 'C2'); x.ctx.payQrAfterLink_([{ data: r }], 'C2');
  assert.equal(x.sent.length, 1); assert.equal(x.sent[0].chat, 'C2');
});
test('QR を出していない作業・終わった作業・取り消した作業・お店経由のお客様には送らない', () => {
  let x = load(row()); x.ctx.payQrAfterLink_([{ data: row() }], 'C3'); assert.equal(x.sent.length, 0);
  for (const st of ['完了', '中断']) { x = load(row({ '作業状態': st, '顧客チャットID': 'C1' })); assert.equal(x.ctx.apiJobPayQrV2(body()).result, 'not_working'); assert.equal(x.sent.length, 0); }
  x = load(row({ '顧客チャットID': 'C1' }), { shopRef: true }); assert.equal(x.ctx.apiJobPayQrV2(body()).result, 'not_for_customer'); assert.equal(x.sent.length, 0);
});
test('予約のお客様は予約の Telegram へ。おかしな金額・番号は断る。作業が見つからない時は端末を止めない', () => {
  const x = load(row({ '予約ID': 'BK-1' }), { booking: 'C9' });
  assert.equal(x.ctx.apiJobPayQrV2(body()).result, 'sent'); assert.equal(x.sent[0].chat, 'C9');
  for (const a of [0, -5, 'abc', 99999]) assert.equal(x.ctx.apiJobPayQrV2(body({ amount: a })).error, 'INVALID_AMOUNT');
  assert.equal(x.ctx.apiJobPayQrV2(body({ job_client_id: 'x' })).error, 'INVALID_JOB_CLIENT_ID');
  assert.equal(load(null).ctx.apiJobPayQrV2(body()).result, 'no_job');
});
test('混んでいる・Telegram が落ちている時は送り直してもらう。直ったら1回だけ届く', () => {
  const o = { busy: true }, x = load(row({ '顧客チャットID': 'C1' }), o);
  let r = x.ctx.apiJobPayQrV2(body()); assert.equal(r.error, 'BUSY'); assert.equal(r.retryable, true);
  o.busy = false; o.tgThrow = true; assert.equal(x.ctx.apiJobPayQrV2(body()).retryable, true); assert.equal(x.sent.length, 0);
  o.tgThrow = false; assert.equal(x.ctx.apiJobPayQrV2(body()).result, 'sent'); assert.equal(x.ctx.apiJobPayQrV2(body()).result, 'duplicate'); assert.equal(x.sent.length, 1);
});
test('窓口: スタッフだけ（設定が記録だけでも止める）・作業の記録にはしない', () => {
  const g = fs.readFileSync(path.join(V7, 'StaffGate.gs'), 'utf8'), r = fs.readFileSync(path.join(V7, 'Router.gs'), 'utf8');
  const c = { Object }; vm.createContext(c); vm.runInContext(g, c);
  ['field_pay_qr', 'job_pay_qr'].forEach((a) => { assert.equal(c.isStaffOnlyAction_(a), true); assert.equal(c.STAFF_GATE_ALWAYS_ENFORCE_[a], 1); assert.ok(r.includes("case '" + a + "'")); });
});
