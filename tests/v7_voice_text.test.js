/**
 * v7: 提携店グループの音声を文字にする（VoiceText.gs・2026-12-17）
 *
 * 実行: node --test "tests/*.test.js"
 *   テストに実際のグループの番号・店名は書かない（公開リポ）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const SB = 'https://abcdefgh.supabase.co';
const PROPS = { SUPABASE_URL: SB, SUPABASE_SECRET_KEY: 'sb_secret_test', GEMINI_API_KEY: 'gem_test' };
const GROUP = -1001111;
const ANSWER = { speech: true, lang: 'km', original: 'សួស្តី', ja: 'こんにちは。20$ です。', unclear: false };
const voice = (over) => Object.assign({
  chat_id: GROUP, message_id: 7, sent_at: new Date(Date.now() - 60000).toISOString(), from_name: 'Test User',
  file_id: 'F7', file_mime: 'audio/ogg', file_size: 9000, voice_attempts: 0
}, over || {});

function make(opts) {
  opts = opts || {};
  const props = opts.props || PROPS, cache = new Map();
  const st = { sent: [], patches: [], gets: [], gemini: [], log: [], rows: opts.rows || [voice()], claimed: true, saveCode: 204, geminiCode: 200, answer: ANSWER, source: false };
  const resp = (code, body) => ({ getResponseCode: () => code, getContentText: () => (typeof body === 'string' ? body : JSON.stringify(body)), getBlob: () => ({ getBytes: () => [1, 2, 3] }) });
  const ctx = {
    console, Date, JSON, Math, Object, Array, String, Number, isFinite, encodeURIComponent,
    Logger: { log: (m) => st.log.push(String(m)) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }), getUserLock: () => ({ tryLock: () => true, releaseLock: () => { st.unlocked = true; } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null, getProperties: () => ({}) }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache.get(k) || null, put: (k, v) => cache.set(k, String(v)), remove: (k) => cache.delete(k) }) },
    Utilities: { base64Encode: () => 'AQID', formatDate: (d, tz) => { assert.equal(tz, 'Asia/Phnom_Penh'); return '12/17 10:28'; } },
    UrlFetchApp: {
      fetch: (url, o) => {
        if (url.startsWith('https://api.telegram.org/file/')) return resp(opts.downloadCode || 200, '');
        if (url === 'https://generativelanguage.googleapis.com/v1beta/interactions') {
          st.gemini.push({ headers: o.headers, body: JSON.parse(o.payload) });
          const a = typeof st.answer === 'string' ? st.answer : JSON.stringify(st.answer);
          return resp(st.geminiCode, { steps: [{ type: 'user_input', content: [{ type: 'text', text: 'x' }] }, { type: 'model_output', content: [{ type: 'text', text: a }] }] });
        }
        assert.ok(url.startsWith(SB + '/rest/v1/'), '知らない宛先へ送らない');
        const p = decodeURIComponent(url.slice(SB.length)), m = String(o.method);
        if (m === 'post') return resp(201, '');
        if (m === 'patch') {
          const body = JSON.parse(o.payload);
          st.patches.push({ path: p, body });
          if (/representation/.test(o.headers.Prefer)) return resp(200, st.claimed ? [{ message_id: 7 }] : []);
          return resp(st.saveCode, '');
        }
        st.gets.push(p);
        if (p.includes('voice_told_on=not.is.null')) return resp(200, opts.voiceGroups || [{ chat_id: GROUP, label: 'Test Shop', voice_told_on: opts.told || '2026-12-01' }]);
        if (p.startsWith('/rest/v1/ledger_groups')) return resp(200, [{ chat_id: GROUP, shop_id: 'SHOP-T', label: 'Test Shop', told_partner_on: '2026-12-01' }]);
        return resp(200, st.rows);
      }
    },
    BOT_TYPE: { BOOKING: 'booking', FIELD: 'field' },
    STORAGE_KEYS: { QUEUE_PREFIX: 'queue_', PROCESSED_PREFIX: 'processed_', PROCESSED_IDS: 'processed_ids_v1' },
    getFileUrl: (b, f) => ({ ok: true, url: 'https://api.telegram.org/file/botTOKEN/' + f }),
    sendMessage: (b, chat, text) => { if (st.sendFails) return { ok: false }; st.sent.push({ chat, text, unlocked: st.unlocked }); return { ok: true }; },
    tgRelayIsOn_: () => true,
    getConfig: () => ({ adminGroupId: '-100ADMIN' }),
    sourcePartnerState_: () => st.source
  };
  vm.createContext(ctx);
  ['GroupLedger.gs', 'VoiceText.gs', 'QueueManager.gs', 'BotPoller.gs'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(ROOT, 'v7', f), 'utf8'), ctx, { filename: f }));
  return { st, cache, ctx, run: (c) => vm.runInContext(c, ctx) };
}

test('音声 → 管理グループに日本語とクメール語・表にも残す', () => {
  const t = make();
  assert.equal(t.run('voiceTextRun_()'), 1);
  assert.equal(t.st.sent.length, 1);
  assert.equal(t.st.sent[0].chat, '-100ADMIN');
  for (const s of ['Test Shop・Test User（12/17 10:28）', 'こんにちは。20$ です。', 'សួស្តី', '金額は控えの写真で']) assert.ok(t.st.sent[0].text.includes(s), s);
  assert.ok(!t.st.sent[0].text.includes('⚠️'));
  const saved = t.st.patches[1].body;
  assert.equal(saved.voice_original, 'សួស្តី');
  assert.equal(saved.voice_ja, ANSWER.ja);
  assert.ok(saved.voice_done_at);
  const g = t.st.gemini[0];
  assert.equal(g.body.store, false);
  assert.equal(g.body.model, 'gemini-3.8-flash');
  assert.equal(g.headers['x-goog-api-key'], 'gem_test');
  assert.deepEqual(g.body.input[1], { type: 'audio', mime_type: 'audio/ogg', data: 'AQID' });
  assert.ok(!t.st.log.join('').includes(ANSWER.ja));
});

test('鍵が無い・伝えた日のあるグループが無い・流入元の提携先は、外に送らない', () => {
  for (const t of [make({ props: { SUPABASE_URL: SB, SUPABASE_SECRET_KEY: 's' } }), make({ voiceGroups: [] })]) {
    assert.equal(t.run('voiceTextRun_()'), 0);
    assert.equal(t.st.gemini.length, 0);
  }
  for (const source of [true, null]) {
    const t = make(); t.st.source = source;
    t.run('voiceTextRun_()');
    assert.equal(t.st.gemini.length, 0);
  }
});

test('別の実行が先に始めていたら送らない', () => {
  const t = make(); t.st.claimed = false;
  t.run('voiceTextRun_()');
  assert.equal(t.st.gemini.length + t.st.sent.length, 0);
  assert.ok(t.st.patches[0].path.includes('voice_attempts=eq.0'));
});

test('読みに行くのは24時間以内・まだの音声だけ', () => {
  const t = make();
  t.run('voiceTextRun_()');
  const q = t.st.gets.find((p) => p.startsWith('/rest/v1/group_messages'));
  for (const s of ['kind=eq.voice', 'voice_done_at=is.null', 'voice_error=is.null', 'and(chat_id.eq.' + GROUP + ',sent_at.gte.', 'voice_attempts=lt.3', 'voice_started_at.is.null']) assert.ok(q.includes(s), s);
});

test('失敗: 途中は黙ってやり直し・3回目で理由を残して知らせる', () => {
  const a = make(); a.st.geminiCode = 503;
  assert.equal(a.run('voiceTextRun_()'), 0);
  assert.equal(a.st.sent.length, 0);
  assert.equal(a.st.patches.length, 1);
  const b = make({ rows: [voice({ voice_attempts: 2 })] }); b.st.geminiCode = 503;
  b.run('voiceTextRun_()');
  assert.equal(b.st.patches[1].body.voice_error, 'gemini_503');
  assert.match(b.st.sent[0].text, /文字にできませんでした/);
});

test('大きすぎる音声は送らず、1回で知らせる', () => {
  const t = make({ rows: [voice({ file_size: 6 * 1024 * 1024 })] });
  t.run('voiceTextRun_()');
  assert.equal(t.st.gemini.length, 0);
  assert.equal(t.st.patches[1].body.voice_error, 'too_large');
  assert.equal(t.st.sent.length, 1);
});

test('返事の形が違う・空は失敗。声が無い時はそう出す。聞き取りにくい時は注意を付ける', () => {
  for (const bad of ['not json', { speech: true, lang: 'km', original: '', ja: '', unclear: false }]) {
    const t = make(); t.st.answer = bad;
    assert.equal(t.run('voiceTextRun_()'), 0);
    assert.equal(t.st.sent.length, 0);
  }
  const n = make(); n.st.answer = { speech: false, lang: '', original: '', ja: '', unclear: true };
  assert.equal(n.run('voiceTextRun_()'), 1);
  assert.match(n.st.sent[0].text, /聞き取れませんでした/);
  const u = make(); u.st.answer = Object.assign({}, ANSWER, { unclear: true });
  u.run('voiceTextRun_()');
  assert.match(u.st.sent[0].text, /⚠️ 聞き取りにくい所/);
});

test('表に残せなかった時は出さない（やり直しで2回出さない）', () => {
  const t = make(); t.st.saveCode = 500;
  assert.equal(t.run('voiceTextRun_()'), 0);
  assert.equal(t.st.sent.length, 0);
});

test('音声の投稿だけ印が付き、毎分の処理の最後（キューのロックを離したあと）に動かす', () => {
  const t = make();
  const cap = (over) => { t.ctx.__m = Object.assign({ message_id: 7, date: 1797490000, chat: { id: GROUP, type: 'supergroup' }, from: { id: 1, first_name: 'T' } }, over); return t.run('ledgerCaptureGroupMessage_(__m)'); };
  cap({ text: 'hi' });
  t.run('pollTelegramUpdates()');
  assert.equal(t.st.gemini.length, 0);
  cap({ voice: { file_id: 'F7', mime_type: 'audio/ogg', file_size: 9000 } });
  t.st.unlocked = false;
  t.run('pollTelegramUpdates()');
  assert.equal(t.st.sent.length, 1);
  assert.equal(t.st.sent[0].unlocked, true);
  t.run('pollTelegramUpdates()');
  assert.equal(t.st.sent.length, 1);
});

test('伝えた日の翌日 0:00（プノンペン）より前の音声は送らない。未来の日付・読めない日付も送らない', () => {
  const pp = (d) => new Date(Date.now() + 7 * 3600e3 + d * 86400e3).toISOString().slice(0, 10);
  for (const told of [pp(0), pp(3), 'x']) {
    const t = make({ told });
    t.run('voiceTextRun_()');
    assert.equal(t.st.gemini.length, 0);
  }
  const y = make({ told: pp(-1) });
  y.run('voiceTextRun_()');
  const q = y.st.gets.find((p) => p.startsWith('/rest/v1/group_messages'));
  assert.ok(q.includes('sent_at.gte.' + pp(-1) + 'T17:00:00.000Z'), q);   // プノンペンの今日 0:00
});

test('管理グループに出せなかった時は、終わりの印を外してやり直す', () => {
  const t = make(); t.st.sendFails = true;
  assert.equal(t.run('voiceTextRun_()'), 0);
  assert.equal(t.st.patches[2].body.voice_done_at, null);
});

test('失敗の理由を残せなかった時は、知らせを繰り返さない', () => {
  const t = make({ rows: [voice({ file_size: 6 * 1024 * 1024 })] }); t.st.saveCode = 500;
  t.run('voiceTextRun_()');
  assert.equal(t.st.sent.length, 0);
});

test('2件を超えたら残りは次の分。モデルは設定で替えられる・おかしな名前は使わない', () => {
  const t = make({ rows: [1, 2, 3, 4, 5].map((i) => voice({ message_id: i })), props: Object.assign({ VOICE_TEXT_MODEL: 'gemini-3.5-flash-lite' }, PROPS) });
  assert.equal(t.run('voiceTextRun_()'), 2);
  assert.ok(t.cache.get('voice_text_due_v1'));
  assert.equal(t.st.gemini[0].body.model, 'gemini-3.5-flash-lite');
  const b = make({ props: Object.assign({ VOICE_TEXT_MODEL: 'x/../y' }, PROPS) });
  b.run('voiceTextRun_()');
  assert.equal(b.st.gemini[0].body.model, 'gemini-3.8-flash');
});
