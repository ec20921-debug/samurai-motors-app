/**
 * v7: 終了の見張り（JobEndWatch.gs）は、見張る作業が無いと分かっている間は作業記録を開かない（2026-12-19）
 *
 * 実行: node --test "tests/*.test.js"
 *
 *   - 見張る作業が無かった回のあとは、作業記録を開かない（印は CacheService）
 *   - 作業開始（jobEndWatchNoteStart_）が入ったら、次の回からまた開く
 *   - 作業記録を読んでいる間に開始が届いた時も、次の回は開く（印より開始の時刻が新しい）
 *   - 印が消えた（1時間で切れる）・Cache が読めない時は開く（安全側）
 *   - 見張る作業がある間は、毎回開く（今までどおり）
 * ※ このファイルは v7/ の外に置く（v7/ の .js は clasp push で本番に送られるため）。データは架空
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const V7 = path.join(__dirname, '..', 'v7');
const JOB = 'c0ffee00-1111-4222-8333-444455556666';
const HEAD = ['ジョブID', 'スタッフ名', '作業状態', '開始時刻', '車種', 'サービス', 'client_id', '受信日時', 'v2記録(JSON)'];
const NOW = new Date('2026-12-19T03:00:00Z');
const row = (o) => Object.assign({ 'ジョブID': 'JOB-20261219-001', 'スタッフ名': 'テスト', '作業状態': '作業中', '開始時刻': new Date('2026-12-19T02:00:00Z'),
  '車種': 'TEST CAR', 'サービス': 'BODY', 'client_id': JOB, '受信日時': new Date('2026-12-19T02:00:05Z'), 'v2記録(JSON)': '{}' }, o || {});

function load(rows, opts) {
  opts = opts || {};
  const cacheStore = {}, ttl = {}, st = { opens: 0, onOpen: null, cacheDown: false };
  const cache = {
    get: (k) => { if (st.cacheDown) throw new Error('cache down'); return k in cacheStore ? cacheStore[k] : null; },
    getAll: (ks) => { if (st.cacheDown) throw new Error('cache down'); const o = {}; ks.forEach((k) => { if (k in cacheStore) o[k] = cacheStore[k]; }); return o; },
    put: (k, v, sec) => { if (st.cacheDown) throw new Error('cache down'); cacheStore[k] = String(v); ttl[k] = sec; },
    remove: (k) => { if (st.cacheDown) throw new Error('cache down'); delete cacheStore[k]; },
  };
  const ctx = {
    console, Logger: { log: () => {} }, CacheService: { getScriptCache: () => cache },
    Utilities: { formatDate: () => '00:00' },
    DriveApp: { getFolderById: () => ({ searchFiles: () => ({ hasNext: () => false }) }) },
    SHEET_NAMES: { JOBS: '作業記録' }, BOT_TYPE: { BOOKING: 'booking' },
    JOB_CLIENT_ID_RE_: /^[A-Za-z0-9-]{8,64}$/,
    jobPhotoPrefix_: (jcid, phase) => 'pre_' + jcid + '_' + phase + '_',
    getConfig: () => ({ adminGroupId: '-100admin', driveFolderWashPhotos: 'FOLDER' }),
    sendMessage: () => ({ ok: true }),
    getHeaderMap: () => { const m = {}; HEAD.forEach((h, i) => { m[h] = i + 1; }); return m; },
    getSheet: () => {
      st.opens++;
      if (opts.sheetThrows) throw new Error('sheet down');
      if (st.onOpen) st.onOpen();
      return {
        getLastRow: () => rows.length + 1, getLastColumn: () => HEAD.length,
        getRange: (r, c, n) => ({ getValues: () => rows.slice(r - 2, r - 2 + n).map((o) => HEAD.map((h) => (h in o ? o[h] : ''))) }),
      };
    },
    readRow: (s, i) => Object.assign({}, rows[i - 2]),
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(V7, 'JobEndWatch.gs'), 'utf8'), ctx, { filename: 'JobEndWatch.gs' });
  return { ctx, rows, cacheStore, ttl, st };
}

test('見張る作業が無かった回のあとは作業記録を開かない。印は1時間で切れる長さ', () => {
  const w = load([row({ '作業状態': '完了' })]);
  assert.equal(w.ctx.jobEndWatch_(NOW), 0);
  assert.equal(w.st.opens, 1, '1回目は開く');
  assert.equal(w.ttl.jobendwatch_idle, 3600);
  for (let i = 0; i < 5; i++) assert.equal(w.ctx.jobEndWatch_(NOW), 0);
  assert.equal(w.st.opens, 1, '印がある間は開かない');
});

test('作業開始が入ったら、次の回からまた開く', () => {
  const w = load([row({ '作業状態': '完了' })]);
  w.ctx.jobEndWatch_(NOW); w.ctx.jobEndWatch_(NOW);
  assert.equal(w.st.opens, 1);
  w.rows.push(row());               // 作業開始の行が足された
  w.ctx.jobEndWatchNoteStart_();    // 書き込み側が印を消す
  assert.equal('jobendwatch_idle' in w.cacheStore, false);
  w.ctx.jobEndWatch_(NOW);
  assert.equal(w.st.opens, 2, '次の回は開く');
  w.ctx.jobEndWatch_(NOW);
  assert.equal(w.st.opens, 3, '作業中がある間は毎回開く（今までどおり）');
  assert.equal('jobendwatch_idle' in w.cacheStore, false, '作業中がある間は印を付けない');
});

test('作業記録を読んでいる間に開始が届いても、次の回は開く（印を付け直してしまっても見落とさない）', () => {
  const w = load([row({ '作業状態': '完了' })]);
  // 見張りがシートを開いた直後に、別の実行の作業開始が入る（この回の読みには間に合わなかった想定で、行は読みの後に足す）
  w.st.onOpen = () => { w.st.onOpen = null; w.ctx.jobEndWatchNoteStart_(); };
  assert.equal(w.ctx.jobEndWatch_(NOW), 0);
  w.rows.push(row());
  assert.ok('jobendwatch_idle' in w.cacheStore, 'この回は印を付けてしまう');
  w.ctx.jobEndWatch_(NOW);
  assert.equal(w.st.opens, 2, '開始の時刻が印より新しいので開く');
});

test('開始の行がまだ見えないうちに読んで印を付けても、開始から10分は開く（その後は印を信じる）', () => {
  const w = load([row({ '作業状態': '完了' })]);
  w.ctx.jobEndWatchNoteStart_();    // 開始の印は入ったが、行はまだほかの実行から見えない
  assert.equal(w.ctx.jobEndWatch_(NOW), 0);
  assert.ok('jobendwatch_idle' in w.cacheStore, '行が見えないので印を付けてしまう');
  w.rows.push(row());               // 開始の処理が終わって行が見えるようになった
  w.ctx.jobEndWatch_(NOW);
  assert.equal(w.st.opens, 2, '開始の少し後に付けた印は信じない');
  // 開始から十分たってから付いた印は信じる
  const w2 = load([row({ '作業状態': '完了' })]);
  w2.cacheStore.jobendwatch_start = String(Date.now() - 11 * 60 * 1000);
  w2.ctx.jobEndWatch_(NOW); w2.ctx.jobEndWatch_(NOW);
  assert.equal(w2.st.opens, 1);
});

test('印が消えた・Cache が読めない時は開く（安全側）。Cache が使えなくても作業開始は止めない', () => {
  const w = load([row({ '作業状態': '完了' })]);
  w.ctx.jobEndWatch_(NOW); w.ctx.jobEndWatch_(NOW);
  assert.equal(w.st.opens, 1);
  delete w.cacheStore.jobendwatch_idle;   // 1時間たって印が切れた
  w.ctx.jobEndWatch_(NOW);
  assert.equal(w.st.opens, 2);
  w.st.cacheDown = true;
  w.ctx.jobEndWatch_(NOW); w.ctx.jobEndWatch_(NOW);
  assert.equal(w.st.opens, 4, 'Cache が読めない間は毎回開く');
  assert.doesNotThrow(() => w.ctx.jobEndWatchNoteStart_());
});

test('作業記録を読めなかった回は印を付けない', () => {
  const w = load([], { sheetThrows: true });
  assert.throws(() => w.ctx.jobEndWatch_(NOW));
  assert.equal('jobendwatch_idle' in w.cacheStore, false);
});

test('作業開始の行を足す所（jobAppendStartRow_・apiJobStart）が、見張りに知らせる', () => {
  const idem = fs.readFileSync(path.join(V7, 'JobIdempotency.gs'), 'utf8');
  const m = /function jobAppendStartRow_\(body, jcid\) \{[\s\S]*?\n\}/.exec(idem);
  assert.ok(m, 'jobAppendStartRow_ が見つかる');
  assert.match(m[0], /appendRow\([\s\S]*jobEndWatchNoteStart_\(\);[\s\S]*return jobId;/, '行を足した後に知らせる');
  const mgr = fs.readFileSync(path.join(V7, 'JobManager.gs'), 'utf8');
  assert.match(mgr, /appendRow\(SHEET_NAMES\.JOBS, jobRowObj\);\r?\n[^\n]*\r?\n\s*if \(typeof jobEndWatchNoteStart_ === 'function'\) jobEndWatchNoteStart_\(\);/);
  // 実際に呼ばれることも確かめる（行を足す所だけを取り出して動かす）
  let noted = 0; const appended = [];
  const ctx = { SHEET_NAMES: { JOBS: '作業記録' }, generateDateSeqId: () => 'JOB-TEST-1', appendRow: (s, o) => appended.push(o),
    jobSafeText_: (v) => String(v || ''), jobDate_: (v, d) => d, jobStaffChatId_: () => '7000001', jobV2Json_: () => '{}',
    jobEndWatchNoteStart_: () => { assert.equal(appended.length, 1, '行を足した後'); noted++; } };
  vm.createContext(ctx); vm.runInContext(m[0], ctx);
  assert.equal(ctx.jobAppendStartRow_({ bookingId: '' }, JOB), 'JOB-TEST-1');
  assert.equal(noted, 1);
});
