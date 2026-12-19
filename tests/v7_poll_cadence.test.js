/** v7: 見回りの間隔の自動切り替え（PollCadence.gs・2026-12-19）。トリガーと設定はにせもの */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'v7', f), 'utf8');
const GOOD = { TG_RELAY_URL: 'https://abcdefgh.supabase.co/functions/v1/tg-relay', TG_RELAY_KEY: 'k'.repeat(32), TG_WEBHOOK_SECRET: 'S'.repeat(40) };
const BOTH = { booking: 'relay', field: 'relay' };

function world(state, o = {}) {
  const props = new Map(Object.entries(Object.assign({ tg_relay_state_v1: JSON.stringify(state) }, o.noCfg ? {} : GOOD, o.props || {})));
  const cache = {};
  let trig = (o.trig || ['pollTelegramUpdates:1', 'processTelegramQueue:1', 'send1HourReminders:15']).map((s) => s.split(':'));
  const ctx = {
    Logger: { log: () => {} }, BOT_TYPE: { BOOKING: 'booking', FIELD: 'field' },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (props.has(k) ? props.get(k) : null), setProperty: (k, v) => props.set(k, String(v)), deleteProperty: (k) => props.delete(k) }) },
    LockService: { getScriptLock: () => ({ tryLock: () => !o.busy, releaseLock: () => {} }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; } }) },
    ScriptApp: {
      getProjectTriggers: () => trig.map((t) => ({ getHandlerFunction: () => t[0], _t: t })),
      deleteTrigger: (h) => { if (o.deleteFails && !h._new) throw new Error('x'); trig = trig.filter((t) => t !== h._t); },
      newTrigger: (fn) => ({ timeBased: () => ({ everyMinutes: (m) => ({ create: () => { if (o.createFails === true || o.createFails === fn) throw new Error('quota'); const x = [fn, String(m)]; trig.push(x); return { getHandlerFunction: () => fn, _t: x, _new: true }; } }) }) }),
    },
    callTelegramApi: () => ({ ok: true }), sendMessage: () => {}, getConfig: () => ({ adminGroupId: 'A' }),
  };
  vm.createContext(ctx); vm.runInContext(src('TgRelay.gs') + '\n' + src('PollCadence.gs'), ctx);
  return { ctx, props, cache, trig: () => trig.map((t) => t.join(':')).sort() };
}
const SLOW = ['pollTelegramUpdates:5', 'send1HourReminders:15'], FAST = ['pollTelegramUpdates:1', 'processTelegramQueue:1', 'send1HourReminders:15'];

test('どちらの Bot も受付なら5分ごとにし、毎分の processTelegramQueue を外す。ほかのトリガーはさわらない', () => {
  const w = world(BOTH);
  assert.equal(w.ctx.pollCadenceSync_(), 5); assert.deepEqual(w.trig(), SLOW);
  assert.equal(w.ctx.pollCadenceSync_(), 0); assert.deepEqual(w.trig(), SLOW);   // 2回目は何もしない
});
test('1つでも1分ごと・戻しのやり直し中・設定なし・自動の停止中は、毎分のまま', () => {
  for (const [s, o] of [[{ booking: 'relay' }, {}], [{ booking: 'relay', field: 'poll' }, {}], [Object.assign({ pendingFallback: { field: 'x' } }, BOTH), {}],
    [BOTH, { noCfg: true }], [BOTH, { props: { poll_cadence_hold_v1: '1' } }]]) {
    const w = world(s, o); assert.equal(w.ctx.pollCadenceSync_(), 0); assert.deepEqual(w.trig(), FAST);
  }
});
test('5分ごとの間に受付が戻された・設定が消えたら、すぐ毎分に戻す', () => {
  for (const [s, o] of [[{ booking: 'poll', field: 'relay' }, {}], [BOTH, { noCfg: true }]]) {
    const w = world(s, Object.assign({ trig: ['pollTelegramUpdates:5'], props: { poll_cadence_min_v1: '5' } }, o));
    assert.equal(w.ctx.pollCadenceSync_(), 1); assert.deepEqual(w.trig(), ['pollTelegramUpdates:1', 'processTelegramQueue:1']);
  }
});
test('無効化（tgRelayDisable）は、その場で毎分に戻す', () => {
  const w = world(BOTH, { trig: ['pollTelegramUpdates:5'], props: { poll_cadence_min_v1: '5' } });
  w.ctx.tgRelayDisableBooking(); assert.deepEqual(w.trig(), ['pollTelegramUpdates:1', 'processTelegramQueue:1']);
});
test('トリガーを作れなかった時は、古いものを消さず記録も変えない（次の見回りでやり直す）', () => {
  const w = world(BOTH, { createFails: true });
  assert.throws(() => w.ctx.pollCadenceSync_()); assert.deepEqual(w.trig(), FAST); assert.equal(w.props.has('poll_cadence_min_v1'), false);
});
test('古いトリガーを消せなくても止まらない', () => {
  const w = world(BOTH, { deleteFails: true });
  assert.equal(w.ctx.pollCadenceSync_(), 5); assert.ok(w.trig().includes('pollTelegramUpdates:5'));
});
test('手で毎分に戻すと自動では5分にならない。自動に戻すと合わせ直す', () => {
  const w = world(BOTH, { trig: ['pollTelegramUpdates:5'], props: { poll_cadence_min_v1: '5' } });
  w.ctx.pollCadenceForceEveryMinute(); assert.deepEqual(w.trig(), ['pollTelegramUpdates:1', 'processTelegramQueue:1']);
  assert.equal(w.ctx.pollCadenceSync_(), 0);
  w.ctx.pollCadenceAuto(); assert.deepEqual(w.trig(), ['pollTelegramUpdates:5']);
});
test('2本目を作れなかった時は、作った1本目も消して元のままにする（増え続けない）', () => {
  const w = world({ booking: 'poll', field: 'relay' }, { trig: ['pollTelegramUpdates:5'], props: { poll_cadence_min_v1: '5' }, createFails: 'processTelegramQueue' });
  assert.throws(() => w.ctx.pollCadenceSync_()); assert.deepEqual(w.trig(), ['pollTelegramUpdates:5']);
});
test('二重に残ったトリガーは、1時間に1回の点検で張り直す。ほかの実行が張り替え中なら見送る', () => {
  const dup = { trig: ['pollTelegramUpdates:5', 'pollTelegramUpdates:5', 'processTelegramQueue:1'], props: { poll_cadence_min_v1: '5' } };
  let w = world(BOTH, dup); assert.equal(w.ctx.pollCadenceSync_(), 5); assert.deepEqual(w.trig(), ['pollTelegramUpdates:5']);
  assert.equal(w.ctx.pollCadenceSync_(), 0);
  w = world(BOTH, Object.assign({ busy: true }, dup)); assert.equal(w.ctx.pollCadenceSync_(), 0); assert.equal(w.trig().length, 3);
});
