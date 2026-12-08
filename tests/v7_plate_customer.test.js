/**
 * v7: 常連さんにも Before/After を届ける（2026-12-02）の確認
 *   - PlateCustomer.gs … ナンバーとお客さんを覚える「車と顧客」タブ・現場アプリへ返す候補
 *   - TopicPhotoSend.gs … お客さんのトピックで /photo → 車を選ぶ → 写真を送る
 *
 * 実行: node --test "tests/*.test.js"
 *
 * .gs を Node の vm に読み込み、シート・Telegram・ロック・キャッシュはスタブ（本番には触れない）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const V7 = path.join(__dirname, '..', 'v7');
const ROOT = path.join(__dirname, '..');

/** 2次元配列で持つ偽のシート */
function fakeSheet(rows) {
  const data = rows || [];
  const this_formats = [];
  return {
    numberFormats: this_formats,
    data,
    formats: [],
    getMaxRows: () => 1000,
    getLastRow: () => data.length,
    getLastColumn: () => data.reduce((m, r) => Math.max(m, r.length), 0),
    setFrozenRows: () => {},
    appendRow: (row) => { data.push(row.slice()); },
    getRange: (r, c, nr, nc) => ({
      setNumberFormat: function (f) { this_formats.push([r, c, nr, nc, f]); return this; },
      getValues: () => {
        const out = [];
        for (let i = 0; i < (nr || 1); i++) {
          const row = [];
          for (let k = 0; k < (nc || 1); k++) row.push((data[r - 1 + i] || [])[c - 1 + k] === undefined ? '' : data[r - 1 + i][c - 1 + k]);
          out.push(row);
        }
        return out;
      },
      setValues: (vals) => {
        vals.forEach((row, i) => {
          while (data.length < r + i) data.push([]);
          row.forEach((v, k) => { data[r - 1 + i][c - 1 + k] = v; });
        });
      }
    })
  };
}

const JOB_HEAD = ['ジョブID', '予約ID', '作業状態', '開始時刻', 'Before写真URL', 'After写真URL', '車種', '顧客チャットID', '支払区分', 'v2記録(JSON)', '提携店ID'];

function load(opts) {
  opts = opts || {};
  const sheets = {};
  if (opts.plates) sheets['車と顧客'] = fakeSheet(opts.plates);
  const jobs = fakeSheet([JOB_HEAD].concat(opts.jobs || []));
  const cache = {}, sent = [], edits = [], answers = [], linked = [];
  const customers = opts.customers || {
    '900000001': { '顧客ID': 'CUST-TEST-001', '氏名': 'Sokha', 'チャットID': '900000001' },
    '111': { '顧客ID': 'CUST-A', '氏名': '', 'ユーザー名': 'userA', 'チャットID': '111' }
  };
  const ctx = {
    console, Logger: { log: () => {} },
    BOT_TYPE: { BOOKING: 'booking' },
    SHEET_NAMES: { JOBS: '作業記録', BOOKINGS: '予約' },
    getConfig: () => ({ adminGroupId: '-100admin' }),
    getSpreadsheet: () => ({
      getSheetByName: (n) => sheets[n] || null,
      insertSheet: (n) => { sheets[n] = fakeSheet([]); return sheets[n]; }
    }),
    getSheet: () => jobs,
    getHeaderMap: () => { const m = {}; JOB_HEAD.forEach((h, i) => { m[h] = i + 1; }); return m; },
    findRow: (sheet, col, id) => (opts.bookings && opts.bookings[id]) ? { data: opts.bookings[id] } : null,
    findCustomerRow: (chatId) => customers[chatId] ? { data: customers[chatId] } : null,
    findCustomerByThreadId: (tid) => (opts.threads || { 77: { chatId: '900000001', name: 'Sokha' }, 88: { chatId: '111', name: 'A' } })[tid] || null,
    findJobsRowsByColumn_: (col, val) => {
      const out = [];
      jobs.data.forEach((r, i) => {
        if (i === 0 || r[JOB_HEAD.indexOf(col)] !== val) return;
        const d = {}; JOB_HEAD.forEach((h, k) => { d[h] = r[k]; });
        out.push({ rowIndex: i + 1, data: d });
      });
      return out;
    },
    ensureJobsLinkColumns_: () => {},
    linkJobRowsToCustomer_: (rows, chatId, via) => {
      linked.push({ n: rows.length, chatId, via });
      rows.forEach((r) => { jobs.data[r.rowIndex - 1][JOB_HEAD.indexOf('顧客チャットID')] = chatId; });
      return opts.linkResult || { bookingId: '', before: 4, after: 4, paid: 0 };
    },
    sheetSafeText_: (s) => String(s),
    sendMessage: (bot, chatId, text, o) => { sent.push({ chatId, text, o }); return { ok: true }; },
    editMessageText: (bot, chatId, mid, text) => { edits.push({ chatId, mid, text }); return { ok: true }; },
    answerCallbackQuery: (bot, id, o) => { answers.push(o.text); },
    LockService: { getScriptLock: () => ({ tryLock: () => !opts.locked, releaseLock: () => {} }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; }, remove: (k) => { delete cache[k]; } }) },
    Utilities: { formatDate: (d, tz, f) => {
      const p = new Date(d.getTime() + 7 * 3600 * 1000).toISOString();   // Asia/Phnom_Penh = UTC+7
      return f === 'yyyy-MM-dd' ? p.slice(0, 10) : p.slice(5, 7) + '/' + p.slice(8, 10) + ' ' + p.slice(11, 16);
    } }
  };
  vm.createContext(ctx);
  ['PlateCustomer.gs', 'TopicPhotoSend.gs'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(V7, f), 'utf8'), ctx, { filename: f }));
  return { ctx, sheets, jobs, cache, sent, edits, answers, linked };
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const col = (sheet, name) => sheet.data.slice(1).map((r) => r[sheet.data[0].indexOf(name)]);

