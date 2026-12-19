/**
 * v7: 予約配信（CampaignScheduler.gs）が途中で止まっても、やり直しで同じ人に2回送らない（2026-12-19）
 *
 * 実行: node --test "tests/*.test.js"
 *
 *   - 1人送るごとに印（CacheService）。途中で止まった後のやり直しでは、印のある人に送らない
 *   - 最後まで終わったら印を消す（同じ日に人がわざと送り直す時は、今までどおり全員）
 *   - 内容を直してからの送り直しは別の配信（全員に送る）
 *   - 印が読めない・書けない時は今までどおり全員に送る（配信は止めない）
 *   - ふだんの配信は、送る相手・メモの文面とも今までどおり。手動の一斉送信（印なし）も今までどおり
 * ※ このファイルは v7/ の外に置く（v7/ の .js は clasp push で本番に送られるため）。チャットIDは架空
 */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), crypto = require('node:crypto');
const V7 = path.join(__dirname, '..', 'v7');
const PEOPLE = ['7000001', '7000002', '7000003', '7000004', '7000005'];
// SCHED_COL の並び（16列）: ID, 有効, 種別, 送信日, 曜日, 時刻, 言語, 本文KM, 本文EN, 画像, ボイス, 動画, 内容, 状態, 最終送信, メモ
const schedRow = (o) => Object.assign(['SCH-1', true, '単発', '2026-12-19', '', '10:00', 'クメール語＋英語（推奨）', 'km本文', 'en body', '', '', '', '', '待機', '', ''], o || {});

function load(o = {}) {
  const st = { delivered: [], cells: {}, cache: {}, puts: 0, sleeps: [], dieAt: o.dieAt || 0, cacheDown: !!o.cacheDown, putDown: !!o.putDown, ledger: [] };
  const ctx = {
    console, Logger: { log: () => {} },
    CacheService: { getScriptCache: () => ({
      get: (k) => { if (st.cacheDown) throw new Error('cache down'); return k in st.cache ? st.cache[k] : null; },
      put: (k, v) => { if (st.cacheDown || st.putDown) throw new Error('cache down'); st.puts++; st.cache[k] = String(v); },
      remove: (k) => { delete st.cache[k]; } }) },
    Utilities: {
      formatDate: () => '20261219-100000', sleep: (ms) => st.sleeps.push(ms),
      DigestAlgorithm: { MD5: 'md5' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, s) => Array.from(crypto.createHash('md5').update(String(s), 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b)),
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    SpreadsheetApp: {}, PropertiesService: {}, ScriptApp: {},
    sheetSafeValue_: (v) => v, BOT_TYPE: { BOOKING: 'booking' },
  };
  vm.createContext(ctx);
  vm.runInContext("const CAMPAIGN_SEND_INTERVAL_MS = 50; const CAMPAIGN_LANG_SEPARATOR = '\\n\\n━━━━━━━━━━\\n\\n';" +
    "const CAMPAIGN_LANG_BOTH = 'クメール語＋英語（推奨）'; const CAMPAIGN_LANG_KM_ONLY = 'クメール語のみ'; const CAMPAIGN_LANG_EN_ONLY = '英語のみ';" +
    'const CAMPAIGN_AUDIENCE_OPTIONS = [CAMPAIGN_LANG_BOTH, CAMPAIGN_LANG_KM_ONLY, CAMPAIGN_LANG_EN_ONLY];', ctx);
  ['Campaign.gs', 'CampaignScheduler.gs'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(V7, f), 'utf8'), ctx, { filename: f }));
  // 送信・台帳・顧客シートはにせもの（Campaign.gs の関数を置き換える）
  ctx.deliverCampaign_ = (chatId, draft, text) => {
    if (st.dieAt && st.delivered.length + 1 === st.dieAt) { st.dieAt = 0; throw new Error('止まった（6分制限のつもり）'); }
    st.delivered.push(chatId + '|' + text);
    return chatId === '7000002' ? { ok: false, error_code: 403, description: 'bot was blocked' } : { ok: true };
  };
  ctx.buildRecipientList_ = () => PEOPLE.map((c, i) => ({ customerId: 'C' + i, chatId: c, name: 'テスト' + i, rowIndex: i + 2 }));
  ctx.ensureCampaignLogSheet_ = () => ({ getLastRow: () => 1, getRange: () => ({ setValues: () => {} }) });
  ctx.updateCustomerLastBroadcast_ = () => {};
  ctx.appendCampaignLedger_ = (d, r) => st.ledger.push(r);
  const sh = { getRange: (r, c) => ({ setValue: (v) => { st.cells[r + ':' + c] = v; } }) };
  const run = (row) => { st.delivered = []; ctx.sendScheduledRow_(sh, 3, row || schedRow(), (row || schedRow())[2], '2026-12-19'); return st.delivered.map((x) => x.split('|')[0]); };
  return { ctx, st, sh, run, status: () => st.cells['3:14'], note: () => st.cells['3:16'] };
}

