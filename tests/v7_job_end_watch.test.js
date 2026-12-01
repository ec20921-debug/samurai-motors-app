/**
 * v7: 作業後の写真が届いたのに作業終了が届かない時、管理グループへ知らせる（2026-12-01 JobEndWatch.gs）の確認
 *
 * 実行: node --test "tests/*.test.js"
 *
 * v7 の実ファイル（.gs）を Node の vm に読み込み、シート・Drive・Telegram はスタブで置き換える（本番には触れない）。
 *   - 作業後の写真が届いて5分たっても「作業中」なら、管理グループへ1回だけ知らせる
 *   - 5分たっていない・写真がまだ無い・完了／中断の作業・古いアプリの行・12時間より古い行は知らせない
 *   - 知らせる直前に終了が届いていたら知らせない
 *   - 送れなかった時は次の回でもう一度
 *   - お客様・お店のグループには送らない。シートには書かない
 * ※ このファイルは v7/ の外に置く（v7/ の .js は clasp push で本番に送られるため）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const V7 = path.join(__dirname, '..', 'v7');
const JOB = 'b662a43e-6dcd-4ad4-8827-5139f0e3a135';
const HEAD = ['ジョブID', 'スタッフ名', '作業状態', '開始時刻', '車種', 'サービス', 'client_id', '受信日時', 'v2記録(JSON)'];
const NOW = new Date('2026-12-01T11:05:00Z');
const row = (o) => Object.assign({ 'ジョブID': 'JOB-20261201-002', 'スタッフ名': 'ロン', '作業状態': '作業中', '開始時刻': new Date('2026-12-01T06:36:04Z'),
  '車種': 'LEXUS RX350', 'サービス': 'BODY', 'client_id': JOB, '受信日時': new Date('2026-12-01T06:36:10Z'),
  'v2記録(JSON)': JSON.stringify({ start: { shop_id: 'SHOP-168' } }) }, o || {});
const photo = (jcid, phase, slot, iso) => ({ name: 'pre_' + jcid + '_' + phase + '_' + slot + '_abcd1234.jpg', at: new Date(iso) });

function load(rows, files, opts) {
  opts = opts || {};
  const sent = [], cacheStore = {}, writes = [], queries = [];
  const ctx = {
    console, sent, cacheStore, writes, queries, rows,
    CacheService: { getScriptCache: () => ({ get: (k) => (k in cacheStore ? cacheStore[k] : null), put: (k, v) => { cacheStore[k] = v; }, remove: (k) => { delete cacheStore[k]; } }) },
    Logger: { log: () => {} },
    Utilities: { formatDate: (d, tz) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(d) },
    DriveApp: { getFolderById: () => ({ searchFiles: (q) => {
      queries.push(q);
      if (opts.driveThrows) throw new Error('drive down');
      const m = /title contains "([^"]+)"/.exec(q), hit = (files || []).filter((f) => f.name.indexOf(m[1]) === 0);
      let i = 0;
      return { hasNext: () => i < hit.length, next: () => { const f = hit[i++]; return { getName: () => f.name, getDateCreated: () => f.at }; } };
    } }) },
    SHEET_NAMES: { JOBS: '作業記録' }, BOT_TYPE: { BOOKING: 'booking' },
    JOB_CLIENT_ID_RE_: /^[A-Za-z0-9-]{8,64}$/,
    jobPhotoPrefix_: (jcid, phase) => 'pre_' + jcid + '_' + phase + '_',
    getConfig: () => ({ adminGroupId: '-100admin', driveFolderWashPhotos: 'FOLDER' }),
    getShopNameById_: (id) => (id === 'SHOP-168' ? 'ហាក់ ហេង 168' : ''),
    sendMessage: (bot, chatId, text, o) => { sent.push({ bot, chatId, text, o }); return opts.sendOk === false ? { ok: false } : { ok: true }; },
    getHeaderMap: () => { const m = {}; HEAD.forEach((h, i) => { m[h] = i + 1; }); return m; },
    getSheet: () => ({
      getLastRow: () => rows.length + 1, getLastColumn: () => HEAD.length,
      getRange: (r, c, n) => ({ getValues: () => rows.slice(r - 2, r - 2 + n).map((o) => HEAD.map((h) => (h in o ? o[h] : ''))) })
    }),
    readRow: (sheet, rowIndex) => { if (opts.beforeRead) opts.beforeRead(rows); return Object.assign({}, rows[rowIndex - 2]); },
    updateRow: (s, i, o) => { writes.push(o); }, appendRow: (s, o) => { writes.push(o); }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(V7, 'JobEndWatch.gs'), 'utf8'), ctx, { filename: 'JobEndWatch.gs' });
  return ctx;
}

test('作業後の写真が届いて5分たっても作業中なら、管理グループへ1回だけ知らせる', () => {
  const files = [photo(JOB, 'before', 'F', '2026-12-01T06:35:09Z'), photo(JOB, 'after', 'B', '2026-12-01T10:55:44Z'), photo(JOB, 'after', 'L', '2026-12-01T10:55:51Z')];
  const c = load([row({ 'ジョブID': 'JOB-OLD', '作業状態': '完了', client_id: 'aaaaaaaa-1111' }), row()], files);
  assert.equal(c.jobEndWatch_(NOW), 1);
  assert.equal(c.sent.length, 1);
  const m = c.sent[0];
  assert.equal(m.chatId, '-100admin');
  assert.equal(m.bot, 'booking');
  assert.match(m.text, /作業終了がまだ届いていません/);
  assert.match(m.text, /JOB-20261201-002/);
  assert.match(m.text, /LEXUS RX350 · BODY/);
  assert.match(m.text, /ហាក់ ហេង 168/);
  assert.match(m.text, /作業後の写真 2枚が届いてから 9分たちました（最初の1枚 プノンペン 17:55・日本 19:55）/);
  assert.match(m.text, /写真と請求はまだ出ていないはずです/);
  assert.match(m.text, /アプリを開いたまま/);
  assert.equal(c.jobEndWatch_(new Date(NOW.getTime() + 60000)), 0, '同じ作業は知らせ直さない');
  assert.equal(c.sent.length, 1);
  assert.equal(c.writes.length, 0, 'シートには書かない');
  assert.ok(c.queries.every((q) => q === 'title contains "pre_' + JOB + '" and trashed = false'));
});

test('5分たっていない・作業後の写真がまだ無い時は知らせない', () => {
  const young = load([row()], [photo(JOB, 'after', 'F', '2026-12-01T11:01:00Z')]);
  assert.equal(young.jobEndWatch_(NOW), 0);
  assert.equal(young.sent.length, 0);
  assert.equal(young.jobEndWatch_(new Date('2026-12-01T11:06:00Z')), 1, '5分たったら知らせる');
  const none = load([row()], [photo(JOB, 'before', 'F', '2026-12-01T06:35:09Z')]);
  assert.equal(none.jobEndWatch_(NOW), 0, '作業前の写真は数えない');
});

test('完了・中断・古いアプリの行・12時間より古い行は Drive も見ない', () => {
  const c = load([
    row({ '作業状態': '完了' }), row({ '作業状態': '中断' }), row({ client_id: '' }),
    row({ '受信日時': new Date('2026-11-30T20:00:00Z'), '開始時刻': new Date('2026-11-30T20:00:00Z') })
  ], [photo(JOB, 'after', 'F', '2026-12-01T10:00:00Z')]);
  assert.equal(c.jobEndWatch_(NOW), 0);
  assert.equal(c.queries.length, 0);
  assert.equal(c.sent.length, 0);
});

test('作業後の写真がまだ無い間は、2分おきにしか Drive を見ない', () => {
  const c = load([row()], []);
  c.jobEndWatch_(NOW); c.jobEndWatch_(NOW); c.jobEndWatch_(NOW);
  assert.equal(c.queries.length, 1);
  assert.equal(c.cacheStore['jobendwatch0:' + JOB], '1');
});

test('写真が届いてから5時間を超えた作業は知らせない（印が切れた後の知らせ直しを防ぐ）', () => {
  const c = load([row()], [photo(JOB, 'after', 'F', '2026-12-01T06:40:00Z')]);
  assert.equal(c.jobEndWatch_(new Date('2026-12-01T11:41:00Z')), 0);
  assert.equal(c.sent.length, 0);
});

test('知らせる直前に終了が届いていたら知らせない', () => {
  const c = load([row()], [photo(JOB, 'after', 'F', '2026-12-01T10:55:00Z')], { beforeRead: (rows) => { rows[0]['作業状態'] = '完了'; } });
  assert.equal(c.jobEndWatch_(NOW), 0);
  assert.equal(c.sent.length, 0);
});

test('送れなかった時は知らせ済みの印を外し、少し待ってからもう一度（毎分は送り直さない）', () => {
  const c = load([row()], [photo(JOB, 'after', 'F', '2026-12-01T10:55:00Z')], { sendOk: false });
  assert.equal(c.jobEndWatch_(NOW), 0);
  assert.equal(c.sent.length, 1);
  assert.equal(c.cacheStore['jobendwatch:' + JOB], undefined, '知らせ済みの印は残さない');
  assert.equal(c.jobEndWatch_(NOW), 0);
  assert.equal(c.sent.length, 1, '待っている間は送り直さない');
  delete c.cacheStore['jobendwatchx:' + JOB];   // 待ち時間が過ぎた
  assert.equal(c.jobEndWatch_(NOW), 0);
  assert.equal(c.sent.length, 2);
});

test('管理グループの設定が無い時は送らない', () => {
  const c = load([row()], [photo(JOB, 'after', 'F', '2026-12-01T10:55:00Z')]);
  c.getConfig = () => ({ adminGroupId: '', driveFolderWashPhotos: 'FOLDER' });
  assert.equal(c.jobEndWatch_(NOW), 0);
  assert.equal(c.sent.length, 0);
});

test('Drive が読めない時は黙って次の回へ（例外を外へ出さない）', () => {
  const c = load([row()], [], { driveThrows: true });
  assert.equal(c.jobEndWatch_(NOW), 0);
  assert.equal(c.sent.length, 0);
});

test('1分ごとの入口（pollTelegramUpdates）から呼ばれ、失敗してもほかの処理を止めない', () => {
  const src = fs.readFileSync(path.join(V7, 'BotPoller.gs'), 'utf8');
  assert.match(src, /try \{\s*if \(typeof jobEndWatch_ === 'function'\) jobEndWatch_\(\);\s*\} catch \(err\)/);
});