// ── ナンバーの照合 ──
test('ナンバーの照合用の形: 空白・点・ハイフン・大文字小文字の違いを吸収。クメール文字は残す', () => {
  const { ctx } = load();
  assert.equal(ctx.plateNorm_('2AC.88.99'), '2AC8899');
  assert.equal(ctx.plateNorm_(' 2ac 88-99 '), '2AC8899');
  assert.equal(ctx.plateNorm_('2BD-4521'), '2BD4521');
  assert.equal(ctx.plateNorm_('TEST . CAR'), 'TESTCAR');
  assert.equal(ctx.plateNorm_('ភ្នំពេញ 2AB-1234'), 'ភ្នំពេញ2AB1234');
  assert.equal(ctx.plateNorm_(null), '');
});

test('現場アプリの照合（plateNormC）はサーバー（plateNorm_）と同じ結果になる', () => {
  const { ctx } = load();
  const html = fs.readFileSync(path.join(ROOT, 'field', 'index.html'), 'utf8');
  const m = html.match(/function plateNormC\(s\) \{[^\n]*?\}(?= )/);
  assert.ok(m, 'field/index.html に plateNormC がある');
  const app = vm.runInNewContext('(' + m[0] + ')');
  ['2AC.88.99', ' 2ac 88-99 ', '2bd-4521', 'TEST . CAR', 'ភ្នំពេញ 2AB-1234', '', 'No'].forEach((s) => assert.equal(app(s), ctx.plateNorm_(s), s));
});

// ── 覚える ──
test('覚える: タブが無ければ作り、ナンバー・車種・顧客ID・チャットID・氏名を1行に', () => {
  const { ctx, sheets } = load();
  assert.equal(ctx.plateRemember_('2AC.88.99', 'Toyota Prius', '900000001', 'qr'), true);
  const sh = sheets['車と顧客'];
  assert.deepEqual(plain(sh.data[0]), plain(ctx.PLATE_HEADERS_));
  assert.equal(sh.data.length, 2);
  assert.deepEqual(col(sh, 'ナンバー(照合用)'), ['2AC8899']);
  assert.deepEqual(col(sh, '顧客ID'), ['CUST-TEST-001']);
  assert.deepEqual(col(sh, 'チャットID'), ['900000001']);
  assert.deepEqual(col(sh, '氏名'), ['Sokha']);
  assert.deepEqual(col(sh, '登録元'), ['qr']);
  assert.deepEqual(sh.numberFormats, [[1, 1, 1000, 10, '@']], '列は文字のまま持つ（0123 や 2E123 が数に化けない）');
});

