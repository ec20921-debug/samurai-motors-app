/**
 * v7-operations: 営業ボードの毎時の更新で、中身が同じタブは消さない・書かない（ScoutBoard.gs scoutBoardWriteTab_・2026-12-19）
 *
 * 実行: node --test "tests/*.test.js"
 *
 *   - 毎時の更新（scoutBoardTick）: 書く中身が前と同じタブは消さない・書かない。「📅 今日」は最終更新の時刻の1セルだけ書く
 *   - 飛ばした結果のボードは、全部書き直したボードとセルの中身が同じ
 *   - 中身が変わったタブだけ書き直す。指紋が消えたら（6時間）同じでも書き直す
 *   - タブが消された・空にされた時は、指紋が同じでも書き直す
 *   - エディタから scoutBoardRefresh() を実行した時は、今までどおり全部書き直す
 *   - 書いている途中で失敗したタブは、次の回にまた書く。CacheService が使えない時は毎回書く
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const SRC_DIR = process.env.OPS_BOARD_SRC_DIR || path.join(__dirname, '..', 'v7-operations');
const BOARD_SRC = process.env.OPS_BOARD_FILE || path.join(SRC_DIR, 'ScoutBoard.gs');
const TABS = ['today', 'shops', 'recent', 'weekly', 'links', 'pIndiv', 'pShop', 'pFacility', 'pResidence', 'pRestaurant'];

/** セルの中身まで覚えるにせもののボード */
function fakeBoard(id) {
  const sheets = {};
  const mk = (name) => {
    const s = { name, cells: {}, clears: 0, valueWrites: 0, failOnWrite: false };
    const range = (r, c) => {
      const rg = new Proxy({}, { get: (t, k) => {
        if (k === 'setValues') return (v) => {
          if (s.failOnWrite) throw new Error('write failed');
          s.valueWrites++;
          v.forEach((row, i) => row.forEach((x, j) => { s.cells[(r + i) + ',' + (c + j)] = x; }));
          return rg;
        };
        if (k === 'setValue') return (v) => { s.valueWrites++; s.cells[r + ',' + c] = v; return rg; };
        return () => rg;
      } });
      return rg;
    };
    s.api = { getFilter: () => null, clear: () => { s.clears++; s.cells = {}; }, getRange: range,
      setColumnWidth: () => {}, setFrozenRows: () => {}, setFrozenColumns: () => {}, setRowHeightsForced: () => {},
      getMaxRows: () => 1000,
      getLastRow: () => Object.keys(s.cells).reduce((m, k) => Math.max(m, Number(k.split(',')[0])), 0) };
    return s;
  };
  return {
    sheets,
    board: {
      getId: () => id,
      getSheetByName: (n) => (sheets[n] ? sheets[n].api : null),
      insertSheet: (n) => { sheets[n] = mk(n); return sheets[n].api; }
    },
    drop: (n) => { delete sheets[n]; }
  };
}

