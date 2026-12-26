/**
 * TrainingFeedback.gs — 教育アプリ（NYUMON）の記録を、本人・教える人（ロン君）・管理グループへ返す（2026-12-01）
 *
 * Daisuke「学習結果の Telegram への配信とフィードバックと改善の流れ」→「お願い」（2026-12-01）
 * 五木田さんの答え（依頼書 D）：流れ＝毎日のひとこと → 3日ごとのふりかえり → ロン君と五木田さんへ返す／
 *   3日ごとは管理グループへ／ロン君には「間違えた部分のみ」／本人には点数を見せる
 *
 * 【送るもの】（どれも勤務Bot から・1分トリガー pollInternalBot → maybeSendTrainingFeedback_）
 *   1) 毎日のひとこと（本人の Telegram へ・クメール語）… 【ふだんは切】結果はアプリの中に出す方針（2026-12-01 Daisuke）。TRAINING_FB_DAILY_ON が '1' のときだけ。その日に記録がある人だけ。分数・正解の数・見直す問題（2問まで）・本番テストの結果
 *   2) 教える人へ（3日ごと・クメール語）… 「人」タブの「教える人」が TRUE の人へ。ほかの人がまちがえた問題と正しい答えだけ（点数は入れない）
 *   3) 3日ごとのふりかえり（管理グループへ・日本語）… 人ごとのまとめ・見直したい問題・スタッフが書いた文（機械訳つき）
 *      2026-12-14〜：「学習」トピックがある時は別の1通にせず、朝9時の学習のまとめ（StudyDigest.gs）の中に短く入れる（1日1通）
 *
 * 【止め方・始め方】 Script Property「TRAINING_FEEDBACK_ON」が '1' のときだけ送る。
 *   始める＝trainingFeedbackOn を実行（次のふりかえりは3日後）／止める＝trainingFeedbackOff を実行／文面だけ見る＝trainingFeedbackPreview（送らない）
 *
 * 【時刻】 毎朝 9:00〜9:29 JST（＝プノンペン 7時）に、前の日までの分を送る（スタッフは夜に社宅で学ぶため）。日付はプノンペンの日付で数える
 * 【問題の文】 記録のシートの「問題」タブ（ID・単元・問題〈日本語／クメール語〉・正しい答え〈日本語／クメール語〉）。アプリの版が変わったら入れ直す
 * 【クメール語】 送信文の決まり文句は Panha 校閲済み（2026-12-01）。問題と答えの文はアプリの中の文をそのまま出す
 */

const TRAINING_FB_ON_PROP_ = 'TRAINING_FEEDBACK_ON';
const TRAINING_FB_DAILY_ON_PROP_ = 'TRAINING_FB_DAILY_ON';   // '1' のときだけ「毎日のひとこと」を送る（ふだんは切）
const TRAINING_FB_DAILY_PROP_ = 'TRAINING_FB_LAST_DAILY';
const TRAINING_FB_REVIEW_PROP_ = 'TRAINING_FB_LAST_REVIEW';
const TRAINING_FB_NOTES_PROP_ = 'TRAINING_FB_LAST_NOTES';
const TRAINING_FB_LIC_PROP_ = 'TRAINING_FB_LAST_LIC';       // 「DOJO の免許 — いま止まっている所」を送った日
const TRAINING_Q_SHEET_ = '問題';
const TRAINING_FB_TZ_ = 'Asia/Phnom_Penh';
const TRAINING_FB_REVIEW_DAYS_ = 3;
const TRAINING_FB_SCAN_ROWS_ = 12000;   // 記録のシートの下から読む行数（3人×3日ぶんには十分）
const TRAINING_FB_DAY_MS_ = 24 * 3600 * 1000;

// クメール語の決まり文句（Panha 校閲済み 2026-12-01・言いかえない）
const TRAINING_FB_KM_ = {
  dailyHead: '📚 SAMURAI NYUMON — លទ្ធផលថ្ងៃនេះ',
  minutes: '⏱ បានរៀន {m} នាទី',
  quiz: '✅ ឆ្លើយត្រូវ {c} សំណួរ ក្នុងចំណោម {n} សំណួរ',
  allOk: '👏 ឆ្លើយត្រូវទាំងអស់!',
  again: '🔁 សំណួរដែលគួរមើលម្តងទៀត៖',
  answer: 'ចម្លើយត្រូវ៖ {a}',
  examPass: '🎓 តេស្តផ្លូវការ៖ {r} — ជាប់',
  examFail: '🎓 តេស្តផ្លូវការ៖ {r} — មិនទាន់ជាប់ទេ',
  dailyClose: 'សូមអរគុណដែលបានខិតខំរៀនថ្ងៃនេះ។',
  teachHead: '📚 NYUMON — សំណួរដែលបុគ្គលិកមិនទាន់ឆ្លើយត្រូវ ({d} ថ្ងៃចុងក្រោយ)',
  times: '(ខុស {k} ដង)',
  teachClose: 'សូមជួយពន្យល់ចំណុចទាំងនេះម្តងទៀត។ សូមអរគុណ!'
};

function trainingFbEsc_(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function trainingFbFill_(tpl, vars) {
  return tpl.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] == null ? '' : String(vars[k]); });
}
function trainingFbDay_(d) { return Utilities.formatDate(d, TRAINING_FB_TZ_, 'yyyy-MM-dd'); }

/** now をふくむ直近 n 日の日付（古い順） */
function trainingFbDays_(now, n) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push(trainingFbDay_(new Date(now.getTime() - i * TRAINING_FB_DAY_MS_)));
  return out;
}

/** 記録の1行が「何日の記録か」（端末の時刻 at を使う。おかしければ受信日時） */
function trainingFbRowDay_(received, at) {
  const rec = received instanceof Date ? received : new Date(String(received).replace(' ', 'T') + '+07:00');
  const a = at instanceof Date ? at : new Date(String(at));
  const recOk = !isNaN(rec.getTime()), aOk = !isNaN(a.getTime());
  if (aOk && (!recOk || (a.getTime() <= rec.getTime() + TRAINING_FB_DAY_MS_ && a.getTime() >= rec.getTime() - 14 * TRAINING_FB_DAY_MS_))) return trainingFbDay_(a);
  return recOk ? trainingFbDay_(rec) : '';
}