test('覚える: シートで照合用の値が数に化けていても、同じナンバーとして見つける', () => {
  const { ctx, sheets } = load({ plates: [
    ['ナンバー(照合用)', 'ナンバー', '車種', '顧客ID', 'チャットID', '氏名', '最終作業日', '登録日時', '更新日時', '登録元'],
    [123456, '123-456', 'Old', 'CUST-A', '111', 'A', '2026-11-30', '', '', 'qr']
  ] });
  assert.equal(ctx.plateResolveChat_('123 456', 'CUST-A'), '111');
  ctx.plateRemember_('123-456', 'New', '111', 'job');
  assert.equal(sheets['車と顧客'].data.length, 2, '行は増えない');
});

test('覚える: 同じナンバー（表記ちがい）は行を増やさず上書き。お客さんが変われば新しい方が正', () => {
  const { ctx, sheets } = load();
  ctx.plateRemember_('2AC.88.99', 'Toyota Prius', '900000001', 'qr');
  ctx.plateRemember_('2ac 88 99', '', '900000001', 'job');
  const sh = sheets['車と顧客'];
  assert.equal(sh.data.length, 2);
  assert.deepEqual(col(sh, '車種'), ['Toyota Prius'], '車種が空の時は前の値を残す');
  assert.deepEqual(col(sh, '登録元'), ['qr'], '同じお客さんなら登録元は最初のまま');
  ctx.plateRemember_('2AC-88-99', 'Toyota Prius', '111', 'topic');
  assert.equal(sh.data.length, 2);
  assert.deepEqual(col(sh, 'チャットID'), ['111']);
  assert.deepEqual(col(sh, '顧客ID'), ['CUST-A']);
  assert.deepEqual(col(sh, '氏名'), ['userA'], '氏名が無ければユーザー名');
  assert.deepEqual(col(sh, '登録元'), ['topic']);
});

test('覚える: 短すぎるナンバー・チャットID なし・ロックが取れない時は書かない', () => {
  const a = load();
  assert.equal(a.ctx.plateRemember_('No', 'X', '900000001', 'qr'), false);
  assert.equal(a.ctx.plateRemember_('-', 'X', '900000001', 'qr'), false);
  assert.equal(a.ctx.plateRemember_('2AC.88.99', 'X', '', 'qr'), false);
  assert.equal(a.sheets['車と顧客'], undefined);
  const b = load({ locked: true });
  assert.equal(b.ctx.plateRemember_('2AC.88.99', 'X', '900000001', 'qr'), false);
});

test('覚える: 作業記録の「車種 / ナンバー」から', () => {
  const { ctx, sheets } = load();
  assert.equal(ctx.plateRememberFromJobRows_([{ data: { '車種': 'Toyota Prius / 2AC.88.99' } }], '900000001', 'topic'), true);
  assert.deepEqual(col(sheets['車と顧客'], 'ナンバー'), ['2AC.88.99']);
  assert.deepEqual(col(sheets['車と顧客'], '車種'), ['Toyota Prius']);
  assert.equal(ctx.plateRememberFromJobRows_([{ data: { '車種': 'Toyota Prius' } }], '900000001', 'topic'), false, 'ナンバーが無ければ覚えない');
});

// ── 送り先の確認 ──
test('送り先: ナンバーに覚えているお客さんと顧客IDが合った時だけチャットIDを返す', () => {
  const { ctx } = load();
  ctx.plateRemember_('2AC.88.99', 'Toyota Prius', '900000001', 'qr');
  assert.equal(ctx.plateResolveChat_('2ac 88-99', 'CUST-TEST-001'), '900000001');
  assert.equal(ctx.plateResolveChat_('2AC.88.99', 'CUST-A'), '', '別のお客さんの顧客ID では返さない');
  assert.equal(ctx.plateResolveChat_('2AC.88.99', ''), '', '顧客ID なし（候補を選んでいない）では返さない');
  assert.equal(ctx.plateResolveChat_('ZZZ-999', 'CUST-TEST-001'), '', '知らないナンバー');
  assert.equal(ctx.plateResolveChat_('No', 'CUST-TEST-001'), '');
});