function load(opts) {
  opts = Object.assign({ cacheDown: false }, opts || {});
  const st = { hour: 10, stamp: '2026-12-01 10:00', cache: {}, ttl: {}, fb: fakeBoard('BOARD_TEST_1'),
    data: null, items: null };
  const ctx = {
    console, Logger: { log: () => {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k === 'SCOUT_BOARD_SPREADSHEET_ID' ? 'BOARD_TEST_1' : null) }) },
    SpreadsheetApp: { openById: () => st.fb.board, WrapStrategy: { WRAP: 'WRAP', OVERFLOW: 'OVERFLOW', CLIP: 'CLIP' } },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    CacheService: {
      getScriptCache: () => {
        if (opts.cacheDown) throw new Error('cache down');
        return { get: (k) => st.cache[k] || null, put: (k, v, ttl) => { st.cache[k] = String(v); st.ttl[k] = ttl; },
                 remove: (k) => { delete st.cache[k]; } };
      }
    },
    Utilities: {
      formatDate: (d, tz, fmt) => (fmt === 'H' ? String(st.hour) : fmt === 'yyyy-MM-dd HH:mm' ? st.stamp : '2026-11-01'),
      computeDigest: (alg, s) => Array.from(crypto.createHash('sha256').update(s, 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b)),
      base64EncodeWebSafe: (bytes) => Buffer.from(bytes.map((b) => (b + 256) % 256)).toString('base64url'),
      DigestAlgorithm: { SHA_256: 'SHA_256' }, Charset: { UTF_8: 'UTF_8' }
    },
    safeCellValue_: (v) => v,
    SALESLOG_UNVISITED: '未訪問',
    SALESLOG_REACTION_LABELS: { A: 'デモ決定', B: '興味あり', C: '保留', D: '断り' },
    visitMemoWithoutNotes_: (memo) => String(memo || ''),   // 本番の版の ScoutBoard が使う（main の版は使わない）
    formatSalesLogDateCell_: (v) => String(v || ''),
    parsePercentCell_: (v) => ((v === '' || v == null) ? null : Number(v)),
    COMMISSION_DEFAULT_RATE: 30
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(BOARD_SRC, 'utf8'), ctx, { filename: 'ScoutBoard.gs' });
  ['PartnerLangOps.gs', 'IndividualPartnerOps.gs', 'ScoutBoardShopLinks.gs'].forEach((f) =>
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'v7-operations', f), 'utf8'), ctx, { filename: f }));

  // データは架空（シートは読まない）
  const shop = (id, name, extra) => Object.assign({ shopId: id, shopName: name, shopTypes: ['整備・修理'], lat: 11.5, lng: 104.9,
    ownerName: '', phone: '', lastReaction: 'B', status: '営業中', visitCount: 1, firstVisit: '2026-11-20', lastVisit: '2026-11-20',
    memo: '', tier: '', address: '', lastMemo: 'test memo', nextAction: 'call', nextDue: '2026-11-30', potential: '', potentialMine: '' }, extra || {});
  st.data = {
    shops: [shop('T1', 'Test Garage One'), shop('T2', 'Test Garage Two', { nextDue: '', status: '未訪問' })],
    visits: [{ visitId: 'V1', shopId: 'T1', datetime: '2026-11-20 09:00', reaction: 'B', memo: 'first visit', nextAction: 'call', nextDue: '2026-11-30', shopName: 'Test Garage One' }],
    notes: [{ datetime: '2026-11-21 10:00', shopId: 'T1', shopName: 'Test Garage One', staff: 'Tester', text: 'note text' }],
    hearings: [], firstVisit: { T1: '2026-11-20 09:00' }, today: '2026-12-01'
  };
  const item = (id, name, kind, cat) => ({ id, name, kind, cat, pay: 'pay-' + kind, shop: { '店名': name },
    cells: [0, name, 'https://example.invalid/qr-' + id, '✅'], link: {}, linked: true, rate: 30, qr: 'https://example.invalid/qr-' + id,
    scanned: 0, opened: 0, booked: 0, done: 0, sales: 0, share: 0 });
  st.items = [item('T1', 'Test Garage One', 'shop', '車屋'), item('T3', 'Test Partner Person', 'individual', '個人')];
  vm.runInContext('scoutBoardWritePartnerTypes_ = function() {}; scoutLinksFlyerSends_ = function() { return {}; };', ctx);
  ctx.__st = st;
  vm.runInContext('scoutBoardData_ = function() { const d = JSON.parse(JSON.stringify(__st.data)); d.shopById = {};' +
    ' d.shops.forEach(function(s) { d.shopById[s.shopId] = s; }); return d; };' +
    'scoutLinksRows_ = function() { return JSON.parse(JSON.stringify(__st.items)); };', ctx);
  const name = (k) => vm.runInContext('SCOUT_BOARD_TABS[' + JSON.stringify(k) + ']', ctx);
  const sheet = (k) => st.fb.sheets[name(k)];
  const snap = () => { const o = {}; TABS.forEach((k) => { o[k] = sheet(k) ? Object.assign({}, sheet(k).cells) : null; }); return o; };
  const counts = () => { const o = {}; TABS.forEach((k) => { o[k] = sheet(k) ? sheet(k).clears : -1; }); return o; };
  return { ctx, st, name, sheet, snap, counts };
}