/** 「記録」タブ → days に入る日の記録だけ [{ no, type, ref, day, dojo }]（dojo＝技術編 DOJO の記録。版の名前が dojo-… で見分ける） */
function trainingFbRecords_(days) {
  const sheet = trainingSs_().getSheetByName(TRAINING_REC_SHEET_);
  if (!sheet) return [];
  const last = sheet.getLastRow();
  if (last < 2) return [];
  const from = Math.max(2, last - TRAINING_FB_SCAN_ROWS_ + 1);
  const vals = sheet.getRange(from, 1, last - from + 1, TRAINING_REC_HEADERS_.length).getValues();
  const want = {};
  days.forEach(function (d) { want[d] = true; });
  const out = [];
  for (let i = 0; i < vals.length; i++) {
    const r = vals[i];
    const day = trainingFbRowDay_(r[0], r[5]);
    if (!want[day]) continue;
    out.push({ no: String(r[1]).trim(), type: String(r[3]).trim(), ref: String(r[4]), day: day, dojo: /^dojo/i.test(String(r[6] || '')) });
  }
  return out;
}

/** 記録 → 番号ごとのまとめ */
function trainingFbStats_(recs) {
  const by = {};
  recs.forEach(function (r) {
    const st = by[r.no] || (by[r.no] = { minutes: 0, answered: 0, correct: 0, days: {}, wrong: {}, unclear: {}, stamps: 0, exams: [], notes: [] });
    st.days[r.day] = true;
    if (r.type === 'view' && r.ref === 'TIME-1m') { st.minutes++; return; }
    if (r.type === 'correct' || r.type === 'incorrect' || r.type === 'retry_correct' || r.type === 'retry_incorrect') {
      const ok = r.type === 'correct' || r.type === 'retry_correct';
      st.answered++;
      if (ok) st.correct++; else st.wrong[r.ref] = (st.wrong[r.ref] || 0) + 1;
      return;
    }
    if (r.type === 'exam_incorrect') { st.wrong[r.ref] = (st.wrong[r.ref] || 0) + 1; return; }
    if (r.type === 'exam_done') { st.exams.push(r.ref); return; }
    if (r.type === 'unclear') { st.unclear[r.ref] = true; return; }
    if (r.type === 'stamp') { st.stamps++; return; }
    if (r.type === 'idea' || r.type === 'question' || r.type === 'today') { st.notes.push({ type: r.type, text: r.ref }); return; }
  });
  return by;
}

/**
 * DOJO の記録だけのまとめ → { 番号: { minutes, answered, correct, quiz, quizOk, days } }（2026-12-17 ロン君は DOJO がメイン）
 * DOJO のテストは正解も1問ずつ届く（exam_correct）ので、問題数に入れる
 */
function trainingFbDojoStats_(recs) {
  const by = {};
  recs.forEach(function (r) {
    if (!r.dojo) return;
    const time = r.type === 'view' && r.ref === 'TIME-1m', m = /^(?:retry_|exam_)?(correct|incorrect)$/.exec(r.type);
    if (!time && !m) return;   // ページを開いただけは「やった」に数えない（NYUMON と同じ）
    const st = by[r.no] || (by[r.no] = { minutes: 0, answered: 0, correct: 0, quiz: 0, quizOk: 0, days: {} });
    st.days[r.day] = true;
    if (time) st.minutes++;
    else {
      const ok = m[1] === 'correct';
      st.answered++; if (ok) st.correct++;
      if (!/^exam_/.test(r.type)) { st.quiz++; if (ok) st.quizOk++; }   // 練習の分（trainingFbStats_ の問題数にも入る。引き算に使う）
    }
  });
  return by;
}

const TRAINING_FB_NO_DOJO_ = { minutes: 0, answered: 0, correct: 0, quiz: 0, quizOk: 0, days: {} };   // DOJO の記録が無い人

/** ふりかえりの「やった日・分」。DOJO がメインの人（「人」タブの DOJO が TRUE）は DOJO を先に。やっていなければ、そう書く */
function trainingFbTimeParts_(st, dj, dojoMain, nDays) {
  const parts = ['やった日 ' + Object.keys(st.days).length + '/' + nDays + '日'], dojoDays = Object.keys(dj.days).length;
  if (dojoMain || dojoDays) {
    parts.push('🥋 DOJO ' + (dojoDays ? dojoDays + '日・' + dj.minutes + '分' + (dj.answered ? '・' + dj.answered + '問（正解 ' + dj.correct + '）' : '') : 'やっていません'));
    if (st.minutes > dj.minutes) parts.push('NYUMON ' + (st.minutes - dj.minutes) + '分');
  } else parts.push(st.minutes + '分');
  return parts;
}

/** 「問題」タブ → { ID: { unit, jp, km, ansJp, ansKm } } */
function trainingFbQuestions_() {
  const out = {};
  const sheet = trainingSs_().getSheetByName(TRAINING_Q_SHEET_);
  if (!sheet) return out;
  const vals = sheet.getDataRange().getValues();
  for (let r = 1; r < vals.length; r++) {
    const id = String(vals[r][0] || '').trim();
    if (id) out[id] = { unit: String(vals[r][1] || ''), jp: String(vals[r][2] || ''), km: String(vals[r][3] || ''), ansJp: String(vals[r][4] || ''), ansKm: String(vals[r][5] || '') };
  }
  return out;
}

/** まちがえた問題を、多い順に（同じ数なら ID 順） */
function trainingFbWrongList_(st) {
  return Object.keys(st.wrong).sort(function (a, b) { return (st.wrong[b] - st.wrong[a]) || (a < b ? -1 : 1); });
}

