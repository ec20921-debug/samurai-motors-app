/**
 * v7-operations: 訪問・提携先の一覧と、月曜の営業フォロー（PartnerList.gs・2026-12-17）
 * 実行: node --test "tests/*.test.js" ／ シート・Telegram・Supabase はスタブ。店名は架空（本番には触れない）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = path.join(__dirname, '..', 'v7-operations', 'PartnerList.gs');
// 相手の種類（車屋・飲食店など）の見分けは、営業ボードの本物の関数を使う
const BOARD = fs.readFileSync(path.join(__dirname, '..', 'v7-operations', 'ScoutBoardShopLinks.gs'), 'utf8').replace(/\r\n/g, '\n');
const CATEGORY_SRC = [/^const BOARD_CATEGORY_COL = .*$/m, /^const BOARD_CATEGORY_OPTIONS = .*$/m, /^function scoutLinksCategory_[\s\S]*?^}/m].map((re) => BOARD.match(re)[0]).join('\n');
const plain = (o) => JSON.parse(JSON.stringify(o));
const shop = (id, o) => Object.assign({ shop_id: id, '店名': 'Shop ' + id, '業種': '中古車販売', 'ステータス': '営業中', '最新反応': 'A', '最終訪問日': '2026-10-01',
  '訪問回数': 1, '緯度': 11.58, '経度': 104.9, '電話': '', 'メモ': '', '提携種別': '' }, o || {});

function make(opts) {
  opts = Object.assign({ role: 'admin', u: '1', hm: '09:05', today: '2026-12-21', shops: [], visits: [], notes: [], links: [], props: {}, send: () => ({ ok: true }) }, opts || {});
  const props = Object.assign({}, opts.props), sent = [], cache = {};
  const sheets = { '店マスター': opts.shops, '営業ログ': opts.visits, 'ヒアリングメモ': opts.notes, 'Bot連携': opts.links, 'グループの状況': opts.groups };
  const JH = ['作業状態', '開始時刻', '車種', 'サービス', '支払区分', '提携店ID'], jobs = [JH].concat((opts.jobs || []).map((o) => JH.map((h) => o[h] || '')));
  const jobSheet = { getLastRow: () => jobs.length, getLastColumn: () => JH.length, getRange: (r, c, n, w) => ({ getValues: () => jobs.slice(r - 1, r - 1 + n).map((x) => x.slice(c - 1, c - 1 + w)) }) };
  const ctx = {
    console, Logger: { log: () => {} }, OPS_TZ: 'Asia/Phnom_Penh', BOT_TYPE: { INTERNAL: 'internal' },
    SALESLOG_SHOP_SHEET_NAME: '店マスター', SALESLOG_SHEET_NAME: '営業ログ', NOTES_SHEET_NAME: 'ヒアリングメモ',
    Utilities: { formatDate: (d, tz, f) => (f === 'u' ? opts.u : f === 'HH:mm' ? opts.hm : f === 'yyyy-MM-dd' ? opts.today : '12/21 9:05') },
    CacheService: { getScriptCache: () => ({ get: (k) => (k in cache ? cache[k] : null), put: (k, v) => { cache[k] = v; } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => opts.lock !== false, releaseLock: () => {} }) },
    getConfig: () => ({ adminGroupId: '-100', adminPartnerThreadId: '11', adminDailyReportThreadId: '22' }),
    getSalesLogSs_: () => ({ getSheetByName: (n) => (n === '作業記録' ? jobSheet : sheets[n] ? { n } : null) }),
    readSheetObjects_: (sh) => sheets[sh.n].map((obj) => ({ obj })),
    visitRowToApi_: (o) => Object.assign({ memo: '', nextAction: '', nextDue: '' }, o),
    formatSalesLogDateCell_: (v) => String(v || ''),
    portalRoleOf_: () => opts.role,
    sendMessage: (bot, chat, text, o) => { sent.push({ chat, text, thread: o.message_thread_id }); return opts.send(o); }
  };
  vm.createContext(ctx);
  vm.runInContext(CATEGORY_SRC, ctx);
  vm.runInContext(fs.readFileSync(SRC, 'utf8'), ctx, { filename: 'PartnerList.gs' });
  return { ctx, props, sent };
}

test('状態: 連携済＝提携中／待機中・提携済だけ＝準備中／訪問あり＝訪問済み。サンプル・個人提携・未訪問は出さない', () => {
  const { ctx } = make({
    shops: [shop('P'), shop('O'), shop('M', { 'ステータス': '提携済' }), shop('V'), shop('SHOP-SAMPLE-1'), shop('I', { '提携種別': '個人提携' }),
      shop('U', { 'ステータス': '未訪問', '最終訪問日': '' }), shop('R', { '最終訪問日': '', '業種': 'レジデンス' })],
    links: [{ shop_id: 'P', '状態': '連携済' }, { shop_id: 'P', '状態': '待機中' }, { shop_id: 'O', '状態': '待機中' }, { shop_id: 'R', '状態': '連携済' }]
  });
  const r = plain(ctx.portalPartners_({}));
  assert.equal(r.ok, true);
  assert.deepEqual(r.shops.map((s) => s.id + ':' + s.state), ['P:partner', 'O:onboarding', 'M:onboarding', 'V:visited', 'R:partner']);
});

test('全部・経営だけに返す。電話・チャットID・連携コードは返さない', () => {
  for (const role of ['member', 'staff', '']) assert.deepEqual(plain(make({ role, shops: [shop('A')] }).ctx.portalPartners_({})), { ok: false, error: 'FORBIDDEN' });
  const s = JSON.stringify(make({ role: 'exec', shops: [shop('A', { '電話': '099999999', '本人chat_id': '777' })], links: [{ shop_id: 'A', '状態': '待機中', 'ワンタイムコード': '123456' }] }).ctx.portalPartners_({}));
  assert.ok(!/099999999|777|123456/.test(s));
});

test('同じ店の二重登録（店名と電話が同じ）は1つ。電話がちがえば別の店', () => {
  const { ctx } = make({ shops: [shop('A', { '店名': 'XY  Auto(KEY)', '電話': '1' }), shop('B', { '店名': 'XY Auto (KEY)', '電話': '1', '最終訪問日': '2026-11-01' }), shop('C', { '店名': 'XY Auto (KEY)', '電話': '2' })] });
  assert.deepEqual(plain(ctx.portalPartners_({})).shops.map((s) => s.id + s.name), ['BXY Auto (KEY)', 'CXY Auto (KEY)']);
});

test('社外に出さない店は、二重登録をまとめても印が残る', () => {
  const { ctx } = make({ shops: [shop('SHOP-20260928-075455-d5ac9359', { '店名': 'Z' }), shop('Z2', { '店名': 'Z', '最終訪問日': '2026-12-01' })] });
  assert.deepEqual(plain(ctx.portalPartners_({})).shops.map((s) => [s.id, s.extHold]), [['Z2', true]]);
});

test('メモ: 訪問のメモが空でも、ヒアリングメモ・お店のメモから出す。日本語の部分だけ・見込みリストの文は出さない', () => {
  const { ctx } = make({
    shops: [shop('A', { 'メモ': 'ភាសា（クメール語）\n\nខ្មែរ\n\n🇯🇵 日本語\n\n社長が\n戻ってから' }), shop('B', { 'メモ': '古い' }), shop('C', { 'メモ': '【見込みリストより】' }), shop('D')],
    visits: [{ shopId: 'D', datetime: '2026-10-01 10:00', memo: 'また来て' }],
    notes: [{ shop_id: 'B', '日時': '2026-10-01 11:00', '内容': '新しい' }]
  });
  assert.deepEqual(plain(ctx.portalPartners_({})).shops.map((s) => s.memo), ['社長が 戻ってから', '新しい', '', 'また来て']);
});

test('次の一手: 記録の中身で決まる。提携中・断りには出さない', () => {
  const memo = { O: '', N: '', S: '専属の作業スタッフがいる', B: '上司に伝えると言っていた', W: '後で連絡すると言った', X: '車の部品の話をした', P: '', D: '興味がない' };
  const { ctx } = make({ shops: Object.keys(memo).map((id) => shop(id, { 'メモ': memo[id], '最新反応': id === 'D' ? 'D' : 'A' })),
    links: [{ shop_id: 'O', '状態': '待機中' }, { shop_id: 'P', '状態': '連携済' }] });
  const r = plain(ctx.portalPartners_({}));
  assert.deepEqual(r.shops.map((s) => s.id + ':' + s.advice), ['O:setup', 'N:nonote', 'S:overflow', 'B:boss', 'W:wait', 'X:other', 'P:', 'D:']);
  assert.ok(r.shops.every((s) => !s.advice || r.advice[s.advice]));
});

test('施工: 無料デモは日・車・中身、有料は件数だけ。ナンバー・車台番号は返さない。二重登録は足し合わせる', () => {
  const job = (o) => Object.assign({ '作業状態': '完了', '開始時刻': '2026/09/28 12:58:18', '車種': 'LEXUS CT / 9Z-0000', 'サービス': 'WASH,GLASS_3', '支払区分': 'free', '提携店ID': 'A' }, o);
  const { ctx } = make({ shops: [shop('A', { '店名': 'Z' }), shop('A2', { '店名': 'Z', '最終訪問日': '2026-11-30' }), shop('N')], jobs: [
    job(), job({ '提携店ID': 'A2', '開始時刻': '2026/12/05 10:00:00', '車種': 'Kia (VIN12345)', 'サービス': 'HEADLIGHT_MAGIC' }),
    job({ '支払区分': 'shop', 'サービス': 'BODY' }), job({ '支払区分': 'shop', 'サービス': 'BODY' }), job({ '作業状態': '中断' }), job({ '車種': 'テスト' }), job({ '提携店ID': '' })] });
  const r = plain(ctx.portalPartners_({})), s = r.shops[0];
  assert.deepEqual(s.demos, [{ date: '2026-12-05', car: 'Kia', what: ['ヘッドライト磨き（SAMURAI MAGIC）'] }, { date: '2026-09-28', car: 'LEXUS CT', what: ['洗車', 'ガラスコーティング（3面＋ドアミラー）'] }]);
  assert.deepEqual(s.paid, { count: 2, last: '2026-09-28', what: [{ name: 'ボディ磨き', n: 2 }] });
  assert.equal(s.advice, 'demo');
  assert.deepEqual([r.shops[1].demos, r.shops[1].paid], [[], null]);
  const m = make({ shops: [shop('A')], jobs: [job()] }); m.ctx.maybeSendFollowUp_();
  assert.match(m.sent[0].text, /無料デモ済み 9\/28（洗車・ガラスコーティング（3面＋ドアミラー）） \/ .* 28\/9\n/);
  assert.ok(!/9Z-0000|VIN12345|paidJobs/.test(JSON.stringify(r)));
});

test('候補: 30日以上・提携中でない・断りでない・見送りでない', () => {
  const { ctx } = make({
    shops: [shop('ok', { '最終訪問日': '2026-11-21' }), shop('new', { '最終訪問日': '2026-11-22' }), shop('no', { '最新反応': 'D' }), shop('off', { 'ステータス': '見送り' }), shop('P')],
    links: [{ shop_id: 'P', '状態': '連携済' }]
  });
  assert.deepEqual(plain(ctx.portalPartners_({})).shops.filter((s) => s.follow).map((s) => s.id), ['ok']);
});

test('営業フォロー案は車屋だけ: 飲食店・商業施設・レジデンスは出さず、次の一手も付けない（2026-12-21 Daisuke）', () => {
  const shops = [shop('CAR'), shop('REST', { '業種': 'その他', '提携種別': '飲食店' }), shop('CONDO', { '業種': 'レジデンス' }), shop('GOLF', { '業種': 'ゴルフ場' }),
    shop('SET', { '営業ボードの分類': '商業施設' }), shop('ETC', { '業種': 'その他' })];
  const links = [{ shop_id: 'REST', '状態': '待機中' }];
  const r = plain(make({ shops, links }).ctx.portalPartners_({}));
  assert.deepEqual(r.shops.filter((s) => s.follow).map((s) => s.id), ['CAR', 'ETC']);
  assert.deepEqual(r.shops.filter((s) => !s.advice).map((s) => s.id), ['REST', 'CONDO', 'GOLF', 'SET']);
  assert.ok(!/lowPri/.test(JSON.stringify(r)));
  const m = make({ shops, links }); m.ctx.maybeSendFollowUp_();
  assert.match(m.sent[0].text, /今週の営業フォロー案（2軒）[\s\S]*予約が入っていない時や、ほかに営業に行く所がない時は[\s\S]*候補は全部で 2軒/);
  assert.ok(!/REST|CONDO|GOLF|Shop SET/.test(m.sent[0].text));
});

test('月曜9時台だけ・1回だけ送る。準備中は3軒まで・全部で8軒・近い店をまとめる・次の週はちがう店', () => {
  const shops = [];
  for (let i = 0; i < 5; i++) shops.push(shop('O' + i, { '最終訪問日': '2026-09-0' + (i + 1) }));
  shops.push(shop('LEAD', { 'メモ': '連絡すると言った', '最終訪問日': '2026-10-05' }));
  for (let i = 0; i < 6; i++) shops.push(shop('NEAR' + i, { '緯度': 11.5801 + i / 10000 }));
  for (let i = 0; i < 6; i++) shops.push(shop('FAR' + i, { '緯度': 11.7, '最終訪問日': '2026-08-01' }));
  const links = [0, 1, 2, 3, 4].map((i) => ({ shop_id: 'O' + i, '状態': '待機中' }));
  for (const o of [{ u: '2' }, { hm: '08:59' }, { hm: '09:30' }, { props: { FOLLOWUP_ON: '0' } }, { lock: false }]) {
    const t = make(Object.assign({ shops, links }, o)); t.ctx.maybeSendFollowUp_(); assert.equal(t.sent.length, 0);
  }
  const a = make({ shops, links });
  a.ctx.maybeSendFollowUp_(); a.ctx.maybeSendFollowUp_();
  assert.equal(a.sent.length, 1); assert.equal(a.sent[0].thread, 11);
  const ids = Object.keys(JSON.parse(a.props.FOLLOWUP_SENT));
  assert.deepEqual(ids, ['O0', 'O1', 'O2', 'LEAD', 'NEAR0', 'NEAR1', 'NEAR2', 'NEAR3']);
  assert.ok(a.sent[0].text.length < 4096);
  const b = make({ shops, links, today: '2026-12-28', props: a.props });
  b.ctx.maybeSendFollowUp_();
  const next = JSON.parse(b.props.FOLLOWUP_SENT);
  assert.equal(b.sent.length, 1);
  assert.deepEqual(Object.keys(next).filter((k) => next[k] === '2026-12-28').filter((k) => ids.includes(k)), []);
});

test('送れない時: 提携先 → 日報 のトピックへ。両方だめなら3回まで・休みの記録は付けない', () => {
  const a = make({ shops: [shop('A')], send: (o) => ({ ok: o.message_thread_id === 22 }) });
  a.ctx.maybeSendFollowUp_(); a.ctx.maybeSendFollowUp_();
  assert.deepEqual(a.sent.map((s) => s.thread), [11, 22]);
  const b = make({ shops: [shop('A')], send: () => ({ ok: false }) });
  for (let i = 0; i < 6; i++) b.ctx.maybeSendFollowUp_();
  assert.equal(b.sent.length, 6);   // 3回 × 2トピック
  assert.equal(b.props.FOLLOWUP_SENT, undefined);
});

test('店名・メモの記号は文字として出す／候補が無い週は送らない', () => {
  const a = make({ shops: [shop('A', { '店名': 'A<b>&', 'メモ': '<i>x' })] }); a.ctx.maybeSendFollowUp_();
  assert.ok(a.sent[0].text.includes('A&lt;b&gt;&amp;') && a.sent[0].text.includes('&lt;i&gt;x'));
  const b = make({ shops: [shop('A', { '最終訪問日': '2026-12-20' })] }); b.ctx.maybeSendFollowUp_(); b.ctx.maybeSendFollowUp_();
  assert.equal(b.sent.length, 0); assert.equal(b.props.FOLLOWUP_LAST, '2026-12-21');
});

test('メモ: クメール語＋日本語の組がいくつ並んでいても、日本語の部分だけをつなぐ', () => {
  const { ctx } = make();
  assert.equal(ctx.partnersMemo_('🇰🇭 ភាសាខ្មែរ\n\nកខគ\n\n🇯🇵 日本語\n\n1つめ\n\nភាសាខ្មែរ（クメール語）\n\nឃង\n\n日本語（日報用）\n\n2つめ'), '1つめ 2つめ');
  assert.equal(ctx.partnersMemo_('反応よかった\n\n🇰🇭 ភាសាខ្មែរ\n\nកខ\n\n🇯🇵 日本語\n\n後で電話'), '反応よかった 後で電話');
  assert.equal(ctx.partnersMemo_('កខ\n日本語\n後で電話'), '後で電話');
  assert.equal(ctx.partnersMemo_('កខ'), 'កខ');
  assert.equal(ctx.partnersMemo_('彼は日本語が話せます'), '彼は日本語が話せます');
});

test('グループの様子: 行がある店だけに付く。二重登録をまとめても残る。タブが無くても一覧は出る', () => {
  const row = { shop_id: 'A', '店名': 'x', '最後の会話': '2026/12/16', '今の状況': '話が\n進んでいる', '次にやること': '訪問', '入金': '10$ 待ち', '確かめた日': '2026-12-17' };
  const shops = [shop('A', { '店名': 'Z' }), shop('A2', { '店名': 'Z', '最終訪問日': '2026-12-01' }), shop('B')];
  const r = plain(make({ shops, groups: [row, { shop_id: 'B', '今の状況': '' }] }).ctx.portalPartners_({}));
  assert.deepEqual(r.shops.map((s) => [s.id, s.group]), [['A2', { now: '話が 進んでいる', next: '訪問', pay: '10$ 待ち', last: '2026-12-16', checked: '2026-12-17' }], ['B', null]]);
  assert.deepEqual(plain(make({ shops: [shop('A')] }).ctx.portalPartners_({})).shops.map((s) => s.group), [null]);
});