test('ふだんの配信: 全員に1回ずつ・メモの文面は今までどおり・終わったら印は残さない', () => {
  const w = load();
  assert.deepEqual(w.run(), PEOPLE);
  assert.equal(w.status(), '送信済');
  assert.equal(w.note(), '✅ 4 / ❌ 0 / 🚫 1（CAMP-20261219-100000）');
  assert.equal(Object.keys(w.st.cache).length, 0, '終わったら印を消す');
  assert.equal(w.st.puts, 5, '1人送るごとに印');
  assert.equal(w.st.sleeps.length, 4); assert.ok(w.st.sleeps.every((ms) => ms > 0 && ms <= 50), '送信の間隔は今までの長さを超えない');
  assert.equal(w.st.ledger[0].total, 5); assert.equal(w.st.ledger[0].skippedDup, 0);
});

test('途中で止まった後のやり直しでは、送った人に送らない。終わったら印を消す', () => {
  const w = load({ dieAt: 4 });   // 3人に送った後、4人目で止まる
  assert.deepEqual(w.run(), ['7000001', '7000002', '7000003']);
  assert.equal(w.status(), 'エラー');
  assert.equal(Object.keys(w.st.cache).length, 1, '印が残る');
  assert.deepEqual(JSON.parse(Object.values(w.st.cache)[0]), ['7000001', '7000002', '7000003']);
  // 次の回（同じ日の窓の中でもう一度動いた・人が時刻を直した）
  assert.deepEqual(w.run(), ['7000004', '7000005'], '残りの2人だけ');
  assert.equal(w.status(), '送信済');
  assert.equal(w.note(), '✅ 2 / ❌ 0 / 🚫 0（CAMP-20261219-100000） / やり直し: 前の回で送った 3 名には送っていません');
  assert.equal(Object.keys(w.st.cache).length, 0);
  // 終わった後に人がわざと送り直す時は、今までどおり全員
  assert.deepEqual(w.run(), PEOPLE);
});

test('全員に送った後（記録の途中）で止まった時のやり直しは、誰にも送らず「送信済」にする', () => {
  const w = load();
  let boom = true;
  w.ctx.appendCampaignLedger_ = () => { if (boom) { boom = false; throw new Error('台帳に書けない'); } };
  assert.deepEqual(w.run(), PEOPLE); assert.equal(w.status(), 'エラー');
  assert.deepEqual(w.run(), []); assert.equal(w.status(), '送信済');
  assert.match(w.note(), /^✅ 0 \/ ❌ 0 \/ 🚫 0（CAMP-[0-9-]+） \/ やり直し: 前の回で送った 5 名には送っていません$/);
});

test('内容を直してからの送り直し・別の日・別の予約は、別の配信として全員に送る', () => {
  const w = load({ dieAt: 3 });
  assert.deepEqual(w.run(), ['7000001', '7000002']);
  const edited = schedRow(); edited[8] = 'en body (fixed)';
  assert.deepEqual(w.run(edited), PEOPLE, '本文を直したら全員');
  const w2 = load({ dieAt: 3 }); w2.run();
  const other = schedRow(); other[0] = 'SCH-2';
  assert.deepEqual(w2.run(other), PEOPLE, '別の予約は全員');
  const w3 = load({ dieAt: 3 }); w3.run(); w3.st.delivered = [];
  w3.ctx.sendScheduledRow_(w3.sh, 3, schedRow(), '単発', '2026-12-20');
  assert.equal(w3.st.delivered.length, 5, '別の日は全員');
});

test('顧客シートに同じチャットIDが2行あっても、動きは今までどおり（2行とも送る・やり直しとは数えない）', () => {
  const w = load();
  w.ctx.buildRecipientList_ = () => ['7000001', '7000001', '7000003'].map((c, i) => ({ customerId: 'C' + i, chatId: c, name: 'テスト', rowIndex: i + 2 }));
  assert.deepEqual(w.run(), ['7000001', '7000001', '7000003']);
  assert.equal(w.note(), '✅ 3 / ❌ 0 / 🚫 0（CAMP-20261219-100000）');
});

test('印が読めない・書けない時は、今までどおり全員に送る（配信は止めない）', () => {
  const down = load({ cacheDown: true });
  assert.deepEqual(down.run(), PEOPLE); assert.equal(down.status(), '送信済');
  assert.equal(down.note(), '✅ 4 / ❌ 0 / 🚫 1（CAMP-20261219-100000）');
  const noPut = load({ putDown: true });
  assert.deepEqual(noPut.run(), PEOPLE); assert.equal(noPut.status(), '送信済');
});

test('手動の一斉送信（印を渡さない）は今までどおり: 全員に送り、Cache を使わず、間隔も同じ', () => {
  const w = load();
  const r = w.ctx.executeBroadcast_({ audience: 'クメール語のみ', textKm: 'km', textEn: '' }, w.ctx.buildRecipientList_());
  assert.equal(w.st.delivered.length, 5); assert.equal(r.success, 4); assert.equal(r.blocked, 1); assert.equal(r.total, 5); assert.equal(r.skippedDup, 0);
  assert.equal(w.st.puts, 0); assert.equal(JSON.stringify(w.st.sleeps), JSON.stringify([50, 50, 50, 50]));
});