/** 本番テストの結果の文字（例：NYUMON-EXAM 18/20 pass）→ { score, pass, known } */
function trainingFbExam_(ref) {
  const m = /(\d+\s*\/\s*\d+)\s*(pass|fail)?/i.exec(String(ref));
  return m ? { score: m[1].replace(/\s+/g, ''), pass: String(m[2] || '').toLowerCase() === 'pass', known: !!m[2] } : null;
}

/** 毎日のひとこと（本人へ・クメール語）。返すものが無ければ '' */
function trainingFbDailyText_(st, Q) {
  const K = TRAINING_FB_KM_, lines = [K.dailyHead];
  if (st.minutes > 0) lines.push(trainingFbFill_(K.minutes, { m: st.minutes }));
  if (st.answered > 0) {
    lines.push(trainingFbFill_(K.quiz, { c: st.correct, n: st.answered }));
    if (st.correct === st.answered) lines.push(K.allOk);
  }
  st.exams.forEach(function (ref) {
    const ex = trainingFbExam_(ref);
    if (ex && ex.known) lines.push(trainingFbFill_(ex.pass ? K.examPass : K.examFail, { r: ex.score }));
  });
  if (lines.length === 1) return '';
  const wrong = trainingFbWrongList_(st).filter(function (id) { return Q[id] && Q[id].km; }).slice(0, 2);
  if (wrong.length) {
    lines.push('', K.again);
    wrong.forEach(function (id) {
      lines.push('• ' + Q[id].km);
      if (Q[id].ansKm) lines.push('  ' + trainingFbFill_(K.answer, { a: Q[id].ansKm }));
    });
  }
  lines.push('', K.dailyClose);
  return lines.join('\n');
}

/** 教える人へ（クメール語）。まちがえた問題と正しい答えだけ。無ければ '' */
function trainingFbTeachText_(items) {
  const K = TRAINING_FB_KM_, lines = [];
  items.forEach(function (it) {
    const rows = [];
    trainingFbWrongList_(it.st).slice(0, 8).forEach(function (id) {
      const q = it.Q[id];
      if (!q || !q.km) return;
      rows.push('• ' + q.km + (it.st.wrong[id] > 1 ? ' ' + trainingFbFill_(K.times, { k: it.st.wrong[id] }) : ''));
      if (q.ansKm) rows.push('  ' + trainingFbFill_(K.answer, { a: q.ansKm }));
    });
    if (rows.length) { lines.push('', '👤 ' + it.name); Array.prototype.push.apply(lines, rows); }
  });
  if (!lines.length) return '';
  return [trainingFbFill_(K.teachHead, { d: TRAINING_FB_REVIEW_DAYS_ })].concat(lines, ['', K.teachClose]).join('\n');
}

function trainingFbJa_(text) {
  try { return String(LanguageApp.translate(String(text), '', 'ja') || ''); } catch (e) { return ''; }
}

/** 3日ごとのふりかえり（管理グループへ・日本語・Telegram HTML） */
function trainingFbReviewHtml_(days, people, by, Q, dojoBy) {
  const E = trainingFbEsc_, md = function (d) { return Number(d.substring(5, 7)) + '/' + Number(d.substring(8, 10)); };
  const lines = ['📚 <b>教育アプリ NYUMON — ' + days.length + '日ごとのふりかえり</b>（' + md(days[0]) + '〜' + md(days[days.length - 1]) + '）'];
  const nos = Object.keys(people).filter(function (no) { return people[no].active; }).sort(function (a, b) { return Number(a) - Number(b); });
  if (!nos.some(function (no) { return by[no]; })) {
    lines.push('', 'この' + days.length + '日、学習の記録はありません。');
    return lines.join('\n');
  }
  const qLabel = function (id) { return E(id) + (Q[id] && Q[id].jp ? ' ' + E(Q[id].jp) : ''); };
  const NOTE = { idea: 'アイデア', question: '質問', today: '今日のひと言' };
  const wrongPeople = {}, unclear = {}, notes = [];
  nos.forEach(function (no) {
    const st = by[no], name = E(people[no].name || ('番号' + no));
    if (!st) { lines.push('', '👤 <b>' + name + '</b>：' + (people[no].leave ? '🌴 休暇中' : people[no].dojo ? '🥋 DOJO やっていません（ほかの記録もなし）' : '記録なし')); return; }
    const dj = (dojoBy || {})[no] || TRAINING_FB_NO_DOJO_;
    const parts = trainingFbTimeParts_(st, dj, people[no].dojo, days.length);
    const ans = st.answered - dj.quiz, ok = st.correct - dj.quizOk;   // DOJO の問題は上に出したので、ここは NYUMON の分だけ
    if (ans) parts.push('問題 ' + ans + '問（正解 ' + ok + '＝' + Math.round(ok * 100 / ans) + '%）');
    if (st.stamps) parts.push('スタンプ ' + st.stamps);
    lines.push('', '👤 <b>' + name + '</b>：' + parts.join('・'));
    st.exams.forEach(function (ref) { lines.push('　🎓 本番テスト：' + E(ref)); });
    const wl = trainingFbWrongList_(st);
    if (wl.length) {
      lines.push('　まちがえた問題：');
      wl.slice(0, 8).forEach(function (id) { lines.push('　・' + qLabel(id) + (st.wrong[id] > 1 ? '（' + st.wrong[id] + '回）' : '')); });
      if (wl.length > 8) lines.push('　・ほか ' + (wl.length - 8) + '問');
    }
    wl.forEach(function (id) { wrongPeople[id] = (wrongPeople[id] || 0) + 1; });
    Object.keys(st.unclear).forEach(function (id) { unclear[id] = (unclear[id] || 0) + 1; });
    st.notes.forEach(function (n) { notes.push({ name: name, type: n.type, text: n.text }); });
  });
  const hard = Object.keys(wrongPeople).filter(function (id) { return wrongPeople[id] >= 2; }).sort(function (a, b) { return (wrongPeople[b] - wrongPeople[a]) || (a < b ? -1 : 1); });
  const unc = Object.keys(unclear).sort();
  if (hard.length || unc.length) {
    lines.push('', '📝 <b>問題の見直し候補</b>');
    hard.slice(0, 6).forEach(function (id) { lines.push('・' + wrongPeople[id] + '人がまちがえた：' + qLabel(id)); });
    unc.slice(0, 6).forEach(function (id) { lines.push('・「分かりにくい」が押された：' + qLabel(id) + (unclear[id] > 1 ? '（' + unclear[id] + '人）' : '')); });
  }
  const unknownIds = Object.keys(wrongPeople).concat(unc).filter(function (id, i, a) { return !Q[id] && a.indexOf(id) === i; });
  if (unknownIds.length) lines.push('', '⚠️ 「問題」タブに無い問題の番号：' + unknownIds.slice(0, 10).map(E).join('、') + '（アプリの版が変わったら「問題」タブを入れ直す。教える人への文には出ていません）');
  if (notes.length) lines.push('', '💬 スタッフが書いた文：' + notes.length + '件（次の日の朝に、このトピックへ日本語の訳つきで届いています）');
  return lines.join('\n');
}

