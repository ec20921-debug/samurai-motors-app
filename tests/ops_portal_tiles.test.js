/**
 * v7-operations: 日本側の入口の「タイルの数字」（PortalTiles.gs・2026-12-09）
 *
 * 実行: node --test "tests/*.test.js"
 *
 * PortalToday.gs・PortalTiles.gs・PaymentWaitSection.gs と ExecDashboard.gs の進行状態の読み方だけを Node の vm に読み込む。
 * Supabase への問い合わせ・シートはスタブ（本番には触れない）。名前・金額はすべて架空。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const OPS = path.join(__dirname, '..', 'v7-operations');
const TOKEN = 'eyJ' + 'a'.repeat(120) + '.' + 'b'.repeat(200) + '.' + 'c'.repeat(43);
const APIKEY = 'eyJ' + 'k'.repeat(100);
const TODAY = '2026-12-09';   // 水曜。今週＝12/6〜12/12、先週＝11/29〜12/5

const ROWS = [
  ['B1', '2026-11-20', 30, '作業完了', '清算済み', '', ''],
  ['B2', '2026-11-30', 20, '作業完了', '未清算', '', '客名:Demo Garage｜'],          // 先週・先月・入金待ち
  ['B3', '2026-12-01', 25, '作業完了', '未清算', 35, '客名:Demo Garage｜'],          // 先週・今月・入金待ち（請求額を使う）
  ['B4', '2026-12-07', 15, '作業完了', '清算済み', '', ''],                           // 今週
  ['B5', '2026-12-08', 99, 'キャンセル', '未清算', '', ''],                           // 数えない
  ['B6', '2026-12-09', 10, '作業完了', '未清算', '', '客名:Sample Auto｜'],          // 今日・完了・入金待ち
  ['B7', '2026-12-09', 12, '作業中', '未清算', '', ''],                               // 今日・作業中
  ['B8', '2026-12-09', 8, '予約確定', '未清算', '', ''],
  ['B9', '2026-12-10', 18, '予約確定', '未清算', '', '']                              // 明日
].map((r) => ({ '予約ID': r[0], '予約日': r[1], '料金(USD)': r[2], '進行状態': r[3], '決済状態': r[4], '請求額(USD)': r[5], '管理者メモ': r[6] }));

function makeCtx(opts) {
  opts = Object.assign({ role: 'admin' }, opts || {});
  const cacheStore = {};
  const headers = Object.keys(ROWS[0]);
  const ctx = {
    console, Logger: { log: () => {} }, OPS_TZ: 'Asia/Phnom_Penh',
    Utilities: {
      formatDate: (d, tz, f) => (f === 'H:mm' ? '18:30' : TODAY),
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, text) => Array.from(require('node:crypto').createHash('sha256').update(text, 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b))
    },
    CacheService: { getScriptCache: () => ({ get: (k) => (k in cacheStore ? cacheStore[k] : null), put: (k, v) => { cacheStore[k] = v; } }) },
    UrlFetchApp: { fetch: () => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(opts.role) }) },
    getConfig: () => ({ v7SpreadsheetId: 'x' }),
    SpreadsheetApp: { openById: () => {
      if (opts.sheetDown) throw new Error('sheet down');
      const values = [headers].concat(ROWS.map((r) => headers.map((h) => r[h])));
      return { getSpreadsheetTimeZone: () => 'Asia/Phnom_Penh', getSheetByName: () => ({ getLastRow: () => values.length, getLastColumn: () => headers.length, getRange: () => ({ getValues: () => values }) }) };
    } },
    escapeHtml_: (s) => String(s),
    getSheetTz_: () => 'Asia/Phnom_Penh', formatTimeCell_: (c) => String(c || ''),
    getAllRows: () => [
      { '日付': TODAY, '氏名(JP)': 'テストA', '出勤時刻': '7:55', '退勤時刻': '' },
      { '日付': TODAY, '氏名(JP)': 'テストB', '出勤時刻': '7:02', '退勤時刻': '' }
    ],
    buildOsoujiSection_: () => (opts.noOsouji ? '' : '🧹 <b>そうじ</b>（テストB）11/11 か所・42分・6:45〜7:27')
  };
  vm.createContext(ctx);
  const dash = fs.readFileSync(path.join(OPS, 'ExecDashboard.gs'), 'utf8');
  const from = dash.indexOf('function bookingStatusKey_'), to = dash.indexOf('/** 売上計上対象か');
  assert.ok(from > 0 && to > from);
  vm.runInContext(dash.substring(from, to), ctx);
  ['PaymentWaitSection.gs', 'PortalToday.gs', 'PortalTiles.gs'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(OPS, f), 'utf8'), ctx, { filename: f }));
  return { ctx, cacheStore };
}
const plain = (o) => JSON.parse(JSON.stringify(o));
const call = (opts) => plain(makeCtx(opts).ctx.portalTiles_({ token: TOKEN, apikey: APIKEY }));

test('全部・経営 → お金の数字も出る（日報・ダッシュボードと同じ数え方）', () => {
  for (const role of ['admin', 'exec']) {
    const r = call({ role });
    assert.equal(r.ok, true);
    assert.deepEqual(r.tiles.pay_wait, { v: '65$・3台', s: '11/30 から・2社' });        // 20 + 35（請求額）+ 10
    assert.deepEqual(r.tiles.week_sales, { v: '今週 63$・5台', s: '先週 45$・2台' });   // 15+10+12+8+18 ／ 20+25。キャンセルは除く
    assert.deepEqual(r.tiles.month_sales, { v: '今月 88$・6台', s: '先月 50$・2台' });
    assert.deepEqual(r.tiles.bookings, { v: '今日 3件', s: '明日 1件' });
    assert.deepEqual(r.tiles.jobs, { v: '今日 1台 完了', s: '作業中 1台' });
    assert.deepEqual(r.tiles.attendance, { v: '出勤 2人', s: 'テストA　7:55〜・テストB　7:02〜' });
    assert.deepEqual(r.tiles.osouji, { v: '今日 11/11 か所', s: 'テストB・42分・6:45〜7:27' });
  }
});

test('メンバー → お金の数字は出ない／現場スタッフ → 何も出ない', () => {
  const m = call({ role: 'member' });
  assert.deepEqual(Object.keys(m.tiles).sort(), ['attendance', 'bookings', 'jobs', 'osouji']);
  assert.ok(!JSON.stringify(m).includes('$'));
  assert.deepEqual(call({ role: 'staff' }), { ok: false, error: 'FORBIDDEN' });
  assert.equal(makeCtx().ctx.portalTiles_({}).error, 'FORBIDDEN');
});

test('メンバー用と経営用のキャッシュは別（メンバーに経営の数字が出ない）', () => {
  const { ctx, cacheStore } = makeCtx({ role: 'admin' });
  ctx.portalTiles_({ token: TOKEN, apikey: APIKEY });
  assert.ok(Object.keys(cacheStore).some((k) => k.startsWith('ptl_t_exec_')));
  assert.ok(!Object.keys(cacheStore).some((k) => k.startsWith('ptl_t_member_')));
});

test('予約シートが読めなくても、読めた分は返す・入金待ちが無い時は「なし」', () => {
  const r = call({ sheetDown: true, noOsouji: true });
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.tiles).sort(), ['attendance', 'osouji']);
  assert.deepEqual(r.tiles.osouji, { v: '今日 まだ', s: '' });
  const { ctx } = makeCtx();
  const t = plain(ctx.portalTilesFromBookings_([], 'Asia/Phnom_Penh', TODAY, true));
  assert.deepEqual(t.pay_wait, { v: 'なし', s: '入金待ちはありません' });
  assert.deepEqual(t.week_sales, { v: '今週 0$・0台', s: '先週 0$・0台' });
});

test('窓口（Router）に portal_tiles がつながっている', () => {
  assert.match(fs.readFileSync(path.join(OPS, 'Router.gs'), 'utf8'), /case 'portal_tiles':\s*return jsonOut\(portalTiles_\(body\)\);/);
});
