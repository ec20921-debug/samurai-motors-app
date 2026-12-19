/**
 * v7/ReferralThanks.gs — 個人提携の紹介者のグループへの「ご紹介ありがとうございます」と紹介料（2026-12-18）
 * 実行: node --test "tests/*.test.js"（シート・Telegram はスタブ。本番には触れない）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const HEAD = ['予約ID', '車種名', '予約日', '料金(USD)', '進行状態', '決済状態', '請求額(USD)', '管理者メモ', '紹介元shop_id', '紹介料率(%)'];
const COL = '紹介お礼送信日時';
const PARTNERS = {
  'IND-1': { kind: 'individual', name: 'Partner A', rate: 30 },
  'IND-NOGROUP': { kind: 'individual', name: 'Partner B', rate: 30 },
  'REST-1': { kind: 'restaurant', name: 'Restaurant', rate: 30 },
  'CAR-1': 0
};

function bk(o) {
  const d = Object.assign({ '予約ID': 'BK-1', '車種名': 'TEST CAR', '予約日': '2026/12/21', '料金(USD)': 35, '進行状態': '作業完了',
    '決済状態': '清算済み', '請求額(USD)': 35, '管理者メモ': '客名:SECRET NAME｜No.9Z-0000', '紹介元shop_id': 'IND-1', '紹介料率(%)': 30 }, o);
  return HEAD.map((h) => d[h]);
}

function setup(rows, opt) {
  opt = opt || {};
  const grid = [HEAD.slice()].concat(rows.map((r) => r.slice()));
  const sent = [], warns = [];
  let maxCols = opt.maxCols || 100;
  const sheet = {
    getLastRow: () => grid.length,
    getLastColumn: () => grid[0].length,
    getMaxColumns: () => maxCols,
    insertColumnAfter: () => { maxCols++; },
    getRange: (r, c, n, w) => ({
      getValues: () => Array.from({ length: n || 1 }, (_, i) => Array.from({ length: w || 1 }, (_, j) => { const v = grid[r - 1 + i][c - 1 + j]; return v === undefined ? '' : v; })),
      getValue: () => { const v = grid[r - 1][c - 1]; return v === undefined ? '' : v; },
      setValue: (v) => { if (c > maxCols) throw new Error('outside the dimensions of the sheet'); grid[r - 1][c - 1] = v; }
    })
  };
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super('2026-12-22T03:00:00Z'); }
    static now() { return new RealDate('2026-12-22T03:00:00Z').getTime(); }
  }
  const ctx = {
    console, Date: FakeDate, Logger: { log: () => {} }, BOT_TYPE: { BOOKING: 'booking' }, SHEET_NAMES: { BOOKINGS: '予約' },
    SpreadsheetApp: { flush: () => {} },
    LockService: { getScriptLock: () => ({ tryLock: () => !opt.locked, releaseLock: () => {} }) },
    Utilities: { formatDate: (d) => new RealDate(d.getTime() + 7 * 3600e3).toISOString().slice(0, 10) }
  };
  vm.createContext(ctx);
  ['PartnerLang.gs', 'IndividualPartner.gs', 'IndividualPartnerNotice.gs', 'ReferralThanks.gs'].forEach((f) =>
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'v7', f), 'utf8'), ctx, { filename: f }));
  Object.assign(ctx, {
    getSheet: () => sheet,
    getSpreadsheet: () => ({ getSpreadsheetTimeZone: () => 'Asia/Phnom_Penh' }),
    getHeaderMap: () => Object.fromEntries(grid[0].map((h, i) => [h, i + 1])),
    readPartnerKinds_: () => (opt.masterDown ? null : PARTNERS),
    readShopGroupLangs_: () => opt.langs || {},
    findShopLinkByShopId_: (id) => (id === 'IND-NOGROUP' ? null : { obj: { '状態': '連携済', 'グループchat_id': '-100' + id } }),
    warnOncePer_: (k, s, t) => warns.push(t),
    sendMessage: (b, chat, text) => {
      if (opt.throws) throw new Error('timeout');
      if (opt.netFail) return { ok: false, error: 'Exception: Timeout' };   // callTelegramApi は通信の失敗を例外にしない
      if (opt.fail) return { ok: false, description: 'kicked' };
      sent.push({ chat, text }); return { ok: true };
    }
  });
  const mark = (i) => grid[i][grid[0].indexOf(COL)];
  return { run: () => ctx.sendPendingReferralThanks(), sent, warns, grid, mark, opt };
}

test('予約なしの作業（紹介元あり・清算済み）: 1回だけ、お礼と紹介料を送る', () => {
  const s = setup([bk()]);
  assert.equal(s.run(), 1);
  assert.equal(s.sent[0].chat, '-100IND-1');
  assert.equal(s.sent[0].text, [
    '🙏 Thank you for your referral! / សូមអរគុណដែលបានណែនាំភ្ញៀវមកយើង!',
    'We have finished the service for the customer you referred.',
    'យើងបានបញ្ចប់ការងារសម្រាប់ភ្ញៀវដែលអ្នកបានណែនាំរួចរាល់ហើយ។',
    '🚗 TEST CAR',
    '💰 Your commission this time / កម្រៃជើងសារ របស់អ្នកលើកនេះ: 10.50$',
    "📅 We add up each month's commission and pay it by the 10th of the following month.",
    'យើងនឹងបូកសរុបកម្រៃជើងសារទាំងមួយខែ ហើយបង់ជូនអ្នកត្រឹមថ្ងៃទី10 នៃខែបន្ទាប់។'
  ].join('\n'));
  assert.ok(s.mark(1) instanceof Date || Object.prototype.toString.call(s.mark(1)) === '[object Date]');
  assert.equal(s.run(), 0);
  assert.equal(s.sent.length, 1);
});

test('お客様の名前・ナンバー・払った金額は載せない', () => {
  const s = setup([bk()]);
  s.run();
  assert.doesNotMatch(s.sent[0].text, /SECRET|9Z-0000|35/);
});

test('日本語のグループは日本語だけ', () => {
  const s = setup([bk()], { langs: { 'IND-1': '日本語' } });
  s.run();
  assert.match(s.sent[0].text, /^🙏 ご紹介ありがとうございます！\n/);
  assert.match(s.sent[0].text, /今回の紹介料: 10\.50\$/);
  assert.doesNotMatch(s.sent[0].text, /[ក-៿]|Thank/);
});

test('送らない: 紹介なし・未清算・作業中・開始日より前・古い・車屋・飲食店・グループなし・0$・率0', () => {
  const s = setup([
    bk({ '紹介元shop_id': '' }), bk({ '決済状態': 'QR送信済み' }), bk({ '進行状態': '予約確定' }),
    bk({ '予約日': '2026/12/18' }), bk({ '予約日': '2026/10/01' }), bk({ '紹介元shop_id': 'CAR-1' }),
    bk({ '紹介元shop_id': 'REST-1' }), bk({ '紹介元shop_id': 'IND-NOGROUP' }),
    bk({ '料金(USD)': 0, '請求額(USD)': 0 }), bk({ '紹介料率(%)': 0 })
  ]);
  assert.equal(s.run(), 0);
  assert.equal(s.sent.length, 0);
});

test('紹介料: 率は写しを優先・空なら店マスター・請求額が空なら料金・日付型も読む', () => {
  const s = setup([
    bk({ '予約ID': 'A', '紹介料率(%)': 20 }), bk({ '予約ID': 'B', '紹介料率(%)': '' }),
    bk({ '予約ID': 'C', '請求額(USD)': '', '料金(USD)': 12.5 }), bk({ '予約ID': 'D', '予約日': new Date('2026-12-20T17:00:00Z') })
  ]);
  assert.equal(s.run(), 4);
  assert.deepEqual(s.sent.map((m) => m.text.match(/: ([\d.]+\$)/)[1]), ['7.00$', '10.50$', '3.75$', '10.50$']);
});

test('Telegram が断った時は印を消して次の毎時にやり直す', () => {
  const s = setup([bk()], { fail: true });
  assert.equal(s.run(), 0);
  assert.equal(s.mark(1), '');
  assert.match(s.warns[0], /1時間ごとに送り直します/);
  s.opt.fail = false;
  assert.equal(s.run(), 1);
});

test('届いたか分からない時（通信の失敗・例外）は「要確認」・二重に送らない', () => {
  ['netFail', 'throws'].forEach((k) => {
    const s = setup([bk()], { [k]: true });
    assert.equal(s.run(), 0);
    assert.match(s.mark(1), /^要確認/);
    assert.match(s.warns[0], /届いたか分かりません/);
    s.opt[k] = false;
    assert.equal(s.run(), 0);
    assert.equal(s.sent.length, 0);
  });
});

test('店マスターが読めない時は送らず、読めたら送る', () => {
  const s = setup([bk()], { masterDown: true });
  assert.equal(s.run(), 0);
  s.opt.masterDown = false;
  assert.equal(s.run(), 1);
});

test('紹介料の計算は月初の記帳（v7-operations）と同じ', () => {
  const ops = fs.readFileSync(path.join(ROOT, 'v7-operations', 'CommissionManager.gs'), 'utf8');
  const fn = ops.match(/function commissionAmountCents_[\s\S]*?\n}/)[0];
  const cents = vm.runInNewContext('(' + fn + ')');
  [[35, 30], [12.5, 30], [99.99, 20], [0.05, 30]].forEach(([usd, rate], i) => {
    const want = cents(Math.round(usd * 100), rate) / 100;
    const s = setup([bk({ '請求額(USD)': usd, '紹介料率(%)': rate, '予約ID': 'X' + i })]);
    s.run();
    assert.match(s.sent[0].text, new RegExp(': ' + want.toFixed(2).replace('.', '\\.') + '\\$'));
  });
});

test('途中で強制終了した行（古い「送信中」）は管理グループに1回知らせ、送り直さない。送り始めたばかりの行は触らない', () => {
  const s = setup([bk({ '予約ID': 'OLD' }), bk({ '予約ID': 'NOW' })]);
  const t = Date.parse('2026-12-22T03:00:00Z');
  s.grid[0].push(COL); s.grid[1].push('送信中 ' + (t - 3600e3)); s.grid[2].push('送信中 ' + (t - 60e3));
  assert.equal(s.run(), 0);
  assert.match(s.mark(1), /^要確認/);
  assert.match(s.mark(2), /^送信中/);
  assert.equal(s.warns.length, 1);
  s.run();
  assert.equal(s.warns.length, 1);
  assert.equal(s.sent.length, 0);
});

test('ロックが取れない時は送らず、次にやり直す', () => {
  const s = setup([bk()], { locked: true });
  assert.equal(s.run(), 0);
  s.opt.locked = false;
  assert.equal(s.run(), 1);
});

test('シートの列がいっぱいでも、列を足して送る', () => {
  const s = setup([bk()], { maxCols: HEAD.length });
  assert.equal(s.run(), 1);
  assert.equal(s.grid[0][HEAD.length], COL);
});

test('率は小数2桁に丸める（月初の記帳と同じ）', () => {
  const s = setup([bk({ '請求額(USD)': 1000, '紹介料率(%)': 12.345 })]);
  s.run();
  assert.match(s.sent[0].text, /: 123\.50\$|: 123\.40\$/);
});