/**
 * スタッフの声（アイデア・質問・今日のひと言）を、その日のうちに管理グループへ（日本語の機械訳つき）。無ければ ''
 * 2026-12-01 Daisuke「管理グループへは日本語にしてもらわないと五木田さんが分からない」。質問を3日待たせないため、毎日送る
 */
function trainingFbNotesHtml_(day, people, by) {
  const E = trainingFbEsc_, NOTE = { idea: '💡 アイデア', question: '❓ 質問', today: '🗒 今日のひと言' };
  const lines = [];
  Object.keys(by).sort(function (a, b) { return Number(a) - Number(b); }).forEach(function (no) {
    if (!people[no] || !people[no].active) return;
    by[no].exams.forEach(function (ref) {
      lines.push('', '🎓 本番テスト｜<b>' + E(people[no].name || ('番号' + no)) + '</b>：' + E(ref));
    });
    by[no].notes.slice(0, 10).forEach(function (n) {
      const ja = trainingFbJa_(n.text);
      lines.push('', (NOTE[n.type] || E(n.type)) + '｜<b>' + E(people[no].name || ('番号' + no)) + '</b>');
      if (ja && ja !== n.text) lines.push('日本語（機械訳）：' + E(ja));
      lines.push('原文：' + E(n.text));
    });
  });
  if (!lines.length) return '';
  return ['💬 <b>教育アプリ — スタッフの声・本番テスト</b>（' + Number(day.substring(5, 7)) + '/' + Number(day.substring(8, 10)) + '）'].concat(lines, ['', '※ 訳は機械訳です。大事な所は原文で確かめてください。']).join('\n');
}

function trainingFbSendNotes_(day, dryRun) {
  const people = trainingPeople_(), by = trainingFbStats_(trainingFbRecords_([day]));
  const html = trainingFbNotesHtml_(day, people, by);
  if (!html || dryRun) return html;
  const cfg = getConfig();
  if (cfg.adminGroupId && studyThreadId_(cfg)) {
    const res = studySendGroup_(cfg, html);
    Logger.log((res && res.ok ? '📤 ' : '❌ ') + '教育アプリのスタッフの声（管理グループ）');
  }
  return html;
}

/** その日の「毎日のひとこと」を、記録がある人に送る */
function trainingFbSendDaily_(day, dryRun) {
  const people = trainingPeople_(), by = trainingFbStats_(trainingFbRecords_([day])), Q = trainingFbQuestions_();
  const out = [];
  Object.keys(by).forEach(function (no) {
    const p = people[no];
    if (!p || !p.active) return;
    const text = trainingFbDailyText_(by[no], Q);
    if (!text) return;
    const s = findStaffById(p.staffId);
    if (!s || !/^\d+$/.test(String(s.chatId))) { Logger.log('— 毎日のひとこと：' + p.staffId + ' は送れません（Chat ID が無い）'); return; }
    out.push({ staffId: p.staffId, text: text });
    if (dryRun) return;
    const res = sendMessage(BOT_TYPE.INTERNAL, s.chatId, text, { link_preview_options: { is_disabled: true } });
    Logger.log((res && res.ok ? '📤 ' : '❌ ') + '毎日のひとこと：' + p.staffId);
  });
  return out;
}

/**
 * 3日ごと：教える人へ（まちがえた所だけ）と、管理グループへ（ふりかえり）
 * noGroup＝管理グループへは送らない（「学習」トピックの朝のまとめ StudyDigest.gs に入れて1通にする・2026-12-14）
 */
function trainingFbSendReview_(now, dryRun, noGroup) {
  const days = trainingFbDays_(now, TRAINING_FB_REVIEW_DAYS_);
  const people = trainingPeople_(), recs = trainingFbRecords_(days), by = trainingFbStats_(recs), Q = trainingFbQuestions_();
  const out = { teach: [], review: '' };
  // 教える人へ：自分以外の人がまちがえた問題
  Object.keys(people).forEach(function (tno) {
    const t = people[tno];
    if (!t.active || !t.teach) return;
    const items = Object.keys(by).filter(function (no) { return no !== tno && people[no] && people[no].active; })
      .sort(function (a, b) { return Number(a) - Number(b); })
      .map(function (no) { const s = findStaffById(people[no].staffId); return { name: (s && (s.nameEn || s.nameJp)) || people[no].name, st: by[no], Q: Q }; });
    const text = trainingFbTeachText_(items);
    if (!text) return;
    const ts = findStaffById(t.staffId);
    if (!ts || !/^\d+$/.test(String(ts.chatId))) return;
    out.teach.push({ staffId: t.staffId, text: text });
    if (dryRun) return;
    const res = sendMessage(BOT_TYPE.INTERNAL, ts.chatId, text, { link_preview_options: { is_disabled: true } });
    Logger.log((res && res.ok ? '📤 ' : '❌ ') + '教える人へ：' + t.staffId);
  });
  // 管理グループへ
  out.review = trainingFbReviewHtml_(days, people, by, Q, trainingFbDojoStats_(recs));
  if (!dryRun && !noGroup) {
    const cfg = getConfig();
    if (cfg.adminGroupId && studyThreadId_(cfg)) {
      const res = studySendGroup_(cfg, out.review);
      Logger.log((res && res.ok ? '📤 ' : '❌ ') + '教育アプリのふりかえり（管理グループ）');
    }
  }
  return out;
}

