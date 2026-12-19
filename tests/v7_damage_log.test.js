/**
 * v7: 作業前の傷を1か所1行で残す（2026-12-10 DamageLog.gs）の確認
 *
 * 実行: node --test "tests/*.test.js"
 *
 * v7 の実ファイル（.gs）を Node の vm に読み込み、シート・Drive・Telegram はスタブで置き換える（本番には触れない）。
 *   - 傷1か所1行・同じ作業は2回書かない・傷なしの作業は書かない
 *   - 写真は枠の名前（D1, D2…）で結ぶ。順番がずれても別の傷の写真を付けない
 *   - 開始より後に届いた傷の写真は、写真の送信IDで同じ行に入る
 *   - 作業開始（apiJobStartV2）の配信が終わった時だけ書く。書けなくても配信の結果は変わらない
 *   - 過去分（damageLogBackfill）は何回実行しても同じ・取り消した作業は飛ばす
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const V7 = path.join(__dirname, '..', 'v7');
const JOB = '9f3b8383-7a10-4147-86df-459636f90362';
const PD1 = 'dddddddd-0000-4000-8000-000000000001';
const PD2 = 'dddddddd-0000-4000-8000-000000000002';
const TINY = 'data:image/jpeg;base64,' + Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3, 4]).toString('base64');
const url = (id) => 'https://drive.google.com/file/d/' + id + '/view?usp=drivesdk';

/** 2次元の表だけを持つ小さなシート（getRange の読み書き・見出し） */
function fakeSheet(name) {
  const grid = [];
  const sh = {
    name, grid,
    getLastRow: () => grid.length,
    getLastColumn: () => grid.reduce((m, r) => Math.max(m, r.length), 0),
    setFrozenRows: () => {},
    getRange: (r, c, nr, nc) => {
      nr = nr || 1; nc = nc || 1;
      const rg = {
        getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => {
          const row = grid[r - 1 + i] || []; const v = row[c - 1 + j]; return v === undefined ? '' : v;
        })),
        setValues: (vals) => { vals.forEach((row, i) => { grid[r - 1 + i] = grid[r - 1 + i] || []; row.forEach((v, j) => { grid[r - 1 + i][c - 1 + j] = v; }); }); return rg; },
        setValue: (v) => { grid[r - 1] = grid[r - 1] || []; grid[r - 1][c - 1] = v; return rg; },
        setFontWeight: () => rg
      };
      return rg;
    }
  };
  return sh;
}
/** 傷の記録タブを { 見出し: 値 } の配列で読む */
function damageRows(ctx) {
  const sh = ctx.sheets['傷の記録'];
  if (!sh) return [];
  const [head, ...rows] = sh.grid;
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] === undefined ? '' : r[i]])));
}