test('送り先: タブがまだ無い時も落ちずに空', () => {
  assert.equal(load().ctx.plateResolveChat_('2AC.88.99', 'CUST-TEST-001'), '');
});

// ── 現場アプリへ返す候補 ──
test('候補: チャットID・電話番号は返さない。新しい順。顧客ID の無い行は出さない', () => {
  const { ctx } = load({ plates: [
    ['ナンバー(照合用)', 'ナンバー', '車種', '顧客ID', 'チャットID', '氏名', '最終作業日', '登録日時', '更新日時', '登録元'],
    ['2BD4521', '2BD-4521', 'Lexus RX', 'CUST-B', '900000002', 'Dara', '2026-10-20', '', '', 'seed'],
    ['2AC8899', '2AC.88.99', 'Toyota Prius', 'CUST-TEST-001', '900000001', 'Sokha', new Date('2026-12-01T05:00:00Z'), '', '', 'qr'],
    ['NOCUST1', 'NO-CUST-1', 'X', '', '999', '', '2026-12-02', '', '', 'qr'],
    ['NOCHAT1', 'NO-CHAT-1', 'X', 'CUST-C', '', '', '2026-12-02', '', '', 'qr']
  ] });
  const r = plain(ctx.apiFieldPlates_());
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.plates, [
    { k: '2AC8899', plate: '2AC.88.99', car: 'Toyota Prius', name: 'Sokha', last: '2026-12-01', ref: 'CUST-TEST-001' },
    { k: '2BD4521', plate: '2BD-4521', car: 'Lexus RX', name: 'Dara', last: '2026-10-20', ref: 'CUST-B' }
  ]);
  assert.ok(!/900000001|900000002/.test(JSON.stringify(r)), 'チャットID が混ざっていない');
});

test('候補: タブが無ければ空。覚えたらキャッシュを捨てて次の読み込みで出る', () => {
  const { ctx } = load();
  assert.deepEqual(plain(ctx.apiFieldPlates_().plates), []);
  ctx.plateRemember_('2AC.88.99', 'Toyota Prius', '900000001', 'qr');
  assert.equal(ctx.apiFieldPlates_().plates.length, 1);
});

test('今ある作業記録から入れる（seed）: 結び付きのある行だけ・すでにあるナンバーは上書きしない', () => {
  const { ctx, sheets } = load({
    jobs: [
      ['JOB-1', '', '完了', new Date(), 'b', 'a', 'Lexus RX / 2BD-4521', '900000002', 'aba', '', ''],
      ['JOB-2', '', '完了', new Date(), 'b', 'a', 'Toyota Prius / 2AC.88.99', '', 'aba', '', ''],
      ['JOB-3', 'BK-9', '完了', new Date(), 'b', 'a', 'Kia Morning / TEST . CAR', '', 'aba', '', ''],
      ['JOB-4', '', '完了', new Date(), 'b', 'a', 'Lexus RX / 2bd 4521', '111', 'aba', '', '']
    ],
    bookings: { 'BK-9': { 'チャットID': '900000003' } },
    customers: { '900000002': { '顧客ID': 'CUST-B', '氏名': 'Dara' }, '900000003': { '顧客ID': 'CUST-X', '氏名': 'Vanna' }, '111': { '顧客ID': 'CUST-A', '氏名': 'A' } }
  });
  assert.equal(ctx.seedPlateBookFromJobs(), 2);
  assert.deepEqual(col(sheets['車と顧客'], 'ナンバー(照合用)'), ['2BD4521', 'TESTCAR']);
  assert.deepEqual(col(sheets['車と顧客'], 'チャットID'), ['111', '900000003'], '同じナンバーは新しい作業の結び付きが正');
  assert.equal(ctx.seedPlateBookFromJobs(), 0, '2回目は増えない');
});