/** 1分トリガー（pollInternalBot）から毎分呼ばれる。時刻窓の外・スイッチが入っていない時は即 return */
function maybeSendTrainingFeedback_() {
  // 朝 9:00〜9:29 JST（プノンペン 7時）に「きのうまで」の分を送る（2026-12-01 第三者の検証）。
  // スタッフは夜に社宅で学ぶ。夜 19時に「今日」の分を送る作りだと、そのあとに学んだ分と書いた文が、どの回にも入らなかった
  const real = new Date();
  const hm = Utilities.formatDate(real, 'Asia/Tokyo', 'HH:mm');
  if (hm < '09:00' || hm > '09:29') return;
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty(TRAINING_FB_ON_PROP_) !== '1') return;
  const now = new Date(real.getTime() - TRAINING_FB_DAY_MS_);   // 以下の「today」は、きのう（プノンペンの日付）
  const today = trainingFbDay_(now);
  // 毎日のひとことは、ふだんは送らない（2026-12-01 Daisuke「アプリに出せばいいのでは」＝結果はアプリの中に出す方針）。
  // 送りたいときだけ Script Property「TRAINING_FB_DAILY_ON」を '1' にする
  if (props.getProperty(TRAINING_FB_DAILY_ON_PROP_) === '1' && props.getProperty(TRAINING_FB_DAILY_PROP_) !== today) {
    props.setProperty(TRAINING_FB_DAILY_PROP_, today);   // 送る前に印（多重送信の防止を優先）
    trainingFbSendDaily_(today, false);
  }
  if (props.getProperty(TRAINING_FB_NOTES_PROP_) !== today) {
    props.setProperty(TRAINING_FB_NOTES_PROP_, today);
    trainingFbSendNotes_(today, false);
  }
  if (props.getProperty(TRAINING_FB_LIC_PROP_) !== today) {
    props.setProperty(TRAINING_FB_LIC_PROP_, today);
    trainingFbSendLicenseWait_(false);
  }
  const last = String(props.getProperty(TRAINING_FB_REVIEW_PROP_) || '');
  const lastMs = /^\d{4}-\d{2}-\d{2}$/.test(last) ? new Date(last + 'T12:00:00+07:00').getTime() : 0;
  const todayMs = new Date(today + 'T12:00:00+07:00').getTime();
  if (!lastMs || todayMs - lastMs >= TRAINING_FB_REVIEW_DAYS_ * TRAINING_FB_DAY_MS_) {
    props.setProperty(TRAINING_FB_REVIEW_PROP_, today);
    // 「学習」トピックの朝のまとめが動いている時は、管理グループへのふりかえりはそちらに入る（1日1通・2026-12-14 Daisuke）
    trainingFbSendReview_(now, false, studyDigestCarriesReview_());
  }
}

/** 朝のまとめ（StudyDigest.gs）が、ふりかえりを中に入れて送るか＝「学習」トピックがあり、まとめを止めていない */
function studyDigestCarriesReview_() {
  const props = PropertiesService.getScriptProperties();
  return typeof STUDY_TOPIC_PROP_ !== 'undefined' && props.getProperty(STUDY_ON_PROP_) !== '0'
    && /^\d+$/.test(String(props.getProperty(STUDY_TOPIC_PROP_) || '').trim());
}

// ================================================================
// DOJO の免許 — いま、どこで止まっているか（2026-12-07 五木田さん「返事その4への答え」）
//   流れ：① DOJO でサービスのテストに合格 → ② ロン君が実技を見て承諾 → ③ 施工の動画（3〜5分）を Telegram で送る
//         → ④ 五木田さんが動画を見て OK → ⑤ 鈴木さんが「免許」タブに書く（五木田さんのOK が TRUE の行だけ有効）
//   「免許」タブの列：ロン君の承諾の日／動画を送った日／五木田さんのOK。途中の段階も、同じ1行に書き足していく
//   毎朝、まだ有効になっていない分だけを管理グループへ出す。待っているものが無い日は送らない
// ================================================================
function trainingLicenseWait_() {
  const ss = trainingSs_(), people = trainingPeople_();
  const cell = function (v) { return Object.prototype.toString.call(v) === '[object Date]' ? Utilities.formatDate(v, OPS_TZ, 'yyyy-MM-dd') : String(v == null ? '' : v).trim(); };
  const yes = function (v) { return v === true || String(v).trim().toUpperCase() === 'TRUE'; };
  const items = {};   // '番号|サービス' → { no, svc, pass, day, video, ok, off }
  const at = function (no, svc) { const k = no + '|' + svc; return items[k] || (items[k] = { no: no, svc: svc, pass: '', day: '', video: '', ok: false, off: false }); };
  // ① テストの合格（基本テスト …-BASIC-EXAM は入れない）
  const rec = ss.getSheetByName(TRAINING_REC_SHEET_);
  if (rec && rec.getLastRow() >= 2) {
    const last = rec.getLastRow(), from = Math.max(2, last - TRAINING_FB_SCAN_ROWS_ + 1);
    const vals = rec.getRange(from, 1, last - from + 1, TRAINING_REC_HEADERS_.length).getValues();
    for (let i = 0; i < vals.length; i++) {
      if (String(vals[i][3]).trim() !== 'exam_done') continue;
      const m = /^DOJO-([A-Z-]+?)-EXAM\s+\d+\s*\/\s*\d+\s+pass\b/i.exec(String(vals[i][4]).trim());
      if (!m) continue;
      const svc = m[1].toUpperCase();
      if (TRAINING_LICENSE_SERVICES_[svc] !== true) continue;
      const it = at(String(vals[i][1]).trim(), svc);
      if (!it.pass) it.pass = trainingFbRowDay_(vals[i][0], vals[i][5]);
    }
  }
  // ②〜④ 「免許」タブ
  const lic = ss.getSheetByName(TRAINING_LICENSE_SHEET_);
  if (lic) {
    const vals = lic.getDataRange().getValues();
    const head = (vals[0] || []).map(function (h) { return String(h).trim(); });
    const cNo = head.indexOf('番号'), cSvc = head.indexOf('サービス'), cDay = head.indexOf('ロン君の承諾の日'), cVid = head.indexOf('動画を送った日'), cOk = head.indexOf('五木田さんのOK'), cOn = head.indexOf('有効');
    if (cNo >= 0 && cSvc >= 0) {
      for (let r = 1; r < vals.length; r++) {
        const no = cell(vals[r][cNo]), svc = cell(vals[r][cSvc]).toUpperCase();
        if (!no || TRAINING_LICENSE_SERVICES_[svc] !== true) continue;
        const it = at(no, svc);
        if (cDay >= 0 && cell(vals[r][cDay])) it.day = cell(vals[r][cDay]);
        if (cVid >= 0 && cell(vals[r][cVid])) it.video = cell(vals[r][cVid]);
        if (cOk >= 0 && yes(vals[r][cOk])) it.ok = true;
        if (cOn >= 0 && cell(vals[r][cOn]).toUpperCase() === 'FALSE') it.off = true;
      }
    }
  }
  return Object.keys(items).map(function (k) { return items[k]; }).filter(function (it) {
    if (!people[it.no] || !people[it.no].active || it.off) return false;
    if (it.ok && it.day) return false;             // もう有効
    return !!(it.pass || it.day || it.video || it.ok);
  }).map(function (it) {
    // 五木田さんのOK だけ先に入っている行は「承諾の日」が空＝まだ開かないので、そう書く
    it.stage = it.ok ? 'need_day' : it.video ? 'gokita' : it.day ? 'video' : 'ron';
    it.name = people[it.no].name || ('番号' + it.no);
    return it;
  }).sort(function (a, b) { return (Number(a.no) - Number(b.no)) || (a.svc < b.svc ? -1 : 1); });
}

