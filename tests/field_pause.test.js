/**
 * 現場アプリ（field/index.html）: 作業の一時中断（2026-11-29 Run Kosal の要望）の確認
 *
 * 実行: node --test "tests/*.test.js"
 *
 * index.html から時間の計算の関数だけを取り出して Node の vm で動かす（時計は偽物）。
 *   - 中断中はサービスのタイマーが止まり、再開で同じサービスの続きから数える（完了にはしない）
 *   - 送る作業時間（workSec）は 開始〜終了 から中断した時間を引いたもの
 *   - 中断中に「完了」を押しても、中断の終わりが記録される
 *   - 中断の文言は日本語・クメール語の両方にある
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
  for (; i < HTML.length; i++) {
    if (HTML[i] === '{') depth++;
    else if (HTML[i] === '}' && --depth === 0) return HTML.slice(start, i + 1);
  }
  throw new Error(name);
}

function ctx() {
  const clock = { now: Date.parse('2026-11-29T03:00:00Z') };
  const FakeDate = class extends Date {
    constructor(...a) { super(...(a.length ? a : [clock.now])); }
    static now() { return clock.now; }
  };
  const c = vm.createContext({ Date: FakeDate });
  vm.runInContext(['svcSec', 'totalSvcSec', 'workSec', 'setActive', 'pauseSec', 'pauseJob', 'resumeJob'].map(fn).join('\n'), c);
  c.clock = clock;
  return c;
}
const MIN = 60000;

function newJob(c) {
  const job = { svc: { WASH: { acc: 0, since: 0, done: false, skip: false }, BODY: { acc: 0, since: 0, done: false, skip: false } },
    active: null, startAt: new Date(c.clock.now).toISOString(), endAt: null, paused: null, pauses: [] };
  c.setActive(job, 'WASH');
  return job;
}

test('中断中はタイマーが止まり、再開で同じサービスの続きから数える', () => {
  const c = ctx(), job = newJob(c);
  c.clock.now += 10 * MIN; c.pauseJob(job);
  assert.equal(Math.round(c.svcSec(job.svc.WASH)), 600);
  assert.equal(job.svc.WASH.done, false);
  c.clock.now += 15 * MIN;
  assert.equal(Math.round(c.svcSec(job.svc.WASH)), 600, '中断中は増えない');
  assert.equal(Math.round(c.pauseSec(job)), 900);
  c.resumeJob(job);
  c.clock.now += 5 * MIN;
  assert.equal(Math.round(c.svcSec(job.svc.WASH)), 900);
  assert.equal(job.active, 'WASH');
  assert.equal(job.pauses.length, 1);
});

test('送る作業時間は 開始〜終了 から中断を引く', () => {
  const c = ctx(), job = newJob(c);
  c.clock.now += 20 * MIN; c.setActive(job, null);        // 洗車おわり・次を選ばずに少し空く
  c.clock.now += 10 * MIN; c.pauseJob(job);               // 中断（サービスは動いていない）
  c.clock.now += 30 * MIN; c.resumeJob(job);
  c.setActive(job, 'BODY'); c.clock.now += 40 * MIN;
  c.setActive(job, null); job.endAt = new Date(c.clock.now).toISOString();
  // 開始〜終了 100分 − 中断 30分 = 70分（サービスの合計 60分より長いので 70分）
  assert.equal(Math.round(c.workSec(job) / 60), 70);
});

test('中断したまま「完了」を押しても中断の終わりが残る', () => {
  const c = ctx(), job = newJob(c);
  c.clock.now += 10 * MIN; c.pauseJob(job);
  c.clock.now += 20 * MIN;
  c.resumeJob(job); c.setActive(job, null); job.endAt = new Date(c.clock.now).toISOString();   // 完了ボタンと同じ順
  assert.equal(job.paused, null);
  assert.equal(job.pauses.length, 1);
  assert.equal(job.svc.WASH.done, true);
  assert.equal(Math.round(c.workSec(job) / 60), 10);
  c.clock.now += 60 * MIN;
  assert.equal(Math.round(c.workSec(job) / 60), 10, '終わった後は時計が進んでも変わらない');
});

test('中断を2回押しても1回分（二重に止めない）', () => {
  const c = ctx(), job = newJob(c);
  c.clock.now += 5 * MIN; c.pauseJob(job);
  const from = job.paused.from;
  c.clock.now += 5 * MIN; c.pauseJob(job);
  assert.equal(job.paused.from, from);
});

test('中断の文言が日本語・クメール語の両方にある', () => {
  const km = JSON.parse(HTML.match(/^var T_KM = (\{.*\});$/m)[1]);
  ['pause_btn', 'pause_btn_s', 'resume_btn', 'paused_now', 'paused_total'].forEach((k) => {
    assert.ok(km[k], 'KM ' + k);
    assert.ok(HTML.includes(' ' + k + ":'"), 'JA ' + k);
  });
});

test('作業の送信に中断の記録が入る・完了は中断を閉じてから', () => {
  assert.match(HTML, /pause_sec: Math\.round\(pauseSec\(c\)\), pauses: c\.pauses \|\| \[\]/);
  assert.match(HTML, /c\.step === 'work'\) \{ resumeJob\(c\); setActive\(c, null\); c\.endAt/);
});
