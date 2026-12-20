/**
 * v7-operations: 休暇申請の知らせ（LeaveNotify.gs・2026-12-19）
 * 実行: node --test "tests/*.test.js"
 * LeaveNotify.gs だけを vm に読み込み、Supabase・Telegram・設定はスタブ（本番には触れない）。名前は架空。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'v7-operations', 'LeaveNotify.gs'), 'utf8');
const NOW = Date.parse('2026-12-19T06:00:00Z');
const ROW = { id: 7, staff_id: 'STAFF-901', start_date: '2026-12-19', end_date: '2026-12-19', kind: 'sick', reason: 'I have a fever.', status: 'pending', created_at: '2026-12-19T05:04:00Z' };

function makeCtx(o) {
  o = Object.assign({ role: 'staff', rows: [ROW], staff: [{ profile: { nickname: 'テスト太郎' } }], sendOk: true, group: '-100', topic: '12' }, o || {});
  const props = {}; const sent = []; const fetches = [];
  const RealDate = Date;
  class FakeDate extends RealDate { constructor(...a) { if (a.length) super(...a); else super(NOW); } static now() { return NOW; } }
  const ctx = {
    console, Logger: { log: () => {} }, OPS_TZ: 'Asia/Phnom_Penh', PORTAL_SB_URL_: 'https://example.supabase.co', Date: FakeDate,
    BOT_TYPE: { INTERNAL: 'internal' },
    Utilities: { formatDate: () => '12/19 12:04' },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => !o.locked, releaseLock: () => {} }) },
    getConfig: () => ({ adminGroupId: o.group, attendanceTopicId: o.topic }),
    sendMessage: (bot, chat, text, opt) => { sent.push({ bot, chat, text, opt }); return { ok: o.sendOk }; },
    portalRoleOf_: () => o.role,
    findStaffById: (id) => { if (o.masterError) throw new Error('x'); return (o.master || []).find((m) => m.staffId === id) || null; },
    UrlFetchApp: { fetch: (url, opt) => { fetches.push({ url, opt });
      const data = /leave_requests/.test(url) ? o.rows : o.staff;
      return { getResponseCode: () => (data === null ? 401 : 200), getContentText: () => JSON.stringify(data) }; } }
  };
  vm.createContext(ctx); vm.runInContext(SRC + '\nthis.__api = { leaveNotify_, leaveNotifyText_, leaveNotifySend_, leaveDateJa_ };', ctx);
  return { api: ctx.__api, sent, props, fetches };
}
const call = (c, extra) => c.api.leaveNotify_(Object.assign({ token: 't', apikey: 'k', id: 7 }, extra || {}));

test('文面: 名前・日にち・種類・理由・状態・申請時刻が入り、承認待ちには案内が付く', () => {
  const c = makeCtx();
  const t = c.api.leaveNotifyText_(ROW, 'テスト太郎');
  for (const s of ['休暇申請', 'テスト太郎（STAFF-901）', '12/19（土）・1日', '種類: 病気', '理由: I have a fever.', '状態: 承認待ち', '申請: 12/19 12:04', '承認・却下できます']) assert.ok(t.includes(s), s);
});
test('文面: 理由なし・複数日・承認済み', () => {
  const c = makeCtx();
  const t = c.api.leaveNotifyText_(Object.assign({}, ROW, { reason: '', end_date: '2026-12-21', status: 'approved' }), '');
  assert.ok(t.includes('理由: （書かれていません）')); assert.ok(t.includes('12/19（土） 〜 12/21（月）・3日'));
  assert.ok(t.includes('状態: 承認済み')); assert.ok(!t.includes('承認・却下できます')); assert.ok(t.includes('👤 STAFF-901\n'));
});
test('文面: 午前休・午後休は 0.5日と出る', () => {
  const c = makeCtx();
  assert.ok(c.api.leaveNotifyText_(Object.assign({}, ROW, { part: 'pm' }), 'x').includes('📅 12/19（土）・午後休（0.5日）'));
  assert.ok(c.api.leaveNotifyText_(Object.assign({}, ROW, { part: 'am' }), 'x').includes('📅 12/19（土）・午前休（0.5日）'));
  assert.ok(c.api.leaveNotifyText_(Object.assign({}, ROW, { part: 'full' }), 'x').includes('📅 12/19（土）・1日'));
});
test('文面: 長い理由は先頭だけ', () => {
  const c = makeCtx();
  const t = c.api.leaveNotifyText_(Object.assign({}, ROW, { reason: 'あ'.repeat(900) }), 'x');
  assert.ok(t.includes('あ'.repeat(600) + '…')); assert.ok(!t.includes('あ'.repeat(601)));
});
test('送る: 管理グループの勤怠のトピックへ素の文字で1通・印が付く', () => {
  const c = makeCtx();
  assert.deepEqual(JSON.parse(JSON.stringify(call(c))), { ok: true, result: 'sent' });
  assert.equal(c.sent.length, 1); assert.equal(c.sent[0].chat, '-100'); assert.equal(c.sent[0].opt.message_thread_id, 12);
  assert.equal(c.sent[0].opt.parse_mode, undefined);
  assert.deepEqual(JSON.parse(c.props.LEAVE_NOTIFIED_IDS), ['7']);
  // 読みに行く先は決まった宛先だけ・通行証を付ける
  assert.ok(c.fetches.every((f) => f.url.startsWith('https://example.supabase.co/rest/v1/') && f.opt.headers.Authorization === 'Bearer t'));
});
test('同じ申請は2回送らない', () => {
  const c = makeCtx(); call(c);
  assert.equal(call(c).result, 'already'); assert.equal(c.sent.length, 1);
});
test('送れなかった時は印を付けない（次にもう一度送れる）', () => {
  const c = makeCtx({ sendOk: false });
  const r = call(c); assert.equal(r.ok, false); assert.equal(r.result, 'failed'); assert.equal(c.props.LEAVE_NOTIFIED_IDS, undefined);
});
test('通行証がだめ・番号が変・行が見えない時は送らない', () => {
  let c = makeCtx({ role: '' }); assert.equal(call(c).error, 'FORBIDDEN'); assert.equal(c.sent.length, 0);
  c = makeCtx(); assert.equal(call(c, { id: '7 or 1=1' }).error, 'BAD_ID'); assert.equal(c.fetches.length, 0);
  c = makeCtx({ rows: [] }); assert.equal(call(c).error, 'NOT_FOUND'); assert.equal(c.sent.length, 0);
  c = makeCtx({ rows: null }); assert.equal(call(c).error, 'NOT_FOUND');
});
test('48時間より古い申請・取り消した申請は送らない', () => {
  let c = makeCtx({ rows: [Object.assign({}, ROW, { created_at: '2026-12-16T05:00:00Z' })] });
  assert.equal(call(c).result, 'old'); assert.equal(c.sent.length, 0);
  c = makeCtx({ rows: [Object.assign({}, ROW, { status: 'cancelled' })] });
  assert.equal(call(c).result, 'cancelled'); assert.equal(c.sent.length, 0);
});
test('名前が読めない時はスタッフIDで送る・グループ未設定なら送らない', () => {
  let c = makeCtx({ staff: null }); assert.equal(call(c).result, 'sent'); assert.ok(c.sent[0].text.includes('👤 STAFF-901\n'));
  c = makeCtx({ group: '' }); assert.equal(call(c).ok, false); assert.equal(c.sent.length, 0);
});
test('名前: 本人の通行証で名鑑が読めなくても、スタッフマスターの名前が出る', () => {
  const c = makeCtx({ staff: [], master: [{ staffId: 'STAFF-901', nameJp: 'テスト花子', nameEn: 'Hanako' }] }); call(c);
  assert.ok(c.sent[0].text.includes('👤 テスト花子（STAFF-901）'));
});
test('名前: マスターに無い・読めない時は名鑑、どちらも無ければ番号だけで必ず送る', () => {
  const a = makeCtx({ masterError: true }); call(a); assert.ok(a.sent[0].text.includes('👤 テスト太郎（STAFF-901）'));
  const b = makeCtx({ staff: [], masterError: true }); assert.equal(call(b).result, 'sent'); assert.ok(b.sent[0].text.includes('👤 STAFF-901\n'));
});