test('seed: お店の仕事・レジデンス等・取り消した作業・流入元つきの予約は入れない。最終作業日は作業の日', () => {
  const d = new Date('2026-11-20T03:00:00Z');
  const { ctx, sheets } = load({
    jobs: [
      ['JOB-1', '', '完了', d, 'b', 'a', 'A / AAA-111', '111', 'shop', '', 'SHOP-1'],
      ['JOB-2', '', '完了', d, 'b', 'a', 'B / BBB-222', '111', 'aba', JSON.stringify({ start: { residence_id: 'SHOP-PCG' } }), ''],
      ['JOB-3', '', '中断', d, 'b', 'a', 'C / CCC-333', '111', 'aba', '', ''],
      ['JOB-4', 'BK-PCG', '完了', d, 'b', 'a', 'D / DDD-444', '', 'aba', '', ''],
      ['JOB-5', '', '完了', d, 'b', 'a', 'E / EEE-555', '111', 'aba', '', '']
    ],
    bookings: { 'BK-PCG': { 'チャットID': '111', '流入元': 'picasso_tg' } }
  });
  assert.equal(ctx.seedPlateBookFromJobs(), 1);
  assert.deepEqual(col(sheets['車と顧客'], 'ナンバー(照合用)'), ['EEE555']);
  assert.deepEqual(col(sheets['車と顧客'], '最終作業日'), ['2026-11-20']);
});

test('候補・送り先: 最後の作業から1年より経った車は出さない（もう一度 QR から）', () => {
  const { ctx } = load({ plates: [
    ['ナンバー(照合用)', 'ナンバー', '車種', '顧客ID', 'チャットID', '氏名', '最終作業日', '登録日時', '更新日時', '登録元'],
    ['OLD111', 'OLD-111', 'X', 'CUST-A', '111', 'A', '2020-01-01', '', '', 'qr']
  ] });
  assert.equal(ctx.apiFieldPlates_().plates.length, 0);
  assert.equal(ctx.plateResolveChat_('OLD-111', 'CUST-A'), '');
});

// ── トピックの /photo ──
const NOW = new Date('2026-12-02T08:00:00Z');
const job = (o) => ({ jobId: o.id || 'JOB-20261201-001', rows: [{ rowIndex: 2, data: Object.assign({
  'ジョブID': o.id || 'JOB-20261201-001', '予約ID': '', '作業状態': '完了', '開始時刻': new Date('2026-12-01T06:20:00Z'),
  'Before写真URL': 'https://drive/b1', 'After写真URL': 'https://drive/a1', '車種': 'Toyota Prius / 2AC.88.99',
  '顧客チャットID': '', '支払区分': 'aba', 'v2記録(JSON)': '', '提携店ID': '' }, o) }] });

test('/photo の候補: 個人のお客さんの予約なしの作業・未連携・写真あり・3日以内だけ', () => {
  const { ctx } = load();
  const ok = (o) => ctx.topicPhotoEligible_(job(o || {}), NOW);
  assert.equal(ok(), true);
  assert.equal(ok({ '予約ID': 'BK-1' }), false, '予約の作業');
  assert.equal(ok({ '顧客チャットID': '111' }), false, 'もう結び付いている');
  assert.equal(ok({ '作業状態': '中断' }), false, '取り消した作業');
  assert.equal(ok({ '提携店ID': 'SHOP-1' }), false, '提携店');
  assert.equal(ok({ '支払区分': 'shop' }), false);
  assert.equal(ok({ '支払区分': 'shopref' }), false);
  assert.equal(ok({ 'v2記録(JSON)': JSON.stringify({ start: { mode: 'shop' } }) }), false, 'お店の仕事');
  assert.equal(ok({ 'v2記録(JSON)': JSON.stringify({ start: { residence_id: 'SHOP-PCG' } }) }), false, 'レジデンス等');
  assert.equal(ok({ 'v2記録(JSON)': JSON.stringify({ end: { shop_id: 'SHOP-1' } }) }), false);
  assert.equal(ok({ 'v2記録(JSON)': '{こわれた' }), true, 'v2記録が読めなくても落ちない');
  assert.equal(ok({ 'Before写真URL': '', 'After写真URL': '' }), false, '写真なし');
  assert.equal(ok({ '開始時刻': new Date('2026-11-28T06:00:00Z') }), false, '3日より前');
  assert.equal(ok({ '開始時刻': '' }), false);
});

