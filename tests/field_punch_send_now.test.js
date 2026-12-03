/**
 * 現場アプリ（field/index.html）: 出勤・退勤をその場で送る（2026-12-03 「圏外から後送」が増えた件）
 *
 * 実行: node --test "tests/*.test.js"
 *
 *   - 位置を先に取ってあれば、待たずにその位置で送る
 *   - 位置が無いときは最大 1.5 秒だけ待つ（8 秒は待たない）
 *   - 出勤はその場で送る（now）。退勤も、出勤が送れていればその場で送る
 *   - 出勤がまだ送れていない退勤は、ふだんの順番待ち（出勤 → 退勤）に乗せる
 *   - 押した時刻（at）は押した瞬間のまま
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const HTML = fs.readFileSync(path.join(__dirname, '..', 'field', 'index.html'), 'utf8');
const OUTBOX = fs.readFileSync(path.join(__dirname, '..', 'field', 'outbox.js'), 'utf8');

function fn(name) {
  const start = HTML.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name + ' が無い');
  let i = HTML.indexOf('{', start), depth = 0;
  for (; i < HTML.length; i++) {
    if (HTML[i] === '{') depth++;
    else if (HTML[i] === '}' && --depth === 0) return HTML.slice(start, i + 1);
  }
  throw new Error(name);
}

function ctx(opts) {
  const timers = [];
  const calls = [];
  const c = vm.createContext({
    Promise, Date,
    setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; },
    navigator: { geolocation: { getCurrentPosition: (ok, ng) => { if (opts.geo) ok({ coords: opts.geo }); /* 返さない＝待ち */ } } },
    window: { confirm: () => true },
    S: { att: Object.assign({}, opts.att || {}), gpsPre: opts.gpsPre },
    ME: { chatId: 1, via: 'link', key: 'K' },
    TG: {},
    OPS_URL: 'https://ops',
    TEST: false,
    $: () => null,
    t: (k) => k, hhmm: () => '08:58', ppNow: () => 0, ppDate: () => '2026-12-03',
    toast: () => {}, render: () => {}, idbFail: () => {},
    Outbox: {
      uuid: () => 'cid-new',
      all: () => Promise.resolve(opts.list || []),
      enqueue: (kind, data, o) => { calls.push({ kind, data, o }); return Promise.resolve(); },
      kvSet: () => Promise.resolve(),
    },
  });
  vm.runInContext(['getGps', 'punchGps', 'doPunch'].map(fn).join('\n') + '\nvar PUNCH_GPS_WAIT_MS = 1500, PUNCH_GPS_FRESH_MS = 180000;', c);
  c.timers = timers; c.calls = calls;
  return c;
}
const tick = () => new Promise((r) => setImmediate(r));

test('先に取った位置があれば待たずに出勤をその場で送る', async () => {
  const c = ctx({ gpsPre: { v: { lat: 11.5, lng: 104.9, accuracy: 10 }, t: Date.now() } });
  c.doPunch('in');
  await tick(); await tick();
  assert.equal(c.calls.length, 1);
  assert.equal(c.calls[0].kind, 'punch_in');
  assert.equal(c.calls[0].o.now, true);
  assert.equal(c.calls[0].data.gps.lat, 11.5);
  assert.ok(c.calls[0].data.at);
});

test('位置が無いときは 1.5 秒だけ待つ（8 秒は待たない）', async () => {
  const c = ctx({});
  c.doPunch('in');
  await tick();
  assert.equal(c.calls.length, 0);
  const waits = c.timers.map((t) => t.ms);
  assert.ok(waits.includes(1500), String(waits));
  assert.ok(!waits.includes(8000), String(waits));
  c.timers.forEach((t) => t.f());
  await tick(); await tick();
  assert.equal(c.calls.length, 1);
  assert.equal(c.calls[0].data.gps, null);
  assert.equal(c.calls[0].o.now, true);
});

test('出勤が送れていれば退勤もその場で送る', async () => {
  const c = ctx({ geo: { latitude: 1, longitude: 2, accuracy: 3 }, att: { clockIn: '08:58', inCid: 'in-1' }, list: [{ client_id: 'in-1', status: 'sent' }] });
  c.doPunch('out');
  await tick(); await tick();
  assert.equal(c.calls[0].kind, 'punch_out');
  assert.equal(c.calls[0].o.after, 'in-1');
  assert.equal(c.calls[0].o.now, true);
});

test('出勤がまだ送れていない退勤は順番待ちに乗せる', async () => {
  const c = ctx({ geo: { latitude: 1, longitude: 2, accuracy: 3 }, att: { clockIn: '08:58', inCid: 'in-1' }, list: [{ client_id: 'in-1', status: 'local' }] });
  c.doPunch('out');
  await tick(); await tick();
  assert.equal(c.calls[0].o.after, 'in-1');
  assert.equal(c.calls[0].o.now, false);
});

test('送信待ち箱は、閉じる・裏に回す瞬間にも送り出す', () => {
  assert.match(OUTBOX, /addEventListener\('pagehide'/);
  assert.match(OUTBOX, /visibilityState === 'visible'\) kick\(\); else if \(!sending\) flush\(\)/);
});