function trainingFbLicenseWaitHtml_(list) {
  if (!list.length) return '';
  const E = trainingFbEsc_, md = function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(d) ? Number(d.substring(5, 7)) + '/' + Number(d.substring(8, 10)) : d; };
  const lines = ['🥋 <b>DOJO の免許 — いま止まっている所</b>'];
  list.forEach(function (it) {
    const who = '<b>' + E(it.name) + '</b>：' + E(it.svc);
    if (it.stage === 'ron') lines.push('', '① ' + who + ' のテスト合格' + (it.pass ? '（' + md(it.pass) + '）' : '') + '\n　→ <b>ロン君の承諾を待っています</b>（実技を見て、ここに「' + E(it.name) + ' ' + E(it.svc) + ' OK」と書く）');
    else if (it.stage === 'video') lines.push('', '② ' + who + '　ロン君の承諾 済み（' + E(md(it.day)) + '）\n　→ <b>施工の動画を待っています</b>（3〜5分に撮って、Telegram で送る）');
    else if (it.stage === 'gokita') lines.push('', '③ ' + who + '　動画 済み（' + E(md(it.video)) + '）\n　→ <b>五木田さんの確認を待っています</b>');
    else lines.push('', '④ ' + who + '　五木田さんの OK 済み\n　→ 「免許」タブの「ロン君の承諾の日」が空です（入れると免許が開きます）');
  });
  lines.push('', '※ 進んだら、記録のシート「免許」タブの同じ行に日付を書き足します（書くのは鈴木）。五木田さんの OK が TRUE になった行だけ、免許が開きます。');
  return lines.join('\n');
}

function trainingFbSendLicenseWait_(dryRun) {
  const html = trainingFbLicenseWaitHtml_(trainingLicenseWait_());
  if (!html || dryRun) return html;
  const cfg = getConfig();
  if (cfg.adminGroupId && studyThreadId_(cfg)) {
    const res = studySendGroup_(cfg, html);
    Logger.log((res && res.ok ? '📤 ' : '❌ ') + 'DOJO の免許・止まっている所（管理グループ）');
  }
  return html;
}

/** 始める（GAS エディタから実行）。次のふりかえりは3日後 */
function trainingFeedbackOn() {
  const props = PropertiesService.getScriptProperties();
  props.setProperty(TRAINING_FB_ON_PROP_, '1');
  // 始めた日の前の日を「最後に送った日」にする → 始めた日・次の日・その次の日の3日ぶんが、3日後の朝に届く（始めた日も入る）
  if (!props.getProperty(TRAINING_FB_REVIEW_PROP_)) props.setProperty(TRAINING_FB_REVIEW_PROP_, trainingFbDay_(new Date(Date.now() - TRAINING_FB_DAY_MS_)));
  Logger.log('📚 教育アプリの配信を始めました（毎朝 9:00 JST に前の日までの分・ふりかえりは ' + TRAINING_FB_REVIEW_DAYS_ + '日ごと）');
}

/** 止める（GAS エディタから実行） */
function trainingFeedbackOff() {
  PropertiesService.getScriptProperties().setProperty(TRAINING_FB_ON_PROP_, '0');
  Logger.log('📚 教育アプリの配信を止めました');
}

/** 機械訳が本番で動くかを見る（送らない・GAS エディタから実行） */
function trainingFeedbackTranslateTest() {
  const src = 'ONR 256 ប្រើសម្រាប់អ្វី? ខ្ញុំចង់ដឹងពីរបៀបសម្អាតកញ្ចក់។';
  const ja = trainingFbJa_(src);
  Logger.log('🈯 機械訳の試し：' + (ja ? ja : '（訳せませんでした）'));
  return ja;
}