/** 同じデータ・同じ時刻で、まっさらなボードに全部書いた時のセル（＝今までの動きの結果） */
function fullRewrite(st0) {
  const f = load();
  f.st.data = JSON.parse(JSON.stringify(st0.data)); f.st.items = JSON.parse(JSON.stringify(st0.items)); f.st.stamp = st0.stamp;
  f.ctx.scoutBoardRefresh();
  return f.snap();
}

test('1回目は全部のタブを書く。2回目（中身が同じ）は消さない・書かない。今日タブは時刻の1セルだけ', () => {
  const t = load();
  t.ctx.scoutBoardTick();
  TABS.forEach((k) => { assert.equal(t.sheet(k).clears, 1, k); assert.equal(t.st.ttl['scout_board_fp_BOARD_TEST_1_' + k], 21600, k); });
  assert.deepEqual(t.snap(), fullRewrite(t.st));
  const writes = {}; TABS.forEach((k) => { writes[k] = t.sheet(k).valueWrites; });

  t.st.stamp = '2026-12-01 11:00';
  t.ctx.scoutBoardTick();
  TABS.forEach((k) => {
    assert.equal(t.sheet(k).clears, 1, k + ' は消さない');
    assert.equal(t.sheet(k).valueWrites, writes[k] + (k === 'today' ? 1 : 0), k + ' は書かない');
  });
  assert.match(t.sheet('today').cells['2,1'], /^最終更新 2026-12-01 11:00/);
  assert.deepEqual(t.snap(), fullRewrite(t.st));   // 飛ばした結果 ＝ 全部書き直した結果
});

test('中身が変わったタブだけ書き直す。結果は全部書き直した時と同じ', () => {
  const t = load();
  t.ctx.scoutBoardTick();
  t.st.data.notes.push({ datetime: '2026-12-01 10:30', shopId: 'T2', shopName: 'Test Garage Two', staff: 'Tester', text: 'new note' });
  t.st.stamp = '2026-12-01 11:00';
  t.ctx.scoutBoardTick();
  const c = t.counts();
  assert.equal(c.recent, 2);    // メモが増えた
  assert.equal(c.weekly, 2);    // 週ごとのメモの数
  assert.equal(c.today, 2);     // 今日のメモの数
  assert.equal(c.shops, 1);     // お店一覧は同じ（この見本では lastMemo を変えていない）
  ['links', 'pIndiv', 'pShop', 'pFacility', 'pResidence', 'pRestaurant'].forEach((k) => assert.equal(c[k], 1, k));
  assert.deepEqual(t.snap(), fullRewrite(t.st));

  t.st.items[0].cells[3] = '⏳';   // 提携店の連携の状態が変わった
  t.st.stamp = '2026-12-01 12:00';
  t.ctx.scoutBoardTick();
  const c2 = t.counts();
  assert.equal(c2.links, 2);
  assert.equal(c2.pShop, 2);
  assert.equal(c2.pIndiv, 1);
  assert.equal(c2.recent, 2);
  assert.deepEqual(t.snap(), fullRewrite(t.st));
});

test('店が減った時も、そのタブは書き直されて古い行が残らない', () => {
  const t = load();
  t.ctx.scoutBoardTick();
  t.st.data.shops.pop();
  t.ctx.scoutBoardTick();
  assert.equal(t.counts().shops, 2);
  assert.deepEqual(t.snap(), fullRewrite(t.st));
  assert.ok(!JSON.stringify(t.sheet('shops').cells).includes('Test Garage Two'));
});

