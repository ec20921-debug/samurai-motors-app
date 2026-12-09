/**
 * v7: 提携店グループへの「お支払いのお知らせ」（ShopDunning.gs・2026-12-09）の判定と本文
 *
 * 実行: node --test "tests/*.test.js"
 *
 *   - 対象は 作業完了・決済状態が QR送信済み/要確認・金額 > 0・管理者メモに「｜店払い:」「｜紹介:」がある行だけ
 *   - お店ごとにまとめ、いちばん古い作業が 7日以上前 かつ 前回から 7日以上 の時だけ送る。4回で止める
 *   - 本文: 日付(dd/MM)・車・ナンバー・金額の一覧、残金の合計、お願い・行き違いの一文、日本語は出さない
 * ※ このファイルは v7/ の外に置く（v7/ の .js は clasp push で本番に送られるため）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function loadV7() {
  const Utilities = {
    // テストでは日付を UTC+7（プノンペン）として扱う
    formatDate: (d, tz, f) => {
      const t = new Date(d.getTime() + 7 * 3600000);
      const p = (n) => String(n).padStart(2, '0');
      return f.replace('yyyy', t.getUTCFullYear()).replace('MM', p(t.getUTCMonth() + 1)).replace('dd', p(t.getUTCDate()))
        .replace('HH', p(t.getUTCHours())).replace('mm', p(t.getUTCMinutes()));
    }
  };
  const ctx = { console, Logger: { log: () => {} }, Utilities };
  vm.createContext(ctx);
  ['PartnerLang.gs', 'ShopInvoice.gs', 'ShopDunning.gs'].forEach((f) =>
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'v7', f), 'utf8'), ctx, { filename: f }));
  return ctx;
}

const ctx = loadV7();
const JA = /[぀-ヿ]/;
const KM = /[ក-៿]/;

// 予約タブの行（架空のお店・架空の車。公開リポなので実際の取引は書かない）
const memoShop = (plate, car, job) => '客名:ហាង តេស្ត｜手動ジョブ売上｜店払い:ហាង តេស្ត（お店と決めた金額）｜No.' + plate + '｜車:' + car + '｜MS:x:' + job;
const row = (o) => Object.assign({ '進行状態': '作業完了', '決済状態': 'QR送信済み', '料金(USD)': 20, '請求額(USD)': 20, '催促回数': 0, '最終催促日時': '' }, o);
const ROWS = [
  row({ row: 92, '予約ID': 'BK-T-2', '予約日': '2026/12/05', '車種名': 'CAR  TWO', '管理者メモ': memoShop('2A-0002', 'CAR TWO', 'J3') }),
  row({ row: 89, '予約ID': 'BK-T-1', '予約日': '2026/12/01', '車種名': 'CAR ONE', '管理者メモ': memoShop('2A-0001', 'CAR ONE', 'J2') }),
  row({ row: 95, '予約ID': 'BK-T-3', '予約日': '2026/12/07', '車種名': 'CAR THREE', '管理者メモ': memoShop('2A-0003', 'CAR THREE', 'J5') }),
  // 対象外: 清算済み・お店でない・金額 0・作業中
  row({ row: 85, '予約ID': 'BK-T-4', '予約日': '2026/11/28', '決済状態': '清算済み', '管理者メモ': memoShop('2A-0004', 'CAR FOUR', 'J1') }),
  row({ row: 88, '予約ID': 'BK-T-5', '予約日': '2026/12/01', '管理者メモ': '客名:Guest｜手動ジョブ売上｜No.P9' }),
  row({ row: 90, '予約ID': 'BK-X', '予約日': '2026/11/01', '料金(USD)': 0, '請求額(USD)': 0, '管理者メモ': memoShop('A', 'B', 'C') }),
  row({ row: 91, '予約ID': 'BK-Y', '予約日': '2026/11/01', '進行状態': '作業中', '管理者メモ': memoShop('A', 'B', 'C') }),
  // 別のお店（紹介のお客さん・要確認）
  row({ row: 70, '予約ID': 'BK-T-6', '予約日': '2026/11/20', '決済状態': '要確認', '料金(USD)': 25, '請求額(USD)': 25, '車種名': 'CAR FIVE',
    '管理者メモ': '客名:Guest2｜手動ジョブ売上｜紹介:Shop B（定価$30・お店15%）｜車:CAR FIVE' })
];
const NOW = new Date('2026-12-09T03:05:00Z');   // 10:05 プノンペン
const TODAY = '2026-12-09';

test('管理者メモから店名を取り出す（店払い・紹介）', () => {
  assert.equal(ctx.shopDunningShopName_(memoShop('a', 'b', 'c')), 'ហាង តេស្ត');
  assert.equal(ctx.shopDunningShopName_('客名:x｜紹介:Shop B（定価$30）｜車:y'), 'Shop B');
  assert.equal(ctx.shopDunningShopName_('客名:x｜手動ジョブ売上'), '');
});

test('お店ごとにまとめる（対象外の行は入らない・古い順）', () => {
  const g = ctx.shopDunningGroups_(ROWS, 'Asia/Phnom_Penh');
  assert.equal(JSON.stringify(Object.keys(g)), JSON.stringify(['ហាង តេស្ត']));
  const s = g['ហាង តេស្ត'];
  assert.equal(s.items.map((i) => i.id).join(','), 'BK-T-1,BK-T-2,BK-T-3');
  assert.equal(s.total, 60);
  assert.equal(s.oldest, '2026-12-01');
  assert.equal(s.items[0].plate, '2A-0001');
});

test('7日たっていなければ送らない・たったら送る', () => {
  const s = ctx.shopDunningGroups_(ROWS, 'Asia/Phnom_Penh')['ហាង តេស្ត'];
  assert.equal(ctx.shopDunningDecide_(s, '2026-12-07', NOW, {}), 'too_new');   // 6日
  assert.equal(ctx.shopDunningDecide_(s, '2026-12-08', NOW, {}), 'send');      // 7日
});

test('「要確認」（スクショ確認待ち）は入れない', () => {
  const g = ctx.shopDunningGroups_(ROWS, 'Asia/Phnom_Penh');
  assert.equal(g['Shop B'], undefined);
});

test('前回から7日たっていなければ送らない（お店ごとの状態で判定）', () => {
  const s = ctx.shopDunningGroups_(ROWS, 'Asia/Phnom_Penh')['ហាង តេស្ត'];
  const D = 86400000;
  assert.equal(ctx.shopDunningDecide_(s, TODAY, NOW, { last: NOW.getTime() - 6 * D, count: 1, since: '2026-12-03' }), 'recent');
  // 前回が7日前の同じ時刻の少し後でも送る（毎日の実行のずれ）
  assert.equal(ctx.shopDunningDecide_(s, TODAY, NOW, { last: NOW.getTime() - 7 * D + 10 * 60000, count: 1, since: '2026-12-02' }), 'send');
  // 送れなかった（tried だけ新しい）→ 3日待つ
  assert.equal(ctx.shopDunningDecide_(s, TODAY, NOW, { tried: NOW.getTime() - 1 * D }), 'retry_wait');
  assert.equal(ctx.shopDunningDecide_(s, TODAY, NOW, { tried: NOW.getTime() - 3 * D }), 'send');
});

test('4回で止める・前回までの分が払われたら数え直す', () => {
  const s = ctx.shopDunningGroups_(ROWS, 'Asia/Phnom_Penh')['ហាង តេស្ត'];   // 最古 2026-12-01
  const old = NOW.getTime() - 30 * 86400000;
  assert.equal(ctx.shopDunningDecide_(s, TODAY, NOW, { last: old, count: 4, since: '2026-12-08' }), 'cap');
  // 前回知らせた日（since）より後の作業しか残っていない → 0 から
  assert.equal(ctx.shopDunningDecide_(s, TODAY, NOW, { last: old, count: 4, since: '2026-11-30' }), 'send');
  assert.equal(ctx.shopDunningFresh_({ count: 4, since: '2026-11-30' }, s).count, 0);
  assert.equal(ctx.shopDunningFresh_({ count: 2, since: '2026-12-01' }, s).count, 2);
});

test('本文: 一覧・合計・お願い・行き違い・日本語なし', () => {
  const s = ctx.shopDunningGroups_(ROWS, 'Asia/Phnom_Penh')['ហាង តេស្ត'];
  const text = ctx.buildShopDunningText_(s, ['km', 'en', 'ja']);
  const lines = text.split('\n');
  assert.doesNotMatch(text, JA);
  assert.match(text, KM);
  assert.equal(lines[1], 'Payment reminder');
  assert.ok(lines.includes('📅 01/12 · CAR ONE · 2A-0001 · 20$'));
  assert.ok(lines.includes('📅 05/12 · CAR  TWO · 2A-0002 · 20$'));
  assert.ok(lines.includes('👉 60$ (3)'));
  assert.match(text, /Sorry for the trouble, but please make the payment when you have time\./);
  assert.match(text, /If you have already paid and our messages crossed, or if anything is wrong, please contact our staff\./);
  assert.equal(lines[lines.length - 1], '🙏 សូមអរគុណ! / Thank you!');
  assert.ok(text.length < 4096);
});

test('明細が多い時は20行まで＋「ほかに N 件」', () => {
  const many = [];
  for (let i = 1; i <= 25; i++) {
    many.push(row({ row: 100 + i, '予約ID': 'BK-' + i, '予約日': '2026/11/' + String(i).padStart(2, '0'), '車種名': 'CAR' + i, '管理者メモ': memoShop('P' + i, 'CAR', 'J' + i) }));
  }
  const s = ctx.shopDunningGroups_(many, 'Asia/Phnom_Penh')['ហាង តេស្ត'];
  const text = ctx.buildShopDunningText_(s, ['en']);
  assert.equal(text.split('\n').filter((l) => l.startsWith('📅')).length, 20);
  assert.match(text, /…and 5 more/);
  assert.match(text, /👉 500\$ \(25\)/);
});
