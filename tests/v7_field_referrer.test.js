/**
 * v7: 現場アプリで選んだ個人の紹介者（FieldReferrer.gs・2026-12-19）の確認。名前・番号はすべて架空
 * 実行: node --test "tests/*.test.js"
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const V7 = path.join(__dirname, '..', 'v7');
const plain = (o) => JSON.parse(JSON.stringify(o));
const A = 'SHOP-REF-A', B = 'SHOP-REF-B';

function load(o) {
  o = o || {};
  const tags = {}, rows = [], sent = [], updates = [];
  const kinds = { [A]: { kind: 'individual', name: 'Referrer A', rate: 30 }, [B]: { kind: 'individual', name: 'Referrer B', rate: 20 },
    'SHOP-STOP': { kind: 'individual', name: 'Stopped', rate: 30 }, 'SHOP-FOOD': { kind: 'restaurant', name: 'Food', rate: 10 }, 'SHOP-CAR': 0 };
  const ctx = { console, Logger: { log() {} }, SHEET_NAMES: { JOBS: 'J', BOOKINGS: 'B' }, BOT_TYPE: { BOOKING: 'b' }, BOOKING_REFERRAL_RATE_COL: '紹介料率(%)',
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Utilities: { formatDate: () => '20261219', parseDate: () => new Date() } };
  vm.createContext(ctx);
  ['FieldPayment.gs', 'ManualSales.gs', 'FieldReferrer.gs'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(V7, f), 'utf8'), ctx, { filename: f }));
  Object.assign(ctx, {
    readPartnerKinds_: () => (o.unreadable ? null : kinds),
    individualPartnerInfo_: (id) => (o.unreadable ? null : kinds[id] || null),
    validPartnerShopId_: (id) => (id === 'SHOP-STOP' ? '' : id),
    individualReferralFor_: (c) => (o.self ? '' : (o.current || tags[c] || '')),
    selfPartnerDiscount_: () => (o.self ? { pct: 30 } : null),
    referralDecision_: () => { if (o.boom) throw new Error('boom'); return { action: o.decision || 'tag' }; },
    setReferralTag_: (c, s) => { tags[c] = s; },
    getSpreadsheet: () => ({ getSpreadsheetTimeZone: () => 'Asia/Phnom_Penh' }),
    findCustomerRow: () => null, findBookingIdByMemoKey_: () => '', generateDateSeqId: () => 'BK-TEST-1', manualOptionCodesCsv_: () => '',
    updateRow: (s, row, u) => updates.push(Object.assign({ row }, u)),
    appendRow: (s, r) => rows.push(r), getConfig: () => ({ adminGroupId: 'admin' }), sendMessage: (b, c, t) => sent.push(t)
  });
  const sale = (referrerId, body) => ctx.recordManualJobSaleIfNeeded_(Object.assign({ amount: 35, carModel: 'Demo', plate: 'DEMO-1', paymentType: 'aba' }, body), 'job_end', { referrerId });
  return { ctx, tags, rows, sent, updates, sale };
}

test('一覧: 動いている個人の紹介者だけ（停止中・飲食店・車屋は出さない）。読めない時は空', () => {
  assert.deepEqual(plain(load().ctx.fieldReferrers_()), [{ id: A, name: 'Referrer A' }, { id: B, name: 'Referrer B' }]);
  assert.deepEqual(plain(load({ unreadable: true }).ctx.fieldReferrers_()), []);
});
test('v2記録: 終了の値が優先。空に直したら紹介なし。お店の仕事・レジデンス・知らない id は対象外', () => {
  const f = load().ctx.fieldReferrerFromV2_;
  assert.equal(f({ start: { referrer_id: A } }), A);
  assert.equal(f({ start: { referrer_id: A }, end: { referrer_id: B } }), B);
  assert.equal(f({ start: { referrer_id: A }, end: { referrer_id: '' } }), '');
  assert.equal(f({ start: { referrer_id: A, residence_id: 'X' } }), '');
  assert.equal(f({ start: { referrer_id: A }, end: { shop_id: 'SHOP-CAR' } }), '');
  ['SHOP-CAR', 'SHOP-FOOD', 'SHOP-STOP', 'NOPE'].forEach((id) => assert.equal(f({ start: { referrer_id: id } }), ''));
  assert.equal(f({}), '');
});
test('売上: 写真の QR だけ読んだ新しいお客様 → 売上に紹介元と率・お客様にも紹介元が付く', () => {
  const x = load(); assert.equal(x.sale(A, { chatId: 'C1' }), 'BK-TEST-1');
  assert.equal(x.rows[0]['紹介元shop_id'], A); assert.equal(x.rows[0]['紹介料率(%)'], 30); assert.equal(x.tags.C1, A);
  assert.match(x.sent[0], /紹介: Referrer A（30%）/);
});
test('売上: Telegram の無いお客様にも紹介元が付く。あとで QR を読んだら、お客様にも付く', () => {
  const x = load(); x.sale(A);
  assert.equal(x.rows[0]['紹介元shop_id'], A);
  x.ctx.fieldReferralAfterLink_({ rowIndex: 5, data: x.rows[0] }, [], 'C2'); assert.equal(x.tags.C2, A); assert.equal(x.updates.length, 0);
});
test('あとで QR を読んだら既存客だった: 売上の紹介元を空に直して知らせる。お礼を送ったあとなら知らせるだけ', () => {
  let x = load({ decision: 'existing' }); x.sale(A);
  x.ctx.fieldReferralAfterLink_({ rowIndex: 5, data: x.rows[0] }, [], 'C2');
  assert.deepEqual(plain(x.updates), [{ row: 5, '紹介元shop_id': '', '紹介料率(%)': '' }]); assert.match(x.sent[1], /直しました/);
  x = load({ current: B }); x.sale(A); x.ctx.fieldReferralAfterLink_({ rowIndex: 5, data: x.rows[0] }, [], 'C2');
  assert.deepEqual(plain(x.updates), [{ row: 5, '紹介元shop_id': B, '紹介料率(%)': 20 }]);
  x = load({ decision: 'existing' }); x.sale(A); x.rows[0]['紹介お礼送信日時'] = 'x';
  x.ctx.fieldReferralAfterLink_({ rowIndex: 5, data: x.rows[0] }, [], 'C2');
  assert.equal(x.updates.length, 0); assert.match(x.sent[1], /お礼はもう送っています/);
  // もう別のお客様と結ばれている売上は触らない
  x.rows[0]['チャットID'] = 'C9'; x.ctx.fieldReferralAfterLink_({ rowIndex: 5, data: x.rows[0] }, [], 'C2'); assert.equal(x.sent.length, 2);
});
test('無料の作業（売上なし）: 終わった作業で選んだ紹介者を、お客様に付ける。作業中はまだ付けない', () => {
  const x = load(), row = (st) => [{ data: { '作業状態': st, 'v2記録(JSON)': JSON.stringify({ start: { referrer_id: A } }) } }];
  x.ctx.fieldReferralAfterLink_(null, row('作業中'), 'C3'); assert.deepEqual(x.tags, {});
  x.ctx.fieldReferralAfterLink_(null, row('完了'), 'C3'); assert.equal(x.tags.C3, A);
});
test('売上: 最初の紹介者で固定・既存客・ご本人の決まりは変わらない', () => {
  let x = load({ current: B }); x.sale(A, { chatId: 'C1' });
  assert.equal(x.rows[0]['紹介元shop_id'], B); assert.equal(x.rows[0]['紹介料率(%)'], 20); assert.match(x.sent[0], /最初の紹介者のまま/);
  for (const o of [{ decision: 'existing' }, { decision: 'keep' }, { self: true }]) {
    x = load(o); x.sale(A, { chatId: 'C1' });
    assert.equal(x.rows[0]['紹介元shop_id'], ''); assert.deepEqual(x.tags, {}); assert.match(x.sent[0], /紹介料は付けていません/);
  }
});
test('売上: 選んでいない時・お店払いは今までどおり。紹介元で失敗しても売上は書く', () => {
  let x = load({ current: B }); x.sale('', { chatId: 'C1' }); assert.equal(x.rows[0]['紹介元shop_id'], B);
  x = load(); x.sale(A, { paymentType: 'shop', chatId: 'C1' }); assert.equal(x.rows[0]['紹介元shop_id'], '');
  x = load({ boom: true }); x.sale(A, { chatId: 'C1' }); assert.equal(x.rows.length, 1); assert.match(x.sent[0], /確認してください/);
});
test('毎時の拾い直し: v2記録から同じ紹介者を読む。壊れた記録は空', () => {
  const { ctx } = load();
  assert.equal(ctx.syncReferrerOf_(JSON.stringify({ start: { referrer_id: A }, end: { referrer_id: B } })), B);
  assert.equal(ctx.syncReferrerOf_('{bad'), '');
});
