/**
 * v7: 受付の状態と設定（TgRelay.gs）は、同じ実行の中で1回読んだものを使い回す（2026-12-19）
 *
 * 実行: node --test "tests/*.test.js"
 *
 *   - 1回の見回りの中で、状態（tg_relay_state_v1）と設定3つを Script Properties から読むのは1回ずつ
 *   - 状態を書いたら使い回しを捨てる。書く直前は必ず読み直す（ほかの実行が書いた分を消さない）
 *   - 呼び元が受け取った状態を書き換えても、使い回しの元は変わらない
 *   - 時間（TG_RELAY_MEMO_MS_）を過ぎたら読み直す
 * ※ このファイルは v7/ の外に置く（v7/ の .js は clasp push で本番に送られるため）。値は架空
 */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'v7', f), 'utf8');
const GOOD = { TG_RELAY_URL: 'https://abcdefgh.supabase.co/functions/v1/tg-relay', TG_RELAY_KEY: 'k'.repeat(32), TG_WEBHOOK_SECRET: 'S'.repeat(40) };
const KEY = 'tg_relay_state_v1';

function world(state, o = {}) {
  const props = new Map(Object.entries(Object.assign({ [KEY]: JSON.stringify(state) }, o.noCfg ? {} : GOOD)));
  const reads = {}, cache = {}, tg = [];
  const ctx = {
    Logger: { log: () => {} }, BOT_TYPE: { BOOKING: 'booking', FIELD: 'field' },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => { reads[k] = (reads[k] || 0) + 1; if (o.readThrows) throw new Error('props down'); return props.has(k) ? props.get(k) : null; },
      setProperty: (k, v) => props.set(k, String(v)), deleteProperty: (k) => props.delete(k) }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; }, remove: (k) => { delete cache[k]; }, removeAll: () => {} }) },
    ScriptApp: { getProjectTriggers: () => [], deleteTrigger: () => {}, newTrigger: () => ({ timeBased: () => ({ everyMinutes: () => ({ create: () => ({}) }) }) }) },
    UrlFetchApp: { fetch: () => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({ ok: true, gas: true, db: true }) }) },
    callTelegramApi: (bot, method) => { tg.push(bot + ':' + method); if (o.onTelegram) o.onTelegram(props); return { ok: o.deleteFails ? false : true }; },
    getWebhookInfo: (bot) => ({ ok: true, result: { url: GOOD.TG_RELAY_URL + '?bot=' + bot, pending_update_count: 0 } }),
    sendMessage: () => {}, getConfig: () => ({ adminGroupId: 'A' }),
  };
  vm.createContext(ctx); vm.runInContext(src('TgRelay.gs') + '\n' + src('PollCadence.gs'), ctx);
  return { ctx, props, reads, tg };
}
const BOTH = { booking: 'relay', field: 'relay' };

test('1回の見回りの流れで、状態と設定を読むのは1回ずつ（今までは合わせて20回前後）', () => {
  const w = world(BOTH);
  // pollTelegramUpdates と同じ順番（BotPoller.gs）: 見張り → 間隔 → Bot ごとの受け取りの判定 → health
  w.ctx.tgRelayWatch_();
  w.ctx.pollCadenceWant_();
  assert.equal(w.ctx.tgRelayIsOn_('booking'), true);
  assert.equal(w.ctx.tgRelayIsOn_('field'), true);
  w.ctx.tgRelayPingWatch_();
  assert.equal(w.reads[KEY], 1, '状態は1回');
  assert.equal(w.reads.TG_RELAY_URL, 1); assert.equal(w.reads.TG_RELAY_KEY, 1); assert.equal(w.reads.TG_WEBHOOK_SECRET, 1);
});

