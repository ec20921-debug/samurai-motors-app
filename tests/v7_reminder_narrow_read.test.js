/**
 * v7: 1時間前リマインド（CustomerNotifier.gs send1HourReminders）は、今日の予約がある行の範囲だけを読む（2026-12-19）
 *
 * 実行: node --test "tests/*.test.js"
 *
 *   - 届く相手・文面・シートに書く場所は今までどおり（出張・店舗の文面を1文字ずつ確かめる）
 *   - 今日の予約が無い時は「予約日」の列だけ読んで終わる（全行・全列を読まない）
 *   - 今日の予約がある時も、読むのはその行の範囲だけ
 * ※ このファイルは v7/ の外に置く（v7/ の .js は clasp push で本番に送られるため）。データは架空
 */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const V7 = path.join(__dirname, '..', 'v7');
const HEAD = ['予約ID', '予約登録日時', 'チャットID', '予約日', '予約時刻', '進行状態', 'マップリンク', 'サービスタイプ', '管理者メモ', '料金(USD)', '1h前リマインダー送信日時', 'フィードバック送信日時'];
const H = HEAD.reduce((m, h, i) => { m[h] = i + 1; return m; }, {});
// 「今」= 2026-12-19 09:00 プノンペン（02:00 UTC）。10:00 の予約が対象（45〜75分後）
const FIXED = Date.parse('2026-12-19T02:00:00Z');

function fmt(date, tz, pattern) {
  const p = {};
  new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(date.getTime())).forEach((x) => { p[x.type] = x.value; });
  return pattern.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day).replace('HH', p.hour).replace('mm', p.minute);
}
const bk = (id, chat, date, time, o) => {
  const r = HEAD.map(() => '');
  const set = (k, v) => { r[H[k] - 1] = v; };
  set('予約ID', id); set('チャットID', chat); set('予約日', date); set('予約時刻', time); set('進行状態', '予約確定'); set('サービスタイプ', '出張');
  Object.keys(o || {}).forEach((k) => set(k, o[k]));
  return r;
};

