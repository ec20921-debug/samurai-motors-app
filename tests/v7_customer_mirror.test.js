/**
 * v7: お客さんの画面に届いた内容を、お客さんのトピックにも出す（CustomerMirror.gs・2026-12-02）
 *
 * 実行: node --test "tests/*.test.js"
 * .gs を Node の vm に読み込み、Telegram と顧客シートはスタブ（本番には触れない・値はすべて架空）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const V7 = path.join(__dirname, '..', 'v7');

function load(opts) {
  const o = opts || {};
  const calls = [];
  const ctx = {
    Logger: { log: () => {} },
    BOT_TYPE: { BOOKING: 'booking' },
    getConfig: () => ({ adminGroupId: '-100123' }),
    findCustomerRow: (chatId) => (o.topic === null ? null : { data: { 'トピックID': o.topic === undefined ? 77 : o.topic, 'チャットID': chatId } }),
    sendMessage: (bot, chat, text, opt) => { calls.push({ m: 'sendMessage', chat, text, opt }); return o.headFail ? { ok: false } : { ok: true, result: { message_id: 900 } }; },
    callTelegramApi: (bot, method, payload) => { calls.push({ m: method, payload }); return o.copyFail ? { ok: false, description: 'x' } : { ok: true, result: [] }; },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(V7, 'CustomerMirror.gs'), 'utf8'), ctx);
  return { ctx, calls };
}

test('覚えた番号を、小さい順にお客さんのトピックへコピーする', () => {
  const { ctx, calls } = load();
  ctx.custMirrorBegin_('5550001');
  ctx.custMirrorNote_('5550001', { ok: true, result: { message_id: 12 } });
  ctx.custMirrorNote_('5550001', { ok: true, result: [{ message_id: 15 }, { message_id: 13 }, { message_id: 14 }] });
  ctx.custMirrorNote_('5550001', { ok: true, result: { message_id: 12 } });   // 同じ番号は1回
  assert.equal(ctx.custMirrorFlush_('作業完了'), 4);
  assert.equal(calls[0].m, 'sendMessage');
  assert.equal(calls[0].chat, '-100123');
  assert.equal(calls[0].opt.message_thread_id, 77);
  assert.ok(/お客さんの画面に届いた内容（作業完了）/.test(calls[0].text));
  assert.equal(calls[1].m, 'copyMessages');
  assert.deepEqual(Array.from(calls[1].payload.message_ids), [12, 13, 14, 15]);
  assert.equal(calls[1].payload.from_chat_id, '5550001');
  assert.equal(calls[1].payload.chat_id, '-100123');
  assert.equal(calls[1].payload.message_thread_id, 77);
});

test('別の宛先・失敗した送信・覚えていない時の送信は拾わない', () => {
  const { ctx, calls } = load();
  ctx.custMirrorNote_('5550001', { ok: true, result: { message_id: 1 } });   // Begin の前
  ctx.custMirrorBegin_('5550001');
  ctx.custMirrorNote_('-100123', { ok: true, result: { message_id: 2 } });   // 管理グループ宛て
  ctx.custMirrorNote_('5550001', { ok: false });
  assert.equal(ctx.custMirrorFlush_('作業開始'), 0);
  assert.equal(calls.length, 0, '何も送っていなければトピックにも何も出さない');
});

test('トピックをまだ持たないお客さんには何もしない（General に流さない）', () => {
  for (const topic of [null, '']) {
    const { ctx, calls } = load({ topic });
    ctx.custMirrorBegin_('5550001');
    ctx.custMirrorNote_('5550001', { ok: true, result: { message_id: 3 } });
    assert.equal(ctx.custMirrorFlush_('作業開始'), 0);
    assert.equal(calls.length, 0);
  }
});

test('Flush のあとは覚えない（次の送信が前のお客さんに混ざらない）', () => {
  const { ctx, calls } = load();
  ctx.custMirrorBegin_('5550001');
  ctx.custMirrorNote_('5550001', { ok: true, result: { message_id: 3 } });
  ctx.custMirrorFlush_('作業開始');
  const n = calls.length;
  ctx.custMirrorNote_('5550001', { ok: true, result: { message_id: 4 } });
  assert.equal(ctx.custMirrorFlush_('作業完了'), 0);
  assert.equal(calls.length, n);
});

test('コピーに失敗したら、トピックに「写しを出せませんでした」と残す。例外は外へ出さない', () => {
  const { ctx, calls } = load({ copyFail: true });
  ctx.custMirrorBegin_('5550001');
  ctx.custMirrorNote_('5550001', { ok: true, result: { message_id: 3 } });
  assert.equal(ctx.custMirrorFlush_('作業完了'), 0);
  assert.ok(/写しを出せませんでした/.test(calls[calls.length - 1].text));
  const h = load({ headFail: true });
  h.ctx.custMirrorBegin_('5550001');
  h.ctx.custMirrorNote_('5550001', { ok: true, result: { message_id: 3 } });
  assert.equal(h.ctx.custMirrorFlush_('作業完了'), 0);
  assert.equal(h.calls.filter((c) => c.m === 'copyMessages').length, 0);
});

test('つなぎ込み: 送信の3か所で番号を拾い、開始・完了・追い送りで Begin と Flush が対になっている', () => {
  const api = fs.readFileSync(path.join(V7, 'TelegramAPI.gs'), 'utf8');
  const jm = fs.readFileSync(path.join(V7, 'JobManager.gs'), 'utf8');
  const ml = fs.readFileSync(path.join(V7, 'ManualCustomerLink.gs'), 'utf8');
  assert.ok(/custMirrorNote_\(payload\.chat_id, data\)/.test(api));
  assert.equal((jm.match(/custMirrorNote_\(chatId, /g) || []).length, 2, 'アルバムと1枚送信');
  assert.equal((jm.match(/custMirrorBegin_\(customerChatId\)/g) || []).length, 2);
  assert.equal((jm.match(/custMirrorFlush_\(/g) || []).length, 2);
  assert.equal((ml.match(/custMirrorBegin_\(chatId\)/g) || []).length, 2);
  assert.equal((ml.match(/custMirrorFlush_\(/g) || []).length, 2);
});
