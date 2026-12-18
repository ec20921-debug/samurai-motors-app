/**
 * 現場アプリ（field/index.html）: お店の仕事の「送る」が押せないまま残らないことの確認
 *   （2026-12-01 LEXUS RX350・ハッヘン168 の作業終了がサーバーに届かなかった件）
 *
 * 実行: node --test "tests/*.test.js"
 *
 *   - 保存（queueEnd）が返ってこない時、上限の時間が過ぎたら「送る」をもう一度押せる
 *   - 保存が普通に終われば、完了の画面になり、あとから上限の処理は動かない
 *   - 保存が失敗した時も「送る」をもう一度押せる（今までどおり）
 *   - 下書きを読み戻す時に「送る」の途中の印（sending）を持ち越さない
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

// 偽の時計つきの実行環境。queueEnd は外から決める
function ctx(queueEnd) {
  const timers = [];
  const log = { render: 0, fail: 0 };
  const c = vm.createContext({
    setTimeout: (f, ms) => { const t = { f, ms, off: false }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.off = true; },
    S: { done: {}, cur: null, view: 'job', mine: {} },
    forgetJob: () => {},
    render: () => {},
    Outbox: { kvSet: () => Promise.resolve(), kvDel: () => Promise.resolve() },
    ppDate: () => '2026-12-01',
    renderJob: () => { log.render++; },
    idbFail: () => { log.fail++; },
    saveDraft: () => {},
    sjShowAskOff: () => {},
    sjGuide: () => 0,
    sjOff: () => false,
    shopRateOf: () => 30,
    priceOf: () => 0,
    window: { scrollTo: () => {} },
    queueEnd,
  });
  vm.runInContext('var SJ_SEND_WAIT_MS = 12000;\n' + ['sjNum', 'sjRound', 'sjVals', 'sjCanSend', 'onScreen', 'jobFinished', 'sjSend'].map(fn).join('\n'), c);
  c.fire = () => timers.filter((t) => !t.off).forEach((t) => { t.off = true; t.f(); });
  c.log = log;
  return c;
}

function shopJob(c) {
  const job = { job: { id: 'L1', menu: ['BODY'] }, svc: { BODY: { skip: false } }, mode: 'shop', who: 'shop', price: '20', rate: 30,
    shop: 'SHOP-X', step: 'confirm', offOk: true, free: false };
  c.S.cur = job;
  return job;
}
const tick = () => new Promise((r) => setImmediate(r));

test('保存が返ってこない時、上限の時間が過ぎたら「送る」をもう一度押せる', async () => {
  let calls = 0;
  const c = ctx(() => { calls++; return new Promise(() => {}); });   // 返ってこない
  const job = shopJob(c), btn = { disabled: true };
  c.sjSend(job, btn);
  assert.equal(job.sending, true);
  c.sjSend(job, btn);
  assert.equal(calls, 1, '待っている間は二重に保存しない');
  c.fire();
  assert.equal(job.sending, false, '上限のあとは印が外れる');
  assert.equal(job.step, 'confirm');
  assert.equal(c.log.render, 1, '画面を描き直す（ボタンが押せる状態に戻る）');
  assert.equal(c.log.fail, 1, '保存できなかった知らせを出す');
  c.sjSend(job, btn);
  assert.equal(calls, 2, 'もう一度押すと保存をやり直す');
});

test('保存が普通に終われば完了の画面になり、上限の処理は動かない', async () => {
  const c = ctx(() => Promise.resolve());
  const job = shopJob(c);
  c.sjSend(job, { disabled: true });
  await tick();
  assert.equal(job.step, 'done');
  assert.equal(job.sending, false);
  assert.equal(c.S.done.L1.amountDone, 20);
  const before = c.log.render;
  c.fire();
  assert.equal(c.log.render, before);
  assert.equal(c.log.fail, 0);
});

test('保存が失敗した時も「送る」をもう一度押せる', async () => {
  const c = ctx(() => Promise.reject(new Error('idb')));
  const job = shopJob(c);
  c.sjSend(job, { disabled: true });
  await tick();
  assert.equal(job.sending, false);
  assert.equal(job.step, 'confirm');
  assert.equal(c.log.fail, 1);
  c.fire();
  assert.equal(c.log.fail, 1, '上限の処理は重ねて動かない');
});

// 2026-12-01: 終了の送信の様子（v2記録の end.send）
test('終了に、作業後の写真ごとの送信の様子が付く', () => {
  const c = vm.createContext({ navigator: { onLine: true, connection: { effectiveType: '4g' } } });
  vm.runInContext(fn('endSendLog'), c);
  const longErr = 'The operation was aborted. ' + 'x'.repeat(100);
  const box = [
    { client_id: 'p-F', kind: 'job_photo', status: 'sent', created_at: '2026-12-01T10:55:30.000Z', sent_at: '2026-12-01T11:07:01.000Z', attempts: 4, pfails: 3, last_error: longErr },
    { client_id: 'p-B', kind: 'job_photo', status: 'sent', created_at: '2026-12-01T10:55:40.000Z', sent_at: '2026-12-01T10:55:44.000Z', attempts: 1 }
  ];
  const log = JSON.parse(JSON.stringify(c.endSendLog(box, [{ slot: 'F', cid: 'p-F' }, { slot: 'B', cid: 'p-B' }, { slot: 'L', cid: 'gone' }])));
  assert.ok(!isNaN(Date.parse(log.saved_at)));
  assert.equal(log.online, true);
  assert.equal(log.net, '4g');
  assert.deepEqual(log.photos[0], { slot: 'F', st: 'sent', q: '2026-12-01T10:55:30.000Z', s: '2026-12-01T11:07:01.000Z', n: 4, pf: 3, e: longErr.slice(0, 60) });
  assert.deepEqual(log.photos[1], { slot: 'B', st: 'sent', q: '2026-12-01T10:55:40.000Z', s: '2026-12-01T10:55:44.000Z', n: 1, pf: 0, e: '' });
  assert.deepEqual(log.photos[2], { slot: 'L', st: '', q: '', s: '', n: 0, pf: 0, e: '' }, '箱に無い写真も枠だけ残す');
  assert.match(HTML, /p\.v2\.send = endSendLog\(box, ps\.deps\);/);
});

test('電波の情報が取れない端末でも落ちない', () => {
  const c = vm.createContext({});
  vm.runInContext(fn('endSendLog'), c);
  const log = c.endSendLog(null, null);
  assert.equal(log.online, true);
  assert.equal(log.net, '');
  assert.equal(log.photos.length, 0);
});

test('下書きを読み戻す時に sending を持ち越さない', () => {
  const c = vm.createContext({});
  vm.runInContext(fn('jobRestored'), c);
  assert.equal(c.jobRestored({ sending: true }).sending, false);
  assert.match(fn('jobsRestore'), /\.map\(jobRestored\)/);
});
