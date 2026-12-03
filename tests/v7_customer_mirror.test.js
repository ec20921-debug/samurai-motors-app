/**
 * v7: お客さんのトピック ＝ お客さんのスマホと同じ中身（CustomerMirror.gs・2026-12-02 → 12-03）
 *   ① 予約Bot がお客さんへ送ったものは、そのお客さんのトピックへ写す（見出しなし）
 *   ② お客さんのトピックへの管理用の知らせ（日本語）は General へ
 *
 * 実行: node --test "tests/*.test.js"
 * TelegramAPI.gs と CustomerMirror.gs を Node の vm に読み込み、Telegram・シートはスタブ
 * （本番には触れない・値はすべて架空）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const V7 = path.join(__dirname, '..', 'v7');
const ADMIN = '-100123';

function load(opts) {
  const o = opts || {};
  const sent = [];   // Telegram へ出た呼び出し { method, payload }
  let nextId = 500;
  const customers = o.customers || [{ chatId: '5550001', name: 'Phart', thread: '77' }];
  const ctx = {
    Logger: { log: () => {} },
    BOT_TYPE: { BOOKING: 'booking', FIELD: 'field' },
    getConfig: () => ({ adminGroupId: ADMIN, bookingBotToken: 'TEST', fieldBotToken: 'TEST' }),
    getBotToken: () => 'TEST',
    findCustomerRow: (chatId) => {
      if (o.sheetError) throw new Error('sheet');
      const c = customers.find((x) => x.chatId === String(chatId));
      return c ? { data: { 'チャットID': c.chatId, 'トピックID': c.thread || '', '氏名': c.name } } : null;
    },
    findCustomerByThreadId: (threadId) => {
      if (o.sheetError) throw new Error('sheet');
      const c = customers.find((x) => x.thread && String(x.thread) === String(threadId));
      return c ? { chatId: c.chatId, customerData: { '氏名': c.name, 'チャットID': c.chatId } } : null;
    },
    UrlFetchApp: {
      fetch: (url, options) => {
        const method = url.split('/').pop();
        const payload = typeof options.payload === 'string' ? JSON.parse(options.payload) : options.payload;
        sent.push({ method, payload });
        let body;
        if (o.copyFail && method === 'copyMessages') body = { ok: false, description: 'x' };
        else if (o.staleThread && method === 'copyMessages' && String(payload.message_thread_id) === o.staleThread) body = { ok: false, description: 'Bad Request: message thread not found' };
        else if (method === 'sendMediaGroup') body = { ok: true, result: [{ message_id: nextId++ }, { message_id: nextId++ }] };
        else if (method === 'copyMessages') body = { ok: true, result: payload.message_ids.map((m) => ({ message_id: m + 1000 })) };
        else body = { ok: true, result: { message_id: nextId++ } };
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify(body) };
      },
    },
  };
  if (o.cache) {
    const store = {};
    ctx.CacheService = { getScriptCache: () => ({ get: (k) => (k in store ? store[k] : null), put: (k, v) => { store[k] = v; } }) };
    ctx.cacheStore = store;
  }
  ctx.isStaleThreadError_ = (res) => /thread.*not.*found/i.test(String((res && res.description) || ''));
  ctx.getOrCreateTopic = (customer, stale) => {
    ctx.recreated = (ctx.recreated || []).concat([{ chatId: customer.chatId, stale: String(stale) }]);
    return { threadId: 88, isNew: true };
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(V7, 'TelegramAPI.gs'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(V7, 'CustomerMirror.gs'), 'utf8'), ctx);
  return { ctx, sent };
}

test('お客さんへの送信は、そのお客さんのトピックへ見出しなしで写す', () => {
  const { ctx, sent } = load();
  ctx.sendMessage('booking', '5550001', '🚗 ការលាងសម្អាតរថយន្តរបស់អ្នកចាប់ផ្តើមហើយ!\nYour car wash has started!');
  assert.equal(sent.length, 2);
  assert.equal(sent[0].method, 'sendMessage');
  assert.equal(sent[0].payload.chat_id, '5550001');
  assert.equal(sent[1].method, 'copyMessages');
  assert.equal(sent[1].payload.chat_id, ADMIN);
  assert.equal(String(sent[1].payload.message_thread_id), '77');
  assert.equal(sent[1].payload.from_chat_id, '5550001');
  assert.deepEqual(sent[1].payload.message_ids, [500]);
  assert.equal('_keepTopic' in sent[1].payload, false, '印は Telegram へ送らない');
  assert.equal(sent.filter((s) => /お客さんの画面に届いた内容/.test(s.payload.text || '')).length, 0, '見出しは出さない');
});

test('アルバムはまとめて1回で写す（アルバムのまま）', () => {
  const { ctx, sent } = load();
  ctx.sendMediaGroup('booking', '5550001', '[]');
  const copies = sent.filter((s) => s.method === 'copyMessages');
  assert.equal(copies.length, 1);
  assert.deepEqual(copies[0].payload.message_ids, [500, 501]);
});

test('管理用の知らせをお客さんのトピックへ出そうとしたら General へ。名前が無ければ先頭に付ける', () => {
  const { ctx, sent } = load();
  ctx.sendMessage('booking', ADMIN, '📷 作業開始の写真（開始 09:43）\n🚗 PEUGEOT 2008 / MSP.88.9\n📷 Before 4枚', { message_thread_id: 77 });
  assert.equal(sent.length, 1);
  assert.equal('message_thread_id' in sent[0].payload, false, 'トピックを外す＝General');
  assert.ok(sent[0].payload.text.startsWith('👤 Phart (5550001)\n📷 作業開始の写真'));
  assert.equal(sent.filter((s) => s.method === 'copyMessages').length, 0, '管理グループ宛ては写さない');
});

test('名前やチャットIDが本文にある知らせには、名前を重ねて付けない', () => {
  const { ctx, sent } = load();
  ctx.sendMessage('booking', ADMIN, '⏹ 作業終了\n👤 Phart\n⏱ 所要時間: 40分', { message_thread_id: '77' });
  assert.equal('message_thread_id' in sent[0].payload, false);
  assert.ok(sent[0].payload.text.startsWith('⏹ 作業終了'));
});

test('写真のアップロード送信（Drive・動画・音声）も General へ／お客さん宛ては写す', () => {
  const { ctx, sent } = load();
  ctx.DriveApp = { getFileById: () => ({ getBlob: () => 'BLOB' }) };
  ctx.sendVideoFromUrl('booking', ADMIN, 'https://drive.google.com/file/d/abcdefghijklmnopqrstu/view', { message_thread_id: 77, caption: '動画' });
  assert.equal('message_thread_id' in sent[0].payload, false);
  assert.equal(sent[0].payload.caption, '👤 Phart (5550001)\n動画');
  ctx.sendPhotoFromDriveId('booking', '5550001', 'abcdefghijklmnopqrstu', {});
  assert.equal(sent[sent.length - 1].method, 'copyMessages');
});

test('お客さんが送ってきたもの（_keepTopic）はトピックのまま。印は外して送る', () => {
  const { ctx, sent } = load();
  ctx.sendMessage('booking', ADMIN, 'hello', { message_thread_id: 77, _keepTopic: true });
  assert.equal(String(sent[0].payload.message_thread_id), '77');
  assert.equal('_keepTopic' in sent[0].payload, false);
  assert.equal(sent[0].payload.text, 'hello');
});

test('お客さんのトピックでないトピック・シートを読めない時は、今までどおりトピックへ出す', () => {
  const a = load();
  a.ctx.sendMessage('booking', ADMIN, 'x', { message_thread_id: 999 });
  assert.equal(String(a.sent[0].payload.message_thread_id), '999');
  const b = load({ sheetError: true });
  b.ctx.sendMessage('booking', ADMIN, 'x', { message_thread_id: 77 });
  assert.equal(String(b.sent[0].payload.message_thread_id), '77');
});

test('写さない: 業務Bot・書き換え・グループ宛て・一斉配信の間・トピックの無いお客さん', () => {
  const { ctx, sent } = load({ customers: [{ chatId: '5550001', name: 'Phart', thread: '77' }, { chatId: '5550002', name: 'NoTopic', thread: '' }] });
  ctx.sendMessage('field', '5550001', 'staff');               // 業務Bot
  ctx.editMessageText('booking', '5550001', 3, 'edited');     // 書き換え
  ctx.sendMessage('booking', '-100999', 'shop group');        // お店のグループ
  ctx.sendMessage('booking', '5550002', 'no topic');          // トピックなし
  ctx.custMirrorPause_(true);
  ctx.sendMessage('booking', '5550001', 'campaign');
  ctx.custMirrorPause_(false);
  assert.equal(sent.filter((s) => s.method === 'copyMessages').length, 0);
});

test('写しに失敗しても、お客さんへの送信の結果は変わらない（例外を外へ出さない）', () => {
  const { ctx, sent } = load({ copyFail: true });
  const res = ctx.sendMessage('booking', '5550001', 'hi');
  assert.equal(res.ok, true);
  assert.equal(sent[0].method, 'sendMessage');
});

test('つなぎ込み: 見出し付きの古い写し（Begin/Flush）は残っていない・スタッフの返信は写さない・一斉配信は止める', () => {
  const all = fs.readdirSync(V7).filter((f) => f.endsWith('.gs')).map((f) => fs.readFileSync(path.join(V7, f), 'utf8')).join('\n');
  assert.equal(/custMirrorBegin_|custMirrorFlush_/.test(all), false);
  assert.equal(/お客さんの画面に届いた内容/.test(all.replace(/^\s*(\*|\/\/).*$/gm, '')), false);
  const chat = fs.readFileSync(path.join(V7, 'CustomerChat.gs'), 'utf8');
  assert.ok(/custMirrorPause_\(true\);\s*try \{\s*result = sendMessageToCustomer/.test(chat));
  const camp = fs.readFileSync(path.join(V7, 'Campaign.gs'), 'utf8');
  assert.ok(/custMirrorPause_\(true\);\s*try \{\s*return deliverCampaignBody_/.test(camp));
  const jm = fs.readFileSync(path.join(V7, 'JobManager.gs'), 'utf8');
  assert.equal((jm.match(/custTopicRoute_\(botType, payload\)/g) || []).length, 2, 'アルバムと1枚送信');
  assert.equal((jm.match(/custMirrorNote_\(chatId, \w+, botType\)/g) || []).length, 2);
});

test('トピックが消されていたら作り直して1回だけ写す', () => {
  const { ctx, sent } = load({ staleThread: '77' });
  ctx.sendMessage('booking', '5550001', 'hi');
  const copies = sent.filter((s) => s.method === 'copyMessages');
  assert.equal(copies.length, 2);
  assert.equal(String(copies[1].payload.message_thread_id), '88');
  assert.deepEqual(ctx.recreated.map((r) => Object.assign({}, r)), [{ chatId: '5550001', stale: '77' }]);
});

test('「トピック無し」は控えない（あとで出来たトピックへすぐ写せる）。写し自身はもう一度写さない', () => {
  const customers = [{ chatId: '5550001', name: 'Phart', thread: '' }];
  const { ctx, sent } = load({ cache: true, customers });
  ctx.sendMessage('booking', '5550001', 'welcome');
  assert.equal(sent.filter((s) => s.method === 'copyMessages').length, 0);
  assert.equal(Object.keys(ctx.cacheStore).filter((k) => k.startsWith('cmt_')).length, 0);
  customers[0].thread = '77';
  ctx.sendMessage('booking', '5550001', 'next');
  assert.equal(sent.filter((s) => s.method === 'copyMessages').length, 1);
  ctx.callTelegramApi('booking', 'copyMessages', { chat_id: '5550001', from_chat_id: '5550002', message_ids: [1] });
  assert.equal(sent.filter((s) => s.method === 'copyMessages').length, 2, 'お客さん宛ての copyMessages 自体は写しの対象外');
});
