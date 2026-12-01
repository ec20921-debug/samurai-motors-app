/**
 * v7: 管理グループの General に置かれた音声などに「お客様に届いていない」と返す（2026-12-01 CustomerChat.gs）の確認
 *
 * 実行: node --test "tests/*.test.js"
 *
 * 背景: ロンさんがお客様あての音声を General に送り、お客様に届かなかった（General の投稿は転送しない作り）。
 *   - 人の音声・ビデオメッセージ・音声ファイルが General に来たら、その投稿への返信で警告する
 *   - 文字・写真（社内の連絡にも使う）、Bot の投稿、トピック内の投稿には警告しない
 * ※ このファイルは v7/ の外に置く（v7/ の .js は clasp push で本番に送られるため）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const ADMIN = -100123;

function setup(opts) {
  opts = opts || {};
  const sent = [];
  const ctx = {
    console,
    Logger: { log: () => {} },
    SHEET_NAMES: { CUSTOMERS: '顧客', CHAT_LOG: 'チャット履歴' },
    BOT_TYPE: { BOOKING: 'booking' },
    getConfig: () => ({ adminGroupId: ADMIN }),
    findRow: () => null,
    appendRow: () => {},
    callTelegramApi: (bot, method, payload) => {
      if (opts.throwOnSend) throw new Error('network');
      sent.push(Object.assign({ method }, payload));
      return { ok: true };
    }
  };
  ctx.sendMessage = (bot, chatId, text, o) => ctx.callTelegramApi(bot, 'sendMessage', Object.assign({ chat_id: chatId, text }, o || {}));
  vm.createContext(ctx);
  ['ForumTopicManager.gs', 'CustomerChat.gs'].forEach((f) =>
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'v7', f), 'utf8'), ctx, { filename: f }));
  return { ctx, sent };
}

const STAFF = { id: 42, is_bot: false, first_name: 'Ron' };
const base = (extra) => Object.assign({ message_id: 7001, chat: { id: ADMIN, type: 'supergroup' }, from: STAFF }, extra);

test('General の音声: 投稿への返信で「お客様に届いていない」と知らせる（お客様へは送らない）', () => {
  const t = setup();
  t.ctx.handleAdminReply(base({ voice: { file_id: 'v', duration: 39 } }));

  assert.equal(t.sent.length, 1);
  const w = t.sent[0];
  assert.equal(w.method, 'sendMessage');
  assert.equal(w.chat_id, ADMIN);
  assert.equal(w.message_thread_id, undefined);              // General に返す
  assert.equal(w.reply_parameters.message_id, 7001);        // その投稿への返信
  assert.equal(w.reply_parameters.allow_sending_without_reply, true);
  assert.match(w.text, /NOT sent to the customer/);
  assert.match(w.text, /お客様に届きません/);
});

test('General のビデオメッセージ・音声ファイルも警告する', () => {
  [{ video_note: { file_id: 'vn' } }, { audio: { file_id: 'a' } }].forEach((k) => {
    const t = setup();
    t.ctx.handleAdminReply(base(k));
    assert.equal(t.sent.length, 1, Object.keys(k)[0]);
  });
});

test('General の文字・写真・コマンドには警告しない（社内の連絡で埋もれないように）', () => {
  [{ text: 'ロンさん、トピックから返信して' }, { text: '/register' }, { photo: [{ file_id: 'p' }] }].forEach((k) => {
    const t = setup();
    t.ctx.handleAdminReply(base(k));
    assert.equal(t.sent.length, 0, JSON.stringify(k));
  });
});

test('Bot の音声には警告しない', () => {
  const t = setup();
  t.ctx.handleAdminReply(base({ from: { id: 1, is_bot: true }, voice: { file_id: 'v' } }));
  assert.equal(t.sent.length, 0);
});

test('トピック内の音声は警告しない（今までどおりお客様へ転送する側の処理）', () => {
  const t = setup();
  t.ctx.handleAdminReply(base({ message_thread_id: 111, voice: { file_id: 'v' } }));
  assert.equal(t.sent.filter((s) => /NOT sent/.test(s.text || '')).length, 0);
});

test('警告の送信で例外が出ても、handleAdminReply は投げない（キューを止めない）', () => {
  const t = setup({ throwOnSend: true });
  assert.doesNotThrow(() => t.ctx.handleAdminReply(base({ voice: { file_id: 'v' } })));
});
