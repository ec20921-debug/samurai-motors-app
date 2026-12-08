/**
 * v7: グループの番号が変わった時の付け替え（GroupMigration.gs）と、予約Bot からの接続（BookingBot.gs）（2026-12-08）
 *
 * 実行: node --test "tests/*.test.js"
 *
 *   - migrate_to_chat_id（古いグループに届く）・migrate_from_chat_id（新しいグループに届く）のどちらでも付け替える
 *   - 書き換えるのは古い番号と完全に一致する行だけ。ほかの店の行は触らない
 *   - 2通目（もう書き換える行が無い）は管理グループに知らせない
 *   - 番号の形が合わない時は何も書かない
 *   - 台帳の設定が無ければ Supabase に送らない。ある時は ledger_groups の番号も書き換え、一覧の覚えを消す
 *   - ふつうの投稿は false（今までの処理に進む）
 *   - 予約Bot: 作り替えの知らせは /register や台帳に進まない。付け替えが落ちても Bot は止まらない
 *
 * テストに実際のグループの番号・店名は書かない（公開リポ）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const SB = 'https://abcdefgh.supabase.co';
const OLD = -5001111111;
const NEW = -1002222222222;
const HEADERS = ['shop_id', '店名', 'ワンタイムコード', 'グループchat_id', 'グループ名', '紐付け日時', '状態'];

function makeCtx(opts) {
  opts = opts || {};
  const state = {
    log: [], sent: [], calls: [], kv: new Map(Object.entries(opts.kv || {})), cacheRemoved: [], invalidated: 0,
    rows: opts.rows || [
      ['SHOP-TEST-1', 'Test Shop A', '111111', String(OLD), 'A', '2026-10-26', '連携済'],
      ['SHOP-TEST-2', 'Test Shop B', '222222', '-5003333333', 'B', '2026-10-26', '連携済'],
      ['SHOP-TEST-3', 'Test Shop C', '333333', '', '', '', '待機中']
    ],
    patchStatus: 204
  };
  const sheet = {
    getLastRow: () => state.rows.length + 1,
    getDataRange: () => ({ getValues: () => [HEADERS.slice()].concat(state.rows.map((r) => r.slice())) }),
    getRange: (row, colNo) => ({ setValue: (v) => { if (opts.setFails) throw new Error('sheet down'); state.rows[row - 2][colNo - 1] = v; } })
  };
  const ctx = {
    console, Date, JSON, Math, Object, Array, String, Number, encodeURIComponent,
    Logger: { log: (m) => state.log.push(String(m)) },
    LockService: { getScriptLock: () => ({ waitLock: () => { if (opts.lockFails) throw new Error('busy'); }, releaseLock: () => {} }) },
    CacheService: { getScriptCache: () => ({ remove: (k) => state.cacheRemoved.push(k) }) },
    BOT_TYPE: { BOOKING: 'booking' },
    getConfig: () => ({ adminGroupId: '-100ADMIN' }),
    sendMessage: (bot, chatId, text) => state.sent.push({ bot, chatId, text }),
    getShopLinkSheet_: () => (opts.noSheet ? null : sheet),
    invalidateShopLinkCache_: () => { state.invalidated++; },
    kvGet_: (k) => (state.kv.has(k) ? state.kv.get(k) : null),
    kvSet_: (k, v) => { if (opts.kvFails) throw new Error('kv down'); state.kv.set(k, v); },
    SELF_REG_GID_PREFIX: 'selfreg_gid_',
    LEDGER_GROUPS_CACHE_KEY_: 'ledger_groups_v1'
  };
  if (opts.ledger) {
    ctx.ledgerConfig_ = () => ({ url: SB, sec: 'sb_secret_test' });
    ctx.ledgerSb_ = (cfg, method, p, body, prefer) => {
      state.calls.push({ method, path: p, body, prefer });
      return { ok: state.patchStatus >= 200 && state.patchStatus < 300, data: null, code: state.patchStatus };
    };
  }
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'v7', 'GroupMigration.gs'), 'utf8'), ctx, { filename: 'GroupMigration.gs' });
  return { ctx, state, run: (code) => vm.runInContext(code, ctx) };
}

test('古いグループに届く知らせ（migrate_to_chat_id）で、一致する行だけ新しい番号になる', () => {
  const { ctx, state } = makeCtx();
  const r = ctx.handleGroupMigration_({ chat: { id: OLD, type: 'group' }, migrate_to_chat_id: NEW });
  assert.equal(r, true);
  assert.equal(state.rows[0][3], String(NEW));
  assert.equal(state.rows[1][3], '-5003333333', 'ほかの店は触らない');
  assert.equal(state.rows[2][3], '');
  assert.equal(state.invalidated, 1);
  assert.equal(state.sent.length, 1);
  assert.equal(state.sent[0].chatId, '-100ADMIN');
  assert.match(state.sent[0].text, /Test Shop A/);
  assert.ok(!state.sent[0].text.includes(String(OLD)) && !state.sent[0].text.includes(String(NEW)), '知らせに番号を書かない');
});

test('新しいグループに届く知らせ（migrate_from_chat_id）でも同じ結果', () => {
  const { ctx, state } = makeCtx();
  assert.equal(ctx.handleGroupMigration_({ chat: { id: NEW, type: 'supergroup' }, migrate_from_chat_id: OLD }), true);
  assert.equal(state.rows[0][3], String(NEW));
  assert.equal(state.sent.length, 1);
});

test('2通目は書き換える行が無いので、管理グループに知らせない', () => {
  const { ctx, state } = makeCtx();
  ctx.handleGroupMigration_({ chat: { id: OLD, type: 'group' }, migrate_to_chat_id: NEW });
  ctx.handleGroupMigration_({ chat: { id: NEW, type: 'supergroup' }, migrate_from_chat_id: OLD });
  assert.equal(state.rows[0][3], String(NEW));
  assert.equal(state.sent.length, 1);
  assert.equal(state.invalidated, 1);
});

test('ふつうの投稿は false（今までの処理に進む）・何も書かない', () => {
  const { ctx, state } = makeCtx({ ledger: true });
  assert.equal(ctx.handleGroupMigration_({ chat: { id: OLD, type: 'group' }, text: 'hello' }), false);
  assert.equal(state.rows[0][3], String(OLD));
  assert.equal(state.calls.length, 0);
  assert.equal(state.sent.length, 0);
});

test('番号の形が合わない・同じ番号の時は何も書かない', () => {
  const bad = [
    { chat: { id: OLD, type: 'group' }, migrate_to_chat_id: 12345678 },          // プラス＝個人の番号
    { chat: { id: OLD, type: 'group' }, migrate_to_chat_id: '=1+1' },
    { chat: { id: OLD, type: 'group' }, migrate_to_chat_id: OLD },
    { chat: { id: 777, type: 'group' }, migrate_from_chat_id: OLD }
  ];
  bad.forEach((msg) => {
    const { ctx, state } = makeCtx({ ledger: true });
    assert.equal(ctx.handleGroupMigration_(msg), true, '作り替えの知らせとしては受け取る（ほかの処理に回さない）');
    assert.equal(state.rows[0][3], String(OLD));
    assert.equal(state.calls.length, 0);
    assert.equal(state.sent.length, 0);
  });
});

test('本人登録リンクの控えは、古い番号と一致する時だけ新しい番号に', () => {
  const a = makeCtx({ kv: { 'selfreg_gid_SHOP-TEST-1': String(OLD) } });
  a.ctx.handleGroupMigration_({ chat: { id: OLD, type: 'group' }, migrate_to_chat_id: NEW });
  assert.equal(a.state.kv.get('selfreg_gid_SHOP-TEST-1'), String(NEW));
  const b = makeCtx({ kv: { 'selfreg_gid_SHOP-TEST-1': '-5009999999' } });
  b.ctx.handleGroupMigration_({ chat: { id: OLD, type: 'group' }, migrate_to_chat_id: NEW });
  assert.equal(b.state.kv.get('selfreg_gid_SHOP-TEST-1'), '-5009999999');
});

test('台帳の設定が無ければ Supabase に送らない。ある時は ledger_groups を書き換えて一覧の覚えを消す', () => {
  const none = makeCtx();
  none.ctx.handleGroupMigration_({ chat: { id: OLD, type: 'group' }, migrate_to_chat_id: NEW });
  assert.equal(none.state.calls.length, 0);

  const on = makeCtx({ ledger: true });
  on.ctx.handleGroupMigration_({ chat: { id: OLD, type: 'group' }, migrate_to_chat_id: NEW });
  assert.equal(on.state.calls.length, 1);
  assert.equal(on.state.calls[0].method, 'patch');
  assert.equal(on.state.calls[0].path, '/rest/v1/ledger_groups?chat_id=eq.' + encodeURIComponent(String(OLD)));
  assert.deepEqual(JSON.parse(JSON.stringify(on.state.calls[0].body)), { chat_id: NEW });
  assert.ok(on.state.cacheRemoved.includes('ledger_groups_v1'));
  assert.ok(!on.state.sent[0].text.includes('⚠️'));
});

test('台帳の一覧を書き換えられなかった時は、管理グループに ⚠️ を出す（シートは書き換え済み）', () => {
  const { ctx, state } = makeCtx({ ledger: true });
  state.patchStatus = 500;
  ctx.handleGroupMigration_({ chat: { id: OLD, type: 'group' }, migrate_to_chat_id: NEW });
  assert.equal(state.rows[0][3], String(NEW));
  assert.equal(state.sent.length, 1);
  assert.match(state.sent[0].text, /⚠️/);
});

test('シートが無い・lock が取れない時も落ちない', () => {
  const a = makeCtx({ noSheet: true });
  assert.equal(a.ctx.handleGroupMigration_({ chat: { id: OLD, type: 'group' }, migrate_to_chat_id: NEW }), true);
  assert.equal(a.state.sent.length, 0);
  const b = makeCtx({ lockFails: true });
  assert.equal(b.ctx.handleGroupMigration_({ chat: { id: OLD, type: 'group' }, migrate_to_chat_id: NEW }), true);
  assert.equal(b.state.rows[0][3], String(NEW));
});

test('ログにグループの番号を出さない', () => {
  const { ctx, state } = makeCtx({ ledger: true });
  ctx.handleGroupMigration_({ chat: { id: OLD, type: 'group' }, migrate_to_chat_id: NEW });
  const all = state.log.join('\n');
  assert.ok(!all.includes(String(OLD)) && !all.includes(String(NEW)));
});

test('予約Bot: 作り替えの知らせは付け替えに渡り、/register・台帳には進まない。落ちても Bot は止まらない', () => {
  const src = fs.readFileSync(path.join(ROOT, 'v7', 'BookingBot.gs'), 'utf8');
  const make = (mig) => {
    const st = { order: [], log: [] };
    const ctx = {
      console, String, Logger: { log: (m) => st.log.push(String(m)) },
      getConfig: () => ({ adminGroupId: '-100ADMIN' }),
      handleAdminReply: () => st.order.push('admin'),
      handleGroupMigration_: mig(st),
      handleShopGroupMessage_: () => { st.order.push('register'); return false; },
      ledgerCaptureGroupMessage_: () => { st.order.push('ledger'); return false; }
    };
    vm.createContext(ctx);
    vm.runInContext(src, ctx, { filename: 'BookingBot.gs' });
    ctx.handleCustomerMessage = () => st.order.push('customer');
    return { ctx, st };
  };
  const a = make((st) => (msg) => { st.order.push('mig'); return !!msg.migrate_to_chat_id; });
  a.ctx.dispatchBookingMessage({ chat: { id: OLD, type: 'group' }, migrate_to_chat_id: NEW });
  assert.deepEqual(a.st.order, ['mig']);
  a.st.order.length = 0;
  a.ctx.dispatchBookingMessage({ chat: { id: OLD, type: 'group' }, text: 'hi' });
  assert.deepEqual(a.st.order, ['mig', 'register', 'ledger']);
  a.st.order.length = 0;
  a.ctx.dispatchBookingMessage({ chat: { id: 555, type: 'private' }, text: 'hi' });
  assert.deepEqual(a.st.order, ['customer'], '個人の DM では付け替えを呼ばない');
  a.st.order.length = 0;
  a.ctx.dispatchBookingMessage({ chat: { id: '-100ADMIN', type: 'supergroup' }, migrate_from_chat_id: OLD });
  assert.deepEqual(a.st.order, ['admin'], '管理グループは今までどおり');

  const b = make(() => () => { throw new Error('boom'); });
  b.ctx.dispatchBookingMessage({ chat: { id: OLD, type: 'group' }, text: '/register 123456' });
  assert.deepEqual(b.st.order, ['register', 'ledger']);
});

test('シートの番号が数値で入っていても一致する・同じ番号の行が2つあれば両方書き換える', () => {
  const { ctx, state } = makeCtx({ rows: [
    ['SHOP-TEST-1', 'Test Shop A', '111111', OLD, 'A', '', '連携済'],
    ['SHOP-TEST-4', 'Test Shop D', '444444', String(OLD), 'D', '', '連携済'],
    ['SHOP-TEST-2', 'Test Shop B', '222222', -5003333333, 'B', '', '連携済']
  ] });
  ctx.handleGroupMigration_({ chat: { id: OLD, type: 'group' }, migrate_to_chat_id: NEW });
  assert.equal(state.rows[0][3], String(NEW));
  assert.equal(state.rows[1][3], String(NEW));
  assert.equal(state.rows[2][3], -5003333333);
  assert.match(state.sent[0].text, /Test Shop A、Test Shop D/);
});

test('シートに書けなかった時・控えに書けなかった時は、管理グループに ⚠️ を出す', () => {
  const a = makeCtx({ setFails: true });
  assert.equal(a.ctx.handleGroupMigration_({ chat: { id: OLD, type: 'group' }, migrate_to_chat_id: NEW }), true);
  assert.equal(a.state.sent.length, 1);
  assert.match(a.state.sent[0].text, /Bot連携シートを書き換えられませんでした/);
  assert.ok(!a.state.sent[0].text.includes('このまま届きます'));
  const b = makeCtx({ kv: { 'selfreg_gid_SHOP-TEST-1': String(OLD) }, kvFails: true });
  assert.equal(b.ctx.handleGroupMigration_({ chat: { id: OLD, type: 'group' }, migrate_to_chat_id: NEW }), true);
  assert.equal(b.state.rows[0][3], String(NEW));
  assert.match(b.state.sent[0].text, /本人登録リンクの控え/);
});

test('16桁を超える番号は受け付けない・管理グループ自身の作り替えは書き換えずログだけ', () => {
  const a = makeCtx({ ledger: true });
  a.ctx.handleGroupMigration_({ chat: { id: OLD, type: 'group' }, migrate_to_chat_id: '-1234567890123456' });
  assert.equal(a.state.rows[0][3], String(OLD));
  assert.equal(a.state.calls.length, 0);
  const b = makeCtx({ ledger: true });
  b.ctx.getConfig = () => ({ adminGroupId: String(OLD) });
  assert.equal(b.ctx.handleGroupMigration_({ chat: { id: NEW, type: 'supergroup' }, migrate_from_chat_id: OLD }), true);
  assert.equal(b.state.rows[0][3], String(OLD));
  assert.equal(b.state.calls.length, 0);
  assert.ok(b.state.log.some((l) => l.includes('ADMIN_GROUP_ID')));
});
