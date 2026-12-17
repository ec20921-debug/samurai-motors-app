/**
 * v7-operations: 店のメモ・ヒアリングメモを、その日の訪問の行（営業ログ）にも残す（2026-12-17）
 * 実行: node --test "tests/*.test.js" ／ シートはメモリ上の表。店名・番号は架空（本番には触れない）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const OPS = path.join(__dirname, '..', 'v7-operations');

// 「0 で始まる数字は、書式がテキストでないと 0 が落ちる」まで本物のシートと同じ動きにした表
function sheet(headers) {
  const rows = [headers.slice()], text = {};
  const put = (r, c, v) => {
    while (rows.length < r) rows.push(headers.map(() => ''));
    if (typeof v === 'string' && /^'/.test(v)) v = v.slice(1);
    else if (typeof v === 'string' && /^0\d+$/.test(v) && !text[r + ',' + c]) v = Number(v);
    rows[r - 1][c - 1] = v;
  };
  return {
    rows, appendRow: (a) => { const r = rows.length + 1; a.forEach((v, i) => put(r, i + 1, v)); },
    getLastRow: () => rows.length, getLastColumn: () => headers.length,
    getRange: (r, c, n, w) => ({
      setNumberFormat(f) { text[r + ',' + c] = f === '@'; return this; }, setValue(v) { put(r, c, v); return this; },
      getValues: () => rows.slice(r - 1, r - 1 + (n || 1)).map((x) => x.slice(c - 1, c - 1 + (w || 1)))
    }),
    obj: (i) => Object.fromEntries(headers.map((h, k) => [h, rows[i][k]]))
  };
}

function make() {
  const cache = {}, st = { now: '2026-12-17 12:00', n: 0 };
  const ctx = {
    console, Logger: { log: (m) => { if (/⚠️/.test(m)) st.warn = m; } },
    Utilities: { getUuid: () => 'uuid' + (++st.n) + '-xxxx' },
    CacheService: { getScriptCache: () => ({ get: (k) => (k in cache ? cache[k] : null), put: (k, v) => { cache[k] = v; }, remove: (k) => { delete cache[k]; } }) },
    LockService: {}, SpreadsheetApp: {}, getConfig: () => ({})
  };
  vm.createContext(ctx);
  for (const f of ['SheetHelpers.gs', 'SalesLogManager.gs', 'SalesHearingManager.gs']) vm.runInContext(fs.readFileSync(path.join(OPS, f), 'utf8'), ctx, { filename: f });
  const log = sheet(['visit_id', '日時', '緯度', '経度', '緯度経度結合', 'オーナー名', '電話', '反応', '反応内容', '店名', 'メモ', '最終更新日時', 'shop_id', '次にやること', '期日', 'client_id', '反応の履歴']);
  const shops = sheet(['shop_id', '店名', '業種', '緯度', '経度', '緯度経度結合', 'オーナー名', '電話', 'Facebook', '最新反応', '最新反応内容', 'ステータス', '訪問回数', '初回訪問日', '最終訪問日', 'メモ']);
  const notes = sheet(['note_id', '日時', 'shop_id', '店名', '記録者', '内容', 'visit_id', '緯度', '経度', 'client_id']);
  Object.assign(ctx, {
    findStaffByChatId: () => ({ nameJp: 'テスト' }), generateDateTimeId: (p) => p + '-' + (++st.n), salesLogNow_: () => st.now,
    formatSalesLogDateCell_: (v) => String(v || ''), getSalesLogSheet_: () => log, getShopSheet_: () => shops, getNotesSheet_: () => notes, salesNotesForShop_: () => [],
    getSheetHeaders_: (s) => s.rows[0], readSheetObjects_: (s) => s.rows.slice(1).map((r, i) => ({ row: i + 2, obj: Object.fromEntries(s.rows[0].map((h, k) => [h, r[k]])) }))
  });
  const save = (id, memo, o) => ctx.salesLogShopUpdate('1', id, Object.assign({ shopName: 'Demo Auto', shopTypes: [], ownerName: 'Demo Owner', phone: '099000111', facebook: '', memo }, o));
  return { ctx, st, log, shops, notes, save };
}

test('訪問のあとに店のメモを書く → 営業ログの同じ行に、メモ・オーナー名・電話（先頭の 0 つき）が入る', () => {
  const t = make(), v = t.ctx.salesLogCreate('1', { shopName: 'Demo Auto', reaction: 'A' });
  assert.equal(v.ok, true);
  assert.equal(t.save(v.shopId, 'オーナーは日本語が話せる').ok, true);
  const r = t.log.obj(1);
  assert.deepEqual([r['メモ'], r['オーナー名'], r['電話'], r['反応']], ['オーナーは日本語が話せる', 'Demo Owner', '099000111', 'A']);
  assert.equal(t.shops.obj(1)['電話'], '099000111');
  t.save(v.shopId, 'オーナーは日本語が話せる');                       // 同じまま保存
  t.save(v.shopId, 'オーナーは日本語を話す');                         // 書き直し
  assert.equal(t.log.obj(1)['メモ'], 'オーナーは日本語を話す');
  t.save(v.shopId, '');                                                // 店のメモを消しても、訪問の記録は残る
  assert.equal(t.log.obj(1)['メモ'], 'オーナーは日本語を話す');
  assert.equal(t.st.warn, undefined);
});

test('ヒアリングメモ → 営業ログにも足し、visit_id が付く。店のメモと同じ文なら二重にしない。送り直しでも増えない', () => {
  const t = make(), v = t.ctx.salesLogCreate('1', { shopName: 'Demo Auto' });
  t.save(v.shopId, '社長は不在');
  assert.equal(t.ctx.salesNoteCreate('1', { shopId: v.shopId, texts: ['社長は不在'], clientId: 'c1' }).added, 1);
  assert.equal(t.ctx.salesNoteCreate('1', { shopId: v.shopId, texts: ['1週間後に電話'], clientId: 'c2' }).added, 1);
  assert.equal(t.ctx.salesNoteCreate('1', { shopId: v.shopId, texts: ['1週間後に電話'], clientId: 'c2' }).duplicate, true);
  assert.equal(t.log.obj(1)['メモ'], '社長は不在\n\n1週間後に電話');
  assert.equal(t.notes.obj(1)['visit_id'], v.visitId);
  assert.equal(t.notes.rows.length, 3);
});

test('訪問を押す前に書いたメモは、訪問を押した時に入る（1回だけ）。別の日の訪問には入らない', () => {
  const t = make(), v = t.ctx.salesLogCreate('1', { shopName: 'Demo Auto' });
  t.st.now = '2026-12-18 09:00';
  t.save(v.shopId, '前もって書いたメモ');
  assert.equal(t.log.obj(1)['メモ'], '');                              // 前の日の行は触らない
  t.ctx.salesLogCreate('1', { shopId: v.shopId, reaction: 'B' });
  assert.deepEqual([t.log.obj(2)['メモ'], t.log.obj(2)['電話']], ['前もって書いたメモ', '099000111']);
  t.ctx.salesLogCreate('1', { shopId: v.shopId });
  assert.equal(t.log.obj(3)['メモ'], '');
});

test('2回目の訪問で店のメモに書き足した → 新しい行には足した分だけ', () => {
  const t = make(), v = t.ctx.salesLogCreate('1', { shopName: 'Demo Auto' });
  t.save(v.shopId, '1回目の話');
  t.st.now = '2026-12-20 10:00';
  t.ctx.salesLogCreate('1', { shopId: v.shopId });
  t.save(v.shopId, '1回目の話\n2回目の話');
  assert.equal(t.log.obj(1)['メモ'], '1回目の話');
  assert.equal(t.log.obj(2)['メモ'], '2回目の話');
});

test('新規登録と一緒に書いたメモは全部、営業ログの行にまとまる', () => {
  const t = make();
  t.ctx.salesLogCreate('1', { shopName: 'Demo Auto', memo: 'A社長', notes: ['在庫20台', '', 'A社長'], phone: '012000222' });
  assert.equal(t.log.obj(1)['メモ'], 'A社長\n\n在庫20台');
  assert.equal(t.log.obj(1)['電話'], '012000222');
});

test('1000字を超えるメモも、営業ログとヒアリングメモで同じ文になり、画面で二重に出ない', () => {
  const t = make(), long = 'あ'.repeat(1500);
  t.ctx.salesLogCreate('1', { shopName: 'Demo Auto', notes: [long] });
  assert.equal(t.log.obj(1)['メモ'], t.notes.obj(1)['内容']);
  assert.equal(t.ctx.visitMemoWithoutNotes_(t.log.obj(1)['メモ'], [{ text: t.notes.obj(1)['内容'] }]), '');
});

test('画面用: ヒアリングメモと同じ文だけ抜く。短いメモは別の文の一部を消さない', () => {
  const { ctx } = make();
  assert.equal(ctx.visitMemoWithoutNotes_('社長は不在\n\n1週間後に電話', [{ text: '1週間後に電話' }]), '社長は不在');
  assert.equal(ctx.visitMemoWithoutNotes_('社長は不在', [{ text: '不在' }]), '社長は不在');
  assert.equal(ctx.mergeVisitMemo_('社長は不在', '不在', ''), '社長は不在\n\n不在');
});