test('/photo: ふつうの投稿は false（お客様へ転送する）。/photo はボタンを出して true（転送しない）', () => {
  const now = new Date();
  const { ctx, sent } = load({ jobs: [
    ['JOB-20261201-001', '', '完了', now, 'b', 'a', 'Toyota Prius / 2AC.88.99', '', 'aba', '', ''],
    ['JOB-20261201-002', '', '完了', now, 'b', 'a', 'Shop car / AAA-111', '', 'shop', '', 'SHOP-1'],
    ['JOB-20261202-001', '', '作業中', now, 'b', '', 'LEXUS RX / 2AB-1234', '', '', '', '']
  ] });
  assert.equal(ctx.handleTopicPhotoCommand_({ text: 'Hello, thank you', message_thread_id: 77 }, {}), false);
  assert.equal(ctx.handleTopicPhotoCommand_({ text: '/photos', message_thread_id: 77 }, {}), false);
  assert.equal(sent.length, 0);
  const cust = { chatId: '900000001' };
  assert.equal(ctx.handleTopicPhotoCommand_({ text: ' /photo ', message_thread_id: 77 }, cust), true);
  assert.equal(ctx.handleTopicPhotoCommand_({ text: '/PHOTO@SAMURAI_MOTORS_BOOKING_BOT', message_thread_id: 77 }, cust), true);
  const kb = plain(sent[0].o.reply_markup.inline_keyboard);
  assert.equal(sent[0].chatId, '-100admin');
  assert.equal(sent[0].o.message_thread_id, 77);
  assert.deepEqual(kb.map((r) => r[0].callback_data), ['ph:JOB-20261202-001:900000001', 'ph:JOB-20261201-001:900000001'], '新しい順・お店の仕事は出さない・お客さんのチャットID入り（General で押せる・2026-12-03）');
  assert.ok(/LEXUS RX \/ 2AB-1234/.test(kb[0][0].text));
  assert.ok(kb.every((r) => Buffer.byteLength(r[0].callback_data) <= 64), 'callback_data は 64 バイト以内');
});

test('/photo: 送れる作業が無い時は、その旨だけ返す', () => {
  const { ctx, sent } = load();
  assert.equal(ctx.handleTopicPhotoCommand_({ text: '/photo', message_thread_id: 77 }, {}), true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].o.reply_markup, undefined);
});

const cq = (o) => Object.assign({ id: 'cq1', data: 'ph:JOB-20261201-001', message: { message_id: 500, message_thread_id: 77, chat: { id: '-100admin' } } }, o || {});
const oneJob = () => [['JOB-20261201-001', '', '完了', new Date(), 'b', 'a', 'Toyota Prius / 2AC.88.99', '', 'aba', '', '']];

test('ボタン: トピックのお客さんに結び付けて送り、結果に書き換える', () => {
  const { ctx, linked, edits } = load({ jobs: oneJob() });
  assert.equal(ctx.handleTopicPhotoCallback_(cq()), true);
  assert.deepEqual(linked, [{ n: 1, chatId: '900000001', via: 'topic' }]);
  assert.equal(edits.length, 1);
  assert.ok(/✅/.test(edits[0].text) && /Before 4枚 \/ After 4枚/.test(edits[0].text) && /2AC\.88\.99/.test(edits[0].text));
});

test('ボタン: 2回押しても1回だけ。送ったあとの作業はもう候補にならない', () => {
  const { ctx, linked, answers } = load({ jobs: oneJob() });
  ctx.handleTopicPhotoCallback_(cq());
  ctx.handleTopicPhotoCallback_(cq({ id: 'cq2' }));
  assert.equal(linked.length, 1);
  assert.ok(/送信中/.test(answers[answers.length - 1]));
});

test('ボタン: 管理グループのトピック以外・知らないトピック・形の違うデータ・別の種類のボタンでは送らない', () => {
  const a = load({ jobs: oneJob() });
  assert.equal(a.ctx.handleTopicPhotoCallback_(cq({ message: { message_id: 1, message_thread_id: 77, chat: { id: '-100other' } } })), true);
  assert.equal(a.ctx.handleTopicPhotoCallback_(cq({ message: { message_id: 1, chat: { id: '-100admin' } } })), true);
  assert.equal(a.ctx.handleTopicPhotoCallback_(cq({ message: { message_id: 1, message_thread_id: 999, chat: { id: '-100admin' } } })), true);
  assert.equal(a.ctx.handleTopicPhotoCallback_(cq({ data: 'ph:JOB-1; DROP' })), true);
  assert.equal(a.ctx.handleTopicPhotoCallback_(cq({ data: 'ph:JOB-20261130-009' })), true, '無い作業');
  assert.equal(a.ctx.handleTopicPhotoCallback_(cq({ data: 'other:1' })), false, '別の種類のボタンは触らない');
  assert.equal(a.linked.length, 0);
});