/** 文面だけ見る（送らない）。今日の「毎日のひとこと」と、直近3日のふりかえりをログに出す */
function trainingFeedbackPreview() {
  const now = new Date();
  const d = trainingFbSendDaily_(trainingFbDay_(now), true), r = trainingFbSendReview_(now, true);
  d.forEach(function (x) { Logger.log('— 毎日のひとこと → ' + x.staffId + '\n' + x.text); });
  r.teach.forEach(function (x) { Logger.log('— 教える人へ → ' + x.staffId + '\n' + x.text); });
  Logger.log('— 管理グループへ\n' + r.review);
  Logger.log('— 管理グループへ（今日のスタッフの声）\n' + (trainingFbSendNotes_(trainingFbDay_(now), true) || '（今日は無し）'));
  Logger.log('— 管理グループへ（DOJO の免許・止まっている所）\n' + (trainingFbSendLicenseWait_(true) || '（待っているものは無し）'));
  return { daily: d.length, teach: r.teach.length };
}

// ================================================================
// スタッフ名鑑の「学習」（2026-12-01 Daisuke「勉強の履歴や達成レベルはスタッフ名鑑見ればパッとわかるように」）
//   名鑑（samurai-staff-app）→ POST { action:'training_progress', token, apikey } → 人ごとの進み具合
//   見られるのは、名鑑のログインの役割が admin（全部）か exec（経営）の人だけ。現場スタッフ・member には返さない
//   数え方：基本の問題＝「問題」タブの単元が BASIC・SAFE・ASSIST・CARE・WASH（S○・WR○）。その問題の「いちばん新しい答え」が正解なら「できた」
// ================================================================
const TRAINING_PROGRESS_TTL_ = 180;
const TRAINING_PROGRESS_DAYS_ = 14;

/** 単元の名前 → 名鑑に出すまとまり（基本か・どの見出しか） */
function trainingUnitGroup_(unit) {
  const u = String(unit || '').toUpperCase();
  if (u === 'BASIC') return { core: true, label: 'BASIC（最初に覚えること）' };
  if (u === 'SAFE') return { core: true, label: '安全と判定' };
  if (u === 'ASSIST') return { core: true, label: 'アシスタントの仕事' };
  if (u === 'CARE') return { core: true, label: '道具の手入れ' };
  if (/^(S\d|WR)/.test(u)) return { core: true, label: 'SAMURAI WASH' };
  return { core: false, label: '手伝うサービス（GLASS〜REPAIR）' };
}

/** 記録のシート全部 → 人ごとの進み具合（番号をキーに） */
function trainingProgressBuild_(now) {
  const people = trainingPeople_(), Q = trainingFbQuestions_();
  const days = trainingFbDays_(now, TRAINING_PROGRESS_DAYS_), dayIx = {};
  days.forEach(function (d, i) { dayIx[d] = i; });
  const week = {};
  days.slice(-7).forEach(function (d) { week[d] = true; });
  const by = {};
  const sheet = trainingSs_().getSheetByName(TRAINING_REC_SHEET_);
  const last = sheet ? sheet.getLastRow() : 0;
  const vals = last >= 2 ? sheet.getRange(2, 1, last - 1, TRAINING_REC_HEADERS_.length).getValues() : [];
  for (let i = 0; i < vals.length; i++) {
    const r = vals[i], no = String(r[1]).trim(), type = String(r[3]).trim(), ref = String(r[4]);
    if (!people[no]) continue;
    const st = by[no] || (by[no] = { minutesTotal: 0, minutes7: 0, mins: days.map(function () { return 0; }), active: days.map(function () { return false; }),
      answered: 0, correct: 0, latest: {}, latestAt: {}, stamps: 0, exam: '', examOther: '', lastDay: '', firstDay: '', notes: 0 });
    const day = trainingFbRowDay_(r[0], r[5]);
    if (day) {
      if (!st.firstDay || day < st.firstDay) st.firstDay = day;
      if (day > st.lastDay) st.lastDay = day;
      if (dayIx[day] != null) st.active[dayIx[day]] = true;
    }
    if (type === 'view' && ref === 'TIME-1m') {
      st.minutesTotal++;
      if (week[day]) st.minutes7++;
      if (dayIx[day] != null) st.mins[dayIx[day]]++;
      continue;
    }
    const m = /^(retry_|exam_)?(correct|incorrect)$/.exec(type);
    if (m) {
      if (m[1] !== 'exam_') { st.answered++; if (m[2] === 'correct') st.correct++; }
      // 「いちばん新しい答え」は、シートの並びではなく起きた時刻で決める（電波が無い間の記録は、あとからまとめて届く）
      const a = r[5] instanceof Date ? r[5] : new Date(String(r[5])), rc = r[0] instanceof Date ? r[0] : new Date(String(r[0]).replace(' ', 'T') + '+07:00');
      const ms = !isNaN(a.getTime()) ? a.getTime() : !isNaN(rc.getTime()) ? rc.getTime() : i;
      if (st.latestAt[ref] == null || ms >= st.latestAt[ref]) { st.latestAt[ref] = ms; st.latest[ref] = m[2] === 'correct'; }
      continue;
    }
    if (type === 'exam_done') { if (/^NYUMON/i.test(ref)) st.exam = ref; else st.examOther = ref; continue; }
    if (type === 'stamp') { st.stamps++; continue; }
    if (type === 'idea' || type === 'question' || type === 'today') st.notes++;
  }
  const out = {};
  Object.keys(people).forEach(function (no) {
    const p = people[no], st = by[no];
    if (!p.staffId) return;
    const groups = {}, order = [];
    let coreTotal = 0, coreOk = 0;
    Object.keys(Q).forEach(function (id) {
      const g = trainingUnitGroup_(Q[id].unit);
      if (!groups[g.label]) { groups[g.label] = { label: g.label, core: g.core, ok: 0, total: 0 }; order.push(g.label); }
      groups[g.label].total++;
      const ok = !!(st && st.latest[id] === true);
      if (ok) groups[g.label].ok++;
      if (g.core) { coreTotal++; if (ok) coreOk++; }
    });
    const ex = st && st.exam ? trainingFbExam_(st.exam) : null;   // st.exam は NYUMON の本番テストだけ（DOJO の結果は入れない）
    const started = !!(st && (st.minutesTotal || st.answered || st.lastDay));
    const wrongNow = st ? Object.keys(st.latest).filter(function (id) { return st.latest[id] === false; }).sort().slice(0, 8)
      .map(function (id) { return { id: id, jp: Q[id] ? Q[id].jp : '' }; }) : [];
    out[p.staffId] = {
      staffId: p.staffId, active: p.active, started: started,
      level: ex && ex.known && ex.pass ? 'NYUMON 合格' : started ? '学習中' : 'まだ始めていない',
      passed: !!(ex && ex.known && ex.pass),
      percent: coreTotal ? Math.round(coreOk * 100 / coreTotal) : 0, coreOk: coreOk, coreTotal: coreTotal,
      units: order.map(function (l) { return groups[l]; }).sort(function (a, b) { return (a.core === b.core) ? 0 : a.core ? -1 : 1; }),
      exam: st ? st.exam : '', examOther: st ? st.examOther : '',
      minutesTotal: st ? st.minutesTotal : 0, minutes7: st ? st.minutes7 : 0,
      days14: st ? st.active.filter(function (x) { return x; }).length : 0,
      mins: st ? st.mins : days.map(function () { return 0; }), activeDays: st ? st.active : days.map(function () { return false; }),
      answered: st ? st.answered : 0, correct: st ? st.correct : 0, stamps: st ? st.stamps : 0, notes: st ? st.notes : 0,
      firstDay: st ? st.firstDay : '', lastDay: st ? st.lastDay : '', wrongNow: wrongNow
    };
  });
  return { days: days, people: out };
}

