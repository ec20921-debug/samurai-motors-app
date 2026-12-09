/**
 * v7-operations: 教育アプリ（NYUMON・DOJO）の記録の受け口と自分専用のリンク（TrainingLog.gs・2026-11-30）
 *
 * 実行: node --test "tests/*.test.js"
 *
 *   - 番号と鍵が合えば「記録」タブに1件1行（名前は入れない・スタッフIDは「人」タブから）
 *   - 鍵が違う・番号が無い・「有効」が FALSE の人は受けない（鍵が違う時はロックを取らない）
 *   - 同じ記録の送り直しは1回だけ・ほかの人の番号の記録は混ぜない・式になる文字は無害化
 *   - 1回 200 件まで・1日 3000 件まで
 *   - リンクは「アプリと鍵」の NYUMON の行に「送る」と書いた人にだけ、公開先があるときだけ送る。鍵はログに出さない
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const OPS = path.join(__dirname, '..', 'v7-operations');
const SECRET = 'test-training-secret';
const keyOf = (no) => crypto.createHmac('sha256', SECRET).update('training-link-v1:' + no).digest('hex').slice(0, 24);

class FakeSheet {
  constructor(rows, maxRows) { this.rows = rows ? rows.map((r) => r.slice()) : []; this.max = maxRows || 1000; }
  getDataRange() { return { getValues: () => this.rows.map((r) => r.slice()) }; }
  getLastRow() { return this.rows.length; }
  getMaxRows() { return this.max; }
  insertRowsAfter(after, n) { this.max += n; }
  setFrozenRows() {}
  deleteRow(r) { this.rows.splice(r - 1, 1); }
  getRange(r, c, nr, nc) {
    nr = nr || 1; nc = nc || 1;
    const self = this;
    return {
      setValues: (vals) => {
        if (r - 1 + vals.length > self.max) throw new Error('範囲がシートの行数を超えています');
        vals.forEach((v, i) => { self.rows[r - 1 + i] = self.rows[r - 1 + i] || []; v.forEach((x, j) => { self.rows[r - 1 + i][c - 1 + j] = x; }); });
      },
      setValue: (v) => { self.rows[r - 1][c - 1] = v; },
      getValues: () => self.rows.slice(r - 1, r - 1 + nr).map((row) => Array.from({ length: nc }, (_, j) => (row[c - 1 + j] === undefined ? '' : row[c - 1 + j]))),
      setNumberFormat: () => ({})
    };
  }
}

function makeCtx(opts) {
  opts = opts || {};
  const people = new FakeSheet([['番号', 'スタッフID', '名前', '有効', 'メモ'], ['1', 'STAFF-001', 'ロン', 'TRUE', ''], ['2', 'STAFF-006', 'ナビン', true, ''], ['3', 'STAFF-008', 'ティムン', 'FALSE', '']]);
  const sheets = { '人': people };
  if (opts.recRows) sheets['記録'] = new FakeSheet(opts.recRows, opts.recMax);
  const ss = { getSheetByName: (n) => sheets[n] || null, insertSheet: (n) => (sheets[n] = new FakeSheet()) };
  const props = Object.assign({ TRAINING_LINK_SECRET: SECRET }, opts.props || {});
  const cacheStore = {}, logs = [], sent = [], locks = { n: 0 };
  const keysHead = ['スタッフID', '名前', 'アプリ', '状態', '入れた端末', '鍵・リンク・ログインを出した日', '出した人', '止めた日', 'メモ', '最終更新'];
  const keys = new FakeSheet([keysHead].concat(opts.keyRows || []));
  const staff = [{ staffId: 'STAFF-006', chatId: '9155389742', nameJp: 'ナビン', nameEn: 'Navin' }, { staffId: 'STAFF-001', chatId: '8616516118', nameJp: 'ロン', nameEn: 'Ron' }];
  const drive = { html: opts.appHtml, updated: 1796000000000, reads: 0, access: 'PRIVATE' };
  const DriveApp = { Access: { PRIVATE: 'PRIVATE', ANYONE_WITH_LINK: 'ANYONE_WITH_LINK' }, getFileById: () => { drive.reads++; if (drive.html == null) throw new Error('not found'); return { getSharingAccess: () => drive.access, getLastUpdated: () => new Date(drive.updated), getSize: () => drive.html.length, getBlob: () => ({ getDataAsString: () => drive.html }) }; } };
  const ctx = {
    DriveApp,
    console, OPS_TZ: 'Asia/Phnom_Penh', BOT_TYPE: { INTERNAL: 'internal' },
    Logger: { log: (s) => logs.push(String(s)) },
    Utilities: {
      formatDate: () => '2026-11-30 10:00:00',
      getUuid: () => 'uuid-uuid-uuid',
      computeHmacSha256Signature: (v, k) => Array.from(crypto.createHmac('sha256', k).update(v).digest()).map((b) => (b > 127 ? b - 256 : b)),
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (a, t) => Array.from(crypto.createHash('sha256').update(t, 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b))
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; } }) },
    CacheService: { getScriptCache: () => ({ get: (k) => (k in cacheStore ? cacheStore[k] : null), getAll: (ks) => { const o = {}; ks.forEach((k) => { if (k in cacheStore) o[k] = cacheStore[k]; }); return o; }, put: (k, v) => { cacheStore[k] = v; }, putAll: (o) => Object.assign(cacheStore, o) }) },
    LockService: { getScriptLock: () => ({ tryLock: () => { locks.n++; return !opts.busy; }, waitLock: () => {}, releaseLock: () => {} }) },
    SpreadsheetApp: { openById: () => ss },
    getSheet: (n) => { assert.equal(n, 'アプリと鍵'); return keys; },
    FIELD_LINK_SHEET_: 'アプリと鍵', FIELD_LINK_SEND_MARK_: '送る',
    clearStaffMasterCache: () => {},
    findStaffById: (id) => staff.find((s) => s.staffId === id) || null,
    sendMessage: (bot, chatId, text, o) => { sent.push({ bot, chatId, text, o }); return { ok: true }; }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(OPS, 'TrainingLog.gs'), 'utf8'), ctx, { filename: 'TrainingLog.gs' });
  return { ctx, sheets, logs, sent, locks, keys, props, cacheStore, drive };
}
const plain = (o) => JSON.parse(JSON.stringify(o));
const ev = (s, type, ref, at) => ({ s, type, ref, at: at || '2026-11-30T03:00:00.000Z' });

test('番号と鍵が合えば「記録」タブに1件1行（名前は入れない）', () => {
  const { ctx, sheets } = makeCtx();
  const r = plain(ctx.trainingLog_({ s: '2', k: keyOf('2'), v: '0.25', lang: 'km', events: [ev('2', 'view', 'W1'), ev('2', 'correct', 'BASIC-3'), ev('2', 'unclear', 'assist')] }));
  assert.deepEqual(r, { ok: true, n: 3, dup: 0, skipped: 0 });
  const rows = sheets['記録'].rows;
  assert.deepEqual(rows[0], ['受信日時', '番号', 'スタッフID', '種類', '対象', '起きた日時', '版', '言語', '記録ID']);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[1].slice(1, 8), ['2', 'STAFF-006', 'view', 'W1', '2026-11-30T03:00:00.000Z', '0.25', 'km']);
  assert.ok(!rows.flat().includes('ナビン'), '名前は記録に入れない');
});

test('鍵が違う・番号が無い・有効が FALSE は受けない（鍵が違う時はロックを取らない）', () => {
  const { ctx, sheets, locks } = makeCtx();
  assert.equal(ctx.trainingLog_({ s: '2', k: keyOf('1'), events: [ev('2', 'view', 'x')] }).error, 'BAD_KEY');
  assert.equal(ctx.trainingLog_({ s: '2', k: 'abc', events: [ev('2', 'view', 'x')] }).error, 'BAD_KEY');
  assert.equal(ctx.trainingLog_({ s: '9', k: keyOf('9'), events: [ev('9', 'view', 'x')] }).error, 'NOT_ACTIVE');
  assert.equal(ctx.trainingLog_({ s: '3', k: keyOf('3'), events: [ev('3', 'view', 'x')] }).error, 'NOT_ACTIVE');
  assert.equal(ctx.trainingLog_({ s: 'abc', k: keyOf('2'), events: [] }).error, 'INVALID_STAFF');
  assert.equal(locks.n, 0);
  assert.equal(sheets['記録'], undefined);
});

test('秘密がまだ無いときは、どの鍵も通さない', () => {
  const { ctx } = makeCtx({ props: { TRAINING_LINK_SECRET: null } });
  assert.equal(ctx.trainingLog_({ s: '2', k: keyOf('2'), events: [ev('2', 'view', 'x')] }).error, 'BAD_KEY');
});

test('送り直しは1回だけ・ほかの人の番号の記録は混ぜない・おかしな種類は捨てる・式は無害化', () => {
  const { ctx, sheets } = makeCtx();
  const batch = [ev('2', 'view', 'W1'), ev('2', 'view', 'W1'), ev('1', 'view', 'W2'), ev('2', 'DROP TABLE', 'x'), ev('2', 'view', '=HYPERLINK("x")')];
  assert.deepEqual(plain(ctx.trainingLog_({ s: '2', k: keyOf('2'), events: batch })), { ok: true, n: 2, dup: 1, skipped: 2 });
  assert.deepEqual(plain(ctx.trainingLog_({ s: '2', k: keyOf('2'), events: [ev('2', 'view', 'W1')] })), { ok: true, n: 0, dup: 1, skipped: 0 });
  const refs = sheets['記録'].rows.slice(1).map((r) => r[4]);
  assert.deepEqual(refs, ['W1', "'=HYPERLINK(\"x\")"]);
});

test('1回 200 件まで・1日 3000 件まで・ロックが取れなければ BUSY', () => {
  const { ctx } = makeCtx();
  const many = Array.from({ length: 201 }, (_, i) => ev('2', 'view', 'p' + i));
  assert.equal(ctx.trainingLog_({ s: '2', k: keyOf('2'), events: many }).error, 'TOO_MANY');
  let last;
  for (let b = 0; b < 16; b++) {
    last = ctx.trainingLog_({ s: '2', k: keyOf('2'), events: Array.from({ length: 200 }, (_, i) => ev('2', 'view', 'b' + b + '-' + i)) });
  }
  assert.equal(last.error, 'RATE_LIMIT');   // 15回×200＝3000 件までは入り、16回目で止まる
  const busy = makeCtx({ busy: true });
  assert.equal(busy.ctx.trainingLog_({ s: '2', k: keyOf('2'), events: [ev('2', 'view', 'x')] }).error, 'BUSY');
});

test('リンクは NYUMON の行に「送る」の人だけ・公開先が無ければ送らない・鍵はログに出さない', () => {
  const rows = [['STAFF-006', 'ナビン', 'NYUMON（教育アプリ）', '未', '', '送る', '', '', '', ''],
                ['STAFF-006', 'ナビン', 'FIELD（現場アプリ）', '未', '', '送る', '', '', '', ''],
                ['STAFF-001', 'ロン', 'NYUMON（教育アプリ）', '未', '', '', '', '', '', '']];
  const none = makeCtx({ keyRows: rows });
  assert.throws(() => none.ctx.trainingLinkSendMarked(), /TRAINING_APP_URL/);
  const { ctx, sent, keys, logs } = makeCtx({ keyRows: rows, props: { TRAINING_APP_URL: 'https://example.github.io/samurai-nyumon/' } });
  assert.deepEqual(plain(ctx.trainingLinkSendMarked()), { sent: 1, skipped: 0 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, '9155389742');
  assert.match(sent[0].text, new RegExp('samurai-nyumon/\\?s=2&k=' + keyOf('2') + '\\n'));
  assert.equal(sent[0].o.link_preview_options.is_disabled, true);
  assert.notEqual(keys.rows[1][5], '送る', '送れた行は「送る」が日付に変わる');
  assert.equal(keys.rows[1][6], '勤務Bot（本人の Telegram へ）');
  assert.equal(keys.rows[2][5], '送る', 'FIELD の行はさわらない');
  assert.ok(!logs.some((l) => l.includes(keyOf('2'))), 'ログに鍵を出さない');
  assert.equal(ctx.trainingLinkSendMarked().sent, 0, '2回目は送らない');
});

test('シートの行が足りなければ足してから書く（新しいシートは 1000 行）', () => {
  const head = ['受信日時', '番号', 'スタッフID', '種類', '対象', '起きた日時', '版', '言語', '記録ID'];
  const full = [head].concat(Array.from({ length: 999 }, (_, i) => ['2026-11-29 10:00:00', '2', 'STAFF-006', 'view', 'old' + i, 'x', '', '', 'id' + i]));
  const { ctx, sheets } = makeCtx({ recRows: full, recMax: 1000 });
  const r = ctx.trainingLog_({ s: '2', k: keyOf('2'), events: [ev('2', 'view', 'a'), ev('2', 'view', 'b')] });
  assert.equal(r.ok, true);
  assert.equal(r.n, 2);
  assert.equal(sheets['記録'].rows.length, 1002);
});

test('キャッシュが消えても、送り直しはシートと照らして1回だけ', () => {
  const { ctx, sheets, cacheStore } = makeCtx();
  ctx.trainingLog_({ s: '2', k: keyOf('2'), events: [ev('2', 'view', 'W1')] });
  Object.keys(cacheStore).forEach((k) => delete cacheStore[k]);
  const again = plain(ctx.trainingLog_({ s: '2', k: keyOf('2'), events: [ev('2', 'view', 'W1')] }));
  assert.equal(again.n, 0);
  assert.equal(again.dup, 1);
  assert.equal(sheets['記録'].rows.length, 2);
});

test('1日の上限はシートの今日の行で数える（キャッシュが消えても効く）', () => {
  const head = ['受信日時', '番号', 'スタッフID', '種類', '対象', '起きた日時', '版', '言語', '記録ID'];
  const rows = [head].concat(Array.from({ length: 2999 }, (_, i) => ['2026-11-30 09:00:00', '2', 'STAFF-006', 'view', 't' + i, 'x', '', '', 'tid' + i]));
  const { ctx } = makeCtx({ recRows: rows, recMax: 5000 });
  assert.equal(ctx.trainingLog_({ s: '2', k: keyOf('2'), events: [ev('2', 'view', 'a'), ev('2', 'view', 'b')] }).error, 'RATE_LIMIT');
  assert.equal(ctx.trainingLog_({ s: '2', k: keyOf('2'), events: [ev('2', 'view', 'c')] }).n, 1);
  assert.equal(ctx.trainingLog_({ s: '1', k: keyOf('1'), events: [ev('1', 'view', 'd')] }).n, 1, 'ほかの人の数には入らない');
});

test('おかしな形の記録・鍵は受けない（時刻なし・文字でない・配列の鍵・制御文字）', () => {
  const { ctx, sheets } = makeCtx();
  const r = plain(ctx.trainingLog_({ s: '2', k: keyOf('2'), events: [null, 'x', [1], { s: '2', type: 'view', ref: 'noat' }, { s: '2', type: 'view', ref: { a: 1 }, at: 't1' }, ev('2', 'view', 'ok‮x y')] }));
  assert.equal(r.n, 2);
  assert.equal(r.skipped, 4);
  const refs = sheets['記録'].rows.slice(1).map((x) => x[4]);
  assert.deepEqual(refs, ['', 'ok x y']);
  assert.equal(ctx.trainingLog_({ s: '2', k: [keyOf('2')], events: [ev('2', 'view', 'z')] }).error, 'BAD_KEY');
  assert.equal(ctx.trainingLog_({ s: '01', k: keyOf('01'), events: [ev('01', 'view', 'z')] }).error, 'INVALID_STAFF');
  assert.equal(ctx.trainingLog_({ s: 2, k: keyOf('2'), events: [ev('2', 'view', 'num')] }).n, 1, '番号は数でもよい');
});

test('公開先の URL に空白や # があれば送らない', () => {
  const rows = [['STAFF-006', 'ナビン', 'NYUMON（教育アプリ）', '未', '', '送る', '', '', '', '']];
  const bad = makeCtx({ keyRows: rows, props: { TRAINING_APP_URL: 'https://example.github.io/x/#top' } });
  assert.throws(() => bad.ctx.trainingLinkSendMarked(), /TRAINING_APP_URL/);
  const http = makeCtx({ keyRows: rows, props: { TRAINING_APP_URL: 'http://example.github.io/x/' } });
  assert.throws(() => http.ctx.trainingLinkSendMarked(), /TRAINING_APP_URL/);
});

// ── アプリ本体を、鍵が合った人にだけ返す（training_app・2026-11-30 夜） ──
const APP_HTML = '<!doctype html><html><body>' + 'SAMURAI NYUMON '.repeat(200) + '</body></html>';

test('アプリ本体は、番号と鍵が合った人にだけ返す（違う鍵・止めた人には中身を返さない・Drive も読まない）', () => {
  const { ctx, drive } = makeCtx({ appHtml: APP_HTML });
  const ok = plain(ctx.trainingApp_({ s: '2', k: keyOf('2') }));
  assert.equal(ok.ok, true);
  assert.equal(ok.html, APP_HTML);
  assert.ok(ok.v);
  const before = drive.reads;
  for (const b of [{ s: '2', k: keyOf('1') }, { s: '2', k: 'abc' }, { s: '2' }, { s: '3', k: keyOf('3') }, { s: '9', k: keyOf('9') }, { s: 'x', k: keyOf('2') }, { s: '2', k: [keyOf('2')] }, null]) {
    const r = plain(ctx.trainingApp_(b));
    assert.equal(r.ok, false);
    assert.equal(r.html, undefined);
  }
  assert.equal(drive.reads, before, '鍵の合わない人のために Drive を読まない');
});

test('版が同じなら中身を返さない・ファイルを入れ替えたら新しい版を返す', () => {
  const { ctx, drive, cacheStore } = makeCtx({ appHtml: APP_HTML });
  const first = ctx.trainingApp_({ s: '2', k: keyOf('2') });
  const same = plain(ctx.trainingApp_({ s: '2', k: keyOf('2'), have: first.v }));
  assert.deepEqual(same, { ok: true, same: true, v: first.v });
  drive.html = APP_HTML + '<!-- v2 -->'; drive.updated += 1000;
  delete cacheStore.trn_app_v;                       // 60秒たった
  const next = plain(ctx.trainingApp_({ s: '2', k: keyOf('2'), have: first.v }));
  assert.equal(next.ok, true);
  assert.notEqual(next.v, first.v);
  assert.match(next.html, /v2/);
  assert.equal(plain(ctx.trainingApp_({ s: '2', k: keyOf('2'), have: ['x'] })).ok, true, 'have が文字でなければ無視して返す');
});

test('丸ごとの受け取りは1時間 40 回まで（同じ版の確認は数えない）・ファイルが空なら NOT_READY・読めなければ SERVER', () => {
  const { ctx } = makeCtx({ appHtml: APP_HTML });
  let v = '';
  for (let i = 0; i < 40; i++) { const r = ctx.trainingApp_({ s: '2', k: keyOf('2') }); assert.equal(r.ok, true); v = r.v; }
  assert.equal(ctx.trainingApp_({ s: '2', k: keyOf('2') }).error, 'RATE_LIMIT');
  assert.equal(ctx.trainingApp_({ s: '2', k: keyOf('2'), have: v }).same, true);
  assert.equal(ctx.trainingApp_({ s: '1', k: keyOf('1') }).ok, true, 'ほかの人の数には入らない');
  const empty = makeCtx({ appHtml: 'x' });
  assert.equal(empty.ctx.trainingApp_({ s: '2', k: keyOf('2') }).error, 'NOT_READY');
  const broken = makeCtx({});
  const r = plain(broken.ctx.trainingApp_({ s: '2', k: keyOf('2') }));
  assert.deepEqual(r, { ok: false, error: 'SERVER' });
});

test('アプリのファイルが「リンクを知っている人ならだれでも」になっていたら、正しい鍵でも配らない', () => {
  const { ctx, drive, logs } = makeCtx({ appHtml: APP_HTML });
  drive.access = 'ANYONE_WITH_LINK';
  const r = plain(ctx.trainingApp_({ s: '2', k: keyOf('2') }));
  assert.deepEqual(r, { ok: false, error: 'NOT_READY' });
  assert.ok(logs.some((l) => /共有/.test(l)));
  drive.access = 'PRIVATE';
  assert.equal(ctx.trainingApp_({ s: '2', k: keyOf('2') }).ok, true);
});

test('鍵は1文字ちがい・長さちがい・前半だけ合うものも通さない', () => {
  const { ctx } = makeCtx({ appHtml: APP_HTML });
  const good = keyOf('2');
  const flip = good.slice(0, 23) + (good[23] === '0' ? '1' : '0');
  for (const k of [flip, good.slice(0, 12) + '0'.repeat(12), good + '0', good.slice(0, 23), good.toUpperCase() === good ? flip : good.toUpperCase()]) {
    assert.equal(ctx.trainingApp_({ s: '2', k }).error, 'BAD_KEY');
  }
  assert.equal(ctx.trainingApp_({ s: '2', k: good }).ok, true);
});

test('中身を読んでいる間にファイルが入れ替わっても、版の印は読む前のもの（次に開いたとき取り直せる）', () => {
  const { ctx, drive, cacheStore } = makeCtx({ appHtml: APP_HTML });
  const first = ctx.trainingApp_({ s: '2', k: keyOf('2') });
  assert.equal(first.v, String(drive.updated) + '-' + APP_HTML.length);
  delete cacheStore.trn_app_v;
  drive.html = APP_HTML + 'x'; drive.updated += 5;
  const second = ctx.trainingApp_({ s: '2', k: keyOf('2'), have: first.v });
  assert.equal(second.v, String(drive.updated) + '-' + drive.html.length);
  assert.equal(second.html, drive.html);
});

test('自由な文（idea・question・today）は 500字まで・ほかの種類は 120字まで・式は無害化', () => {
  const { ctx, sheets } = makeCtx();
  const long = 'ក'.repeat(600);
  const r = plain(ctx.trainingLog_({ s: '2', k: keyOf('2'), events: [
    { s: '2', type: 'idea', ref: long, at: 't1' }, { s: '2', type: 'question', ref: long, at: 't2' }, { s: '2', type: 'today', ref: long, at: 't3' },
    { s: '2', type: 'view', ref: long, at: 't4' }, { s: '2', type: 'exam_done', ref: 'NYUMON-EXAM 18/20 pass', at: 't5' },
    { s: '2', type: 'idea', ref: '=HYPERLINK("x")', at: 't6' }, { s: '2', type: 'constructor', ref: long, at: 't7' },
  ] }));
  assert.deepEqual(r, { ok: true, n: 7, dup: 0, skipped: 0 });
  const rows = sheets['記録'].rows;
  assert.deepEqual(rows.slice(1, 4).map((x) => x[4].length), [500, 500, 500]);
  assert.equal(rows[4][4].length, 120);
  assert.equal(rows[5][4], 'NYUMON-EXAM 18/20 pass');
  assert.equal(rows[6][4], "'=HYPERLINK(\"x\")");
  assert.equal(rows[7][4].length, 120, 'constructor のような名前でも長くならない');
});

test('版だけ聞く（check）：版が違っても中身は返さない・丸ごとの回数にも数えない・違う鍵には答えない', () => {
  const { ctx } = makeCtx({ appHtml: APP_HTML });
  const first = ctx.trainingApp_({ s: '2', k: keyOf('2') });
  for (let i = 0; i < 60; i++) {
    const r = plain(ctx.trainingApp_({ s: '2', k: keyOf('2'), have: 'old-version', check: true }));
    assert.deepEqual(r, { ok: true, same: false, v: first.v });
  }
  assert.deepEqual(plain(ctx.trainingApp_({ s: '2', k: keyOf('2'), have: first.v, check: true })), { ok: true, same: true, v: first.v });
  assert.equal(ctx.trainingApp_({ s: '2', k: keyOf('1'), check: true }).error, 'BAD_KEY');
  assert.equal(typeof ctx.trainingApp_({ s: '2', k: keyOf('2'), have: 'old-version' }).html, 'string', 'check が無ければ今までどおり丸ごと返す');
});

// ── DOJO（技術編）を同じ受け口で配る（2026-12-07）──
function dojoCtx(extra) {
  const t = makeCtx(Object.assign({ appHtml: APP_HTML, props: { TRAINING_DOJO_FILE_ID: 'dojo-file' } }, extra || {}));
  t.sheets['人'].rows = [['番号', 'スタッフID', '名前', '有効', '教える人', 'DOJO'], ['1', 'STAFF-001', 'ロン', 'TRUE', 'TRUE', 'TRUE'], ['2', 'STAFF-006', 'ナビン', true, '', ''], ['3', 'STAFF-008', 'ティムン', 'TRUE', '', 'FALSE']];
  return t;
}

test('DOJO：「人」タブの DOJO が TRUE の人にだけ返す・知らないアプリ名は断る・NYUMON は今までどおり', () => {
  const { ctx } = dojoCtx();
  const ron = ctx.trainingApp_({ app: 'dojo', s: '1', k: keyOf('1') });
  assert.equal(ron.ok, true);
  assert.equal(ron.html, APP_HTML);
  assert.deepEqual(plain(ron.lic), { ok: [], at: '' });
  assert.deepEqual(plain(ctx.trainingApp_({ app: 'dojo', s: '2', k: keyOf('2') })), { ok: false, error: 'NOT_ALLOWED' });
  assert.deepEqual(plain(ctx.trainingApp_({ app: 'dojo', s: '3', k: keyOf('3') })), { ok: false, error: 'NOT_ALLOWED' });
  assert.equal(ctx.trainingApp_({ app: 'dojo', s: '1', k: keyOf('2') }).error, 'BAD_KEY');
  assert.equal(ctx.trainingApp_({ app: 'other', s: '1', k: keyOf('1') }).error, 'UNKNOWN_APP');
  const ny = ctx.trainingApp_({ s: '2', k: keyOf('2') });
  assert.equal(ny.ok, true);
  assert.equal('lic' in ny, false, 'NYUMON の返事に承諾は入れない');
  assert.equal(ctx.trainingApp_({ app: 'nyumon', s: '2', k: keyOf('2') }).ok, true);
});

test('DOJO：置き場を空にすると NOT_READY（NYUMON の中身を返したりしない・Drive も読まない）', () => {
  const t = dojoCtx();
  t.props.TRAINING_DOJO_FILE_ID = ' ';   // 置き場を空にした（止めたいとき）
  assert.deepEqual(plain(t.ctx.trainingApp_({ app: 'dojo', s: '1', k: keyOf('1') })), { ok: false, error: 'NOT_READY' });
  assert.equal(t.drive.reads, 0);
});

test('DOJO：版の印は NYUMON と別に覚える・版だけ聞いても承諾は返す', () => {
  const { ctx, cacheStore } = dojoCtx();
  const d = ctx.trainingApp_({ app: 'dojo', s: '1', k: keyOf('1') });
  assert.ok(cacheStore.trn_dojo_v);
  assert.equal(cacheStore.trn_app_v, undefined);
  const same = plain(ctx.trainingApp_({ app: 'dojo', s: '1', k: keyOf('1'), have: d.v, check: true }));
  assert.deepEqual(same, { ok: true, same: true, v: d.v, lic: { ok: [], at: '' } });
  const diff = plain(ctx.trainingApp_({ app: 'dojo', s: '1', k: keyOf('1'), have: 'old', check: true }));
  assert.equal(diff.same, false);
  assert.ok(diff.lic && !('html' in diff));
});

test('DOJO の承諾：承諾の日と五木田さんの OK がそろった行だけ・決まったサービス名だけ・ほかの人の行は混ぜない', () => {
  const t = dojoCtx();
  const head = ['番号', '名前', 'サービス', 'ロン君の承諾の日', '五木田さんのOK', '有効', 'メモ'];
  t.sheets['免許'] = new FakeSheet([head,
    ['1', 'ロン', 'GLASS', '2026-12-10', 'TRUE', '', ''],
    ['1', 'ロン', 'headlight', '2026-12-12', true, 'TRUE', ''],
    ['1', 'ロン', 'POLISH', '2026-12-12', '', '', '五木田さんの OK がまだ'],
    ['1', 'ロン', 'MAGIC', '', 'TRUE', '', '承諾の日がまだ'],
    ['1', 'ロン', 'DEEP-POLISH', '2026-12-13', 'TRUE', 'FALSE', '止めた'],
    ['1', 'ロン', 'REPAIR', '2026-12-13', 'TRUE', '', '決まった名前に無い'],
    ['1', 'ロン', 'GLASS', '2026-12-20', 'TRUE', '', '同じサービスの2行目'],
    ['2', 'ナビン', 'POLISH', '2026-12-13', 'TRUE', '', '']]);
  const r = t.ctx.trainingApp_({ app: 'dojo', s: '1', k: keyOf('1'), have: 'x', check: true });
  assert.deepEqual(plain(r.lic), { ok: ['GLASS', 'HEADLIGHT'], at: '2026-12-12' });
});

test('リンクの送信：DOJO の行は、DOJO が TRUE の人にだけ・送り先がある時だけ。NYUMON の行と別々に送る', () => {
  const rows = [['STAFF-001', 'ロン', 'NYUMON（教育アプリ）', '未', '', '送る', '', '', '', ''], ['STAFF-001', 'ロン', 'DOJO（技術編）', '未', '', '送る', '', '', '', ''], ['STAFF-006', 'ナビン', 'DOJO（技術編）', '未', '', '送る', '', '', '', '']];
  const a = dojoCtx({ keyRows: rows, props: { TRAINING_DOJO_FILE_ID: 'dojo-file', TRAINING_APP_URL: 'https://example.invalid/nyumon/', TRAINING_DOJO_URL: 'https://example.invalid/dojo/' } });
  const r = plain(a.ctx.trainingLinkSendMarked());
  assert.deepEqual(r, { sent: 2, skipped: 1 });
  assert.equal(a.sent.length, 2);
  assert.ok(a.sent[0].text.includes('SAMURAI NYUMON') && a.sent[0].text.includes('https://example.invalid/nyumon/?s=1&k='));
  assert.ok(a.sent[1].text.includes('SAMURAI DOJO') && a.sent[1].text.includes('https://example.invalid/dojo/?s=1&k='));
  assert.ok(!a.logs.join(' ').includes(keyOf('1')), '鍵はログに出さない');
  const b = dojoCtx({ keyRows: rows.slice(1, 2), props: { TRAINING_DOJO_FILE_ID: 'dojo-file', TRAINING_APP_URL: 'https://example.invalid/nyumon/' } });
  assert.deepEqual(plain(b.ctx.trainingLinkSendMarked()), { sent: 0, skipped: 1 }, 'DOJO の送り先がまだ無ければ送らない');
});