test('ボタン: もう別のお客さんに結び付いた作業は送らない（表示も直す）', () => {
  const rows = oneJob(); rows[0][7] = '111';
  const { ctx, linked, edits } = load({ jobs: rows });
  ctx.handleTopicPhotoCallback_(cq());
  assert.equal(linked.length, 0);
  assert.ok(/送れません/.test(edits[0].text));
});

test('ボタン: 写真を1枚も送れなかった時は ⚠️ を出し、ボタンを残して、同じお客さんへもう一度押せる', () => {
  const { ctx, edits, sent, cache, linked } = load({ jobs: oneJob(), linkResult: { bookingId: '', before: 0, after: 0, paid: 0 } });
  ctx.handleTopicPhotoCallback_(cq());
  assert.equal(edits.length, 0, 'ボタンは消さない');
  assert.ok(/⚠️/.test(sent[0].text));
  assert.equal(cache['phsend:JOB-20261201-001'], undefined);
  ctx.handleTopicPhotoCallback_(cq({ id: 'cq2' }));
  assert.equal(linked.length, 2, '結び付いたあとでも、同じお客さんへはやり直せる');
  // 別のお客さんのトピックからは、やり直しの道は使えない
  ctx.handleTopicPhotoCallback_(cq({ id: 'cq3', message: { message_id: 9, message_thread_id: 88, chat: { id: '-100admin' } } }));
  assert.equal(linked.length, 2);
});

test('ボタン（2026-12-03〜）: General で押しても、ボタンに入ったお客さんへ送る。知らないお客さん・形の違う番号では送らない', () => {
  const { ctx, linked } = load({ jobs: oneJob() });
  const general = { message_id: 501, chat: { id: '-100admin' } };
  assert.equal(ctx.handleTopicPhotoCallback_(cq({ data: 'ph:JOB-20261201-001:999999999', message: general })), true);
  assert.equal(ctx.handleTopicPhotoCallback_(cq({ data: 'ph:JOB-20261201-001:12a', message: general })), true);
  assert.equal(linked.length, 0);
  assert.equal(ctx.handleTopicPhotoCallback_(cq({ data: 'ph:JOB-20261201-001:900000001', message: general })), true);
  assert.deepEqual(linked, [{ n: 1, chatId: '900000001', via: 'topic' }]);
});

// ── つなぎ込み（配線）──
test('配線: field_plates はスタッフ専用・Router と候補の合図（caps.plate_book）がある', () => {
  const read = (f) => fs.readFileSync(path.join(V7, f), 'utf8');
  assert.ok(/field_plates:\s*1/.test(read('StaffGate.gs')));
  assert.ok(/'field_plates'[\s\S]{0,200}apiFieldPlates_\(\)/.test(read('Router.gs')));
  assert.ok(/plate_book:\s*1/.test(read('JobManager.gs')));
  assert.ok(/handleTopicPhotoCommand_\(msg, customer\)/.test(read('CustomerChat.gs')));
  assert.ok(/handleTopicPhotoCallback_\(update\.callback_query\)/.test(read('BookingBot.gs')));
  assert.ok(/plateRememberFromJobRows_\(rows, chatId, via/.test(read('ManualCustomerLink.gs')));
});

test('配線: お店の仕事・レジデンス等・予約の作業では ナンバーの送り先を引かない', () => {
  const src = fs.readFileSync(path.join(V7, 'JobIdempotency.gs'), 'utf8');
  const a = src.indexOf('plateResolveChat_(');
  const cond = src.slice(src.lastIndexOf('if (', a), a);
  assert.ok(/rawShopOrRes = !!\(body\.v2 && \(body\.v2\.shop_id \|\| body\.v2\.residence_id\)\)/.test(src), '生の shop_id / residence_id でも外す');
  ['!body.bookingId', '!rawShopOrRes', '!fieldShop', '!fieldRes', 'customer_ref', "mode !== 'shop'"].forEach((k) => assert.ok(cond.indexOf(k) >= 0, k));
});
