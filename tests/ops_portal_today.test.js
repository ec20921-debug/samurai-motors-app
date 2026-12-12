/**
 * v7-operations: 日本側の入口の「今日」（PortalToday.gs・2026-11-22）
 *
 * 実行: node --test "tests/*.test.js"
 *
 * PortalToday.gs だけを Node の vm に読み込み、Supabase への問い合わせ・シート・日報の欄はスタブ（本番には触れない）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const OPS = path.join(__dirname, '..', 'v7-operations');
const TOKEN = 'eyJ' + 'a'.repeat(120) + '.' + 'b'.repeat(200) + '.' + 'c'.repeat(43);
const APIKEY = 'eyJ' + 'k'.repeat(100);

function makeCtx(opts) {
  opts = Object.assign({ role: 'admin', status: 200 }, opts || {});
  const cacheStore = {}; const fetches = [];
  const ctx = {
    console, Logger: { log: () => {} }, OPS_TZ: 'Asia/Phnom_Penh',
    Utilities: {
      formatDate: (d, tz, f) => (f === 'H:mm' ? '18:30' : '2026-11-22'),
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, text) => Array.from(require('node:crypto').createHash('sha256').update(text, 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b))
    },
    CacheService: { getScriptCache: () => ({ get: (k) => (k in cacheStore ? cacheStore[k] : null), put: (k, v) => { cacheStore[k] = v; } }) },
    UrlFetchApp: { fetch: (url, o) => {
      fetches.push({ url, headers: o.headers });
      if (opts.throws) throw new Error('network');
      return { getResponseCode: () => opts.status, getContentText: () => JSON.stringify(opts.status === 200 ? opts.role : { message: 'JWT expired' }) };
    } },
    getSheetTz_: () => 'Asia/Phnom_Penh',
    formatTimeCell_: (c) => String(c || ''),
    getAllRows: () => [
      { '日付': '2026-11-21', '氏名(JP)': 'ロン', '出勤時刻': '7:50', '退勤時刻': '18:00' },
      { '日付': '2026-11-22', '氏名(JP)': 'ロン', '出勤時刻': '7:55', '退勤時刻': '18:03' },
      { '日付': '2026-11-22', '氏名(JP)': 'ナビン', '出勤時刻': '7:02', '退勤時刻': '' }
    ],
    buildSalesSection_: () => '💰 <b>本日の売上</b>\n　合計: <b>$42.00</b>\n　ジョブ: 3件（完了 3 / キャンセル 0）',
    buildOsoujiSection_: () => '🧹 <b>そうじ</b>（Navin）11/11 か所・42分・6:45〜7:27',
    buildNihongoSection_: () => '📚 <b>日本語</b>（ナビン）\n　きのう：22分・48問\n　今日（ここまで）：まだ'
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(OPS, 'PortalToday.gs'), 'utf8'), ctx, { filename: 'PortalToday.gs' });
  return { ctx, fetches, cacheStore };
}
const plain = (o) => JSON.parse(JSON.stringify(o));
const titles = (r) => plain(r).cards.map((c) => c.title);

test('全部・経営 → 売上も出る／メンバー → 売上は出ない', () => {
  for (const role of ['admin', 'exec']) {
    const r = makeCtx({ role }).ctx.portalToday_({ token: TOKEN, apikey: APIKEY });
    assert.equal(r.ok, true);
    assert.deepEqual(titles(r), ['売上', '出勤', 'そうじ', '日本語']);
    assert.deepEqual(plain(r).cards[0].lines, ['合計: $42.00', 'ジョブ: 3件（完了 3 / キャンセル 0）']);
  }
  const m = makeCtx({ role: 'member' }).ctx.portalToday_({ token: TOKEN, apikey: APIKEY });
  assert.deepEqual(titles(m), ['出勤', 'そうじ', '日本語']);
  assert.ok(!JSON.stringify(plain(m)).includes('42.00'));
});

test('出勤は今日の分だけ・タグは外す', () => {
  const r = plain(makeCtx().ctx.portalToday_({ token: TOKEN, apikey: APIKEY }));
  assert.deepEqual(r.cards[1].lines, ['ロン　7:55〜18:03', 'ナビン　7:02〜']);
  assert.deepEqual(r.cards[2].lines, ['（Navin）11/11 か所・42分・6:45〜7:27']);
  assert.ok(!JSON.stringify(r).includes('<b>'));
});

test('現場スタッフ・通行証が無効・形がおかしい → 何も出さない', () => {
  assert.deepEqual(plain(makeCtx({ role: 'staff' }).ctx.portalToday_({ token: TOKEN, apikey: APIKEY })), { ok: false, error: 'FORBIDDEN' });
  assert.deepEqual(plain(makeCtx({ status: 401 }).ctx.portalToday_({ token: TOKEN, apikey: APIKEY })), { ok: false, error: 'FORBIDDEN' });
  assert.deepEqual(plain(makeCtx({ role: 'owner' }).ctx.portalToday_({ token: TOKEN, apikey: APIKEY })), { ok: false, error: 'FORBIDDEN' });
  const bad = makeCtx();
  assert.equal(bad.ctx.portalToday_({ token: 'short', apikey: APIKEY }).error, 'FORBIDDEN');
  assert.equal(bad.ctx.portalToday_({ token: TOKEN + ' x', apikey: APIKEY }).error, 'FORBIDDEN');
  assert.equal(bad.ctx.portalToday_({}).error, 'FORBIDDEN');
  assert.equal(bad.fetches.length, 0, '形がおかしい時は問い合わせもしない');
});

test('問い合わせ先は決まった宛先だけ・役割と数字はキャッシュ・通行証は保存しない', () => {
  const { ctx, fetches, cacheStore } = makeCtx();
  ctx.portalToday_({ token: TOKEN, apikey: APIKEY, url: 'https://evil.example' });
  ctx.portalToday_({ token: TOKEN, apikey: APIKEY });
  assert.equal(fetches.length, 1);
  assert.equal(fetches[0].url, 'https://vavtrzewmldmpwmtogef.supabase.co/rest/v1/rpc/my_role');
  assert.equal(fetches[0].headers.Authorization, 'Bearer ' + TOKEN);
  assert.ok(!JSON.stringify(cacheStore).includes(TOKEN) && !Object.keys(cacheStore).join().includes(TOKEN.slice(0, 30)));
});

test('通信の失敗はキャッシュしない（次にもう一度確かめる）・欄が読めなくても全体は返す', () => {
  const a = makeCtx({ throws: true });
  assert.equal(a.ctx.portalToday_({ token: TOKEN, apikey: APIKEY }).error, 'FORBIDDEN');
  assert.equal(Object.keys(a.cacheStore).length, 0);
  const b = makeCtx();
  b.ctx.buildSalesSection_ = () => { throw new Error('sheet down'); };
  const r = plain(b.ctx.portalToday_({ token: TOKEN, apikey: APIKEY }));
  assert.deepEqual(r.cards[0].lines, ['読めませんでした']);
  assert.equal(r.cards.length, 4);
});

// ---------- 2026-12-09: 入金待ち・在庫（入口のいちばん上の「対応が必要」） ----------
function withAlerts(opts) {
  const m = makeCtx(opts);
  const c = m.ctx;
  c.paymentWaitMd_ = (s) => { const x = String(s || '').match(/^\d{4}-(\d{2})-(\d{2})/); return x ? Number(x[1]) + '/' + Number(x[2]) : ''; };
  c.paymentWaitUsd_ = (n) => String(Math.round(n)) + '$';
  c.readPaymentWaitData_ = () => ({ groups: (opts && opts.groups) || [
    { name: 'LUXE Auto', count: 3, amount: 30, from: '2026-12-03', to: '2026-12-08' },
    { name: '個人のお客様（Bot 予約）', count: 1, amount: 15, from: '2026-12-07', to: '2026-12-07' }
  ], memos: [], tz: 'Asia/Phnom_Penh' });
  c.readInventoryStatus_ = () => ((opts && opts.inv) || { low: [{ name: 'マイクロファイバー', count: 2, unit: '枚', line: 5 }], countedThisWeek: true, total: 12 });
  c.readInventoryItems_ = () => ({ items: [{ id: 'INV-001', name: 'マイクロファイバー', photo: 'https://example.com/a.jpg', count: 2, unit: '枚', line: 5, low: true, counted: '2026-12-05' }], lastCounted: '2026-12-05', countedThisWeek: true });
  return m;
}

test('入金待ちは全部・経営だけ赤で出る／メンバーには出ない（在庫は全員）', () => {
  const a = plain(withAlerts({ role: 'admin' }).ctx.portalToday_({ token: TOKEN, apikey: APIKEY }));
  assert.deepEqual(a.alerts.map((x) => x.key), ['payment', 'inventory']);
  assert.equal(a.alerts[0].tone, 'alert');
  assert.equal(a.alerts[0].summary, '4台・45$');
  assert.deepEqual(a.alerts[0].lines, ['LUXE Auto　3台・30$（12/3〜12/8）', '個人のお客様（Bot 予約）　1台・15$（12/7）']);
  assert.equal(a.alerts[1].tone, 'alert');
  assert.equal(a.alerts[1].summary, '少ない 1品目');
  assert.equal(a.alerts[1].href, '#/inventory');
  const m = plain(withAlerts({ role: 'member' }).ctx.portalToday_({ token: TOKEN, apikey: APIKEY }));
  assert.deepEqual(m.alerts.map((x) => x.key), ['inventory']);
  assert.ok(!JSON.stringify(m).includes('LUXE'));
});

test('入金待ちゼロ → ok・在庫が足りて数えてある → ok／まだ数えていない → warn', () => {
  const r = plain(withAlerts({ groups: [], inv: { low: [], countedThisWeek: true, total: 12 } }).ctx.portalToday_({ token: TOKEN, apikey: APIKEY }));
  assert.deepEqual(r.alerts.map((x) => [x.tone, x.summary]), [['ok', 'なし'], ['ok', '少ない品目なし']]);
  const w = plain(withAlerts({ groups: [], inv: { low: [], countedThisWeek: false, total: 12 } }).ctx.portalToday_({ token: TOKEN, apikey: APIKEY }));
  assert.deepEqual(w.alerts[1].tone, 'warn');
});

test('入金待ち・在庫が読めなくても入口全体は返す（読めませんでした）', () => {
  const m = withAlerts();
  m.ctx.readPaymentWaitData_ = () => { throw new Error('sheet down'); };
  m.ctx.readInventoryStatus_ = () => { throw new Error('sheet down'); };
  const r = plain(m.ctx.portalToday_({ token: TOKEN, apikey: APIKEY }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.alerts.map((x) => [x.key, x.tone, x.summary]), [['payment', 'warn', '読めませんでした'], ['inventory', 'warn', '読めませんでした']]);
  assert.equal(r.cards.length, 4);
});

test('在庫の画面: 日本側の全員に返す／現場スタッフ・無効な通行証には返さない', () => {
  for (const role of ['admin', 'exec', 'member']) {
    const r = plain(withAlerts({ role }).ctx.portalInventory_({ token: TOKEN, apikey: APIKEY }));
    assert.equal(r.ok, true);
    assert.equal(r.items[0].name, 'マイクロファイバー');
    assert.equal(r.items[0].low, true);
    assert.equal(r.items[0].photo, 'https://example.com/a.jpg');
  }
  assert.deepEqual(plain(withAlerts({ role: 'staff' }).ctx.portalInventory_({ token: TOKEN, apikey: APIKEY })), { ok: false, error: 'FORBIDDEN' });
  assert.deepEqual(plain(withAlerts({ status: 401 }).ctx.portalInventory_({ token: TOKEN, apikey: APIKEY })), { ok: false, error: 'FORBIDDEN' });
});
