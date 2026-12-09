/**
 * v7-operations: 日報の在庫欄（金曜）は数だけ（2026-12-09・InventoryManager.gs）
 * 実行: node --test "tests/*.test.js"
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeCtx(rows) {
  const sheet = {
    getLastRow: () => rows.length,
    getRange: (r, c, nr, nc) => ({ getValues: () => rows.slice(r - 1, r - 1 + nr).map((x) => x.slice(c - 1, c - 1 + nc)) })
  };
  const ctx = {
    console, Logger: { log: () => {} }, Date,
    SpreadsheetApp: { openById: () => ({ getSheetByName: (n) => (n === '在庫マスター' ? sheet : null) }) }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'v7-operations', 'InventoryManager.gs'), 'utf8'), ctx);
  ctx.getInventorySpreadsheetId_ = () => 'inv';
  return ctx;
}

const fmt = (ms) => new Date(ms + 7 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
const head = ['ID', '写真', '写真URL', '品名（日本語）', '品名（クメール語）', '区分', '単位', '少ないライン', '最新在庫', '状態', '最終棚卸日', '購入記録', '有効'];

test('金曜: 今週数えた品目を「・品名：数＋単位」で全部。少ない・補充・ラインは出さない', () => {
  const recent = fmt(Date.now() - 3600e3), old = fmt(Date.now() - 10 * 86400e3);
  const ctx = makeCtx([head,
    ['INV-1', '', '', '耐水ペーパー', '', '', '枚', 10, 3, '🔴 少ない', recent, '', true],
    ['INV-2', '', '', 'スポンジ', '', '', '個', 2, 8, '', recent, '', true],
    ['INV-3', '', '', '去年の物', '', '', '個', 2, 5, '', old, '', true],
    ['INV-4', '', '', '使わない物', '', '', '個', 2, 5, '', recent, '', false]]);
  const s = ctx.buildInventorySection_('2026-12-11'); // 金曜
  assert.equal(s, '📦 <b>在庫（金曜の棚卸し）</b>\n数えた: 2 / 3 品目\n・耐水ペーパー：3枚\n・スポンジ：8個');
  assert.equal(ctx.buildInventorySection_('2026-12-10'), ''); // 木曜は出さない
});

test('金曜: 今週まだ数えていなければ ⚠️ だけ', () => {
  const ctx = makeCtx([head, ['INV-1', '', '', '耐水ペーパー', '', '', '枚', 10, 3, '', '2026-01-01 10:00', '', true]]);
  assert.match(ctx.buildInventorySection_('2026-12-11'), /⚠️ 今週の棚卸しがまだです/);
});