test('指紋が消えたら（6時間）、同じ中身でも全部書き直す', () => {
  const t = load();
  t.ctx.scoutBoardTick();
  t.st.cache = {};
  t.ctx.scoutBoardTick();
  TABS.forEach((k) => assert.equal(t.sheet(k).clears, 2, k));
});

test('タブが消された・空にされた時は、指紋が同じでも書き直す', () => {
  const t = load();
  t.ctx.scoutBoardTick();
  t.st.fb.drop(t.name('weekly'));       // タブごと消された
  t.sheet('shops').cells = {};          // 中身を全部消された
  t.ctx.scoutBoardTick();
  assert.equal(t.sheet('weekly').clears, 1);   // 作り直したタブに1回書いた
  assert.equal(t.sheet('shops').clears, 2);
  assert.equal(t.sheet('recent').clears, 1);
  assert.deepEqual(t.snap(), fullRewrite(t.st));
});

test('エディタから scoutBoardRefresh() を実行した時は、同じ中身でも全部書き直す（今までどおり）', () => {
  const t = load();
  t.ctx.scoutBoardTick();
  t.ctx.scoutBoardRefresh();
  TABS.forEach((k) => assert.equal(t.sheet(k).clears, 2, k));
  t.ctx.scoutBoardTick();               // そのあとの毎時の更新は、また飛ばす
  TABS.forEach((k) => assert.equal(t.sheet(k).clears, 2, k));
});

test('書いている途中で失敗したタブは「同じ」と覚えない → 次の回にまた書く', () => {
  const t = load();
  t.ctx.scoutBoardTick();
  t.st.items[0].cells[3] = '⏳';
  t.sheet('pShop').failOnWrite = true;
  t.ctx.scoutBoardTick();               // pShop は消したあと書けずに失敗（ほかのタブは続く）
  assert.equal(t.st.cache['scout_board_fp_BOARD_TEST_1_pShop'], undefined);
  assert.equal(t.sheet('links').clears, 2);
  t.sheet('pShop').failOnWrite = false;
  t.ctx.scoutBoardTick();
  assert.equal(t.sheet('pShop').clears, 3);
  assert.deepEqual(t.snap(), fullRewrite(t.st));
});

test('書き方の関数が変わった時（列の幅・色をコードで変えた）は、値が同じでも書き直す', () => {
  const t = load();
  const run = (code) => vm.runInContext(code, t.ctx);
  run('var __n = 0; var __b = SpreadsheetApp.openById("x");');
  run('_scoutBoardSkipSame_ = true; scoutBoardWriteTab_(__b, "weekly", [["a"]], function(sh) { __n++; sh.getRange(1, 1).setValue("a"); sh.setColumnWidth(1, 100); });');
  run('scoutBoardWriteTab_(__b, "weekly", [["a"]], function(sh) { __n++; sh.getRange(1, 1).setValue("a"); sh.setColumnWidth(1, 100); });');
  assert.equal(run('__n'), 1);   // 値も書き方も同じ → 書かない
  run('scoutBoardWriteTab_(__b, "weekly", [["a"]], function(sh) { __n++; sh.getRange(1, 1).setValue("a"); sh.setColumnWidth(1, 240); });');
  assert.equal(run('__n'), 2);   // 幅だけ変えた → 書き直す
});

test('CacheService が使えない時は毎回書く（前と同じ動き）', () => {
  const t = load({ cacheDown: true });
  t.ctx.scoutBoardTick();
  t.ctx.scoutBoardTick();
  TABS.forEach((k) => assert.equal(t.sheet(k).clears, 2, k));
});

test('夜（22時〜6時）は今までどおり何もしない', () => {
  const t = load();
  t.st.hour = 23;
  t.ctx.scoutBoardTick();
  assert.deepEqual(Object.keys(t.st.fb.sheets), []);
});