function load(jobRows, opts) {
  opts = opts || {};
  jobRows = jobRows || [];
  const cacheStore = {}, files = {}, sent = [], kv = {}, sheets = {};
  let seq = 0;
  const mkFile = (blob) => {
    const id = 'FILE' + String(++seq).padStart(8, '0') + 'xyz';
    const f = { id, name: blob.name, getId: () => id, getName: () => blob.name, getUrl: () => url(id),
                getBlob: () => ({ name: blob.name, from: id }), setSharing: () => {} };
    files[id] = f; return f;
  };
  const ss = {
    getSheetByName: (n) => sheets[n] || null,
    insertSheet: (n) => { if (opts.insertThrows) throw new Error('no permission'); sheets[n] = fakeSheet(n); return sheets[n]; }
  };
  const ctx = {
    console, jobRows, files, sent, kv, sheets, cacheStore,
    CacheService: { getScriptCache: () => ({ get: (k) => (k in cacheStore ? cacheStore[k] : null), put: (k, v) => { cacheStore[k] = v; }, remove: (k) => { delete cacheStore[k]; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    SpreadsheetApp: { flush: () => {} },
    Logger: { log: () => {} },
    Utilities: {
      base64Decode: (s) => Array.from(Buffer.from(s, 'base64')).map((b) => (b > 127 ? b - 256 : b)),
      newBlob: (bytes, type, name) => ({ bytes, type, name }),
      formatDate: () => '09:00'
    },
    DriveApp: {
      Access: { ANYONE_WITH_LINK: 'A' }, Permission: { VIEW: 'V' },
      getFolderById: () => ({ createFile: (blob) => mkFile(blob) }),
      getFileById: (id) => { if (!files[id]) throw new Error('not found'); return files[id]; }
    },
    SHEET_NAMES: { JOBS: '作業記録' }, BOT_TYPE: { BOOKING: 'booking' },
    getConfig: () => ({ adminGroupId: '-100admin', driveFolderWashPhotos: 'FOLDER' }),
    getSpreadsheet: () => ss,
    getSheet: (n) => {
      if (n !== '作業記録') throw new Error('no sheet ' + n);
      // 作業記録は jobRows（オブジェクトの配列）から作り直す（damageLogBackfill 用）
      const head = Array.from(new Set(jobRows.flatMap((r) => Object.keys(r))));
      const sh = fakeSheet(n); sh.grid.push(head); jobRows.forEach((r) => sh.grid.push(head.map((h) => (h in r ? r[h] : ''))));
      return sh;
    },
    sendMessage: (bot, chatId, text) => { sent.push({ chatId, text }); return { ok: true }; },
    kvGet_: (k) => (k in kv ? kv[k] : null), kvSet_: (k, v) => { kv[k] = v; },
    generateDateSeqId: () => 'JOB-20261210-001',
    appendRow: (sheet, obj) => { jobRows.push(Object.assign({}, obj)); },
    findRow: (sheet, col, val) => { const i = jobRows.findIndex((r) => String(r[col]) === String(val)); return i < 0 ? null : { rowIndex: i + 2, data: Object.assign({}, jobRows[i]) }; },
    updateRow: (sheet, rowIndex, obj) => { Object.assign(jobRows[rowIndex - 2], obj); },
    sheetSafeText_: (v) => { const s = String(v == null ? '' : v); return /^[=+\-@]/.test(s) ? "'" + s : s; },
    validFieldShopId_: () => '',
    hasAmountValue_: () => false,
    jobServiceLine_: () => '',
    // 本物の apiJobStart の代わり: 先に受け取った写真＋本文の写真を Before写真URL に書き、スタッフを入れる
    apiJobStart: (b, o) => {
      if (opts.startFails) return { status: 'error', message: 'admin down' };
      const urls = (o.prePhotos ? o.prePhotos.urls : []).concat((b.beforePhotos || []).map((_, i) => url('INLINE' + String(i).padStart(8, '0'))));
      Object.assign(jobRows[o.rowIndex - 2], { 'Before写真URL': urls.join('\n'), '車種': b.carModel + ' / ' + b.plate, 'スタッフID': 'ST-003', 'スタッフ名': 'Test Staff' });
      return { status: 'ok' };
    }
  };
  vm.createContext(ctx);
  ['JobIdempotency.gs', 'JobCancel.gs', 'JobPhotoPre.gs', 'DamageLog.gs'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(V7, f), 'utf8'), ctx, { filename: f }));
  vm.runInContext('ensureJobsV2Columns_ = function () {};', ctx);
  return ctx;
}

const dmg = (extra) => [
  Object.assign({ x: 20, y: 15, memo: 'こすり傷', photo: 'D1', id: 'k1aaaaaa', at: '2026-12-10T02:00:00.000Z', photo_at: '2026-12-10T02:00:30.000Z', photo_cid: PD1 }, (extra && extra[0]) || {}),
  Object.assign({ x: 80, y: 85, memo: '', photo: 'D2', id: 'k2bbbbbb', at: '2026-12-10T02:01:00.000Z', photo_at: '2026-12-10T02:01:20.000Z', photo_cid: PD2 }, (extra && extra[1]) || {})
];
const startBody = (v2, extra) => Object.assign({ action: 'job_start', client_id: JOB, job_client_id: JOB, request_id: JOB, bookingId: '', name: 'Walk-in',
  building: '', room: '', carModel: 'Toyota Prius', plate: '2AB-1234', startTime: '2026-12-10T02:05:00.000Z', beforePhotos: [],
  v2: Object.assign({ photo_slots: ['F', 'B', 'D1', 'D2'], damage: dmg(), car_map: 'top_v1', customer_ref: 'C-0012' }, v2 || {}) }, extra || {});
const photo = (cid, slot, extra) => Object.assign({ action: 'job_photo', client_id: cid, job_client_id: JOB, request_id: cid, phase: 'before', slot, photoBase64: TINY }, extra || {});

// ── 作業開始から ──

test('作業開始: 傷1か所1行。写真は枠の名前（D1・D2）で結ぶ・場所・時刻・スタッフ・お客さんが入る', () => {
  const ctx = load();
  const ids = {};
  [['aaaaaaaa-0000-4000-8000-00000000000f', 'F'], ['aaaaaaaa-0000-4000-8000-00000000000b', 'B'], [PD1, 'D'], [PD2, 'D']]
    .forEach(([cid, slot]) => { ids[cid] = ctx.apiJobPhotoV2(photo(cid, slot)).file_id; });
  const refs = [{ slot: 'F', file_id: ids['aaaaaaaa-0000-4000-8000-00000000000f'] }, { slot: 'B', file_id: ids['aaaaaaaa-0000-4000-8000-00000000000b'] },
                { slot: 'D1', file_id: ids[PD1] }, { slot: 'D2', file_id: ids[PD2] }];
  const res = ctx.apiJobStartV2(startBody(null, { photo_refs: refs }));
  assert.equal(res.status, 'ok');
  const rows = damageRows(ctx);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]['記録ID'], 'JOB-20261210-001-D1');
  assert.equal(rows[0]['作業client_id'], JOB);
  assert.equal(rows[0]['番号'], 'D1');
  assert.equal(rows[0]['横(x%)'], 20);
  assert.equal(rows[0]['縦(y%)'], 15);
  assert.equal(rows[0]['絵の版'], 'top_v1');
  assert.equal(rows[0]['おおよその場所'], '前・絵の上側');
  assert.equal(rows[1]['おおよその場所'], '後ろ・絵の下側');
  assert.equal(rows[0]['写真URL'], url(ids[PD1]));
  assert.equal(rows[0]['写真ファイルID'], ids[PD1]);
  assert.equal(rows[1]['写真URL'], url(ids[PD2]));
  assert.equal(rows[0]['スタッフID'], 'ST-003');
  assert.equal(rows[0]['スタッフ名'], 'Test Staff');
  assert.equal(rows[0]['車種・ナンバー'], 'Toyota Prius / 2AB-1234');
  assert.equal(rows[0]['顧客ID'], 'C-0012');
  assert.equal(rows[0]['メモ'], 'こすり傷');
  assert.equal(rows[0]['印ID(端末)'], 'k1aaaaaa');
  assert.equal(rows[0]['写真送信ID'], PD1);
  assert.equal(new Date(rows[0]['押した時刻']).toISOString(), '2026-12-10T02:00:00.000Z');
  assert.equal(new Date(rows[0]['写真の時刻']).toISOString(), '2026-12-10T02:00:30.000Z');
});

