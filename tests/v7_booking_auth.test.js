/**
 * v7: 予約の受け口の本人確認（2026-12-19 BookingAuth.gs）と、予約Bot の返事の失敗を管理グループへ知らせる（BookingBot.gs）
 *
 * 実行: node --test "tests/*.test.js"
 *   - booking_create / booking_register_customer: 署名が無い・別の人の署名・偽の署名・古すぎる署名では何も書かない
 *   - booking_init: 本人でなければメニューだけ返す（お客様の情報・その人に付いた紹介や流入元は引かない）
 *   - Script Property BOOKING_AUTH_MODE = 'audit' なら今までどおり通す。設定が読めない時は止める
 *   - 予約Bot: 処理に失敗したら管理グループへ1通（やり直しはしない・同じ知らせは10分に1回まで）
 * チャットID・名前はすべて架空。シート・Telegram はスタブ（本番には触れない）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const BOT_TOKEN = '000000:TEST-ONLY-NOT-A-REAL-TOKEN';
const ME = '7000001';
const OTHER = '7000002';

const toBuf = (v) => (typeof v === 'string' ? Buffer.from(v, 'utf8') : Buffer.from(v.map((b) => b & 0xff)));
const toSigned = (buf) => Array.from(buf).map((b) => (b > 127 ? b - 256 : b));

function initData(userId, ageSec) {
  const fields = { auth_date: String(Math.floor(Date.now() / 1000) - (ageSec || 0)), query_id: 'q1', user: JSON.stringify({ id: Number(userId) }) };
  const dcs = Object.keys(fields).sort().map((k) => k + '=' + fields[k]).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const hash = crypto.createHmac('sha256', secret).update(dcs).digest('hex');
  return new URLSearchParams(Object.assign({}, fields, { hash })).toString();
}

function makeCtx(props) {
  const store = new Map(Object.entries(Object.assign({ BOT_TOKEN_BOOKING: BOT_TOKEN }, props || {})));
  const opts = { propsThrow: false };
  const log = { created: [], registered: [], funnel: [], lookups: [], partnerLookups: [], sourceLookups: [] };
  const ctx = {
    console, Logger: { log: () => {} },
    Utilities: {
      computeHmacSha256Signature: (value, key) => toSigned(crypto.createHmac('sha256', toBuf(key)).update(toBuf(value)).digest()),
      newBlob: (s) => ({ getBytes: () => toSigned(Buffer.from(String(s), 'utf8')) }),
      formatDate: (d, tz, fmt) => (fmt === 'yyyyMMdd' ? d.toISOString().slice(0, 10).replace(/-/g, '') : d.toISOString().slice(11, 19))
    },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => { if (opts.propsThrow && k === 'BOOKING_AUTH_MODE') throw new Error('quota'); return store.has(k) ? store.get(k) : null; },
      setProperty: (k, v) => store.set(k, String(v)), deleteProperty: (k) => store.delete(k), getKeys: () => Array.from(store.keys())
    }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => {} }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ setMimeType: () => JSON.parse(s) }) },
    createBooking: (body) => { log.created.push(body); return { status: 'ok', bookingId: 'BK-TEST' }; },
    logFunnelEvent: (chatId) => { log.funnel.push(String(chatId)); },
    findCustomerForInit_: (chatId) => { log.lookups.push(String(chatId)); return { data: { '顧客ID': 'C1', 'チャットID': chatId, '氏名': 'Test Customer', '電話番号': '000', 'ユーザー名': 'tester' } }; },
    findCustomerRow: () => ({ data: { '顧客ID': 'C1', 'チャットID': ME, '氏名': 'Test Customer', 'ユーザー名': 'tester' } }),
    getActivePlans: () => [{ letter: 'A' }], getDispatchFee: () => null, getBookingConfig: () => ({}),
    getReferralPartnerRef_: (chatId) => { log.partnerLookups.push(String(chatId)); return chatId ? 'SHOP-X' : ''; },
    referralDiscountForShop_: () => 0,
    resolveBookingSource_: (chatId, src) => { log.sourceLookups.push([String(chatId), String(src || '')]); return null; },
    sourceInitPayload_: () => null
  };
  vm.createContext(ctx);
  ['TelegramAuth.gs', 'StaffGate.gs', 'BookingAuth.gs', 'Router.gs'].forEach((f) =>
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'v7', f), 'utf8'), ctx, { filename: f }));
  // apiBookingRegisterCustomer の本物は使うが、既存の顧客が見つかる道だけを通す（シートには書かない）
  const post = (body) => ctx.doPost({ postData: { contents: JSON.stringify(body) } });
  const get = (parameter) => ctx.doGet({ parameter });
  return { ctx, store, opts, log, post, get };
}

test('booking_create: 本人の署名があれば予約できる。画面が送った _authUserId は使わない', () => {
  const t = makeCtx();
  const res = t.post({ action: 'booking_create', chatId: ME, vehicleType: 'セダン以下', _tgInitData: initData(ME), _authUserId: OTHER });
  assert.equal(res.status, 'ok');
  assert.equal(t.log.created.length, 1);
  assert.equal(t.log.created[0]._authUserId, ME);
  assert.equal(t.log.created[0]._tgInitData, undefined);
});

test('booking_create: 署名なし・別の人の署名・偽の署名・古すぎる署名・チャットIDなしでは予約しない', () => {
  const t = makeCtx();
  const tries = [
    { chatId: ME },
    { chatId: ME, _tgInitData: initData(OTHER) },
    { chatId: ME, _tgInitData: initData(ME).replace(/hash=[0-9a-f]+/, 'hash=' + '0'.repeat(64)) },
    { chatId: ME, _tgInitData: initData(ME, 8 * 24 * 3600) },
    { _tgInitData: initData(ME) },
    { chatId: ME, _bookAuth: '1', _authUserId: ME }
  ];
  tries.forEach((b, i) => {
    const res = t.post(Object.assign({ action: 'booking_create', vehicleType: 'セダン以下' }, b));
    assert.equal(res.status, 'error', 'case ' + i);
    assert.equal(res.code, 'AUTH_REQUIRED', 'case ' + i);
    assert.ok(!/\d{6,}/.test(res.message), 'チャットID を返さない');
  });
  assert.equal(t.log.created.length, 0);
});

test('booking_create: 画面を開いたまま数日たった本人は通す（7日まで）・時計が少し進んだ端末も通す', () => {
  const t = makeCtx();
  assert.equal(t.post({ action: 'booking_create', chatId: ME, _tgInitData: initData(ME, 6 * 24 * 3600) }).status, 'ok');
  assert.equal(t.post({ action: 'booking_create', chatId: ME, _tgInitData: initData(ME, -100) }).status, 'ok');
  assert.equal(t.post({ action: 'booking_create', chatId: ME, _tgInitData: initData(ME, -1000) }).code, 'AUTH_REQUIRED');
});

test('booking_register_customer: 本人だけ。別の人には名前を返さない', () => {
  const t = makeCtx();
  const ok = t.post({ action: 'booking_register_customer', chatId: ME, _tgInitData: initData(ME) });
  assert.equal(ok.status, 'ok');
  assert.equal(ok.customer.name, 'Test Customer');
  const ng = t.post({ action: 'booking_register_customer', chatId: ME, _tgInitData: initData(OTHER) });
  assert.equal(ng.code, 'AUTH_REQUIRED');
  assert.equal(ng.customer, undefined);
  assert.equal(t.post({ action: 'booking_register_customer', chatId: ME }).code, 'AUTH_REQUIRED');
});

test('booking_init: 本人にはお客様の情報を返す。本人でなければメニューだけ（お客様・紹介・流入元は引かない）', () => {
  const t = makeCtx();
  const mine = t.get({ action: 'booking_init', chatId: ME, _tg: initData(ME) });
  assert.equal(mine.status, 'ok');
  assert.equal(mine.customer.name, 'Test Customer');
  assert.equal(mine.authRequired, false);
  assert.deepEqual(t.log.funnel, [ME]);
  assert.deepEqual(t.log.partnerLookups, [ME]);

  ['', initData(OTHER)].forEach((tg) => {
    const res = t.get({ action: 'booking_init', chatId: ME, _tg: tg, src: 'qr_x', _bookAuth: '1', _authUserId: ME });
    assert.equal(res.status, 'ok');
    assert.equal(res.customer, null);
    assert.equal(res.shop, false);
    assert.equal(res.authRequired, true);
    assert.deepEqual(res.plans, [{ letter: 'A' }]);
  });
  assert.deepEqual(t.log.lookups, [ME], '本人でない時は顧客を引かない');
  assert.deepEqual(t.log.funnel, [ME], '本人でない時は起動の記録を付けない');
  assert.deepEqual(t.log.partnerLookups, [ME, '', '']);
  assert.deepEqual(t.log.sourceLookups.slice(1), [['', 'qr_x'], ['', 'qr_x']], '画面の ?src= は今までどおり効く');
});

test("BOOKING_AUTH_MODE = 'audit' なら今までどおり通す。設定が読めない時は止める", () => {
  const t = makeCtx({ BOOKING_AUTH_MODE: 'audit' });
  assert.equal(t.post({ action: 'booking_create', chatId: ME }).status, 'ok');
  assert.equal(t.get({ action: 'booking_init', chatId: ME }).customer.name, 'Test Customer');
  t.opts.propsThrow = true;
  assert.equal(t.post({ action: 'booking_create', chatId: ME }).code, 'AUTH_REQUIRED');
  assert.equal(t.log.created.length, 1);
});

test('予約以外の操作は今までどおり（署名なしでも ping とメニューは返る）', () => {
  const t = makeCtx();
  assert.equal(t.get({ action: 'ping' }).ok, true);
  t.ctx.getActiveOptions = () => [];
  assert.equal(t.get({ action: 'menu_prices' }).status, 'ok');
});

// ---- 予約Bot の返事の失敗 ----
function botCtx(opts) {
  opts = opts || {};
  const sent = [];
  const cache = new Map();
  const ctx = {
    console, Logger: { log: () => {} }, String, JSON,
    CacheService: { getScriptCache: () => { if (opts.cacheThrow) throw new Error('cache'); return { get: (k) => (cache.has(k) ? cache.get(k) : null), put: (k, v) => cache.set(k, v) }; } },
    BOT_TYPE: { BOOKING: 'booking' },
    getConfig: () => ({ adminGroupId: '-100999' }),
    sendMessage: (bot, chat, text) => { if (opts.sendThrow) throw new Error('tg down'); sent.push({ bot, chat: String(chat), text }); return { ok: true }; }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'v7', 'BookingBot.gs'), 'utf8'), ctx, { filename: 'BookingBot.gs' });
  return { ctx, sent, cache };
}

test('予約Bot: 処理に失敗したら管理グループへ1通。例外は外へ出さない（やり直しをしない）', () => {
  const t = botCtx();
  t.ctx.dispatchBookingMessage = () => { throw new Error('sheet timeout'); };
  assert.doesNotThrow(() => t.ctx.handleBookingBotUpdate({ update_id: 901, message: { chat: { id: 7000001, type: 'private' }, text: 'hi' } }));
  assert.equal(t.sent.length, 1);
  assert.equal(t.sent[0].chat, '-100999');
  assert.match(t.sent[0].text, /処理できませんでした/);
  assert.match(t.sent[0].text, /7000001/);
  assert.match(t.sent[0].text, /901/);
  assert.match(t.sent[0].text, /sheet timeout/);
  assert.ok(!/hi/.test(t.sent[0].text.replace('sheet timeout', '')), 'お客様の文は載せない');
});

test('予約Bot: 同じ相手・同じ失敗の知らせは10分に1回まで。別の相手は別に知らせる', () => {
  const t = botCtx();
  t.ctx.dispatchBookingMessage = () => { throw new Error('sheet timeout'); };
  const up = (id, chat) => ({ update_id: id, message: { chat: { id: chat, type: 'private' } } });
  t.ctx.handleBookingBotUpdate(up(1, 7000001));
  t.ctx.handleBookingBotUpdate(up(2, 7000001));
  t.ctx.handleBookingBotUpdate(up(3, 7000002));
  assert.equal(t.sent.length, 2);
});

test('予約Bot: 管理グループからの返信の失敗は、その旨を書く。知らせの送信に失敗しても落ちない', () => {
  const t = botCtx();
  t.ctx.dispatchBookingMessage = () => { throw new Error('x'); };
  t.ctx.handleBookingBotUpdate({ update_id: 5, message: { chat: { id: -100999, type: 'supergroup' } } });
  assert.match(t.sent[0].text, /送り元: 管理グループ/);
  assert.match(t.sent[0].text, /お客様に届いていない可能性/);
  const t2 = botCtx({ sendThrow: true });
  t2.ctx.dispatchBookingMessage = () => { throw new Error('x'); };
  assert.doesNotThrow(() => t2.ctx.handleBookingBotUpdate({ update_id: 6, message: { chat: { id: 7000001 } } }));
  const t3 = botCtx({ cacheThrow: true });
  t3.ctx.dispatchBookingMessage = () => { throw new Error('x'); };
  t3.ctx.handleBookingBotUpdate({ update_id: 7, message: { chat: { id: 7000001 } } });
  assert.equal(t3.sent.length, 1);
});

test('予約Bot: うまく処理できた時は何も知らせない', () => {
  const t = botCtx();
  t.ctx.dispatchBookingMessage = () => {};
  t.ctx.handleBookingBotUpdate({ update_id: 8, message: { chat: { id: 7000001 } } });
  assert.equal(t.sent.length, 0);
});
