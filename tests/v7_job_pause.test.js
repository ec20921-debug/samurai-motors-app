/**
 * v7: 中断・再開の知らせ（JobPause.gs・2026-12-18）の確認
 * 実行: node --test "tests/*.test.js"（v7 の実ファイルを vm に読み込む。本番には触れない）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const V7 = path.join(__dirname, '..', 'v7');
const JOB = 'aaaaaaaa-1111';

function load(row, opts) {
  opts = opts || {};
  const ctx = { console, sent: [], upd: [], Logger: { log: () => {} }, SHEET_NAMES: { JOBS: '作業記録' }, BOT_TYPE: { BOOKING: 'b' },
    LockService: { getScriptLock: () => ({ tryLock: () => !opts.busy, releaseLock: () => {} }) },
    Utilities: { formatDate: (d) => new Date(d.getTime() + 7 * 3600e3).toISOString().slice(11, 16) },
    SpreadsheetApp: { flush: () => {} }, getConfig: () => ({ adminGroupId: 'ADMIN' }),
    findRow: (s, col, v) => (row && row[col] === v ? { rowIndex: 2, data: Object.assign({}, row) } : null),
    updateRow: (s, i, o) => { ctx.upd.push(o); Object.assign(row, o); },
    sendMessage: (b, to, t) => { if (opts.tgThrow) throw new Error('tg'); ctx.sent.push({ to, t }); return { ok: !opts.tgNg }; },
    staffByChatId_: (id) => (id === '111' ? { nameJp: 'テスト' } : null) };
  vm.createContext(ctx);
  ['JobIdempotency.gs', 'JobPhotoPre.gs', 'JobPause.gs'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(V7, f), 'utf8'), ctx, { filename: f }));
  return ctx;
}
const row = (o) => Object.assign({ client_id: JOB, 'ジョブID': 'JOB-1', '予約ID': '', '作業状態': '作業中', '車種': 'Mock Car', 'v2記録(JSON)': '{"start":{"x":1}}' }, o);
const at = (min) => new Date(Date.now() + min * 60000).toISOString();
const body = (o) => Object.assign({ client_id: 'cccccccc-0001', job_client_id: JOB, state: 'pause', reason: 'power', at: at(0), from: at(0), _staffUserId: '111' }, o);

test('中断 → 管理グループだけに理由つきで1回。記録は残し、作業状態と開始の記録は変えない', () => {
  const r = row(), c = load(r);
  assert.equal(c.apiJobPauseV2(body()).status, 'ok');
  assert.equal(c.apiJobPauseV2(body()).status, 'duplicate');
  assert.equal(c.sent.length, 1); assert.equal(c.sent[0].to, 'ADMIN');
  assert.match(c.sent[0].t, /^⏸ 作業を中断しました[\s\S]*JOB-1[\s\S]*Mock Car[\s\S]*テスト[\s\S]*理由: 停電・断水/);
  assert.equal(r['作業状態'], '作業中');
  assert.deepEqual(Object.keys(c.upd[0]), ['v2記録(JSON)']);
  const v2 = JSON.parse(r['v2記録(JSON)']);
  assert.equal(v2.start.x, 1); assert.equal(v2.pause_log[0].reason, 'power');
});
test('再開 → 中断していた分数を書く', () => {
  const c = load(row());
  c.apiJobPauseV2(body({ state: 'resume', from: at(-42) }));
  assert.match(c.sent[0].t, /^▶️ 作業を再開しました[\s\S]*中断 42分/);
});
test('もう終わった・取り消した・見つからない作業は知らせない（端末は止めない）', () => {
  ['完了', '中断'].forEach((s) => { const c = load(row({ '作業状態': s })); assert.equal(c.apiJobPauseV2(body()).status, 'ok'); assert.equal(c.sent.length, 0); });
  const c = load(null); assert.equal(c.apiJobPauseV2(body()).status, 'ok'); assert.equal(c.sent.length, 0);
});
test('Telegram に届かなくても ok・記録は残る。ロック待ちは送り直し・番号の形がおかしい時は断る', () => {
  [{ tgThrow: 1 }, { tgNg: 1 }].forEach((o) => { const c = load(row(), o), r = c.apiJobPauseV2(body()); assert.equal(r.status, 'ok'); assert.equal(r.warning, 'NOTICE_NOT_SENT'); assert.equal(c.upd.length, 1); });
  assert.equal(load(row(), { busy: 1 }).apiJobPauseV2(body()).retryable, true);
  assert.equal(load(row()).apiJobPauseV2(body({ client_id: 'x' })).retryable, false);
});
test('記録は直近10件まで・知らない理由は「その他」・壊れた時刻でも落ちない', () => {
  const r = row(), c = load(r);
  for (let i = 0; i < 13; i++) c.apiJobPauseV2(body({ client_id: 'cccccccc-1' + String(i).padStart(3, '0'), reason: 'constructor', state: i % 2 ? 'resume' : 'pause', at: 'x', from: 'y' }));
  assert.equal(JSON.parse(r['v2記録(JSON)']).pause_log.length, 10);
  assert.match(c.sent[0].t, /理由: その他/); assert.ok(!/NaN|Invalid/.test(c.sent.map((s) => s.t).join()));
});
test('ルーター: job_pause がつながっている', () => {
  assert.match(fs.readFileSync(path.join(V7, 'Router.gs'), 'utf8'), /case 'job_pause':\s+result = apiJobPauseV2\(body\)/);
});