test('作業開始: 傷の写真がまだ届いていない時は写真URLを空に（ほかの写真を順番で付けない）→ 遅れて届いたら同じ行に入る', () => {
  const ctx = load();
  const f = ctx.apiJobPhotoV2(photo('aaaaaaaa-0000-4000-8000-00000000000f', 'F')).file_id;
  const d2 = ctx.apiJobPhotoV2(photo(PD2, 'D')).file_id;
  // D1 の写真は送り切れていない（file_id なし）
  const refs = [{ slot: 'F', file_id: f }, { slot: 'D1', file_id: '' }, { slot: 'D2', file_id: d2 }];
  ctx.apiJobStartV2(startBody({ photo_slots: ['F', 'D1', 'D2'] }, { photo_refs: refs }));
  let rows = damageRows(ctx);
  assert.equal(rows[0]['写真URL'], '', 'D1 は空（D2 や F の写真を付けない）');
  assert.equal(rows[1]['写真URL'], url(d2));
  // 遅れて届いた D1
  const late = ctx.apiJobPhotoV2(photo(PD1, 'D', { late: 1 }));
  assert.equal(late.status, 'ok');
  rows = damageRows(ctx);
  assert.equal(rows[0]['写真URL'], url(late.file_id));
  assert.equal(rows[0]['写真ファイルID'], late.file_id);
  assert.equal(rows[1]['写真URL'], url(d2), 'ほかの行はそのまま');
});

test('作業開始: 古いアプリ（写真が本文に入る・photo_refs なし）は写真の数と枠の数が合えば順番で結ぶ', () => {
  const ctx = load();
  const body = startBody({ damage: dmg().map((d) => Object.assign({}, d, { id: undefined, at: undefined, photo_at: undefined, photo_cid: undefined })), car_map: undefined },
    { beforePhotos: [TINY, TINY, TINY, TINY] });
  ctx.apiJobStartV2(body);
  const rows = damageRows(ctx);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]['写真URL'], url('INLINE00000002'));
  assert.equal(rows[1]['写真URL'], url('INLINE00000003'));
  assert.equal(rows[0]['絵の版'], 'top_v1', '版の無い古いアプリも今の絵');
  assert.equal(rows[0]['押した時刻'], '');
});

