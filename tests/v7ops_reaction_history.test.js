/**
 * v7-operations: 反応（A〜D）を押し直した時に前の反応を残す（SalesLogManager.gs・2026-12-17）
 * 実行: node --test "tests/*.test.js" ／ シートに触らない部分だけ
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ctx = { console, Logger: { log: () => {} } };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'v7-operations', 'SalesLogManager.gs'), 'utf8'), ctx);
let row, saved;
ctx.formatSalesLogDateCell_ = (v) => String(v || '');
ctx.findStaffByChatId = () => ({ nameJp: 'テスト' });
ctx.getSalesLogSheet_ = () => ({});
ctx.findSheetRow_ = () => ({ row: 2, obj: row });
ctx.updateSheetRow_ = (s, r, u) => { saved = u; Object.assign(row, u); };
ctx.refreshShopAggregates_ = () => {};
const press = (now, p) => { ctx.salesLogNow_ = () => now; ctx.salesLogUpdate('1', 'V1', p); return row['反応の履歴']; };
const start = (r) => { row = { visit_id: 'V1', shop_id: 'S1', '日時': '2026-12-17 10:20', '反応': r, '反応の履歴': '' }; };

test('B→A→C と押し直すと、全部残る。最新の反応は新しいほう', () => {
  start('B');
  assert.equal(press('2026-12-17 15:30', { reaction: 'A' }), '10:20 B → 15:30 A');
  assert.equal(press('2026-12-17 16:00', { reaction: 'C' }), '10:20 B → 15:30 A → 16:00 C');
  assert.equal(row['反応'], 'C');
  assert.equal(ctx.visitRowToApi_(row).reactionLog, '10:20 B → 15:30 A → 16:00 C');
});
test('同じ反応・はじめての反応・メモだけの直しでは、履歴を書かない', () => {
  start('B'); press('2026-12-17 11:00', { reaction: 'B' }); assert.ok(!('反応の履歴' in saved));
  press('2026-12-17 11:00', { memo: 'x' }); assert.ok(!('反応の履歴' in saved));
  start(''); press('2026-12-17 11:00', { reaction: 'A' }); assert.ok(!('反応の履歴' in saved));
});
test('別の日に直した時は日付も残す。消した時も残す', () => {
  start('B');
  assert.equal(press('2026-12-20 09:00', { reaction: 'D' }), '10:20 B → 12/20 09:00 D');
  assert.equal(press('2026-12-20 09:05', { reaction: '' }), '10:20 B → 12/20 09:00 D → 12/20 09:05 —');
});
