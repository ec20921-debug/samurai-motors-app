/**
 * v7-operations: 教育アプリの記録を返す配信（TrainingFeedback.gs・2026-12-01）
 *
 * 実行: node --test "tests/*.test.js"   （見本の文面を見る: SAMPLE=1 node tests/ops_training_feedback.test.js）
 *
 *   - 毎日のひとこと：その日に記録がある人だけ・分数と正解の数・見直す問題は2問まで・ほかの人の記録は混ざらない
 *   - 教える人へ：「教える人」が TRUE の人にだけ・自分以外の人のまちがえた問題と正しい答えだけ（点数は入れない）
 *   - 管理グループへ：人ごとのまとめ・2人以上がまちがえた問題・「分かりにくい」・スタッフの声（HTML は無害化）
 *   - スイッチが '1' でなければ送らない・時刻窓の外は送らない・同じ日に2回送らない・ふりかえりは3日あける
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const OPS = path.join(__dirname, '..', 'v7-operations');
const HEAD = ['受信日時', '番号', 'スタッフID', '種類', '対象', '起きた日時', '版', '言語', '記録ID'];
const Q_ROWS = [
  ['ID', '単元', '問題（日本語）', '問題（クメール語）', '正しい答え（日本語）', '正しい答え（クメール語）'],
  ['Q-S2-1', 'S2', 'ONRの、ふつうのまぜ方は？', 'ការលាយ ONR ធម្មតា គឺប៉ុន្មាន?', '水256：ONR 1', 'ទឹក 256 : ONR 1'],
  ['Q-S5-1', 'S5', 'クロスの面が汚れた。どうする？', 'ផ្ទៃក្រណាត់ប្រឡាក់។ ធ្វើដូចម្តេច?', 'きれいな面に変える', 'ប្តូរទៅផ្ទៃស្អាត'],
  ['Q-S6-1', 'S6', 'ドアに泥のかたまりが付いている。はじめにすることは？', 'មានដុំភក់ជាប់នឹងទ្វារ។ ធ្វើអ្វីមុនគេ?', 'ONRでふやかす', 'បាញ់ ONR ឱ្យទន់'],
  ['Q-BASIC-1', 'BASIC', 'お客様に傷のことを話すとき、正しい言い方は？', 'ពេលពន្យល់អតិថិជនអំពីស្នាមកោស ត្រូវនិយាយយ៉ាងដូចម្តេច?', '「目立たなくします」', '«នឹងធ្វើឲ្យមើលមិនសូវឃើញ»']
];

function fmt(d, tz, f) {
  const p = {};
  new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
    .formatToParts(d).forEach((x) => { p[x.type] = x.value; });
  if (p.hour === '24') p.hour = '00';
  return f.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day).replace('HH', p.hour).replace('mm', p.minute).replace('ss', p.second);
}

class Sheet {
  constructor(rows) { this.rows = rows; }
  getDataRange() { return { getValues: () => this.rows.map((r) => r.slice()) }; }
  getLastRow() { return this.rows.length; }
  getRange(r, c, nr, nc) { return { getValues: () => this.rows.slice(r - 1, r - 1 + nr).map((row) => Array.from({ length: nc }, (_, j) => (row[c - 1 + j] === undefined ? '' : row[c - 1 + j]))) }; }
}

// at はプノンペン時刻（+07:00）で書く
const rec = (no, id, type, ref, at) => [at.replace('T', ' ').substring(0, 19), no, id, type, ref, new Date(at + '+07:00').toISOString(), '0.26', 'km', 'x'];
function sampleRows() {
  const rows = [HEAD];
  const N = (type, ref, at) => rows.push(rec('2', 'STAFF-006', type, ref, at));
  const T = (type, ref, at) => rows.push(rec('3', 'STAFF-008', type, ref, at));
  // ナビン：12/7 と 12/9 にやった
  for (let i = 0; i < 9; i++) N('view', 'TIME-1m', '2026-12-07T08:0' + i + ':00');
  N('correct', 'Q-BASIC-1', '2026-12-07T08:03:00'); N('incorrect', 'Q-S2-1', '2026-12-07T08:05:00'); N('incorrect', 'Q-S2-1', '2026-12-07T08:06:00');
  N('correct', 'Q-S5-1', '2026-12-07T08:07:00'); N('unclear', 'Q-S6-1', '2026-12-07T08:08:00');
  for (let i = 0; i < 6; i++) N('view', 'TIME-1m', '2026-12-09T08:1' + i + ':00');
  N('correct', 'Q-S2-1', '2026-12-09T08:11:00'); N('incorrect', 'Q-S6-1', '2026-12-09T08:12:00'); N('stamp', 'GLASS', '2026-12-09T08:14:00');
  N('question', 'ONR <b>256</b> ប្រើសម្រាប់អ្វី?', '2026-12-09T08:15:00');
  // ティヌン：12/9 だけ
  for (let i = 0; i < 4; i++) T('view', 'TIME-1m', '2026-12-09T09:0' + i + ':00');
  T('incorrect', 'Q-S6-1', '2026-12-09T09:02:00'); T('correct', 'Q-BASIC-1', '2026-12-09T09:03:00'); T('exam_done', 'NYUMON-EXAM 18/20 pass', '2026-12-09T09:04:00');
  // 範囲の外（12/5）
  N('incorrect', 'Q-S5-1', '2026-12-05T08:00:00');
  return rows;
}

function makeCtx(opts) {
  opts = opts || {};
  const sheets = {
    '人': new Sheet([['番号', 'スタッフID', '名前', '有効', '教える人', 'メモ'], ['1', 'STAFF-001', 'ロン', 'TRUE', 'TRUE', ''], ['2', 'STAFF-006', 'ナビン', true, '', ''], ['3', 'STAFF-008', 'ティヌン', 'TRUE', 'FALSE', '']]),
    '記録': new Sheet(opts.rows || sampleRows()),
    '問題': new Sheet(Q_ROWS)
  };
  Object.assign(sheets, opts.sheets || {});
  const props = Object.assign({}, opts.props || {});
  const sent = [], logs = [];
  const staff = { 'STAFF-001': { staffId: 'STAFF-001', chatId: '111', nameJp: 'ロン', nameEn: 'Ron' }, 'STAFF-006': { staffId: 'STAFF-006', chatId: '222', nameJp: 'ナビン', nameEn: 'Navin' }, 'STAFF-008': { staffId: 'STAFF-008', chatId: '333', nameJp: 'ティヌン', nameEn: 'Tinun' } };
  const state = { now: new Date(opts.now || '2026-12-09T21:05:00+09:00') };
  const RealDate = Date;
  class FakeDate extends RealDate { constructor(...a) { if (a.length) super(...a); else super(state.now.getTime()); } static now() { return state.now.getTime(); } }
  const ctx = {
    Date: FakeDate, console, OPS_TZ: 'Asia/Phnom_Penh', BOT_TYPE: { INTERNAL: 'internal' },
    Logger: { log: (s) => logs.push(String(s)) },
    Utilities: { formatDate: fmt },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; } }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => {} }) },
    LanguageApp: { translate: (t) => '（訳）' + t.length + '字' },
    SpreadsheetApp: { openById: (id) => {
      const nh = (opts.nihongo || {})[id];
      if (nh === 'ERROR') throw new Error('no access');
      if (nh) return { getSheetByName: (n) => nh[n] || null, getSpreadsheetTimeZone: () => 'Asia/Phnom_Penh' };
      if (/^1ggs8|^1yBs0/.test(String(id))) return { getSheetByName: () => null, getSpreadsheetTimeZone: () => 'Asia/Phnom_Penh' };
      return { getSheetByName: (n) => sheets[n] || null };
    } },
    findStaffById: (id) => staff[id] || null,
    portalRoleOf_: () => opts.role || null,
    getConfig: () => ({ adminGroupId: '-100999', adminDailyReportThreadId: '77' }),
    sendMessage: (bot, chatId, text, o) => { sent.push({ bot, chatId, text, o }); return { ok: true }; }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(OPS, 'TrainingLog.gs'), 'utf8'), ctx, { filename: 'TrainingLog.gs' });
  vm.runInContext(fs.readFileSync(path.join(OPS, 'TrainingFeedback.gs'), 'utf8'), ctx, { filename: 'TrainingFeedback.gs' });
  vm.runInContext(fs.readFileSync(path.join(OPS, 'StudyDigest.gs'), 'utf8'), ctx, { filename: 'StudyDigest.gs' });   // 送り先（studyThreadId_）
  return { ctx, sent, logs, props, state };
}

test('毎日のひとこと：その日に記録がある人だけ・分数と正解の数・見直す問題と正しい答え', () => {
  const { ctx, sent } = makeCtx();
  const out = ctx.trainingFbSendDaily_('2026-12-07', false);
  assert.equal(out.length, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, '222');
  const t = sent[0].text;
  assert.ok(t.includes('9 '), '9分');
  assert.match(t, /2 .*4 /, '4問のうち2問正解');
  assert.ok(t.includes('ការលាយ ONR ធម្មតា គឺប៉ុន្មាន?') && t.includes('ទឹក 256 : ONR 1'));
  assert.ok(!t.includes('Q-S6-1') && !t.includes('ដុំភក់'), '「分かりにくい」だけの問題は見直しに出さない');
  assert.ok(!/[ぁ-んァ-ン一-龥]/.test(t), '本人への文に日本語は入れない');
});

test('毎日のひとこと：本番テストの結果が出る・ほかの人の記録は混ざらない・記録が無い日は送らない', () => {
  const { ctx, sent } = makeCtx();
  ctx.trainingFbSendDaily_('2026-12-09', false);
  assert.deepEqual(sent.map((s) => s.chatId).sort(), ['222', '333']);
  const tinun = sent.find((s) => s.chatId === '333').text, navin = sent.find((s) => s.chatId === '222').text;
  assert.ok(tinun.includes('18/20'));
  assert.ok(!navin.includes('18/20'));
  assert.match(tinun, /1 .*2 /);
  sent.length = 0;
  assert.equal(ctx.trainingFbSendDaily_('2026-12-08', false).length, 0);
  assert.equal(sent.length, 0);
});

test('教える人へ：「教える人」が TRUE の人にだけ・ほかの人のまちがえた問題と答えだけ・点数は入れない', () => {
  const { ctx, sent } = makeCtx();
  const out = ctx.trainingFbSendReview_(new Date('2026-12-09T21:05:00+09:00'), false);
  const teach = sent.filter((s) => s.chatId === '111');
  assert.equal(teach.length, 1);
  const t = teach[0].text;
  assert.ok(t.includes('👤 Navin') && t.includes('👤 Tinun'));
  assert.ok(t.includes('ការលាយ ONR ធម្មតា គឺប៉ុន្មាន?') && t.includes('ទឹក 256 : ONR 1'));
  assert.ok(t.includes('2 '), '2回まちがえた');
  assert.ok(!/%|18\/20/.test(t), '点数・本番テストの結果は教える人への文に入れない');
  assert.ok(!t.includes('ផ្ទៃក្រណាត់'), '範囲の外（12/5）のまちがいは入れない');
  assert.equal(out.teach.length, 1);
  assert.equal(sent.filter((s) => s.chatId === '222' || s.chatId === '333').length, 0, '新人には送らない');
});

test('管理グループへ：人ごとのまとめ・2人以上がまちがえた問題・分かりにくい・スタッフの声（HTML は無害化）', () => {
  const { ctx, sent } = makeCtx();
  ctx.trainingFbSendReview_(new Date('2026-12-09T21:05:00+09:00'), false);
  const g = sent.find((s) => s.chatId === '-100999');
  assert.ok(g);
  assert.equal(g.o.message_thread_id, 77);
  assert.equal(g.o.parse_mode, 'HTML');
  const t = g.text;
  assert.ok(t.includes('（12/7〜12/9）'));
  assert.ok(t.includes('<b>ロン</b>：記録なし'));
  assert.ok(t.includes('<b>ナビン</b>：やった日 2/3日・15分・問題 6問（正解 3＝50%）・スタンプ 1'));
  assert.ok(t.includes('<b>ティヌン</b>：やった日 1/3日・4分・問題 2問（正解 1＝50%）'));
  assert.ok(t.includes('🎓 本番テスト：NYUMON-EXAM 18/20 pass'));
  assert.ok(t.includes('2人がまちがえた：Q-S6-1'));
  assert.ok(t.includes('「分かりにくい」が押された：Q-S6-1'));
  assert.ok(t.includes('スタッフが書いた文：1件'));
  assert.ok(!t.includes('256&lt;'), '書いた文そのものは、毎日の「スタッフの声」で送る');
});

test('スタッフの声：その日のうちに管理グループへ・日本語の機械訳と原文・HTML は無害化・無い日は送らない', () => {
  const { ctx, sent } = makeCtx();
  const html = ctx.trainingFbSendNotes_('2026-12-09', false);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, '-100999');
  assert.equal(sent[0].o.message_thread_id, 77);
  assert.ok(html.includes('❓ 質問｜<b>ナビン</b>'));
  assert.ok(html.includes('日本語（機械訳）：（訳）'));
  assert.ok(html.includes('原文：ONR &lt;b&gt;256&lt;/b&gt;') && !html.includes('<b>256</b>'));
  sent.length = 0;
  assert.equal(ctx.trainingFbSendNotes_('2026-12-07', false), '');
  assert.equal(sent.length, 0);
});

test('だれも記録が無い3日は、管理グループへ1行だけ・教える人には送らない', () => {
  const { ctx, sent } = makeCtx({ rows: [HEAD] });
  ctx.trainingFbSendReview_(new Date('2026-12-09T21:05:00+09:00'), false);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.includes('この3日、学習の記録はありません。'));
});

test('スイッチが 1 でなければ送らない・時刻窓の外は送らない', () => {
  const off = makeCtx();
  off.ctx.maybeSendTrainingFeedback_();
  assert.equal(off.sent.length, 0);
  const early = makeCtx({ props: { TRAINING_FEEDBACK_ON: '1' }, now: '2026-12-10T08:59:00+09:00' });
  early.ctx.maybeSendTrainingFeedback_();
  assert.equal(early.sent.length, 0);
  const late = makeCtx({ props: { TRAINING_FEEDBACK_ON: '1' }, now: '2026-12-10T09:30:00+09:00' });
  late.ctx.maybeSendTrainingFeedback_();
  assert.equal(late.sent.length, 0);
});

test('同じ日に2回送らない・ふりかえりは3日あける（始めた日は送らない）', () => {
  const quiet = makeCtx({ props: { TRAINING_FEEDBACK_ON: '1', TRAINING_FB_LAST_REVIEW: '2026-12-07' }, now: '2026-12-10T09:00:00+09:00' });
  quiet.ctx.maybeSendTrainingFeedback_();
  assert.deepEqual(quiet.sent.map((s) => s.chatId), ['-100999'], '毎日のひとことは送らない。その日のスタッフの声だけ管理グループへ');
  const a = makeCtx({ props: { TRAINING_FEEDBACK_ON: '1', TRAINING_FB_DAILY_ON: '1', TRAINING_FB_LAST_REVIEW: '2026-12-07' }, now: '2026-12-10T09:00:00+09:00' });
  a.ctx.maybeSendTrainingFeedback_();
  assert.deepEqual(a.sent.map((s) => s.chatId).sort(), ['-100999', '222', '333'], '12/10 の朝は、12/9 の毎日のひとことと声（ふりかえりは 12/11 の朝）');
  assert.ok(!a.sent.find((s) => s.chatId === '-100999').text.includes('ふりかえり'));
  a.state.now = new Date('2026-12-10T09:01:00+09:00');
  a.ctx.maybeSendTrainingFeedback_();
  assert.equal(a.sent.length, 3, '次の1分でもう一度は送らない');
  a.sent.length = 0;
  a.state.now = new Date('2026-12-11T09:00:00+09:00');
  a.ctx.maybeSendTrainingFeedback_();
  assert.ok(a.sent.some((s) => s.chatId === '-100999' && s.text.includes('（12/8〜12/10）')), '12/11 の朝に、12/8〜12/10 のふりかえり');
  assert.equal(a.props.TRAINING_FB_LAST_REVIEW, '2026-12-10');
  const b = makeCtx({ now: '2026-12-07T10:00:00+09:00' });
  b.ctx.trainingFeedbackOn();
  assert.equal(b.props.TRAINING_FEEDBACK_ON, '1');
  assert.equal(b.props.TRAINING_FB_LAST_REVIEW, '2026-12-06', '始めた日（12/7）もふくめた3日ぶんが、12/10 の朝に届く');
  b.props.TRAINING_FB_DAILY_ON = '0';
  for (const d of ['08', '09']) { b.state.now = new Date('2026-12-' + d + 'T09:00:00+09:00'); b.ctx.maybeSendTrainingFeedback_(); }
  assert.ok(!b.sent.some((s) => s.text.includes('ふりかえり')), '12/8・12/9 の朝はふりかえりを送らない');
  b.state.now = new Date('2026-12-10T09:00:00+09:00'); b.ctx.maybeSendTrainingFeedback_();
  assert.ok(b.sent.some((s) => s.text.includes('（12/7〜12/9）')), '12/10 の朝に 12/7〜12/9');
});

test('文面だけ見る（trainingFeedbackPreview）は何も送らない', () => {
  const { ctx, sent, logs } = makeCtx();
  const r = ctx.trainingFeedbackPreview();
  assert.equal(sent.length, 0);
  assert.equal(r.daily, 2);
  assert.ok(logs.some((l) => l.includes('管理グループへ')));
});

test('名鑑の学習：全部・経営の役割にだけ返す（member・ログインなしには返さない）', () => {
  for (const role of ['member', 'staff', '', null]) {
    const { ctx } = makeCtx({ role });
    assert.deepEqual(JSON.parse(JSON.stringify(ctx.trainingProgress_({ token: 't', apikey: 'k' }))), { ok: false, error: 'FORBIDDEN' });
  }
  for (const role of ['admin', 'exec']) assert.equal(makeCtx({ role }).ctx.trainingProgress_({ token: 't', apikey: 'k' }).ok, true);
});

test('名鑑の学習：人ごとの達成レベル・できた問題（いちばん新しい答え）・14日の学習・今まちがえている問題', () => {
  const { ctx } = makeCtx({ role: 'admin' });
  const r = JSON.parse(JSON.stringify(ctx.trainingProgress_({ token: 't', apikey: 'k' })));
  assert.equal(r.days.length, 14);
  assert.equal(r.days[13], '2026-12-09');
  const n = r.people['STAFF-006'], t = r.people['STAFF-008'], ron = r.people['STAFF-001'];
  assert.equal(n.level, '学習中');
  assert.equal(n.coreTotal, 4);
  assert.equal(n.coreOk, 3, 'Q-BASIC-1・Q-S5-1 は正解、Q-S2-1 は 12/9 に正解し直した、Q-S6-1 はまちがい');
  assert.equal(n.percent, 75);
  assert.deepEqual(n.wrongNow.map((x) => x.id), ['Q-S6-1']);
  assert.equal(n.minutesTotal, 15);
  assert.equal(n.days14, 3, '12/5・12/7・12/9');
  assert.equal(n.lastDay, '2026-12-09');
  assert.equal(n.stamps, 1);
  assert.equal(n.notes, 1);
  assert.equal(t.level, 'NYUMON 合格');
  assert.equal(t.passed, true);
  assert.equal(ron.level, 'まだ始めていない');
  assert.equal(ron.percent, 0);
  assert.ok(n.units.find((u) => u.label === 'SAMURAI WASH' && u.total === 3 && u.ok === 2));
  assert.ok(!JSON.stringify(r).includes('ナビン'), '名前は返さない（名鑑の側でスタッフID とつなぐ）');
});

test('名鑑の学習：日本語アプリの分数（人ごとのシートの「日別」）・読めないシートがあっても、ほかは返す', () => {
  const NAVIN = '1ggs8knh6S1RCcQ2Sg-eqD_yTEPe2CxIu2hVoWzAhc9w', TINUN = '1yBs0y1bVw99LBRheXVDsPG1F0kpbDJ1opIa8l0JqvYQ';
  const daily = new Sheet([['日付', '勉強した分', '回答数', '正解数', '正答率', 'XP', 'ミッション(0-3)', 'ミッション達成', '現場で言えた', '連続日数', 'ランク', '更新'],
    ['2026-11-20', 12.4, 30, 20, 0.66, 50, 3, '🏆', '', 1, 'しろ', ''], ['2026-12-07', 16.2, 40, 30, 0.75, 80, 3, '🏆', '', 1, 'しろ', ''],
    [new Date('2026-12-09T05:00:00+07:00'), 31, 60, 50, 0.83, 120, 3, '🏆', '○', 2, 'きいろ', ''], ['2026-12-08', 0, 0, 0, '', 0, 0, '', '', '', '', '']]);
  const now = new Sheet([['項目', '値'], ['ランク', 'きいろ'], ['XP', 250], ['レッスン', '4 / 25']]);
  const { ctx } = makeCtx({ role: 'admin', nihongo: { [NAVIN]: { '日別': daily, 'いま': now }, [TINUN]: 'ERROR' } });
  const r = JSON.parse(JSON.stringify(ctx.trainingProgress_({ token: 't', apikey: 'k' })));
  const n = r.people['STAFF-006'].nihongo;
  assert.equal(n.minutesTotal, 12 + 16 + 31);
  assert.equal(n.minutes7, 16 + 31);
  assert.equal(n.days14, 2);
  assert.equal(n.mins[13], 31);
  assert.equal(n.mins[11], 16);
  assert.equal(n.lastDay, '2026-12-09');
  assert.equal(n.streak, 2);
  assert.equal(n.rank, 'きいろ');
  assert.equal(n.lesson, '4 / 25');
  assert.equal(r.people['STAFF-008'].nihongo, undefined, '読めないシートの人には付けない');
  assert.equal(r.people['STAFF-008'].level, 'NYUMON 合格', 'NYUMON の分はそのまま返る');
  assert.equal(r.people['STAFF-001'].nihongo, undefined, 'ロン君は日本語アプリの対象ではない');
});

if (process.env.SAMPLE) {
  const { ctx } = makeCtx();
  const d = ctx.trainingFbSendDaily_('2026-12-09', true), r = ctx.trainingFbSendReview_(new Date('2026-12-09T21:05:00+09:00'), true);
  const d7 = ctx.trainingFbSendDaily_('2026-12-07', true);
  console.log('\n===== 毎日のひとこと（ナビン・12/7） =====\n' + d7[0].text);
  d.forEach((x) => console.log('\n===== 毎日のひとこと（' + x.staffId + '・12/9） =====\n' + x.text));
  r.teach.forEach((x) => console.log('\n===== 教える人へ（' + x.staffId + '） =====\n' + x.text));
  console.log('\n===== 管理グループへ =====\n' + r.review);
}

// ── DOJO の免許：いま止まっている所（2026-12-07）──
function licCtx(licRows, extra) {
  const rows = sampleRows();
  (extra || []).forEach((r) => rows.push(r));
  const c = makeCtx({ rows });
  return c;
}
test('DOJO の免許：テスト合格 → 承諾待ち／承諾ずみ → 動画待ち／動画ずみ → 五木田さんの確認待ち／有効・止めた行・基本テスト・不合格は出さない', () => {
  const rows = sampleRows();
  rows.push(rec('2', 'STAFF-006', 'exam_done', 'DOJO-GLASS-EXAM 9/10 pass', '2026-12-08T20:00:00'));
  rows.push(rec('2', 'STAFF-006', 'exam_done', 'DOJO-GLASS-BASIC-EXAM 10/10 pass', '2026-12-08T19:00:00'));
  rows.push(rec('2', 'STAFF-006', 'exam_done', 'DOJO-POLISH-EXAM 5/10 fail', '2026-12-08T20:30:00'));
  rows.push(rec('3', 'STAFF-008', 'exam_done', 'DOJO-HEADLIGHT-EXAM 10/10 pass', '2026-12-08T21:00:00'));
  rows.push(rec('3', 'STAFF-008', 'exam_done', 'DOJO-GLASS-EXAM 10/10 pass', '2026-12-08T21:10:00'));
  rows.push(rec('1', 'STAFF-001', 'exam_done', 'DOJO-GLASS-EXAM 10/10 pass', '2026-12-08T21:20:00'));
  const { ctx, sent } = makeCtx({ rows, sheets: { '免許': new Sheet([
    ['番号', '名前', 'サービス', 'ロン君の承諾の日', '五木田さんのOK', '有効', 'メモ', '書き方', '動画を送った日'],
    ['', '', '', '', '', '', '', '書き方…', ''],
    ['1', 'ロン', 'GLASS', '2026-12-07', true, true, '', '', ''],
    ['3', 'ティヌン', 'HEADLIGHT', '2026-12-09', '', '', '', '', ''],
    ['3', 'ティヌン', 'GLASS', '2026-12-09', '', '', '', '', '2026-12-10'],
    ['3', 'ティヌン', 'POLISH', '2026-12-09', '', 'FALSE', '', '', '']
  ]) } });
  const list = JSON.parse(JSON.stringify(ctx.trainingLicenseWait_()));
  assert.deepEqual(list.map((x) => x.no + ' ' + x.svc + ' ' + x.stage), ['2 GLASS ron', '3 GLASS gokita', '3 HEADLIGHT video']);
  const html = ctx.trainingFbSendLicenseWait_(false);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, '-100999'); assert.equal(sent[0].o.message_thread_id, 77);
  assert.match(html, /ナビン<\/b>：GLASS のテスト合格（12\/8）[\s\S]*ロン君の承諾を待っています/);
  assert.match(html, /ティヌン<\/b>：HEADLIGHT[\s\S]*施工の動画を待っています/);
  assert.match(html, /ティヌン<\/b>：GLASS[\s\S]*動画 済み（12\/10）[\s\S]*五木田さんの確認を待っています/);
  assert.ok(!html.includes('ロン</b>') && !html.includes('POLISH'));
});

test('DOJO の免許：待っているものが無い日は送らない・朝の配信に1日1回だけ入る', () => {
  const a = makeCtx();
  assert.equal(a.ctx.trainingFbSendLicenseWait_(false), '');
  assert.equal(a.sent.length, 0);
  const rows = sampleRows();
  rows.push(rec('2', 'STAFF-006', 'exam_done', 'DOJO-GLASS-EXAM 9/10 pass', '2026-12-08T20:00:00'));
  const b = makeCtx({ rows, now: '2026-12-10T09:05:00+09:00', props: { TRAINING_FEEDBACK_ON: '1', TRAINING_FB_LAST_NOTES: '2026-12-09', TRAINING_FB_LAST_REVIEW: '2026-12-09' } });
  b.ctx.maybeSendTrainingFeedback_(); b.ctx.maybeSendTrainingFeedback_();
  assert.equal(b.sent.filter((s) => /DOJO の免許/.test(s.text)).length, 1);
});
