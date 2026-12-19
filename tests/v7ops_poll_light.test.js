/**
 * v7-operations: 勤務Bot の見回りを軽くする（2026-12-19）
 *
 * 実行: node --test "tests/*.test.js"
 *   - 届いた回は同じ実行の中で処理する／届いていない回は5分に1回だけやり残しを見る
 *   - 古い毎分トリガー processInternalQueue を1回だけ自動で外す（外した回は処理しない）
 *   - FB 週次レポートのシートを開くのは10分に1回だけ
 * シート・Telegram・トリガーはスタブ（本番には触れない）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function boot(opts) {
  opts = opts || {};
  const log = { props: opts.props || {}, cache: opts.cache || {}, handled: [], deleted: [], opened: 0, created: [], fetched: 0, released: 0 };
  const state = { locked: !!opts.locked, minute: opts.minute === undefined ? 3 : opts.minute, updates: opts.updates || [], triggers: opts.triggers || [] };
  const RealDate = Date;
  class FakeDate extends RealDate { getMinutes() { return state.minute; } }
  const ctx = { console, Logger: { log: () => {} }, Date: FakeDate, JSON, Object, String, parseInt, isNaN, Number };
  vm.createContext(ctx);
  ctx.__log = log; ctx.__state = state;
  vm.runInContext(`
    STORAGE_KEYS = { QUEUE_PREFIX: 'queue_', PROCESSED_PREFIX: 'processed_', POLL_OFFSET_PREFIX: 'poll_offset_' };
    BOT_TYPE = { INTERNAL: 'internal' };
    TTL = { PROCESSED_ID: 86400 };
    PropertiesService = { getScriptProperties: function() { return {
      getProperty: function(k) { return __log.props[k] === undefined ? null : __log.props[k]; },
      setProperty: function(k, v) { __log.props[k] = String(v); },
      deleteProperty: function(k) { delete __log.props[k]; },
      getProperties: function() { return Object.assign({}, __log.props); }
    }; } };
    CacheService = { getScriptCache: function() { return {
      get: function(k) { return __log.cache[k] === undefined ? null : __log.cache[k]; },
      put: function(k, v) { __log.cache[k] = v; }
    }; } };
    ScriptApp = {
      getProjectTriggers: function() { return __state.triggers.map(function(fn) { return { getHandlerFunction: function() { return fn; } }; }); },
      deleteTrigger: function(t) { __log.deleted.push(t.getHandlerFunction()); __state.triggers = __state.triggers.filter(function(f) { return f !== t.getHandlerFunction(); }); },
      newTrigger: function(fn) { __log.created.push(fn); const o = { timeBased: function() { return o; }, everyMinutes: function() { return o; }, everyHours: function() { return o; }, create: function() {} }; return o; }
    };
    LockService = { getUserLock: function() { return {
      tryLock: function() { if (__state.locked) return false; __state.locked = true; return true; },
      releaseLock: function() { __state.locked = false; __log.released++; }
    }; } };
    getUpdates = function() { __log.fetched++; return { ok: true, result: __state.updates }; };
    handleInternalBotUpdate = function(u) { if (u.boom) throw new Error('boom'); __log.handled.push(u.update_id); };
    maybeSendDailyReport_ = maybeSendInventoryReminder_ = maybeSendFieldVoiceRelay_ = maybeSendSnsWeekly_ = maybeSendFbWeekly_ =
    maybeSendWeeklySalesReport_ = maybeSendMonthlySalesReport_ = maybeSendTrainingFeedback_ = maybeSendStudyDigest_ =
    maybeSendStudyNightly_ = maybeSendFollowUp_ = function() {};
  `, ctx);
  ['QueueManager.gs', 'BotPoller.gs'].forEach(function (f) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'v7-operations', f), 'utf8'), ctx, { filename: f });
  });
  return { ctx, log, state };
}
const queueKeys = (log) => Object.keys(log.props).filter((k) => k.indexOf('queue_') === 0);

test('届いたメッセージは、同じ実行の中で処理される', () => {
  const { ctx, log } = boot({ updates: [{ update_id: 11 }, { update_id: 12 }], cache: { queue_trigger_gone_v1: '1' } });
  ctx.pollInternalBot();
  assert.deepEqual(log.handled, [11, 12]);
  assert.equal(queueKeys(log).length, 0);
  assert.equal(log.props.poll_offset_internal, '13');
  assert.ok(log.props.processed_11 && log.props.processed_12);
});

test('届いていない回は、5分に1回だけやり残しを処理する', () => {
  const left = { 'queue_1_7': JSON.stringify({ update: { update_id: 7 }, enqueuedAt: 1 }) };
  const a = boot({ minute: 3, props: Object.assign({}, left), cache: { queue_trigger_gone_v1: '1' } });
  a.ctx.pollInternalBot();
  assert.deepEqual(a.log.handled, []);
  assert.equal(queueKeys(a.log).length, 1);
  const b = boot({ minute: 5, props: Object.assign({}, left), cache: { queue_trigger_gone_v1: '1' } });
  b.ctx.pollInternalBot();
  assert.deepEqual(b.log.handled, [7]);
  assert.equal(queueKeys(b.log).length, 0);
});

test('失敗したメッセージは残り、ほかは処理される', () => {
  const { ctx, log } = boot({ updates: [{ update_id: 21, boom: true }, { update_id: 22 }], cache: { queue_trigger_gone_v1: '1' } });
  ctx.pollInternalBot();
  assert.deepEqual(log.handled, [22]);
  assert.equal(queueKeys(log).length, 1);
  assert.equal(log.props.processed_21, undefined);
});

test('同じメッセージは2回処理しない', () => {
  const { ctx, log } = boot({ updates: [{ update_id: 31 }], props: { processed_31: '1' }, cache: { queue_trigger_gone_v1: '1' } });
  ctx.pollInternalBot();
  assert.deepEqual(log.handled, []);
  assert.equal(queueKeys(log).length, 0);
});

test('古い毎分トリガーを1回だけ外す（届いた分はその回に処理する）', () => {
  const { ctx, log, state } = boot({ minute: 3, updates: [{ update_id: 41 }], triggers: ['pollInternalBot', 'processInternalQueue', 'cleanupOldProcessedIds'] });
  ctx.pollInternalBot();
  assert.deepEqual(log.deleted, ['processInternalQueue']);
  assert.deepEqual(state.triggers, ['pollInternalBot', 'cleanupOldProcessedIds']);
  assert.deepEqual(log.handled, [41]);
  state.updates = []; state.minute = 5;
  ctx.pollInternalBot();
  assert.deepEqual(log.deleted, ['processInternalQueue']);
});

test('前の回がまだ動いている時は、受け取りも処理もしない（二重処理の防止）', () => {
  const { ctx, log, state } = boot({ locked: true, minute: 5, updates: [{ update_id: 51 }], props: { 'queue_1_7': JSON.stringify({ update: { update_id: 7 }, enqueuedAt: 1 }) }, cache: { queue_trigger_gone_v1: '1' } });
  ctx.pollInternalBot();
  assert.equal(log.fetched, 0);
  assert.deepEqual(log.handled, []);
  assert.equal(log.props.poll_offset_internal, undefined);
  ctx.processInternalQueue();   // 古いトリガーや手動の入口も同じロックで見送る
  assert.deepEqual(log.handled, []);
  state.locked = false;
  ctx.pollInternalBot();
  assert.deepEqual(log.handled.slice().sort(), [51, 7]);   // 順番はキーの並び次第（試験用の短いキーのため）
});

test('処理の途中で例外が出てもロックは返す', () => {
  const { ctx, log, state } = boot({ updates: [{ update_id: 61 }], cache: { queue_trigger_gone_v1: '1' } });
  ctx.enqueueInternalUpdate = function () { throw new Error('x'); };
  ctx.pollInternalBot();
  assert.equal(state.locked, false);
  ctx.getUpdates = function () { throw new Error('net'); };
  assert.throws(() => ctx.pollInternalBot());
  assert.equal(state.locked, false);
});

test('トリガーの確認は印がある間はしない（毎分トリガー一覧を読まない）', () => {
  const { ctx, log } = boot({ updates: [], triggers: ['processInternalQueue'], cache: { queue_trigger_gone_v1: '1' } });
  ctx.pollInternalBot();
  assert.deepEqual(log.deleted, []);
});

test('トリガーの作り直しでは processInternalQueue を作らない', () => {
  const { ctx, log } = boot({});
  ctx.setupInternalBotTriggers();
  assert.deepEqual(log.created, ['pollInternalBot', 'cleanupOldProcessedIds']);
});

test('FB 週次レポートのシートを開くのは10分に1回だけ', () => {
  const opened = [];
  const run = (minute) => {
    const RealDate = Date;
    class FakeDate extends RealDate { getMinutes() { return minute; } }
    const ctx = { console, Logger: { log: () => {} }, Date: FakeDate, String, Number };
    vm.createContext(ctx);
    ctx.__opened = opened;
    vm.runInContext(`
      getConfig = function() { return { adminDailyReportThreadId: '5', adminGroupId: '-1' }; };
      SpreadsheetApp = { openById: function() { __opened.push(${minute}); return { getSheetByName: function() { return null; } }; } };
      Utilities = { formatDate: function() { return '1'; } };
    `, ctx);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'v7-operations', 'SnsWeeklyReport.gs'), 'utf8'), ctx, { filename: 'SnsWeeklyReport.gs' });
    ctx.maybeSendFbWeekly_();
  };
  [0, 1, 9, 10, 17, 30, 59].forEach(run);
  assert.deepEqual(opened, [0, 10, 30]);
});
