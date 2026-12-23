/**
 * 現場アプリ: 開いたまま日をまたいだ時の打刻と、送れなかった記録の中身（2026-12-23）
 * 実行: node --test "tests/*.test.js"（本番にはつながない・名前は架空）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const HTML = fs.readFileSync(path.join(__dirname, '..', 'field', 'index.html'), 'utf8');
function fn(name) {
  const start = HTML.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name + ' が無い');
  let i = HTML.indexOf('{', start), depth = 0;
  for (; i < HTML.length; i++) { if (HTML[i] === '{') depth++; else if (HTML[i] === '}' && --depth === 0) return HTML.slice(start, i + 1); }
  throw new Error(name);
}
const tick = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
function ctx(o) {
  o = o || {};
  const log = { render: 0, load: 0, enq: [], kv: {} };
  const c = vm.createContext({
    S: { day: '2026-12-22', view: 'home', att: { clockIn: '08:59', clockOut: '21:15', localIn: '08:59', localOut: '21:15' }, done: { a: true }, duty: { date: '2026-12-22' }, dutyNg: true, obList: [],
      items: [{ id: 'y', date: '2026-12-22' }], tomorrow: [{ id: 't', date: '2026-12-23' }], calToday: [], calTom: [{ date: '2026-12-23' }] },
    ME: { chatId: '1', via: 'link', key: 'k' }, OPS_URL: 'x', TEST: false, idbFail: () => { throw new Error('idbFail'); }, today: '2026-12-22', document: { activeElement: null }, window: { confirm: () => { if (o.onConfirm) o.onConfirm(c); return true; } },
    canPunch: () => true, render: () => { log.render++; }, loadData: () => { log.load++; return Promise.resolve(); },
    Outbox: { kvGet: (k) => Promise.resolve((o.kv || {})[k]), kvSet: (k, v) => { log.kv[k] = v; }, enqueue: (k) => { log.enq.push(k); return Promise.resolve(); }, uuid: () => 'u' },
    postOps: o.postOps || (() => Promise.resolve({ ok: true, clockIn: '', clockOut: '' })),
    toMin: () => 0, hhmm: (d) => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'), ppNow: () => new Date(), toast: () => {}, $: () => null, getGps: o.getGps || (() => new Promise(() => {})), PUNCH_OUT_WAIT: 0,
    esc: (s) => String(s).replace(/</g, '&lt;'), t: (k) => k,
  });
  vm.runInContext('function ppDate() { return today; }\n' + ['dayReset', 'dayCheck', 'isTyping', 'loadAttendance', 'doPunch', 'reviewKind', 'reviewWhen', 'reviewHtml'].map(fn).join('\n'), c);
  c.log = log; return c;
}
test('同じ日のうちは何も変えない', () => {
  const c = ctx(); assert.equal(c.dayCheck(), false); assert.equal(c.S.att.clockOut, '21:15'); assert.equal(c.log.load, 0);
});
test('日が変わったら昨日の打刻が消え、読み直す', async () => {
  const c = ctx(); c.today = '2026-12-23';
  assert.equal(c.dayCheck(), true); assert.equal(c.S.att.clockIn, ''); assert.equal(c.S.att.localOut, undefined);
  assert.equal(c.log.render, 1); await tick(); assert.equal(c.log.load, 1); assert.equal(c.dayCheck(), false);
});
test('昨日の画面のまま出勤・退勤を押しても打刻は送らず、今日の画面に描き直す', () => {
  for (const type of ['in', 'out']) { const c = ctx(); c.S.att = { clockIn: '08:28', clockOut: '' }; c.today = '2026-12-23'; c.doPunch(type); assert.deepEqual(c.log.enq, []); assert.equal(c.S.att.clockIn, ''); assert.equal(c.log.render, 1); }
});
test('手で更新した時も、昨日の打刻を今日の控えに書かない', async () => {
  const c = ctx(); c.today = '2026-12-23'; await c.loadAttendance(); assert.equal(c.S.att.clockIn, ''); assert.equal(c.log.kv['att:2026-12-23'].localIn, undefined);
});
test('読んでいる間に日が変わった返事は使わない', async () => {
  let done; const c = ctx({ postOps: () => new Promise((r) => { done = r; }) });
  const p = c.loadAttendance(); c.today = '2026-12-23'; c.dayReset(); done({ ok: true, clockIn: '08:59', clockOut: '21:15' }); await p;
  assert.equal(c.S.att.clockIn, '');
});
test('その日の控えがあれば戻す', async () => {
  const c = ctx({ kv: { 'att:2026-12-23': { clockIn: '08:10', clockOut: '' } } }); c.today = '2026-12-23'; c.dayCheck(); await tick(); assert.equal(c.S.att.clockIn, '08:10');
});
test('送れなかった記録: 押すまでは件数だけ・開くと種類とプノンペン時間と理由', () => {
  const c = ctx(); assert.equal(c.reviewHtml(), '');
  c.S.obList = [{ status: 'review', kind: 'punch_out', payload: { at: '2026-12-15T01:30:00.000Z' }, last_error: 'NOT_PUNCHED_IN<b>' }, { status: 'sent', kind: 'punch_in' }];
  assert.ok(c.reviewHtml().includes('rv_show (1)'));
  c.S.rvOpen = true; const h = c.reviewHtml();
  for (const s of ['rv_out', '15/12 08:30', 'NOT_PUNCHED_IN&lt;b>', 'rv_hint']) assert.ok(h.includes(s), s);
});
test('時計・画面に戻った時・起動時につながっている', () => {
  assert.ok(/setInterval\(function \(\) \{ var c = \$\('clock'\);[^\n]*dayCheck\(\);/.test(HTML));
  assert.ok(/visibilityState === 'visible'\) dayCheck\(\)/.test(HTML)); assert.ok(/pageshow'[^\n]*dayCheck/.test(HTML)); assert.ok(fn('boot').includes('S.day = today'));
});
test('昨日の予約は消え、前の日に読んだ明日の分が今日に移る（圏外でも）', () => {
  const c = ctx(); c.today = '2026-12-23'; c.dayReset();
  assert.deepEqual(c.S.items.map((i) => i.id), ['t']); assert.equal(c.S.tomorrow.length, 0); assert.equal(c.S.calToday.length, 1);
});
test('確認の画面の間に日が変わったら打刻しない', () => {
  const c = ctx({ onConfirm: (x) => { x.today = '2026-12-23'; } }); c.S.att = { clockIn: '08:28', clockOut: '' }; c.doPunch('out'); assert.deepEqual(c.log.enq, []);
});
test('位置を待つ間に日が変わったら、記録は送るが今日の画面には入れない', async () => {
  let go; const c = ctx({ getGps: () => new Promise((r) => { go = r; }) }); c.S.att = { clockIn: '08:28', clockOut: '' };
  c.doPunch('out'); c.today = '2026-12-23'; go(null); await tick();
  assert.deepEqual(c.log.enq, ['punch_out']); assert.equal(c.S.att.clockOut, ''); assert.equal(c.S.att.localOut, undefined);
});