test('状態を書いたら使い回しを捨てる（戻した直後の判定は新しい値）', () => {
  const w = world(BOTH);
  assert.equal(w.ctx.tgRelayIsOn_('booking'), true);
  assert.equal(w.ctx.tgRelayFallback_('booking', 'テスト'), true);
  assert.equal(w.ctx.tgRelayIsOn_('booking'), false, '戻した後は受付ではない');
  assert.equal(w.ctx.pollCadenceWant_(), 1, '見回りは毎分に戻す判定になる');
  assert.deepEqual(JSON.parse(w.props.get(KEY)), { booking: 'poll', field: 'relay', pendingFallback: {} });
  w.ctx.tgRelaySetMode_('booking', 'relay');
  assert.equal(w.ctx.tgRelayIsOn_('booking'), true);
});

test('書く直前は読み直す（Telegram を待つ間にほかの実行が書いた分を消さない）', () => {
  // 予約Bot を戻している間に、別の実行が業務Bot を poll に書いた
  const w = world(BOTH, { onTelegram: (props) => props.set(KEY, JSON.stringify({ booking: 'relay', field: 'poll' })) });
  w.ctx.tgRelayState_();   // 使い回しに古い値が入っている
  w.ctx.tgRelayFallback_('booking', 'テスト');
  const s = JSON.parse(w.props.get(KEY));
  assert.equal(s.booking, 'poll'); assert.equal(s.field, 'poll', '別の実行の書き込みが残る');
  // 外せなかった時（やり直し待ち）も同じ
  const w2 = world(BOTH, { deleteFails: true, onTelegram: (props) => props.set(KEY, JSON.stringify({ booking: 'relay', field: 'poll' })) });
  w2.ctx.tgRelayState_();
  w2.ctx.tgRelayFallback_('booking', 'テスト');
  const s2 = JSON.parse(w2.props.get(KEY));
  assert.equal(s2.field, 'poll'); assert.equal(s2.pendingFallback.booking, 'テスト');
  assert.equal(w2.ctx.tgRelayPendingFallback_('booking'), 'テスト', '書いた後の読みは新しい値');
});

test('受け取った状態を書き換えても、使い回しの元は変わらない', () => {
  const w = world(BOTH);
  const s = w.ctx.tgRelayState_(); s.booking = 'poll'; s.pendingFallback = { field: 'x' };
  assert.equal(w.ctx.tgRelayState_().booking, 'relay');
  assert.equal(w.ctx.tgRelayPendingFallback_('field'), '');
});

test('時間を過ぎたら読み直す・捨てたら読み直す（ほかの実行の書き込みを長く見落とさない）', () => {
  const w = world(BOTH);
  assert.equal(w.ctx.tgRelayIsOn_('booking'), true);
  w.props.set(KEY, JSON.stringify({ booking: 'poll', field: 'relay' }));   // ほかの実行が書いた
  assert.equal(w.ctx.tgRelayIsOn_('booking'), true, '同じ実行のすぐ後は使い回す');
  w.ctx.tgRelayMemoClear_();
  assert.equal(w.ctx.tgRelayIsOn_('booking'), false);
  w.props.set(KEY, JSON.stringify(BOTH));
  w.ctx.TG_RELAY_MEMO_MS_ = 0;   // 時間切れ
  assert.equal(w.ctx.tgRelayIsOn_('booking'), true);
  w.props.delete('TG_RELAY_KEY');
  assert.equal(w.ctx.tgRelayConfig_(), null, '設定も時間切れなら読み直す');
});

test('設定が無い・読めない時の動きは今までどおり（null）。読めなかった結果はおぼえない', () => {
  const none = world(BOTH, { noCfg: true });
  assert.equal(none.ctx.tgRelayConfig_(), null); assert.equal(none.ctx.tgRelayIsOn_('booking'), false);
  assert.equal(none.reads.TG_RELAY_URL, 1, '「無い」は同じ実行の中でおぼえる');
  const down = world(BOTH, { readThrows: true });
  assert.equal(down.ctx.tgRelayConfig_(), null); assert.equal(down.ctx.tgRelayConfig_(), null);
  assert.equal(down.reads.TG_RELAY_URL, 2, '読めなかった時は次も読みに行く');
  assert.deepEqual(JSON.parse(JSON.stringify(down.ctx.tgRelayState_())), {});
  down.ctx.tgRelayState_();
  assert.equal(down.reads[KEY], 2, '状態も、読めなかった時は次も読みに行く');
});