// 日本語アプリ（SAMURAI NIHONGO）の分数も、名鑑の「学習」に出す（2026-12-01 Daisuke）。人ごとの記録のシートの「日別」「いま」を読むだけ
const TRAINING_NIHONGO_SHEETS_ = [
  { staffId: 'STAFF-006', id: '1ggs8knh6S1RCcQ2Sg-eqD_yTEPe2CxIu2hVoWzAhc9w' },   // ナビン
  { staffId: 'STAFF-008', id: '1yBs0y1bVw99LBRheXVDsPG1F0kpbDJ1opIa8l0JqvYQ' },   // ティムン（v14 で分けたシート）
  { staffId: 'STAFF-001', id: '1ZNNT_zhIx6C15CvuCzIkTAlw_gdV8pNV31e-xQIhVss' }    // ロン（N3・2026-12-10 Daisuke「最適解で」）
];

/** 日本語アプリ → { スタッフID: { mins:[14日], minutes7, minutesTotal, days14, lastDay, streak, rank, lesson } }。読めない人は入れない */
function trainingNihongo_(days) {
  const out = {}, dayIx = {};
  days.forEach(function (d, i) { dayIx[d] = i; });
  TRAINING_NIHONGO_SHEETS_.forEach(function (x) {
    try {
      const book = SpreadsheetApp.openById(x.id), sh = book.getSheetByName('日別');
      if (!sh) return;
      let tz = TRAINING_FB_TZ_;
      try { tz = book.getSpreadsheetTimeZone() || tz; } catch (e) { /* 既定のまま */ }
      const vals = sh.getDataRange().getValues(), head = (vals[0] || []).map(function (h) { return String(h).trim(); });
      const cD = head.indexOf('日付'), cM = head.indexOf('勉強した分'), cS = head.indexOf('連続日数');
      if (cD < 0 || cM < 0) return;
      const r = { mins: days.map(function () { return 0; }), minutes7: 0, minutesTotal: 0, days14: 0, lastDay: '', streak: 0, rank: '', lesson: '' };
      for (let i = 1; i < vals.length; i++) {
        const v = vals[i][cD];
        const d = Object.prototype.toString.call(v) === '[object Date]' ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : String(v || '').trim().replace(/^'/, '').substring(0, 10).replace(/\//g, '-');
        const m = Math.round(Number(vals[i][cM]) || 0);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || m <= 0) continue;
        r.minutesTotal += m;
        if (d > r.lastDay) { r.lastDay = d; r.streak = cS >= 0 ? Number(vals[i][cS]) || 0 : 0; }
        if (dayIx[d] != null) { r.mins[dayIx[d]] = m; r.days14++; if (dayIx[d] >= days.length - 7) r.minutes7 += m; }
      }
      const now = book.getSheetByName('いま');
      if (now) now.getDataRange().getValues().forEach(function (row) {
        if (row[0] === 'ランク') r.rank = String(row[1] || '');
        if (row[0] === 'レッスン') r.lesson = String(row[1] || '');
      });
      out[x.staffId] = r;
    } catch (err) { Logger.log('⚠️ 名鑑の学習: 日本語のシートを読めません ' + x.staffId + ' ' + String(err).substring(0, 120)); }
  });
  return out;
}

function trainingProgress_(body) {
  try {
    const role = portalRoleOf_(String((body && body.token) || ''), String((body && body.apikey) || ''));
    if (role !== 'admin' && role !== 'exec') return { ok: false, error: 'FORBIDDEN' };
    const cache = CacheService.getScriptCache();
    const hit = cache.get('trn_progress');
    if (hit) { try { return JSON.parse(hit); } catch (e) { /* 作り直す */ } }
    const now = new Date(), b = trainingProgressBuild_(now);
    const nh = trainingNihongo_(b.days);
    Object.keys(nh).forEach(function (id) { if (b.people[id]) b.people[id].nihongo = nh[id]; else b.people[id] = { staffId: id, nihongoOnly: true, nihongo: nh[id] }; });
    const out = { ok: true, at: Utilities.formatDate(now, TRAINING_FB_TZ_, 'M/d H:mm'), days: b.days, people: b.people };
    try { cache.put('trn_progress', JSON.stringify(out), TRAINING_PROGRESS_TTL_); } catch (e) { /* 大きすぎる時はキャッシュしない */ }
    return out;
  } catch (err) {
    Logger.log('❌ 名鑑の学習: ' + String(err).substring(0, 200));
    return { ok: false, error: 'SERVER' };
  }
}
