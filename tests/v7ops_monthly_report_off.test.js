/**
 * v7-operations: 提携先のグループへの月次レポートを止める（2026-10-31 ShopProvisioningManager.gs PARTNER_MONTHLY_REPORT_TO_GROUPS）
 *
 * 実行: node --test "tests/*.test.js"
 *   Daisuke「月次レポートは一旦無しにしよう。すべての提携で。まだいろいろ変わるかもしれないから」
 *   - false（標準）: 車屋・個人提携・飲食店のどのグループにも送らない。紹介料の記帳・パートナー精算・管理グループへのまとめは続ける
 *   - true に戻せば従来どおりグループへ送る
 * シート・Telegram はスタブ（本番には触れない）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function run(toGroups, opts) {
  opts = opts || {};
  const log = { props: opts.props || {}, texts: [], queued: [], groupSends: [], adminSends: [], synced: 0, settled: [] };
  const ctx = { console, Logger: { log: () => {} } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'v7-operations', 'ShopProvisioningManager.gs'), 'utf8'), ctx, { filename: 'ShopProvisioningManager.gs' });
  ctx.__log = log;
  vm.runInContext(`
    PARTNER_MONTHLY_REPORT_TO_GROUPS = ${toGroups ? 'true' : 'false'};
    Utilities = { formatDate: function() { return '2026-10'; } };
    BOT_TYPE = { INTERNAL: 'internal' };
    PARTNER_LANG_SHOP_DEFAULT = ['km', 'en'];
    INDIVIDUAL_PARTNER_KIND_COL = '提携の種類';
    COMMISSION_DEFAULT_RATE = 30;
    individualPartnersById_ = function() { return { 'SHOP-HIRO': { kind: 'individual' }, 'SHOP-PJ': { kind: 'restaurant' }, 'SHOP-NEW': { kind: 'individual', name: 'New Person' } }; };
    syncIndividualPartnerCommissions_ = function() { __log.synced++; };
    buildPartnerSettlement = function(ym) { __log.settled.push(ym); };
    ensureShopLinkSheet_ = function() { return { getDataRange: function() { return { getValues: function() { return [
      ['shop_id', '店名', 'グループchat_id', '状態'],
      ['SHOP-LUXE', 'LUXE Auto', '-100', '連携済'],
      ['SHOP-HIRO', 'Test Partner', '-200', '連携済'],
      ['SHOP-PJ', 'PJ Restaurant', '-300', '連携済'],
      ['SHOP-PICASSO', 'Picasso', '-400', '連携済']
    ]; } }; } }; };
    sourcePartnerShopIds_ = function() { return { 'SHOP-PICASSO': true }; };
    aggregateCommissionsByShop_ = function() { return { 'SHOP-LUXE': { count: 6, sales: 141, commission: 42.3, ourShare: 98.7, outstanding: 0, owedToShop: 0, rates: { 30: true } } }; };
    getShopSheet_ = function() { return null; };
    readSheetObjects_ = function() { return []; };
    shopCommissionTerms_ = function() { return { rate: 30 }; };
    shopGroupLangsOps_ = function() { return ['km', 'en']; };
    individualGroupLangsOps_ = function() { return ['en', 'km']; };
    individualOwedUpTo_ = function() { return ${JSON.stringify(opts.owed || { 'SHOP-HIRO': 3.15 })}; };
    getShopProvProps_ = function() { return { bookingBotToken: 'x' }; };
    buildIndividualMonthlyReport_ = function() { return 'indiv report'; };
    buildShopMonthlyReportText_ = function() { return 'shop report'; };
    PropertiesService = { getScriptProperties: function() { return { getProperty: function(k) { return __log.props[k] || null; }, setProperty: function(k, v) { __log.props[k] = v; } }; } };
    individualPayoutSentKey_ = function(id, ym) { return ym + id; };
    individualUnpaidRows_ = function() { return [{ day: '2026-10-05', services: 'WASH', commission: 3.15 }]; };
    buildIndividualPayoutNotice_ = function() { return 'payout notice'; };
    queueGroupNotice_ = function(key, shopId, shopName, text) { __log.queued.push(shopId); __log.texts.push(text); return ${opts.fail ? 'false' : 'true'}; };
    sendViaBookingBot_ = function(token, chatId, text) { __log.groupSends.push(chatId); __log.texts.push(text); return ${opts.fail ? 'false' : 'true'}; };
    getConfig = function() { return { adminGroupId: 'admin', adminPartnerThreadId: '' }; };
    sendMessage = function(bot, chatId, text) { __log.adminSends.push(text); };
    sendShopMonthlyReports();
  `, ctx);
  return log;
}

test('標準: 車屋・飲食店には送らない。個人の紹介者にはお支払いのご案内だけを送る・記帳と精算とまとめは続ける', () => {
  assert.equal(vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'v7-operations', 'ShopProvisioningManager.gs'), 'utf8') + ';PARTNER_MONTHLY_REPORT_TO_GROUPS',
    { Logger: { log: () => {} } }), false);
  const log = run(false);
  assert.deepEqual(log.groupSends, []);   // 業務Bot からは直接送らない
  assert.deepEqual(log.queued, ['SHOP-HIRO']);
  assert.deepEqual(log.texts, ['payout notice']);
  assert.equal(log.synced, 1);
  assert.deepEqual(log.settled, ['2026-10']);
  assert.equal(log.adminSends.length, 1);
  const admin = log.adminSends[0];
  assert.match(admin, /グループへのレポートは停止中/);
  assert.match(admin, /⏸ LUXE Auto: 6台/);
  assert.match(admin, /✅ 🙋 Test Partner（個人の紹介者）: 案内を用意しました（1件/);
  assert.match(admin, /⏸ 🍽 PJ Restaurant（飲食店）/);
  assert.doesNotMatch(admin, /❌/);
});

test('true に戻せば従来どおり送る（レジデンス等は送らない）', () => {
  const log = run(true);
  assert.deepEqual(log.groupSends.sort(), ['-100', '-300']);
  assert.deepEqual(log.queued, ['SHOP-HIRO']);
  assert.match(log.adminSends[0], /送信結果/);
  assert.match(log.adminSends[0], /✅ LUXE Auto/);
});

test('お支払いのご案内: 払うものが無い月は送らない・同じ月に2回送らない・送れなかった時は印を付けない', () => {
  let log = run(false, { owed: {} });
  assert.deepEqual(log.groupSends, []);
  assert.match(log.adminSends[0], /➖ 🙋 Test Partner/);
  log = run(false, { props: { '2026-10SHOP-HIRO': '2026-11-01' } });
  assert.deepEqual(log.groupSends, []);
  assert.match(log.adminSends[0], /案内は手配済み/);
  log = run(false, { fail: true });
  assert.deepEqual(log.props, {});
  assert.match(log.adminSends[0], /❌ 🙋 Test Partner/);
});

test('グループがつながっていない紹介者に払うものがある時は、管理グループへ知らせる', () => {
  const log = run(false, { owed: { 'SHOP-NEW': 9 } });
  assert.match(log.adminSends[0], /⚠️ New Person: 紹介料の未払い9\.00\$/);
});

test('毎月の自動実行（毎時処理から）: 1〜5日の日本時間10〜20時に月1回だけ・失敗は管理グループへ知らせる', () => {
  const ctx = { console, Logger: { log: () => {} } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'v7-operations', 'ShopProvisioningManager.gs'), 'utf8'), ctx);
  const props = {}, sent = []; let runs = 0, fail = false;
  ctx.PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) };
  ctx.Utilities = { formatDate: (d, tz, f) => { const j = new Date(d.getTime() + 9 * 3600e3).toISOString(); return f === 'd' ? String(Number(j.slice(8, 10))) : f === 'H' ? String(Number(j.slice(11, 13))) : j.slice(0, 7); } };
  ctx.BOT_TYPE = { INTERNAL: 'internal' };
  ctx.getConfig = () => ({ adminGroupId: 'admin' });
  ctx.sendMessage = (b, c, t) => { sent.push(t); };
  ctx.sendShopMonthlyReports = () => { runs++; if (fail) throw new Error('テスト'); };
  const at0 = new Date('2026-12-19T12:00:00+09:00');
  ctx.maybeRunMonthlyPartnerReports_(at0); ctx.maybeRunMonthlyPartnerReports_(at0);
  assert.equal(sent.length, 1);   // 送信待ちのタブを使えない時の知らせは月に1回
  assert.match(sent[0], /送信待ちのタブを使えません/);
  ctx.groupOutboxSheet_ = () => ({}); sent.length = 0;
  const at = (jst) => ctx.maybeRunMonthlyPartnerReports_(new Date(jst + '+09:00'));
  assert.equal(at('2026-12-31T23:00:00'), false);
  assert.equal(at('2027-01-01T09:59:00'), false);
  assert.equal(at('2027-01-01T10:05:00'), true);
  assert.equal(at('2027-01-01T11:05:00'), false);
  assert.equal(at('2027-01-06T10:05:00'), false);
  assert.equal(runs, 1);
  fail = true;
  assert.equal(at('2027-02-03T15:00:00'), true);   // 1日に動かなかった月は5日までに追いつく
  assert.equal(at('2027-02-03T16:00:00'), false);
  assert.match(sent[0], /途中で止まりました/);
});