test('作業開始: 送り直し（duplicate）でも行は増えない・傷なしの作業は何も書かない', () => {
  const ctx = load();
  ctx.apiJobStartV2(startBody(null, { beforePhotos: [TINY, TINY, TINY, TINY] }));
  assert.equal(ctx.apiJobStartV2(startBody(null, { beforePhotos: [TINY, TINY, TINY, TINY] })).status, 'duplicate');
  assert.equal(damageRows(ctx).length, 2);
  // 直接もう一度呼んでも同じ
  assert.equal(ctx.damageLogAfterStart_(JOB, null), 0);
  assert.equal(damageRows(ctx).length, 2);

  const ctx2 = load();
  ctx2.apiJobStartV2(startBody({ damage: [], no_damage: true, photo_slots: ['F', 'B'] }, { beforePhotos: [TINY, TINY] }));
  assert.equal(ctx2.sheets['傷の記録'], undefined, '傷なしはタブも作らない');
});

test('作業開始: 配信に失敗した時は書かない／傷の記録が書けなくても作業開始は ok のまま', () => {
  const ctx = load([], { startFails: true });
  const r = ctx.apiJobStartV2(startBody());
  assert.equal(r.status, 'error');
  assert.equal(damageRows(ctx).length, 0);

  const ctx2 = load([], { insertThrows: true });
  const r2 = ctx2.apiJobStartV2(startBody(null, { beforePhotos: [TINY, TINY, TINY, TINY] }));
  assert.equal(r2.status, 'ok');
  assert.ok(ctx2.jobRows[0]['開始配信日時'], '配信済みの印は付く');
});

test('メモが = で始まっても数式にしない・座標は 0〜100 に収める', () => {
  const ctx = load();
  ctx.apiJobStartV2(startBody({ damage: [{ x: 250, y: -3, memo: '=IMPORTXML("http://x")', photo: '' }], photo_slots: ['F'] }, { beforePhotos: [TINY] }));
  const rows = damageRows(ctx);
  assert.equal(rows[0]['メモ'], '\'=IMPORTXML("http://x")');
  assert.equal(rows[0]['横(x%)'], 100);
  assert.equal(rows[0]['縦(y%)'], 0);
  assert.equal(rows[0]['写真URL'], '');
});

// ── 過去分 ──

test('damageLogBackfill: 作業記録の v2記録から作る・2回実行しても増えない・取り消した作業は飛ばす・数が合わない時は写真を空に', () => {
  const v = (damage, slots) => JSON.stringify({ start: { damage, photo_slots: slots } });
  const jobs = [
    { 'ジョブID': 'JOB-20261031-001', 'client_id': 'c1-aaaaaaaa', '作業状態': '完了', 'スタッフID': 'ST-001', '車種': 'Lexus RX', '開始配信日時': 'x',
      'Before写真URL': [url('A0000000001'), url('A0000000002'), url('A0000000003')].join('\n'),
      'v2記録(JSON)': v([{ x: 50, y: 50, memo: '', photo: 'D1' }], ['F', 'B', 'D1']) },
    { 'ジョブID': 'JOB-20261101-002', 'client_id': 'c2-aaaaaaaa', '作業状態': '中断',
      'Before写真URL': url('B0000000001'), 'v2記録(JSON)': v([{ x: 10, y: 10, photo: 'D1' }], ['D1']) },
    { 'ジョブID': 'JOB-20261102-003', 'client_id': 'c3-aaaaaaaa', '作業状態': '完了', '開始配信日時': 'x',
      'Before写真URL': url('C0000000001'), 'v2記録(JSON)': v([{ x: 10, y: 10, photo: 'D1' }], ['F', 'D1']) },
    { 'ジョブID': 'JOB-20261103-004', 'client_id': 'c4-aaaaaaaa', '作業状態': '完了', 'Before写真URL': '', 'v2記録(JSON)': v([], ['F']) },
    { 'ジョブID': 'JOB-20261104-005', 'client_id': '', '作業状態': '完了', 'v2記録(JSON)': '' },
    // 開始の配信がまだ（知らせだけ・配信中）の行は作らない（2026-12-11 レビュー）
    { 'ジョブID': 'JOB-20261105-006', 'client_id': 'c6-aaaaaaaa', '作業状態': '作業中',
      'Before写真URL': url('E0000000001'), 'v2記録(JSON)': v([{ x: 20, y: 20, photo: 'D1' }], ['D1']) }
  ];
  const ctx = load(jobs);
  const r = ctx.damageLogBackfill();
  assert.equal(r.jobs, 2);
  assert.equal(r.written, 2);
  assert.equal(r.noPhoto, 1);
  const rows = damageRows(ctx);
  assert.equal(rows[0]['記録ID'], 'JOB-20261031-001-D1');
  assert.equal(rows[0]['写真URL'], url('A0000000003'));
  assert.equal(rows[0]['おおよその場所'], '真ん中・中央（屋根・ボンネット等）');
  assert.equal(rows[1]['記録ID'], 'JOB-20261102-003-D1');
  assert.equal(rows[1]['写真URL'], '', '写真の数と枠の数が合わない時は付けない');
  assert.equal(ctx.damageLogBackfill().written, 0, '2回目は増えない');
  assert.equal(damageRows(ctx).length, 2);
});

