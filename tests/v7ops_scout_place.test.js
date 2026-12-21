// SCOUT: お店の場所を地図で選んで直す（2026-12-21）。salesLogShopPlace を、にせのシートで確かめる
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const GS = read('v7-operations/SalesLogManager.gs');
const pick = (name) => GS.match(new RegExp('function ' + name + '\\([\\s\\S]*?\\n}\\n'))[0];

function run(chatId, shopId, gps) {
  const writes = [];
  const ctx = { isFinite, Number, String, Math,
    findStaffByChatId: (c) => (c === '1' ? { staffId: 'T' } : null),
    getShopSheet_: () => 'SHOPS',
    findSheetRow_: (sh, col, v) => (v === 'S1' ? { row: 7, obj: { '店名': 'Test' } } : null),
    updateSheetRow_: (sh, row, u) => writes.push({ sh, row, u }) };
  vm.createContext(ctx);
  vm.runInContext(pick('normalizeSalesLogGps_') + pick('salesLogShopPlace'), ctx);
  return { res: ctx.salesLogShopPlace(chatId, shopId, gps), writes: JSON.parse(JSON.stringify(writes)) };
}

test('場所の3つの列だけを書く（ほかの列は触らない）', () => {
  const r = run('1', 'S1', { lat: 11.55660049, lng: '104.9284' });
  assert.equal(r.res.ok, true);
  assert.deepEqual(r.writes, [{ sh: 'SHOPS', row: 7, u: { '緯度': 11.5566, '経度': 104.9284, '緯度経度結合': '11.5566,104.9284' } }]);
});
test('スタッフでない・店が無い・位置がおかしい時は書かない', () => {
  for (const [a, e] of [[['9', 'S1', { lat: 1, lng: 1 }], 'STAFF_NOT_FOUND'], [['1', 'S9', { lat: 1, lng: 1 }], 'SHOP_NOT_FOUND'],
    [['1', 'S1', null], 'INVALID_GPS'], [['1', 'S1', { lat: 91, lng: 1 }], 'INVALID_GPS'], [['1', 'S1', { lat: 0, lng: 0 }], 'INVALID_GPS']]) {
    const r = run(...a); assert.equal(r.res.error, e); assert.equal(r.writes.length, 0);
  }
});
test('Router が saleslog_shop_place を受け、写しも新しくする', () => {
  assert.match(read('v7-operations/Router.gs'), /case 'saleslog_shop_place':[\s\S]{0,400}scoutSbAfterWrite_\(salesLogShopPlace\(chatId, shopId, body\.gps \|\| null\), shopId\)/);
});
