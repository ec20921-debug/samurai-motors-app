/**
 * 現場アプリ（field/index.html）: 1台のスマホで複数の作業を持つ（2026-12-18 停電で中断 → 別の車）の確認
 *
 * 実行: node --test "tests/*.test.js"
 *   - 2件目を始めても1件目の写真・時間が残る（前は、開始前の作業が黙って上書きされていた）
 *   - 閉じて開き直しても全部戻る・以前の1件だけの下書き（draft）も引き取る
 *   - 保存待ちの間に別の作業へ切り替えても、元の作業だけが進む
 *   - 別のスマホで始まっている予約は開けない。自分の作業なら開ける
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
const FNS = ['jobKey', 'saveJobList', 'saveFailed', 'saveDraft', 'addJob', 'forgetJob', 'closeJob', 'myJobs', 'jobStarted', 'jobOfItem', 'jobBlank', 'openJob',
  'leaveJob', 'onScreen', 'jobRestored', 'jobsRestore', 'startRejected', 'bkTaken', 'jobTaken', 'takenTxt', 'isDone', 'openItem', 'goStep', 'jobFinished',
  'setActive', 'pauseJob', 'resumeJob', 'sendPause', 'svcSec', 'totalSvcSec', 'canCancelJob'];

function app(kv, items) {
  let n = 0;
  const timers = [], log = { toast: [] };
  const c = vm.createContext({
    setTimeout: (f) => { const t = { f }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.off = true; },
    S: { view: 'home', tab: 'today', items: items || [], tomorrow: [], local: [], done: {}, cur: null, jobs: [], mine: {}, rejSeen: {}, unreadJobs: [], gone: {}, jobsUnread: false, saveBad: false, obList: [] },
    Outbox: {
      uuid: () => 'cid-' + (++n),
      kvGet: (k) => (kv['!' + k] ? Promise.reject(new Error('read')) : Promise.resolve(kv[k] === undefined ? undefined : structuredClone(kv[k]))),
      kvSet: (k, v) => { kv[k] = JSON.parse(JSON.stringify(v)); return Promise.resolve(); },
      kvDel: (k) => { delete kv[k]; return Promise.resolve(); },
      enqueue: () => Promise.resolve()
    },
    ppDate: (d) => (d === -1 ? '2026-12-17' : '2026-12-18'),
    render: () => {}, renderJob: () => {}, window: { scrollTo: () => {} },
    toast: (m) => log.toast.push(m), t: (k, v) => k + (v ? JSON.stringify(v) : ''),
    preOn: () => false, priceOf: () => 0, sjInitCur: () => {}, checkTaken: () => {}
  });
  vm.runInContext('var TEST = false, draftTimers = {};\nfunction allToday() { return S.items.concat(S.local); }\n' + FNS.map(fn).join('\n'), c);
  c.fire = () => timers.splice(0).filter((t) => !t.off).forEach((t) => t.f());
  c.log = log;
  return c;
}
const item = (id, extra) => Object.assign({ id, bookingId: '', date: '2026-12-18', menu: ['BODY'], car: id, status: 'wait' }, extra);
const tick = () => new Promise((r) => setTimeout(r, 5));
function start(c, j) { j.photos.before_F = 'x'; c.setActive(j, 'BODY'); j.startAt = '2026-12-18T02:15:00Z'; j.startQueued = true; c.goStep('work', j); }

test('作業中・写真の途中のまま別の車を開いても、前の車は消えない', () => {
  const c = app({}, [item('A'), item('B'), item('C')]);
  c.openItem('A'); const a = c.S.cur; start(c, a); c.pauseJob(a);
  c.leaveJob();
  c.openItem('B'); const b = c.S.cur; b.photos.before_F = 'b';   // まだ開始していない
  c.leaveJob();
  c.openItem('C');
  assert.equal(c.S.jobs.length, 3);
  c.openItem('B'); assert.equal(c.S.cur, b); assert.equal(b.photos.before_F, 'b');
  c.openItem('A'); assert.equal(c.S.cur, a); assert.ok(a.paused);
});

test('見ただけの作業は残さない', () => {
  const kv = {}, c = app(kv, [item('A')]);
  c.openItem('A'); c.leaveJob();
  assert.equal(c.S.jobs.length, 0);
  assert.deepEqual(Object.keys(kv), ['jobs']);
});

test('開き直すと全部戻る・終えた作業は戻らない', async () => {
  const kv = {}, c = app(kv, [item('A'), item('B')]);
  c.openItem('A'); const a = c.S.cur; start(c, a); a.sending = true; c.saveDraft(a); c.leaveJob();
  c.openItem('B'); const b = c.S.cur; start(c, b);
  c.fire();
  const c2 = app(kv, []); await c2.jobsRestore();
  assert.deepEqual(Array.from(c2.S.jobs, (x) => x.job.id), ['A', 'B']);
  assert.equal(c2.S.jobs[0].sending, false);
  c.saveDraft(b); c.jobFinished(b); c.saveDraft(b); c.fire();   // 終えた後に遅れた保存が来ても書き戻さない
  const c3 = app(kv, []); await c3.jobsRestore();
  assert.deepEqual(Array.from(c3.S.jobs, (x) => x.job.id), ['A']);
});

test('切り替えた直後でも、前の作業の変更が保存される', () => {
  const kv = {}, c = app(kv, [item('A'), item('B')]);
  c.openItem('A'); const a = c.S.cur; a.photos.before_F = 'new'; c.saveDraft(a); c.leaveJob(); c.openItem('B'); c.saveDraft();
  c.fire();
  assert.equal(kv['job:' + a.jobCid].photos.before_F, 'new');
});

test('以前の下書き（draft）を引き取り、新しい形で保存してから消す', async () => {
  const kv = { draft: { jobCid: 'old-1', job: item('OLD'), step: 'work', startQueued: true, pay: 'cash', photos: {}, dmg: [], svc: {} } };
  const c = app(kv); await c.jobsRestore(); await tick();
  assert.equal(c.S.jobs[0].jobCid, 'old-1'); assert.equal(c.S.jobs[0].pay, '');
  assert.equal(kv.draft, undefined); assert.deepEqual(kv.jobs, ['old-1']); assert.ok(kv['job:old-1']);
});

test('読めなかった作業は並びに残す・始めないまま2日たったものは出さない', async () => {
  const j = (id, d, s) => ({ jobCid: id, job: item(id, { date: d }), step: 'before', startQueued: s, photos: {}, dmg: [], svc: {} });
  const kv = { jobs: ['x', 'oldStart', 'oldNot'], '!job:x': 1, 'job:oldStart': j('oldStart', '2026-12-10', true), 'job:oldNot': j('oldNot', '2026-12-10', false) };
  const c = app(kv); await c.jobsRestore(); await tick();
  assert.deepEqual(Array.from(c.S.jobs, (x) => x.jobCid), ['oldStart']);
  assert.deepEqual(kv.jobs, ['oldStart', 'x']);
});

test('並びが読めなかった起動のあと別の車を始めても、前の作業と旧い下書きは残る', async () => {
  const kv = { jobs: ['keep'], 'job:keep': { jobCid: 'keep', job: item('K'), step: 'work', startQueued: true, photos: {}, dmg: [], svc: {} },
    draft: { jobCid: 'old', job: item('O'), step: 'work', startQueued: true, photos: {}, dmg: [], svc: {} }, '!jobs': 1 };
  const c = app(kv, [item('A')]); await c.jobsRestore();
  delete kv['!jobs'];   // 次の読み込みからは戻った
  c.openItem('A'); await tick();
  assert.deepEqual(kv.jobs, ['cid-1', 'keep']); assert.ok(kv.draft);
  const c2 = app(kv, []); await c2.jobsRestore(); await tick();
  assert.deepEqual(Array.from(c2.S.jobs, (x) => x.jobCid), ['cid-1', 'keep', 'old']); assert.equal(kv.draft, undefined);
});

test('保存待ちの間に切り替えても、元の作業だけが次へ進む', () => {
  const c = app({}, [item('A'), item('B')]);
  c.openItem('A'); const a = c.S.cur; a.photos.before_F = 'x'; c.leaveJob();
  c.openItem('B'); const b = c.S.cur;
  c.goStep('work', a);
  assert.equal(a.step, 'work'); assert.equal(b.step, 'check'); assert.equal(c.S.cur, b);
});

test('別のスマホで始まっている予約は開けない。自分の作業・予約でない作業は開ける', () => {
  const bk = item('BK-1', { bookingId: 'BK-1', activeJob: { cid: 'other', staff: 'Ron' } });
  const c = app({}, [bk, item('A')]);
  c.openItem('BK-1');
  assert.equal(c.S.cur, null); assert.match(c.log.toast[0], /bk_taken.*Ron/);
  c.openItem('A'); assert.ok(c.S.cur); assert.equal(c.jobTaken(c.S.cur), null); c.leaveJob();
  delete bk.activeJob; c.openItem('BK-1'); const j = c.S.cur;
  bk.activeJob = { cid: j.jobCid, staff: 'Me' };
  assert.equal(c.jobTaken(j), null);
  assert.equal(c.canCancelJob(j), false, '予約の作業は今までどおり取り消せない');
  bk.activeJob = null; c.S.obList = [{ kind: 'job_start', job_client_id: j.jobCid, status: 'review', last_error: 'BOOKING_TAKEN' }];
  j.startQueued = true;
  assert.ok(c.jobTaken(j)); assert.equal(c.canCancelJob(j), true, '断られた開始だけは、このスマホから消せる');
  c.S.obList = []; bk.activeJob = { cid: 'other', cids: ['other'], staff: 'Ron' };
  assert.equal(c.jobTaken(j), null, '開始が断られていない自分の作業は止めない');
  assert.equal(c.canCancelJob(j), false);
});

test('テストの作業と本番の作業は混ぜない', () => {
  const c = app({}, [item('A')]);
  c.openItem('A'); c.S.cur.photos.before_F = 'x'; c.leaveJob();
  vm.runInContext('TEST = true', c);
  assert.equal(c.myJobs().length, 0);
});

test('断られた作業は終了まで進めない・持っている作業があっても保存済みなら自動更新できる', () => {
  assert.match(fn('renderBar'), /c\.step !== 'done' && jobTaken\(c\)/);
  assert.match(fn('appIdle'), /!S\.saveBad && !Object\.keys\(draftTimers\)\.length/);
});

test('新しい文言は日本語・クメール語の両方にある', () => {
  ['jobs_open', 'js_before', 'js_work', 'js_after', 'bk_taken'].forEach((k) => {
    assert.ok(HTML.includes(k + ":'"), k); assert.ok(HTML.includes('"' + k + '":"'), k);
  });
  assert.equal(HTML.split('"bk_taken":"')[1].split('"')[0].split('{who}').length, 2);
});
