/**
 * v7-operations: 現場アプリ「在庫」タブ（棚卸し）と金曜のリマインド（2026-12-08・FieldInventory.gs）
 *
 * 実行: node --test "tests/*.test.js"
 * FieldInventory.gs だけを vm に読み込み、スプレッドシート・送信はスタブ（本番には触れない）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const OPS = path.join(__dirname, '..', 'v7-operations');
const CID = '11111111-2222-3333-4444-555555555555';

function fakeSheet(rows) {
  return {
    rows,
    getLastRow() { return this.rows.length; },
    getLastColumn() { return this.rows.reduce((m, r) => Math.max(m, r.length), 0); },
    getRange(r, c, nr, nc) {
      const sh = this;
      nr = nr || 1; nc = nc || 1;
      return {
        getValues() {
          const out = [];
          for (let i = 0; i < nr; i++) { const row = sh.rows[r - 1 + i] || []; const o = []; for (let j = 0; j < nc; j++) o.push(row[c - 1 + j] === undefined ? '' : row[c - 1 + j]); out.push(o); }
          return out;
        },
        setValue(v) { while (sh.rows.length < r) sh.rows.push([]); sh.rows[r - 1][c - 1] = v; },
        setValues(vals) { vals.forEach((v, i) => { while (sh.rows.length < r + i) sh.rows.push([]); v.forEach((x, j) => { sh.rows[r - 1 + i][c - 1 + j] = x; }); }); }
      };
    }
  };
}

function master() {
  const head = ['ID', '写真', '写真URL', '品名（日本語）', '品名（クメール語）', '区分', '単位', '少ないライン', '最新在庫', '状態', '最終棚卸日', '購入記録', '有効'];
  return [head,
    ['INV-013', '', '', '耐水ペーパー #1000', 'ក្រដាសខាត់ #1000', '研磨資材', '枚', 10, 40, '', '2026-12-04 16:10', '', true],
    ['INV-021', '', 'javascript:alert(1)', '研磨スポンジ', 'អេប៉ុង', '研磨資材', '個', 2, '', '', '', '', 'TRUE'],
    ['INV-099', '', '', '使わない物', '', '', '個', 1, '', '', '', '', false]];
}

function makeCtx(opts) {
  opts = Object.assign({ staff: { staffId: 'STAFF-001', chatId: '861', nameJp: 'ロン' }, day: '5', hm: '16:05', assignee: 'STAFF-001' }, opts || {});
  const sent = [], props = {};
  const sheets = {
    '在庫マスター': fakeSheet(master()),
    '棚卸履歴': fakeSheet([['棚卸日時', '担当', 'ID', '個数', '品名（記録時）', 'メモ']]),
    '設定': fakeSheet([['⚙️ 在庫管理の設定'], ['棚卸の担当（スタッフID）', opts.assignee]])
  };
  const ctx = {
    console, Logger: { log: () => {} }, OPS_TZ: 'Asia/Phnom_Penh', BOT_TYPE: { INTERNAL: 'internal' },
    Utilities: {
      formatDate: (d, tz, fmt) => {
        if (fmt === 'u') return opts.day;
        if (fmt === 'HH:mm') return opts.hm;
        if (fmt === 'yyyy-MM-dd') return '2026-12-11';
        return '2026-12-11 16:05';
      }
    },
    getInventorySpreadsheetId_: () => (opts.noSheet ? '' : 'inv'),
    SpreadsheetApp: { openById: () => ({ getSheetByName: (n) => sheets[n] || null }) },
    findStaffByChatId: (c) => (opts.staff && c === opts.staff.chatId ? opts.staff : null),
    findStaffById: (id) => (opts.staff && id === opts.staff.staffId ? opts.staff : null),
    getConfig: () => ({ adminGroupId: '-100', adminDailyReportThreadId: '77' }),
    sendMessage: (bot, chatId, text, o) => sent.push({ chatId, text, o }),
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(OPS, 'FieldInventory.gs'), 'utf8'), ctx, { filename: 'FieldInventory.gs' });
  return { ctx, sent, sheets, props };
}

test('一覧: 有効な品目だけ。前回の数と日時、写真は https だけ', () => {
  const { ctx } = makeCtx();
  const r = ctx.inventoryList_('861');
  assert.equal(r.ok, true);
  assert.deepEqual(Array.from(r.items, (i) => i.id), ['INV-013', 'INV-021']);
  assert.equal(r.items[0].last, 40);
  assert.equal(r.items[0].nameKm, 'ក្រដាសខាត់ #1000');
  assert.equal(r.items[1].last, null);
  assert.equal(r.items[1].photo, '');
  assert.equal(r.lastAt, '2026-12-04 16:10');
});

test('一覧: スタッフでない人・在庫GSSが未設定なら断る', () => {
  assert.equal(makeCtx().ctx.inventoryList_('999').error, 'STAFF_NOT_FOUND');
  assert.equal(makeCtx({ noSheet: true }).ctx.inventoryList_('861').error, 'INVENTORY_NOT_CONFIGURED');
});

test('送信: 1品目1行で棚卸履歴に入り、client_id 列が足される。少ない物は管理グループに', () => {
  const { ctx, sent, sheets } = makeCtx();
  const r = ctx.inventorySubmit_('861', { counts: [{ id: 'INV-013', count: 35 }, { id: 'INV-021', count: 1 }] }, CID);
  assert.equal(r.ok, true);
  assert.equal(r.saved, 2);
  assert.deepEqual(Array.from(r.low), ['INV-021']);
  const h = sheets['棚卸履歴'].rows;
  assert.equal(h[0][6], 'client_id');
  assert.deepEqual(Array.from(h[1]), ["'2026-12-11 16:05", 'ロン (STAFF-001)', 'INV-013', 35, '耐水ペーパー #1000', '現場アプリ', CID]);
  assert.equal(h[2][3], 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, '-100');
  assert.equal(sent[0].o.message_thread_id, 77);
  assert.match(sent[0].text, /数えた: 2 \/ 2 品目/);
  assert.match(sent[0].text, /研磨スポンジ：1個（ライン 2）/);
});

test('送信: 同じ client_id の送り直しは1回だけ登録', () => {
  const { ctx, sheets, sent } = makeCtx();
  ctx.inventorySubmit_('861', { counts: [{ id: 'INV-013', count: 35 }] }, CID);
  const r = ctx.inventorySubmit_('861', { counts: [{ id: 'INV-013', count: 35 }] }, CID);
  assert.equal(r.status, 'duplicate');
  assert.equal(sheets['棚卸履歴'].rows.length, 2);
  assert.equal(sent.length, 1);
});

test('送信: 使われなくなった品目・おかしい数だけ読み飛ばし、残りは保存する', () => {
  const { ctx, sheets } = makeCtx();
  const r = ctx.inventorySubmit_('861', { counts: [{ id: 'INV-099', count: 1 }, { id: 'INV-013', count: 30 }, { id: 'INV-021', count: '' }] }, CID);
  assert.equal(r.ok, true);
  assert.equal(r.saved, 1);
  assert.deepEqual(Array.from(r.skipped), ['INV-099', 'INV-021']);
  assert.equal(sheets['棚卸履歴'].rows.length, 2);
});

test('送信: 保存できる行が1つも無い・空・client_id なしは断る（何も書かない）', () => {
  const { ctx, sheets } = makeCtx();
  assert.equal(ctx.inventorySubmit_('861', { counts: [{ id: 'INV-099', count: 1 }] }, CID).error, 'INVALID_COUNTS');
  assert.equal(ctx.inventorySubmit_('861', { counts: [{ id: 'INV-013', count: 1.5 }] }, CID).error, 'INVALID_COUNTS');
  assert.equal(ctx.inventorySubmit_('861', { counts: [{ id: 'INV-013', count: -1 }] }, CID).error, 'INVALID_COUNTS');
  assert.equal(ctx.inventorySubmit_('861', { counts: [{ id: 'INV-013', count: null }] }, CID).error, 'INVALID_COUNTS');
  assert.equal(ctx.inventorySubmit_('861', { counts: [] }, CID).error, 'MISSING_COUNTS');
  assert.equal(ctx.inventorySubmit_('861', { counts: [{ id: 'INV-013', count: 1 }] }, 'x').error, 'INVALID_CLIENT_ID');
  assert.equal(sheets['棚卸履歴'].rows.length, 1);
});

test('リマインド: 金曜16時台に1回だけ、担当の Telegram へ（クメール語の文があるときだけ）', () => {
  const a = makeCtx();
  vm.runInContext("INV_REMINDER_KM_ = ''", a.ctx);
  a.ctx.maybeSendInventoryReminder_();
  assert.equal(a.sent.length, 0);   // 校閲前の文は出さない

  const b = makeCtx();
  vm.runInContext("INV_REMINDER_KM_ = 'KM'", b.ctx);
  b.sheets['在庫マスター'].rows[1][10] = '2026-12-04 16:10';
  b.ctx.maybeSendInventoryReminder_();
  b.ctx.maybeSendInventoryReminder_();
  assert.equal(b.sent.length, 1);
  assert.equal(b.sent[0].chatId, '861');
  assert.match(b.sent[0].text, /^KM\n\n（今日は金曜日です/);
});

test('リマインド: 金曜以外・時間外・今日もう数えた日は送らない', () => {
  for (const o of [{ day: '4' }, { hm: '15:59' }, { hm: '17:00' }]) {
    const c = makeCtx(o);
    vm.runInContext("INV_REMINDER_KM_ = 'KM'", c.ctx);
    c.ctx.maybeSendInventoryReminder_();
    assert.equal(c.sent.length, 0);
  }
  const d = makeCtx();
  vm.runInContext("INV_REMINDER_KM_ = 'KM'", d.ctx);
  d.sheets['在庫マスター'].rows[1][10] = '2026-12-11 15:30';
  d.ctx.maybeSendInventoryReminder_();
  assert.equal(d.sent.length, 0);
});

test('リマインド: 送れなかった時は印を付けず、次の1分でやり直す', () => {
  const c = makeCtx();
  vm.runInContext("INV_REMINDER_KM_ = 'KM'", c.ctx);
  let fail = true;
  c.ctx.sendMessage = (bot, chatId, text) => { if (fail) return { ok: false }; c.sent.push({ chatId, text }); return { ok: true }; };
  c.ctx.maybeSendInventoryReminder_();
  assert.equal(c.sent.length, 0);
  fail = false;
  c.ctx.maybeSendInventoryReminder_();
  c.ctx.maybeSendInventoryReminder_();
  assert.equal(c.sent.length, 1);
});

// ── 一覧に無い物の知らせ（inventory_request・2026-12-09）──
test('知らせ: 「在庫の要望」に1行（未対応）と管理グループへ1通。同じ client_id は1回だけ・空と名簿に無い人は断る', () => {
  const { ctx, sent, sheets } = makeCtx();
  sheets['在庫の要望'] = fakeSheet([['日時', 'スタッフ', '書いた文', '日本語（機械の訳）', '状態', '対応メモ', 'client_id']]);
  const r = ctx.inventoryRequest_('861', { text: '  =テストのスポンジ <b>  ' }, CID);
  assert.equal(r.ok, true);
  const row = sheets['在庫の要望'].rows[1];
  assert.equal(row[1], 'ロン (STAFF-001)'); assert.equal(row[4], '未対応'); assert.equal(row[6], CID);
  assert.ok(String(row[2]).startsWith("'="), '式にならない形で書く');
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.includes('&lt;b&gt;') && !sent[0].text.includes('<b>  '), '通知は HTML を無害にする');
  assert.equal(ctx.inventoryRequest_('861', { text: 'テストのスポンジ' }, CID).status, 'duplicate');
  assert.equal(sheets['在庫の要望'].rows.length, 2); assert.equal(sent.length, 1);
  assert.equal(ctx.inventoryRequest_('861', { text: '   ' }, CID).error, 'INVALID_TEXT');
  assert.equal(ctx.inventoryRequest_('999', { text: 'x' }, CID).error, 'STAFF_NOT_FOUND');
  assert.equal(ctx.inventoryRequest_('861', { text: 'x' }, 'bad').error, 'INVALID_CLIENT_ID');
});

// ---------- 「在庫」トピック（2026-12-09）----------
test('在庫トピック: 番号があればそこへ。送れなければ日報のトピックへ送り直す', () => {
  const t = makeCtx();
  t.props.INVENTORY_TOPIC_ID = '555';
  let fail = true;
  t.ctx.sendMessage = (bot, chatId, text, o) => { t.sent.push({ chatId, text, o }); if (fail) { fail = false; return { ok: false }; } return { ok: true }; };
  t.ctx.inventorySubmit_('861', { counts: [{ id: 'INV-013', count: 35 }] }, CID);
  assert.equal(t.sent.length, 2);
  assert.equal(t.sent[0].o.message_thread_id, 555);
  assert.equal(t.sent[1].o.message_thread_id, 77);
  // 届けば1通だけ
  t.sent.length = 0;
  t.ctx.inventorySubmit_('861', { counts: [{ id: 'INV-013', count: 30 }] }, '11111111-2222-3333-4444-555555555556');
  assert.equal(t.sent.length, 1);
  assert.equal(t.sent[0].o.message_thread_id, 555);
});
test('在庫トピック: inventoryTopicCreate は1回だけ作って番号を残し、はじめの案内をそこへ送る', () => {
  const t = makeCtx();
  const calls = [];
  t.ctx.Logger = { log: () => {} };
  t.ctx.callTelegramApi = (bot, method, p) => { calls.push({ method, p }); return { ok: true, result: { message_thread_id: 901 } }; };
  t.ctx.inventoryTopicCreate();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'createForumTopic');
  assert.equal(calls[0].p.chat_id, '-100');
  assert.equal(t.props.INVENTORY_TOPIC_ID, '901');
  assert.equal(t.sent[0].o.message_thread_id, 901);
  t.ctx.inventoryTopicCreate();
  assert.equal(calls.length, 1);
});

// ── 棚卸しの知らせの写真（2026-12-12 Daisuke「棚卸しの Telegram の知らせにも在庫の写真を付けて」）──
function photoCtx(rowsExtra, mediaFails) {
  const c = makeCtx();
  const m = c.sheets['在庫マスター'].rows;
  m.push(...rowsExtra);
  const calls = [];
  c.ctx.sendMessage = (bot, chatId, text, o) => { c.sent.push({ chatId, text, o }); return { ok: true, result: { message_thread_id: 55 } }; };
  c.ctx.callTelegramApi = (bot, method, p) => { calls.push({ method, p: JSON.parse(JSON.stringify(p)) }); if (method === 'sendMediaGroup' && mediaFails) return { ok: false }; return { ok: true }; };
  return Object.assign(c, { calls });
}
const IMG = (n) => ['INV-1' + n, '', 'https://m.media-amazon.com/images/I/x' + n + '.jpg', 'クロス' + n, '', '', '枚', 5, '', '', '', '', true];

test('写真: 少ない品目のうち写真がある物だけを、文と同じトピックにアルバムで送る', () => {
  const t = photoCtx([IMG(1), IMG(2)]);
  t.ctx.inventorySubmit_('861', { counts: [{ id: 'INV-021', count: 1 }, { id: 'INV-11', count: 3 }, { id: 'INV-12', count: 2 }, { id: 'INV-013', count: 35 }] }, CID);
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].method, 'sendMediaGroup');
  assert.equal(t.calls[0].p.message_thread_id, 55);
  assert.equal(t.calls[0].p.media.length, 2); // 研磨スポンジは写真が javascript: なので出さない・足りている物も出さない
  assert.match(t.calls[0].p.media[0].caption, /クロス1：3枚（ライン 5）/);
});

test('写真: 1枚だけなら sendPhoto。少ない物が無い・写真が無い時は送らない', () => {
  const one = photoCtx([IMG(1)]);
  one.ctx.inventorySubmit_('861', { counts: [{ id: 'INV-11', count: 0 }] }, CID);
  assert.deepEqual(one.calls.map((c) => c.method), ['sendPhoto']);
  const none = photoCtx([IMG(1)]);
  none.ctx.inventorySubmit_('861', { counts: [{ id: 'INV-11', count: 9 }, { id: 'INV-021', count: 0 }] }, CID);
  assert.equal(none.calls.length, 0);
});

test('写真: アルバムが断られたら1枚ずつ送り直す。11枚以上は10枚ずつに分ける', () => {
  const f = photoCtx([IMG(1), IMG(2)], true);
  f.ctx.inventorySubmit_('861', { counts: [{ id: 'INV-11', count: 0 }, { id: 'INV-12', count: 0 }] }, CID);
  assert.deepEqual(f.calls.map((c) => c.method), ['sendMediaGroup', 'sendPhoto', 'sendPhoto']);
  const many = photoCtx(Array.from({ length: 11 }, (_, i) => IMG(i + 10)));
  many.ctx.inventorySubmit_('861', { counts: Array.from({ length: 11 }, (_, i) => ({ id: 'INV-1' + (i + 10), count: 0 })) }, CID);
  assert.deepEqual(many.calls.map((c) => [c.method, (c.p.media || [1]).length]), [['sendMediaGroup', 10], ['sendPhoto', 1]]);
});
