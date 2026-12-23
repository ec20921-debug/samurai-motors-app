/**
 * 勤務Bot: 72時間より前の打刻は今日の分に入れず、管理グループへ回す（AttendanceManager.gs・2026-12-23）
 * 実行: node --test "tests/*.test.js"（本番にはつながない・名前は架空）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'v7-operations', 'AttendanceManager.gs'), 'utf8');
const H = 3600000;
function make(o) {
  o = Object.assign({ sendOk: true, group: '-1', row: ['2026-01-01', 'STAFF-901', '08:00', ''] }, o);
  const log = { sent: [], append: [], update: [] }, cache = {};
  const today = new Date().toISOString().slice(0, 10);
  const headers = ['日付', 'スタッフID', '出勤時刻', '退勤時刻'];
  const rows = o.todayIn ? [[today, 'STAFF-901', '00:01', '']] : [];
  const c = vm.createContext({ console, Logger: { log() {} }, OPS_TZ: 'UTC', BOT_TYPE: { INTERNAL: 'i' }, SHEET_NAMES: { ATTENDANCE: 'a' },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; } }) },
    Utilities: { formatDate: (d, tz, f) => { const s = d.toISOString(); return f === 'yyyy-MM-dd' ? s.slice(0, 10) : f === 'HH:mm' ? s.slice(11, 16) : s.slice(0, 16).replace('T', ' '); } },
    SpreadsheetApp: { openById: () => ({ getSpreadsheetTimeZone: () => 'UTC' }) },
    getConfig: () => ({ adminGroupId: o.group, attendanceTopicId: '5', operationsSpreadsheetId: 'x' }),
    findStaffByChatId: () => ({ staffId: 'STAFF-901', nameJp: 'テスト太郎', chatId: '9' }),
    getHeaders: () => headers, getSheet: () => ({ getLastRow: () => rows.length + 1, getRange: () => ({ getValues: () => rows }) }),
    appendRow: (n, p) => log.append.push(p), updateRow: (n, r, p) => log.update.push(p),
    sendMessage: (b, g, t, op) => { log.sent.push({ t, op }); return { ok: o.sendOk }; } });
  vm.runInContext(SRC, c); c.log = log; return c;
}
const ago = (h) => new Date(Date.now() - h * H).toISOString();
test('73時間前の退勤: 今日の退勤にせず、管理グループへ知らせて ok を返す', () => {
  const c = make({ todayIn: true }), at = ago(73), r = c.punchOut('9', null, { at, clientId: 'c1' });
  assert.equal(r.ok, true); assert.equal(r.status, 'held'); assert.equal(c.log.update.length, 0);
  assert.equal(c.log.sent.length, 1); for (const s of ['テスト太郎', at.slice(0, 16).replace('T', ' '), '退勤', '入れていません']) assert.ok(c.log.sent[0].t.includes(s), s);
  assert.equal(c.log.sent[0].op.message_thread_id, 5);
  assert.equal(c.punchOut('9', null, { at, clientId: 'c1' }).status, 'duplicate'); assert.equal(c.log.sent.length, 1);
});
test('古い出勤も今日の出勤として入れない', () => {
  const c = make(); assert.equal(c.punchIn('9', null, { at: ago(200), clientId: 'c2' }).status, 'held'); assert.equal(c.log.append.length, 0);
});
test('知らせが届かなければ ok にしない（スマホに残る）', () => {
  for (const o of [{ sendOk: false }, { group: '' }]) { const c = make(o), r = c.punchIn('9', null, { at: ago(100), clientId: 'c3' }); assert.equal(r.ok, false); assert.equal(r.error, 'OLD_PUNCH_NOTIFY_FAILED'); }
});
test('71時間前の出勤は今までどおり押した時刻で記録', () => {
  const c = make(), at = ago(71); assert.equal(c.punchIn('9', null, { at, clientId: 'c4' }).ok, true);
  assert.equal(c.log.append[0]['日付'], at.slice(0, 10)); assert.equal(c.log.append[0]['出勤時刻'], at.slice(11, 16));
});
test('時刻なし・読めない時刻は今までどおり受信時刻', () => {
  for (const at of [undefined, 'xxx']) { const c = make(); c.punchIn('9', null, { at, clientId: 'c5' }); assert.equal(c.log.append.length, 1); }
});
