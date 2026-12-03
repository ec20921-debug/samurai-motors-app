/**
 * v7: 店に払うお客様への文（2026-12-03 Daisuke「1と2直して」）
 *   1. 作業開始の「💵 Price」は、提携店の仕事（支払区分 shop / shopref）には出さない（終了の文と同じ）
 *   2. 予約確定文の「作業後に QR を送ります」は、車屋の QR から来たお客様には「お店に払ってください」に差し替える
 *
 * 実行: node --test "tests/*.test.js"
 * .gs を Node の vm に読み込み、Telegram・シートはスタブ（本番には触れない・値はすべて架空）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const V7 = path.join(__dirname, '..', 'v7');

function confirmText(opts) {
  const o = opts || {};
  const sent = [];
  const ctx = {
    console, Logger: { log: () => {} },
    BOT_TYPE: { BOOKING: 'booking' },
    getConfig: () => ({ adminGroupId: '-100123' }),
    sendMessage: (bot, chat, text) => { sent.push({ chat: String(chat), text }); return { ok: true }; },
    findCustomerRow: () => null,
    sendToCustomerTopicWithRecovery: () => ({ ok: true }),
  };
  if (!o.noShopFns) {
    // PaymentManager.gs sendPaymentQR と同じ見方: 予約の紹介元があればそれ、無ければ今の紐付け。個人提携（IND-）は当社集金
    ctx.getValidShopRefForBooking_ = (bk, chatId) => {
      if (o.throwRef) throw new Error('sheet');
      const ref = String(bk['紹介元shop_id'] || '') || (o.currentRef || '');
      return /^IND-/.test(ref) ? '' : ref;
    };
    ctx.getShopNameById_ = (id) => (o.names || { 'SHOP-1': 'Hak Heng 168', 'SHOP-KM': 'ហាង សុខា' })[id] || '';
  }
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(V7, 'BookingLogic.gs'), 'utf8'), ctx, { filename: 'BookingLogic.gs' });
  const info = Object.assign({
    bookingId: 'BK-20261203-001', chatId: '5550001', name: 'Test',
    plan: { name: 'WASH', letter: 'A' }, vehicleType: 'セダン',
    date: '2026-12-04', startTime: '09:00', endTime: '10:00', duration: 60,
    baseAmount: 12, dispatchFee: 0, subtotal: 12, discountAmount: 0, campaign: null, amount: 12,
    mapsUrl: '', serviceType: '出張', source: null, referralShopId: '', referralAdminLine: ''
  }, o.info || {});
  try { ctx.notifyBookingCreated(info); } catch (e) { /* 管理通知のスタブ不足は無視（お客様への文は先に送られる） */ }
  const first = sent.filter((s) => s.chat === '5550001')[0];
  assert.ok(first, 'お客様への確定文が送られている');
  return first.text;
}

test('ふつうのお客様: 今までどおり「QR を送ります」', () => {
  const t = confirmText();
  assert.ok(/After photos \+ QR for payment/.test(t));
  assert.ok(/we will send you a QR code via Telegram/.test(t));
  assert.ok(/សូមបង់ប្រាក់តាម QR Code នោះ។/.test(t));
  assert.equal(/Please pay at/.test(t), false);
});

test('車屋の QR から来たお客様: 「お店に払ってください・QR は送りません」。QR の約束は出さない', () => {
  for (const serviceType of ['出張', '店舗']) {
    const t = confirmText({ info: { referralShopId: 'SHOP-1', serviceType } });
    assert.ok(/Please pay at Hak Heng 168\.\nWe will not send you a payment QR\./.test(t));
    assert.ok(/សូមបង់ប្រាក់ឱ្យហាង Hak Heng 168។\nយើងនឹងមិនផ្ញើ QR Code សម្រាប់បង់ប្រាក់ទេ។/.test(t));
    assert.ok(/✨ After: After photos\n/.test(t));
    assert.equal(/QR for payment|we will send you a QR code|សូមបង់ប្រាក់តាម QR Code នោះ/.test(t), false);
    assert.ok(/💵 Total/.test(t), '合計は今までどおり出す');
  }
});

test('予約に紹介元が無くても、今の紐付けが車屋なら店払いの文（決済 QR の判定と同じ）', () => {
  assert.ok(/Please pay at Hak Heng 168\./.test(confirmText({ currentRef: 'SHOP-1' })));
});

test('店名が ហាង で始まる時は重ねない／店名が取れない時は「ご紹介のお店」', () => {
  const km = confirmText({ info: { referralShopId: 'SHOP-KM' } });
  assert.ok(/សូមបង់ប្រាក់ឱ្យហាង សុខា។/.test(km));
  assert.equal(/ហាង ហាង/.test(km), false);
  const noName = confirmText({ info: { referralShopId: 'SHOP-X' } });
  assert.ok(/Please pay at the shop that referred you\./.test(noName));
  assert.ok(/សូមបង់ប្រាក់ឱ្យហាងដែលបានណែនាំអ្នកមក។/.test(noName));
});

test('個人提携の紹介（当社に払う）・判定できない時・判定の関数が無い時は、今までの文のまま', () => {
  for (const o of [{ info: { referralShopId: 'IND-1' } }, { throwRef: true, info: { referralShopId: 'SHOP-1' } }, { noShopFns: true, info: { referralShopId: 'SHOP-1' } }]) {
    const t = confirmText(o);
    assert.ok(/we will send you a QR code via Telegram/.test(t));
    assert.equal(/Please pay at/.test(t), false);
  }
});

test('予約の作成が、紹介元の shop_id を確定文へ渡している', () => {
  const src = fs.readFileSync(path.join(V7, 'BookingLogic.gs'), 'utf8');
  assert.ok(/referralShopId: referralShopId,/.test(src));
  assert.ok(/'紹介元shop_id':\s+referralShopId/.test(src), '予約タブに書く値と同じ変数');
});

test('作業開始の「Price」: 提携店の仕事（shop / shopref）には出さない。終了の文と同じ判定', () => {
  const src = fs.readFileSync(path.join(V7, 'JobManager.gs'), 'utf8');
  assert.ok(/var ptStartShop = \(typeof fieldPayIsShop_ === 'function'\) \? fieldPayIsShop_\(ptStart\) : ptStart === 'shop';/.test(src));
  assert.ok(/if \(opts\.fieldShopId\) ptStartShop = true;/.test(src), 'お店の仕事として始めた作業（支払区分がまだ無い）も出さない');
  assert.ok(/var manualPaidStart = \(!bookingId && Number\(body\.amount\) > 0 && !ptStartShop\) \? Number\(body\.amount\) : 0;/.test(src));
  // 判定の中身（FieldPayment.gs）
  const ctx = { console, Logger: { log: () => {} } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(V7, 'FieldPayment.gs'), 'utf8'), ctx);
  const shop = (body) => ctx.fieldPayIsShop_(ctx.fieldPayType_(body));
  assert.equal(shop({ paymentType: 'shop' }), true);
  assert.equal(shop({ v2: { payment_type: 'shopref' } }), true);
  assert.equal(shop({ paymentType: 'aba' }), false);
  assert.equal(shop({}), false);
});
