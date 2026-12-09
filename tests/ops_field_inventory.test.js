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
  if (opts.topic) props.ADMIN_INVENTORY_THREAD_ID = opts.topic;
  vm.runInContext(fs.readFileSync(path.join(OPS, 'FieldInventory.gs'), 'utf8'), ctx, { filename: 'FieldInventory.gs' });
  vm.runInContext(fs.readFileSync(path.join(OPS, 'InventoryTopic.gs'), 'utf8'), ctx, { filename: 'InventoryTopic.gs' });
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

test('送信: 1品目1行で棚卸履歴に入り、client_id 列が足される。通知は数だけを在庫トピックへ', () => {
  const { ctx, sent, sheets } = makeCtx({ topic: '321' });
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
  assert.equal(sent[0].o.message_thread_id, 321);
  assert.equal(sent[0].text, '📦 <b>棚卸し</b>（2026-12-11 16:05・ロン）\n数えた: 2 / 2 品目\n・耐水ペーパー #1000：35枚\n・研磨スポンジ：1個');
  assert.doesNotMatch(sent[0].text, /少ない|補充|ライン|🔴|🟢/);
});

test('送信: 在庫トピックが未設定の間だけ日報トピックへ（通知を落とさない）', () => {
  const { ctx, sent } = makeCtx();
  ctx.inventorySubmit_('861', { counts: [{ id: 'INV-013', count: 35 }] }, CID);
  assert.equal(sent[0].o.message_thread_id, 77);
});

function topicCtx(opts, reply) {
  const c = makeCtx(opts);
  c.calls = [];
  c.ctx.callTelegramApi = (bot, method, payload) => { c.calls.push({ method, payload }); return reply(method, payload); };
  return c;
}

test('トピック: 番号が無ければ「📦 在庫」を作って番号を保存する', () => {
  const c = topicCtx({}, () => ({ ok: true, result: { message_thread_id: 4242, name: '📦 在庫' } }));
  const r = c.ctx.setupInventoryTopic();
  assert.equal(r.status, 'created');
  assert.equal(c.calls[0].method, 'createForumTopic');
  assert.equal(c.calls[0].payload.name, '📦 在庫');
  assert.equal(c.calls[0].payload.chat_id, '-100');
  assert.equal(c.props.ADMIN_INVENTORY_THREAD_ID, '4242');
});

test('トピック: 番号がもうあれば作らずに確かめて使う（名前が同じ＝TOPIC_NOT_MODIFIED も OK）', () => {
  const c = topicCtx({ topic: '555' }, () => ({ ok: false, description: 'Bad Request: TOPIC_NOT_MODIFIED' }));
  const r = c.ctx.setupInventoryTopic();
  assert.equal(r.status, 'existing');
  assert.equal(r.threadId, 555);
  assert.deepEqual(c.calls.map((x) => x.method), ['editForumTopic']);
});

test('トピック: 権限が無いときは作らずに、そう返すだけ（番号も保存しない）', () => {
  const c = topicCtx({}, () => ({ ok: false, description: 'Bad Request: not enough rights to create a topic' }));
  const r = c.ctx.setupInventoryTopic();
  assert.equal(r.status, 'no_rights');
  assert.match(r.message, /権限/);
  assert.equal(c.props.ADMIN_INVENTORY_THREAD_ID, undefined);
});

test('トピック: 保存した番号のトピックが無いときは新しく作らない', () => {
  const c = topicCtx({ topic: '9' }, () => ({ ok: false, description: 'Bad Request: message thread not found' }));
  const r = c.ctx.setupInventoryTopic();
  assert.equal(r.status, 'not_found');
  assert.deepEqual(c.calls.map((x) => x.method), ['editForumTopic']);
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