function load(rows, headers) {
  const st = { cells: 0, ranges: [], sent: [], writes: [] };
  const hm = headers || H;
  const sheet = {
    getLastRow: () => rows.length + 1, getLastColumn: () => HEAD.length,
    getRange: (r, c, nr, nc) => ({
      getValues: () => { st.ranges.push([r, c, nr, nc]); st.cells += nr * nc; return rows.slice(r - 2, r - 2 + nr).map((row) => row.slice(c - 1, c - 1 + nc)); },
      setValue: (v) => { st.writes.push({ row: r, col: c, isDate: Object.prototype.toString.call(v) === '[object Date]' }); },
    }),
  };
  const ctx = {
    console, Logger: { log: () => {} }, SHEET_NAMES: { BOOKINGS: '予約' }, BOT_TYPE: { BOOKING: 'booking' },
    Utilities: { formatDate: fmt },
    getSheet: () => sheet, getHeaderMap: () => hm,
    parseDateTimePhnomPenh: (d, hh, mm) => new Date(d + 'T' + String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0') + ':00+07:00'),
    sendMessage: (bot, chatId, text, o) => { st.sent.push({ bot, chatId, text, o }); return { ok: true }; },
  };
  vm.createContext(ctx);
  // 「今」を固定する（日付の変わり目でテストが揺れないように）
  vm.runInContext('var __RealDate = Date; Date = class extends __RealDate { constructor(...a) { if (a.length) super(...a); else super(' + FIXED + '); } static now() { return ' + FIXED + '; } };', ctx);
  vm.runInContext(fs.readFileSync(path.join(V7, 'CustomerNotifier.gs'), 'utf8'), ctx, { filename: 'CustomerNotifier.gs' });
  return { ctx, st, mkDate: (iso) => vm.runInContext('new Date(' + JSON.stringify(iso) + ')', ctx) };
}
const old = (n) => Array.from({ length: n }, (_, i) => bk('BK-OLD-' + i, String(7100000 + i), '2026-11-' + String(1 + (i % 28)).padStart(2, '0'), '10:00', { '進行状態': '作業完了' }));

test('届く相手・文面・書く場所は今までどおり（出張と店舗）', () => {
  const rows = old(50).concat([
    bk('BK-1', '7000001', '2026-12-19', '10:00', { 'マップリンク': 'https://maps.example/x' }),   // 対象（出張）
    bk('BK-2', '7000002', '2026-12-19', '10:15', { 'サービスタイプ': '店舗' }),                   // 対象（店舗・75分後ちょうど）
    bk('BK-3', '7000003', '2026-12-19', '11:00'),                                                 // まだ早い
    bk('BK-4', '7000004', '2026-12-19', '10:00', { '進行状態': 'キャンセル' }),                   // 予約確定ではない
    bk('BK-5', '7000005', '2026-12-19', '10:00', { '1h前リマインダー送信日時': 'sent' }),         // 送信済み
    bk('BK-6', '', '2026-12-19', '10:00'),                                                        // チャットIDなし
    bk('BK-7', '7000007', '2026-12-20', '10:00'),                                                 // 明日
  ]).concat(old(20));
  const w = load(rows);
  w.ctx.send1HourReminders();
  assert.deepEqual(w.st.sent.map((m) => m.chatId), ['7000001', '7000002']);
  assert.equal(w.st.sent[0].text,
    '⏰ <b>Arrival reminder / កំពុងមកដល់</b>\n' +
    '━━━━━━━━━━━━━━━━\n' +
    '🚗 Run Kosal will arrive in about 1 hour at 10:00\n' +
    'Run Kosal នឹងមកដល់ប្រហែល 1 ម៉ោងទៀតនៅម៉ោង 10:00\n' +
    '━━━━━━━━━━━━━━━━\n' +
    '📋 Booking: BK-1\n' +
    '📍 Location: https://maps.example/x\n' +
    '━━━━━━━━━━━━━━━━\n' +
    '💡 Please be ready a few minutes before arrival.\n' +
    'សូមត្រៀមរួចរាល់មុនពេលមកដល់ប្រហែលប៉ុន្មាននាទី។\n' +
    '\n' +
    'See you soon! / ជួបនឹងពេលឆាប់ៗ!');
  assert.equal(w.st.sent[1].text,
    '⏰ <b>Arrival reminder / កំពុងមកដល់</b>\n' +
    '━━━━━━━━━━━━━━━━\n' +
    '🏪 Your appointment is in about 1 hour at 10:15\n' +
    '🏪 ការណាត់ជួបរបស់អ្នកនឹងចាប់ផ្តើមនៅម៉ោង 10:15\n' +
    '━━━━━━━━━━━━━━━━\n' +
    '📋 Booking: BK-2\n' +
    '📍 Please come to: Samurai Motors Office\n' +
    '   https://maps.app.goo.gl/wEHuqw2fry4QJQ5y6\n' +
    '━━━━━━━━━━━━━━━━\n' +
    '💡 Please drive safely on your way to our office.\n' +
    'សូមបើកបរដោយប្រុងប្រយ័ត្នពេលមកការិយាល័យ។\n' +
    '\n' +
    'See you soon! / ជួបនឹងពេលឆាប់ៗ!');
  assert.equal(JSON.stringify(w.st.sent[0].o), JSON.stringify({ parse_mode: 'HTML' }));
  // 送信日時を書く場所: 行番号は「前の50行＋見出し1行」の次から。列は 1h前リマインダー送信日時
  assert.deepEqual(w.st.writes, [{ row: 52, col: H['1h前リマインダー送信日時'], isDate: true }, { row: 53, col: H['1h前リマインダー送信日時'], isDate: true }]);
  // 読んだのは「予約日」の列（77行）と、今日の予約の範囲（6行×全列）だけ
  assert.deepEqual(w.st.ranges, [[2, H['予約日'], 77, 1], [52, 1, 6, HEAD.length]]);
  assert.ok(w.st.cells < 77 * HEAD.length / 4, '全行・全列（' + 77 * HEAD.length + 'セル）よりずっと少ない: ' + w.st.cells);
});

test('今日の予約が無い時は「予約日」の列だけ読んで終わる', () => {
  const w = load(old(300).concat([bk('BK-T', '7000009', '2026-12-20', '10:00')]));
  w.ctx.send1HourReminders();
  assert.equal(w.st.sent.length, 0); assert.equal(w.st.writes.length, 0);
  assert.deepEqual(w.st.ranges, [[2, H['予約日'], 301, 1]]);
});

test('今日の予約が離れた行にあっても、どちらも届く（間の行は今までどおり外れる）。日付セルが日付型でも同じ', () => {
  const w0 = load([]);
  const rows = [bk('BK-A', '7000011', w0.mkDate('2026-12-19T00:00:00+07:00'), '10:00')].concat(old(40)).concat([bk('BK-B', '7000012', '2026-12-19', '09:50')]);
  const w = load(rows);
  // 日付型のセルは、読み込んだ側（vm）の Date で作り直す
  rows[0][H['予約日'] - 1] = w.mkDate('2026-12-19T00:00:00+07:00');
  w.ctx.send1HourReminders();
  assert.deepEqual(w.st.sent.map((m) => m.chatId), ['7000011', '7000012']);
  assert.deepEqual(w.st.writes.map((x) => x.row), [2, 43]);
});

test('予約が1件も無い・列が無い時は今までどおり何もしない', () => {
  const empty = load([]); empty.ctx.send1HourReminders();
  assert.equal(empty.st.ranges.length, 0);
  const noCol = Object.assign({}, H); delete noCol['1h前リマインダー送信日時'];
  const w = load([bk('BK-1', '7000001', '2026-12-19', '10:00')], noCol); w.ctx.send1HourReminders();
  assert.equal(w.st.sent.length, 0); assert.equal(w.st.ranges.length, 0);
});
