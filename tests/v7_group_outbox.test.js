/** 業務Bot が置いた案内を予約Bot が送る（v7/GroupOutbox.gs・v7-operations/GroupOutboxOps.gs・2026-12-19）。シートと Telegram はにせもの */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function world(o = {}) {
  let rows = null; const sent = [];
  const sheet = {
    getLastRow: () => rows.length, setFrozenRows: () => {}, appendRow: (r) => rows.push(r.slice()),
    getDataRange: () => ({ getValues: () => rows.map((r) => r.slice()) }),
    getRange: (r, c, h = 1, w = 1) => ({
      setValue: (v) => { rows[r - 1][c - 1] = v; }, setValues: (v) => { v.forEach((x, i) => { rows[r - 1 + i] = x.slice(); }); },
      getValues: () => rows.slice(r - 1, r - 1 + h).map((x) => x.slice(c - 1, c - 1 + w)) }),
  };
  const ss = { getSheetByName: () => (rows ? sheet : null), insertSheet: () => { rows = []; return sheet; } };
  const ctx = {
    Logger: { log: () => {} }, BOT_TYPE: { BOOKING: 'b' }, Date,
    LockService: { getScriptLock: () => ({ tryLock: () => !o.busy, releaseLock: () => {} }) },
    SpreadsheetApp: { openById: () => ss, flush: () => {} }, getSpreadsheet: () => ss,
    getConfig: () => ({ v7SpreadsheetId: 'x', adminGroupId: 'ADMIN' }),
    findShopLinkByShopId_: (id) => (id === 'SHOP-A' ? { obj: { 状態: o.link || '連携済', 'グループchat_id': '-1' } } : id === 'SHOP-CAR' ? { obj: { 状態: '連携済', 'グループchat_id': '-2' } } : null),
    isIndividualPartnerShop_: (id) => id === 'SHOP-A',
    sendMessage: (b, c, t) => { sent.push([c, t]); return { ok: c === 'ADMIN' || !o.fail }; },
  };
  vm.createContext(ctx); vm.runInContext(src('v7-operations/GroupOutboxOps.gs') + '\n' + src('v7/GroupOutbox.gs'), ctx);
  return { ctx, sent, rows: () => rows, state: (i = 1) => rows[i][5] };
}

test('タブが無ければ作って置き、予約Bot がグループへ1回だけ送る', () => {
  const w = world();
  assert.equal(w.ctx.queueGroupNotice_('2026-12A', 'SHOP-A', 'Demo', 'hello'), true);
  assert.equal(w.ctx.queueGroupNotice_('2026-12A', 'SHOP-A', 'Demo', 'hello'), true);
  assert.equal(w.rows().length, 2);   // 同じ受付キーは1行だけ
  assert.equal(w.ctx.sendGroupOutbox_(), 1); assert.equal(w.ctx.sendGroupOutbox_(), 0);
  assert.deepEqual(w.sent, [['-1', 'hello']]); assert.equal(w.state(), '送信済み');
});
test('車屋・つながっていない相手には送らず、管理グループに知らせる', () => {
  for (const [id, o] of [['SHOP-CAR', {}], ['SHOP-X', {}], ['SHOP-A', { link: '停止' }]]) {
    const w = world(o); w.ctx.queueGroupNotice_('k', id, 'Demo', 'hello'); assert.equal(w.ctx.sendGroupOutbox_(), 0);
    assert.deepEqual(w.sent.map((x) => x[0]), ['ADMIN']); assert.equal(w.state(), '止めた');
    w.ctx.sendGroupOutbox_(); assert.equal(w.sent.length, 1);   // 知らせは1回だけ
  }
});
test('途中で止まった行・送れなかった行は送り直さない・古い行は送らない', () => {
  let w = world(); w.ctx.queueGroupNotice_('k', 'SHOP-A', 'Demo', 'hello'); w.rows()[1][5] = '送信中'; w.ctx.sendGroupOutbox_(); w.ctx.sendGroupOutbox_();
  assert.deepEqual(w.sent.map((x) => x[0]), ['ADMIN']); assert.equal(w.state(), '要確認');
  w = world({ fail: true }); w.ctx.queueGroupNotice_('k', 'SHOP-A', 'Demo', 'hello'); w.ctx.sendGroupOutbox_(); w.ctx.sendGroupOutbox_();
  assert.deepEqual(w.sent.map((x) => x[0]), ['-1', 'ADMIN']);
  w = world(); w.ctx.queueGroupNotice_('k', 'SHOP-A', 'Demo', 'hello'); w.rows()[1][1] = new Date(Date.now() - 6 * 864e5); w.ctx.sendGroupOutbox_();
  assert.deepEqual(w.sent.map((x) => x[0]), ['ADMIN']);
});
test('タブが無い・混んでいる時は何もしない', () => {
  assert.equal(world().ctx.sendGroupOutbox_(), 0);
  const w = world({ busy: true }); assert.equal(w.ctx.queueGroupNotice_('k', 'SHOP-A', 'Demo', 'x'), false);
});