test('damageArea_: 絵の位置をおおよその言葉に', () => {
  const ctx = load();
  assert.equal(ctx.damageArea_(15, 50), '前・中央（屋根・ボンネット等）');
  assert.equal(ctx.damageArea_(50, 80), '真ん中・絵の下側');
  assert.equal(ctx.damageArea_(70, 20), '後ろ・絵の上側');
  assert.equal(ctx.damageArea_('', 20), '');
});

// 2026-12-12: 先に送った傷の写真のファイル名は枠が「D」（番号なし）。記録の photo_slots の並びと枠の文字が合い、遅れて届いた写真が無い時だけ結ぶ
test('damageLogBackfill: 先に送った写真は並びと枠の文字を確かめて結ぶ・遅れて届いた傷の写真があれば空・空の写真欄はあとで書き足す・座標が空なら空', () => {
  const v = (damage, slots) => JSON.stringify({ start: { damage, photo_slots: slots } });
  const ctx = load([]);
  let n = 0; const mk = (name, made) => { const id = 'NAMEDFILE' + String(++n).padStart(4, '0'); ctx.files[id] = { getName: () => name, getDateCreated: () => new Date(made) }; return url(id); };
  const T0 = '2026-11-20T05:00:00Z', before = '2026-11-20T04:58:00Z', late = '2026-11-20T05:10:00Z';
  const us = [mk('pre_c7-aaaaaaaa_before_F_aaaa1111.jpg', before), mk('pre_c7-aaaaaaaa_before_B_aaaa2222.jpg', before),
              mk('pre_c7-aaaaaaaa_before_D_aaaa3333.jpg', before), mk('pre_c7-aaaaaaaa_before_D_aaaa4444.jpg', before)];
  ctx.jobRows.push({ 'ジョブID': 'JOB-20261120-007', 'client_id': 'c7-aaaaaaaa', '作業状態': '完了', '開始配信日時': 'x', '開始時刻': new Date(T0), 'Before写真URL': us.join('\n'),
    'v2記録(JSON)': v([{ x: 30, y: 30, photo: 'D1' }, { x: '', y: null, photo: 'D2' }], ['F', 'B', 'D1', 'D2']) });
  const ul = [mk('pre_c8-aaaaaaaa_before_F_bbbb1111.jpg', before), mk('pre_c8-aaaaaaaa_before_D_bbbb2222.jpg', late)];
  ctx.jobRows.push({ 'ジョブID': 'JOB-20261120-008', 'client_id': 'c8-aaaaaaaa', '作業状態': '完了', '開始配信日時': 'x', '開始時刻': new Date(T0), 'Before写真URL': ul.join('\n'),
    'v2記録(JSON)': v([{ x: 10, y: 10, photo: 'D1' }], ['F', 'D1']) });
  const r = ctx.damageLogBackfill();
  assert.equal(r.written, 3);
  assert.equal(r.noPhoto, 1);
  const rows = damageRows(ctx);
  assert.equal(rows[0]['写真URL'], us[2]);
  assert.equal(rows[1]['写真URL'], us[3]);
  assert.equal(rows[1]['横(x%)'], '');
  assert.equal(rows[1]['縦(y%)'], '');
  assert.equal(rows[2]['写真URL'], '', '開始より後に作られた傷の写真があれば付けない');
  // 空の写真欄はあとで書き足す（ほかの行・列はそのまま）
  ctx.files['NAMEDFILE0006'] = { getName: () => 'pre_c8-aaaaaaaa_before_D_bbbb2222.jpg', getDateCreated: () => new Date(before) };
  const r2 = ctx.damageLogBackfill();
  assert.equal(r2.written, 0);
  assert.equal(r2.photoFilled, 1);
  assert.equal(damageRows(ctx)[2]['写真URL'], ul[1]);
  assert.equal(damageRows(ctx).length, 3);
});
