/**
 * v7: 顧客ごとの台帳・段階1「貯める」（GroupLedger.gs）と、予約Bot からの接続（BookingBot.gs）（2026-12-02）
 *
 * 実行: node --test "tests/*.test.js"
 *
 *   - 設定が無い時・一覧に無いグループ・一覧が読めない時は貯めない（Supabase に書かない）
 *   - 流入元（レジデンス等）の提携先は、一覧に入っていても貯めない。判定できない時も貯めない
 *   - 写真はいちばん大きい大きさの file_id を1行に。文字もファイルも無い投稿は貯めない
 *   - 編集は同じ行の上書き（Drive に写した記録の列は送らない）
 *   - shop_id が空・相手に伝えた日が空の行は貯めない。一覧が読めなかった時は1分覚えて、投稿のたびに読みに行かない
 *   - 書けなかった投稿は Drive の「_書き直し待ち」に残し、10分ごとの処理が書き直す（シートには残さない）
 *   - 表に記録できなかった写真は、次の回で同じ名前のファイルを使う（Drive に2つ作らない）。同時に2本は動かない
 *   - 10分ごと: 写真を Drive に写して表に記録・管理グループに1回知らせる。20MB 超・5回失敗は理由を残してやめる
 *   - 予約Bot: /register と管理グループは貯めない。貯める処理が落ちても Bot は止まらない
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
const GOOD_PROPS = { SUPABASE_URL: SB, SUPABASE_SECRET_KEY: 'sb_secret_test', LEDGER_DRIVE_FOLDER_ID: 'ROOT_FOLDER' };
const GROUP = -1001111;
const OTHER = -1002222;

function makeCtx(opts) {
  opts = opts || {};
  const props = new Map(Object.entries(opts.props || {}));
  const cache = new Map();
  const state = {
    log: [], calls: [], sent: [], files: [], folders: [],
    groups: opts.groups || [{ chat_id: GROUP, shop_id: 'SHOP-TEST-1', label: 'Test Shop', told_partner_on: '2026-12-01' }],
    groupsStatus: 200, upsertStatus: 201, patchStatus: 204, pending: opts.pending || [], downloadCode: 200,
    sourceState: false, lockFree: true, tree: {}
  };
  const resp = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body === undefined ? '' : body), getBlob: () => makeBlob() });
  const makeBlob = () => { const b = { name: '', setName(n) { b.name = n; return b; } }; return b; };
  const ctx = {
    console, Date, JSON, Math, Object, Array, String, Number, isFinite, encodeURIComponent,
    Logger: { log: (m) => state.log.push(String(m)) },
    LockService: { getScriptLock: () => ({ tryLock: () => state.lockFree, releaseLock: () => {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (props.has(k) ? props.get(k) : null) }) },
    CacheService: { getScriptCache: () => ({ get: (k) => (cache.has(k) ? cache.get(k) : null), put: (k, v) => cache.set(k, String(v)), remove: (k) => cache.delete(k) }) },
    Utilities: {
      formatDate: (d, tz, fmt) => {
        assert.equal(tz, 'Asia/Phnom_Penh');
        const p = new Date(d.getTime() + 7 * 3600 * 1000).toISOString();   // プノンペンは UTC+7
        return p.slice(0, 10) + '_' + p.slice(11, 13) + p.slice(14, 16);
      }
    },
    UrlFetchApp: {
      fetch: (url, opt) => {
        opt = opt || {};
        const method = String(opt.method || 'get');
        if (url.indexOf('https://api.telegram.org/file/') === 0) { state.calls.push({ method: 'download', url }); return resp(state.downloadCode); }
        assert.equal(url.indexOf(SB + '/rest/v1/'), 0, 'Supabase 以外へ送らない: ' + url);
        assert.equal(opt.headers.apikey, 'sb_secret_test');
        const p = url.slice(SB.length);
        const body = opt.payload ? JSON.parse(opt.payload) : undefined;
        state.calls.push({ method, path: p, body, prefer: opt.headers.Prefer });
        if (p.indexOf('/rest/v1/ledger_groups') === 0) return resp(state.groupsStatus, state.groups);
        if (method === 'get') return resp(200, state.pending);
        if (method === 'post') return resp(state.upsertStatus);
        return resp(state.patchStatus);
      }
    },
    DriveApp: {
      getFolderById: (id) => { assert.equal(id, 'ROOT_FOLDER'); return makeFolder('root'); }
    },
    BOT_TYPE: { BOOKING: 'booking', FIELD: 'field' },
    getFileUrl: (bot, fileId) => (state.getFileFails ? { ok: false } : { ok: true, url: 'https://api.telegram.org/file/botTOKEN/' + fileId }),
    callTelegramApi: () => ({ ok: true, result: {} }),
    sendMessage: (bot, chatId, text) => state.sent.push({ bot, chatId, text }),
    getConfig: () => ({ adminGroupId: '-100ADMIN' }),
    sourcePartnerState_: (shopId) => (shopId ? state.sourceState : false)   // 本物と同じく、空の shop_id は false を返す
  };
  if (opts.noSourceFn) delete ctx.sourcePartnerState_;
  // Drive のまね: state.tree[フォルダ名] = [{ name, text, trashed }]
  function makeFolder(name) {
    const list = () => (state.tree[name] = state.tree[name] || []);
    const fileObj = (f) => ({
      getId: () => f.id, getName: () => f.name,
      setName: (n) => { f.name = n; }, setTrashed: (v) => { f.trashed = v; },
      getBlob: () => ({ getDataAsString: () => f.text })
    });
    const iter = (arr) => { let i = 0; return { hasNext: () => i < arr.length, next: () => fileObj(arr[i++]) }; };
    return {
      getFoldersByName: (n) => { const hit = state.folders.find((f) => f.name === n); return { hasNext: () => !!hit, next: () => hit.folder }; },
      createFolder: (n) => { const folder = makeFolder(n); state.folders.push({ name: n, folder }); return folder; },
      createFile: (a, text) => {
        if (state.driveFails) throw new Error('drive down');
        const f = { id: 'DRIVE_' + (state.files.length + 1), name: typeof a === 'string' ? a : a.name, text: text || '', trashed: false };
        list().push(f);
        state.files.push({ folder: name, name: f.name });
        return fileObj(f);
      },
      getFilesByName: (n) => iter(list().filter((f) => f.name === n && !f.trashed)),
      getFiles: () => iter(list().filter((f) => !f.trashed)),
      getUrl: () => 'https://drive.example/' + name
    };
  }
  vm.createContext(ctx);
  (opts.files || ['GroupLedger.gs']).forEach((f) =>
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'v7', f), 'utf8'), ctx, { filename: f }));
  const run = (code) => vm.runInContext(code, ctx);
  const writes = () => state.calls.filter((c) => c.method === 'post' || c.method === 'patch');
  return { ctx, run, state, cache, writes, live: (folder) => (state.tree[folder] || []).filter((f) => !f.trashed) };
}

const plain = (v) => JSON.parse(JSON.stringify(v));
const msg = (over) => Object.assign({
  message_id: 501, date: 1796182080,   // 2026-12-02 03:28 UTC = 10:28 プノンペン
  chat: { id: GROUP, type: 'supergroup' },
  from: { id: 77, first_name: 'Test', last_name: 'User', username: 'tester', is_bot: false },
  text: 'hello'
}, over || {});
const capture = (t, m) => { t.ctx.__m = m; return t.run('ledgerCaptureGroupMessage_(__m)'); };

// ====== 貯める・貯めない ======

test('設定が無い時は何もしない（Supabase に1回も送らない）', () => {
  const t = makeCtx();
  assert.equal(capture(t, msg()), false);
  assert.equal(t.state.calls.length, 0);
  assert.deepEqual(plain(t.run('ledgerSaveFiles()')), { saved: 0, failed: 0, flushed: 0 });
  assert.equal(t.state.calls.length, 0);
});

test('一覧にあるグループの投稿だけ貯める。一覧に無いグループは書かない', () => {
  const t = makeCtx({ props: GOOD_PROPS });
  assert.equal(capture(t, msg()), true);
  const w = t.writes();
  assert.equal(w.length, 1);
  assert.equal(w[0].path, '/rest/v1/group_messages?on_conflict=chat_id,message_id');
  assert.match(w[0].prefer, /merge-duplicates/);
  const row = w[0].body[0];
  assert.equal(row.chat_id, GROUP);
  assert.equal(row.message_id, 501);
  assert.equal(row.shop_id, 'SHOP-TEST-1');
  assert.equal(row.kind, 'text');
  assert.equal(row.body, 'hello');
  assert.equal(row.from_name, 'Test User');
  assert.equal(row.sent_at, '2026-12-02T03:28:00.000Z');
  assert.equal(row.file_id, null);

  assert.equal(capture(t, msg({ chat: { id: OTHER, type: 'supergroup' } })), false);
  assert.equal(t.writes().length, 1);
  // 一覧は5分使い回す（投稿のたびに読みに行かない）
  assert.equal(t.state.calls.filter((c) => c.path && c.path.indexOf('/rest/v1/ledger_groups') === 0).length, 1);
});

test('一覧が読めない時は貯めない', () => {
  const t = makeCtx({ props: GOOD_PROPS });
  t.state.groupsStatus = 500;
  assert.equal(capture(t, msg()), false);
  assert.equal(capture(t, msg({ message_id: 502 })), false);
  assert.equal(t.writes().length, 0);
  assert.equal(t.state.files.length, 0);
  // 読めなかったことを覚えて、投稿のたびに Supabase を待たない
  assert.equal(t.state.calls.filter((c) => c.path && c.path.indexOf('/rest/v1/ledger_groups') === 0).length, 1);
});

test('shop_id が空・相手に伝えた日が空・番号がプラスの行は、enabled でも貯めない', () => {
  const t = makeCtx({ props: GOOD_PROPS, groups: [
    { chat_id: GROUP, shop_id: '', label: 'No Shop', told_partner_on: '2026-12-01' },
    { chat_id: OTHER, shop_id: 'SHOP-TEST-2', label: 'Not Told', told_partner_on: null },
    { chat_id: 12345, shop_id: 'SHOP-TEST-3', label: 'Person', told_partner_on: '2026-12-01' }
  ] });
  assert.equal(capture(t, msg()), false);
  assert.equal(capture(t, msg({ chat: { id: OTHER, type: 'supergroup' } })), false);
  assert.equal(capture(t, msg({ chat: { id: 12345, type: 'group' } })), false);
  assert.equal(t.writes().length, 0);
});

test('個人の DM・管理グループは、一覧に入っていても貯めない（呼び元が間違えても守る）', () => {
  const t = makeCtx({ props: GOOD_PROPS });
  assert.equal(capture(t, msg({ chat: { id: GROUP, type: 'private' } })), false);
  const a = makeCtx({ props: GOOD_PROPS, groups: [{ chat_id: -100999, shop_id: 'SHOP-TEST-1', label: 'Admin', told_partner_on: '2026-12-01' }] });
  a.ctx.getConfig = () => ({ adminGroupId: '-100999' });
  assert.equal(capture(a, msg({ chat: { id: -100999, type: 'supergroup' } })), false);
  assert.equal(t.writes().length + a.writes().length, 0);
});

test('流入元の判定の関数が無い時は貯めない', () => {
  const t = makeCtx({ props: GOOD_PROPS, noSourceFn: true });
  assert.equal(capture(t, msg()), false);
  assert.equal(t.writes().length, 0);
});

test('流入元（レジデンス等）の提携先は一覧に入っていても貯めない。判定できない時も貯めない', () => {
  const t = makeCtx({ props: GOOD_PROPS });
  t.state.sourceState = true;
  assert.equal(capture(t, msg()), false);
  t.state.sourceState = null;
  assert.equal(capture(t, msg()), false);
  assert.equal(t.writes().length, 0);
  t.state.sourceState = false;
  assert.equal(capture(t, msg()), true);
});

test('写真はいちばん大きい大きさを1行に。説明文は本文に。まとめて送った印を残す', () => {
  const t = makeCtx({ props: GOOD_PROPS });
  capture(t, msg({
    text: undefined, caption: 'invoice', media_group_id: '9001',
    photo: [
      { file_id: 'big', file_unique_id: 'ub', width: 1280, height: 960, file_size: 150000 },
      { file_id: 'small', file_unique_id: 'us', width: 90, height: 67, file_size: 1200 }
    ]
  }));
  const row = t.writes()[0].body[0];
  assert.equal(row.kind, 'photo');
  assert.equal(row.file_id, 'big');
  assert.equal(row.file_size, 150000);
  assert.equal(row.file_mime, 'image/jpeg');
  assert.equal(row.body, 'invoice');
  assert.equal(row.media_group_id, '9001');
});

test('ファイル・声は種類と file_id を残す。文字もファイルも無い投稿（メンバーの出入り等）は貯めない', () => {
  const t = makeCtx({ props: GOOD_PROPS });
  capture(t, msg({ text: undefined, document: { file_id: 'doc1', file_name: 'receipt.PDF', mime_type: 'application/pdf', file_size: 300 } }));
  capture(t, msg({ message_id: 502, text: undefined, voice: { file_id: 'v1', mime_type: 'audio/ogg', file_size: 900 } }));
  capture(t, msg({ message_id: 504, text: undefined, caption: 'song', audio: { file_id: 'a1', mime_type: 'audio/mpeg' } }));
  capture(t, msg({ message_id: 505, text: undefined, animation: { file_id: 'g1', mime_type: 'video/mp4' } }));
  assert.equal(capture(t, msg({ message_id: 503, text: undefined, new_chat_members: [{ id: 1 }] })), false);
  const rows = t.writes().map((w) => w.body[0]);
  assert.deepEqual(rows.map((r) => r.kind), ['document', 'voice', 'audio', 'video']);
  assert.deepEqual(rows.map((r) => r.file_id), ['doc1', 'v1', 'a1', 'g1']);
  assert.equal(rows[0].file_name, 'receipt.PDF');
});

test('編集は同じ行の上書き。Drive に写した記録の列は送らない（消さない）', () => {
  const t = makeCtx({ props: GOOD_PROPS });
  capture(t, msg({ text: 'fixed', edit_date: 1796182140 }));
  const row = t.writes()[0].body[0];
  assert.equal(row.edited_at, '2026-12-02T03:29:00.000Z');
  ['drive_file_id', 'drive_saved_at', 'file_attempts', 'file_error'].forEach((k) => assert.equal(k in row, false, k));
});

test('書けなかった投稿は Drive の「_書き直し待ち」に残し、10分ごとの処理が書き直して消す', () => {
  const t = makeCtx({ props: GOOD_PROPS });
  t.state.upsertStatus = 503;
  assert.equal(capture(t, msg()), true);
  assert.equal(t.live('_書き直し待ち').length, 1);
  assert.equal(JSON.parse(t.live('_書き直し待ち')[0].text).message_id, 501);
  t.run('ledgerSaveFiles()');            // まだ書けない → 残る
  assert.equal(t.live('_書き直し待ち').length, 1);
  t.state.upsertStatus = 201;
  assert.equal(plain(t.run('ledgerSaveFiles()')).flushed, 1);
  assert.equal(t.live('_書き直し待ち').length, 0);
  // 編集でない行は「もう行があれば触らない」で書く（あとから届いた編集を古い内容で上書きしない）
  assert.match(t.writes().filter((w) => w.method === 'post').pop().prefer, /ignore-duplicates/);
});

test('書き直し待ち: 編集の行は上書きで書く。表が受け付けない内容（4xx）と、もう貯めないグループの分は「不可_」にしてやり直さない', () => {
  const t = makeCtx({ props: GOOD_PROPS });
  t.state.upsertStatus = 503;
  capture(t, msg({ text: 'fixed', edit_date: 1796182140 }));
  t.state.upsertStatus = 201;
  t.run('ledgerSaveFiles()');
  assert.match(t.writes().filter((w) => w.method === 'post').pop().prefer, /merge-duplicates/);

  const bad = makeCtx({ props: GOOD_PROPS });
  bad.state.upsertStatus = 503;
  capture(bad, msg());
  bad.state.upsertStatus = 400;
  bad.run('ledgerSaveFiles()');
  assert.match(bad.live('_書き直し待ち')[0].name, /^不可_/);
  const posts = bad.writes().length;
  bad.run('ledgerSaveFiles()');
  assert.equal(bad.writes().length, posts);   // 「不可_」はもう送らない

  const off = makeCtx({ props: GOOD_PROPS });
  off.state.upsertStatus = 503;
  capture(off, msg());
  off.state.upsertStatus = 201;
  off.state.groups = [];
  off.cache.clear();
  const before = off.writes().length;
  off.run('ledgerSaveFiles()');
  assert.equal(off.writes().length, before);
  assert.match(off.live('_書き直し待ち')[0].name, /^不可_/);
});

test('書き直し待ちにも残せない時（Drive が未設定・書けない）も、Bot は止めず、ログに本文を出さない', () => {
  const t = makeCtx({ props: { SUPABASE_URL: SB, SUPABASE_SECRET_KEY: 'sb_secret_test' } });
  t.state.upsertStatus = 503;
  assert.equal(capture(t, msg({ text: 'SECRET-BODY' })), true);
  const d = makeCtx({ props: GOOD_PROPS });
  d.state.upsertStatus = 503;
  d.state.driveFails = true;
  assert.equal(capture(d, msg({ text: 'SECRET-BODY' })), true);
  assert.equal(/SECRET-BODY/.test(t.state.log.concat(d.state.log).join('|')), false);
  assert.match(d.state.log.join('|'), /残らない/);
});

// ====== 写真を Drive に写す ======

const PENDING = [
  { chat_id: GROUP, message_id: 601, sent_at: '2026-12-02T03:28:00.000Z', kind: 'photo', file_id: 'p1', file_name: null, file_mime: 'image/jpeg', file_size: 150000, file_attempts: 0 },
  { chat_id: GROUP, message_id: 602, sent_at: '2026-12-02T03:28:05.000Z', kind: 'document', file_id: 'd1', file_name: 'receipt.PDF', file_mime: 'application/pdf', file_size: 300, file_attempts: 0 }
];

test('10分ごと: 写真を Drive のグループのフォルダに写し、表に記録し、管理グループに1回知らせる', () => {
  const t = makeCtx({ props: GOOD_PROPS, pending: PENDING });
  assert.deepEqual(plain(t.run('ledgerSaveFiles()')), { saved: 2, failed: 0, flushed: 0 });
  assert.deepEqual(t.state.files, [
    { folder: 'Test Shop', name: '2026-12-02_1028_Test Shop_601.jpg' },
    { folder: 'Test Shop', name: '2026-12-02_1028_Test Shop_602.pdf' }
  ]);
  assert.equal(t.state.folders.length, 1);   // フォルダは1つだけ作る
  const patches = t.state.calls.filter((c) => c.method === 'patch');
  assert.equal(patches.length, 2);
  assert.equal(patches[0].path, '/rest/v1/group_messages?chat_id=eq.' + GROUP + '&message_id=eq.601&drive_file_id=is.null');
  // 取りに行くのは、今も貯めてよいグループの分だけ
  const listed = t.state.calls.find((c) => c.method === 'get' && c.path.indexOf('/rest/v1/group_messages') === 0).path;
  assert.equal(listed.indexOf('&chat_id=in.(' + GROUP + ')&') > 0, true);
  assert.equal(patches[0].body.drive_file_id, 'DRIVE_1');
  assert.equal(patches[0].body.file_attempts, 1);
  assert.equal(t.state.sent.length, 1);
  assert.equal(t.state.sent[0].chatId, '-100ADMIN');
  assert.match(t.state.sent[0].text, /Test Shop: 2 件/);
});

test('Drive のフォルダが未設定なら、表に貯めるだけで写真は写さない', () => {
  const t = makeCtx({ props: { SUPABASE_URL: SB, SUPABASE_SECRET_KEY: 'sb_secret_test' }, pending: PENDING });
  assert.deepEqual(plain(t.run('ledgerSaveFiles()')), { saved: 0, failed: 0, flushed: 0 });
  assert.equal(t.state.files.length, 0);
});

test('表に記録できなかった写真は、次の回で同じ名前のファイルを使う（Drive に2つ作らない・知らせは1回）', () => {
  const t = makeCtx({ props: GOOD_PROPS, pending: [PENDING[0]] });
  t.state.patchStatus = 503;
  assert.deepEqual(plain(t.run('ledgerSaveFiles()')), { saved: 0, failed: 1, flushed: 0 });
  assert.equal(t.state.files.length, 1);
  assert.equal(t.state.sent.length, 0);
  t.state.patchStatus = 204;
  assert.deepEqual(plain(t.run('ledgerSaveFiles()')), { saved: 1, failed: 0, flushed: 0 });
  assert.equal(t.state.files.length, 1);          // 2つ目は作らない
  assert.equal(t.state.calls.filter((c) => c.method === 'download').length, 1);   // 取り直しもしない
  assert.equal(t.state.calls.filter((c) => c.method === 'patch').pop().body.drive_file_id, 'DRIVE_1');
  assert.equal(t.state.sent.length, 1);
});

test('同時に2本は動かない（前の回が動いている間は何もしない）', () => {
  const t = makeCtx({ props: GOOD_PROPS, pending: PENDING });
  t.state.lockFree = false;
  assert.deepEqual(plain(t.run('ledgerSaveFiles()')), { saved: 0, failed: 0, flushed: 0 });
  assert.equal(t.state.calls.length, 0);
});

test('20MB を超えるファイルは取りに行かず、理由を残して管理グループに知らせる', () => {
  const t = makeCtx({ props: GOOD_PROPS, pending: [Object.assign({}, PENDING[0], { file_size: 21 * 1024 * 1024 })] });
  assert.equal(plain(t.run('ledgerSaveFiles()')).failed, 1);
  assert.equal(t.state.calls.filter((c) => c.method === 'download').length, 0);
  assert.equal(t.state.calls.filter((c) => c.method === 'patch')[0].body.file_error, 'too_large');
  assert.equal(t.state.sent.length, 1);
  assert.match(t.state.sent[0].text, /保存できなかった/);
  assert.match(t.state.sent[0].text, /Test Shop: 1 件/);
});

test('取り出せない時は回数だけ足し（知らせない）、5回目で理由を残してやめ、管理グループに知らせる', () => {
  const t = makeCtx({ props: GOOD_PROPS, pending: [PENDING[0]] });
  t.state.downloadCode = 404;
  t.run('ledgerSaveFiles()');
  let p = t.state.calls.filter((c) => c.method === 'patch');
  assert.deepEqual(p[0].body, { file_attempts: 1 });
  assert.equal(t.state.sent.length, 0);
  const t5 = makeCtx({ props: GOOD_PROPS, pending: [Object.assign({}, PENDING[0], { file_attempts: 4 })] });
  t5.state.downloadCode = 404;
  t5.run('ledgerSaveFiles()');
  p = t5.state.calls.filter((c) => c.method === 'patch');
  assert.deepEqual(p[0].body, { file_attempts: 5, file_error: 'download_404' });
  assert.equal(t5.state.sent.length, 1);
  assert.match(t5.state.sent[0].text, /保存できなかった/);
});

test('途中で OFF にしたグループの写真は写さない。貯めるグループが無ければ表を読まない。流入元になったグループも写さない', () => {
  const t = makeCtx({ props: GOOD_PROPS, pending: [Object.assign({}, PENDING[0], { chat_id: OTHER })] });
  assert.deepEqual(plain(t.run('ledgerSaveFiles()')), { saved: 0, failed: 0, flushed: 0 });
  assert.equal(t.state.files.length, 0);
  const none = makeCtx({ props: GOOD_PROPS, pending: PENDING, groups: [] });
  none.run('ledgerSaveFiles()');
  assert.equal(none.state.calls.filter((c) => c.path && c.path.indexOf('/rest/v1/group_messages') === 0).length, 0);
  const src = makeCtx({ props: GOOD_PROPS, pending: PENDING });
  src.state.sourceState = true;
  src.run('ledgerSaveFiles()');
  assert.equal(src.state.files.length, 0);
});

test('ログに本文・鍵・Telegram の取り出し URL を出さない', () => {
  const t = makeCtx({ props: GOOD_PROPS, pending: [PENDING[0]] });
  t.state.upsertStatus = 503;
  t.state.driveFails = true;
  capture(t, msg({ text: 'SECRET-BODY' }));
  t.run('ledgerSaveFiles()');
  const all = t.state.log.join('\n');
  assert.equal(/SECRET-BODY|sb_secret_test|botTOKEN/.test(all), false, all);
});

// ====== 予約Bot からの接続 ======

function makeBot(over) {
  const seen = { ledger: [], register: [], admin: [], customer: [] };
  const ctx = Object.assign({
    console, JSON, String,
    Logger: { log: () => {} },
    getConfig: () => ({ adminGroupId: '-100ADMIN' }),
    handleAdminReply: (m) => seen.admin.push(m.message_id),
    handleShopGroupMessage_: (m) => { if (String(m.text || '').indexOf('/register') === 0) { seen.register.push(m.message_id); return true; } return false; },
    ledgerCaptureGroupMessage_: (m) => { seen.ledger.push(m.message_id); return true; },
    handleCustomerMessage: (m) => seen.customer.push(m.message_id)
  }, over || {});
  vm.createContext(ctx);
  // handleCustomerMessage は差し替えたいので、BookingBot.gs を読んだ後に上書きする
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'v7', 'BookingBot.gs'), 'utf8'), ctx, { filename: 'BookingBot.gs' });
  ctx.handleCustomerMessage = (m) => seen.customer.push(m.message_id);
  return { ctx, seen, send: (m) => { ctx.__m = m; vm.runInContext('handleBookingBotUpdate({ message: __m })', ctx); } };
}

test('予約Bot: グループの投稿は台帳へ。/register・管理グループ・個人の DM は台帳へ渡さない', () => {
  const b = makeBot();
  b.send({ message_id: 1, chat: { id: GROUP, type: 'supergroup' }, text: 'paid' });
  b.send({ message_id: 2, chat: { id: GROUP, type: 'supergroup' }, text: '/register 123456' });
  b.send({ message_id: 3, chat: { id: '-100ADMIN', type: 'supergroup' }, text: 'reply' });
  b.send({ message_id: 4, chat: { id: 55, type: 'private' }, text: 'hi' });
  assert.deepEqual(b.seen.ledger, [1]);
  assert.deepEqual(b.seen.register, [2]);
  assert.deepEqual(b.seen.admin, [3]);
  assert.deepEqual(b.seen.customer, [4]);
});

test('予約Bot: 台帳の処理が落ちても Bot は止まらない', () => {
  const b = makeBot({ ledgerCaptureGroupMessage_: () => { throw new Error('boom'); } });
  assert.doesNotThrow(() => b.send({ message_id: 1, chat: { id: GROUP, type: 'supergroup' }, text: 'paid' }));
  b.send({ message_id: 2, chat: { id: 55, type: 'private' }, text: 'hi' });
  assert.deepEqual(b.seen.customer, [2]);
});
