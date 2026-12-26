/**
 * StudyDigest.gs — 管理グループの「学習」トピックへ、毎朝、日本語アプリと NYUMON の勉強のようすを送る（2026-12-09）
 *
 * Daisuke（2026-12-09・現地）：
 *   「ティムンは7月にN4、ナビンは7月にN5を目標として、毎日学習できるように」
 *   「ちゃんとフィードバックループを自動でまわしてね」
 *   「テレグラムに学習というタブをつけて、そこに日本語と NYUMON の勉強状況が届くといいかもね。毎朝9時に」
 *   「日曜日は休みでいいよ」
 *
 * 【送るもの】 きのう（プノンペンの日付）の分を、人ごとに1かたまり
 *   🗾 日本語：アプリの分・自分の勉強の分（やり方）・力だめしの点／直近6日（日曜をのぞく）でやった日数
 *   🧽 NYUMON：分・といた問題の数と正解の数
 *   🥋 DOJO：やったか・分・問題の数。「人」タブの DOJO が TRUE の人（ロン君）は DOJO がメイン＝毎日かならず出し、NYUMON はやった日だけ出す
 *           （2026-12-17 Daisuke「ロン君は入門ではなくて DOJO をメインでやっている」。前は DOJO の分も NYUMON に足して出していた）
 *   ⚠️ 2日つづけて勉強の記録が無い人（日曜は数えない）
 *   🌴 休暇中の人（「人」タブの「休暇中」が TRUE）は「休暇中」とだけ出す。⚠️ も付けない。やった日はふつうに出す（2026-12-26 Daisuke「ナビンは『休暇中』の表示に変えて」）
 *   ❌ まちがえた問題と正しい答え／🤔「わかりにくい」を押した問題（1人3問まで・ほかは「ほか○問」。2026-12-14〜。材料は夜の通知 StudyNightly.gs と同じ）
 *   🗓 NYUMON の3日ごとのふりかえり（その日に当たる朝だけ・短く。2026-12-14〜。前は 9時に別の1通だった）
 * 【1日1通】 2026-12-14 Daisuke「1日2回は多すぎる。9時の1回に」→ 夜23時の通知（StudyNightly.gs）は止めて、大事な所をここへ。
 *            長くなったら、まちがえた問題 →「わかりにくい」→ ふりかえりの見直し候補 の順に、数だけにする（Telegram の1通は 4096 字まで）
 * 【日曜】 休みの日。日曜の分は、だれもやっていなければ月曜の朝は送らない。「2日あいた」にも数えない
 * 【時刻】 毎朝 9:00〜9:29 JST（＝プノンペン 7時）。NYUMON のふりかえり（TrainingFeedback.gs）と同じ時刻にそろえる
 * 【始め方】 GAS エディタで studyTopicCreate を1回実行（トピックを作って番号を Script Property に入れる）
 *            送れなかった朝は、次の1分でもう一度（3回まで）。「学習」トピックが消えていたら日報のトピックへ送り直す
 *            文面だけ見る＝studyDigestPreview（送らない）／止める＝Script Property「STUDY_DIGEST_ON」を '0'
 * 【ほかの配信】 トピックができたあとは、NYUMON のふりかえり・スタッフの声・DOJO の免許も「学習」トピックへ届く（studyThreadId_）
 */

const STUDY_TOPIC_PROP_ = 'STUDY_TOPIC_ID';
const STUDY_ON_PROP_ = 'STUDY_DIGEST_ON';       // '0' のときだけ止まる（既定は送る）
const STUDY_LAST_PROP_ = 'STUDY_DIGEST_LAST';   // 最後に送った「きのう」の日付
const STUDY_TOPIC_NAME_ = '📚 学習';
const STUDY_EXAM_DAY_ = '2027-07-04';           // JLPT（7月の第1日曜）
const STUDY_GAP_DAYS_ = 2;                      // これだけ続けて記録が無いと ⚠️
const STUDY_LOOK_DAYS_ = 14;
const STUDY_SELF_TAB_ = '📚 自分の勉強';
const STUDY_EXAM_TAB_ = '📝 力だめし';
const STUDY_WD_ = ['日', '月', '火', '水', '木', '金', '土'];
const STUDY_DIGEST_MAX_Q_ = 3;                  // まちがえた問題・わかりにくいは、1人それぞれここまで書く
const STUDY_DIGEST_MAX_LEN_ = 3800;             // Telegram の1通は 4096 字まで（少し余らせる）

/** 学習の配信の送り先。「学習」トピックがあればそこ、無ければ今までどおり日報のトピック */
function studyThreadId_(cfg) {
  const id = String(PropertiesService.getScriptProperties().getProperty(STUDY_TOPIC_PROP_) || '').trim();
  return /^\d+$/.test(id) ? id : String((cfg && cfg.adminDailyReportThreadId) || '');
}

/** 'yyyy-MM-dd' → 曜日（0=日）。プノンペンの日付として数える */
function studyWeekday_(day) { return new Date(day + 'T12:00:00+07:00').getUTCDay(); }

/** シートの値 → 'yyyy-MM-dd'（日付型・'2026/12/09 12:30'・'2026-12-09' のどれでも） */
function studyDayOf_(v, tz) {
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  const s = String(v == null ? '' : v).trim().replace(/^'/, '').substring(0, 10).replace(/\//g, '-');
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

/** 日本語アプリの「人」タブ → { スタッフID: コース }。読めなければ {} */
function studyCourses_() {
  const out = {};
  try {
    const sh = SpreadsheetApp.openById(TRAINING_NIHONGO_SHEETS_[0].id).getSheetByName('人');
    if (!sh) return out;
    const vals = sh.getDataRange().getValues(), head = (vals[0] || []).map(function (h) { return String(h).trim(); });
    const cId = head.indexOf('スタッフID'), cC = head.indexOf('コース');
    if (cId < 0 || cC < 0) return out;
    for (let i = 1; i < vals.length; i++) {
      const id = String(vals[i][cId] || '').trim(), c = String(vals[i][cC] || '').trim();
      if (id && /^N[1-5]$/.test(c)) out[id] = c;
    }
  } catch (err) { Logger.log('⚠️ 学習のまとめ: コースを読めません ' + String(err).substring(0, 120)); }
  return out;
}

/**
 * 日本語アプリ → { スタッフID: { app:{日:分}, self:{日:分}, how:{日:[やり方]}, exams:{日:[{score,total}]} } }
 * 読めない人は入れない（＝「読めませんでした」と出す）
 */
function studyNihongo_() {
  const out = {};
  TRAINING_NIHONGO_SHEETS_.forEach(function (x) {
    try {
      const book = SpreadsheetApp.openById(x.id);
      let tz = TRAINING_FB_TZ_;
      try { tz = book.getSpreadsheetTimeZone() || tz; } catch (e) { /* 既定のまま */ }
      const r = { app: {}, self: {}, how: {}, exams: {} };
      // 「日別」は必ずあるタブ。無い・列の名前が変わった時は「記録なし」と出さず、読めなかった扱いにする（まちがった ⚠️ を出さない）
      const daily = book.getSheetByName('日別');
      if (!daily) throw new Error('「日別」タブがありません');
      {
        const vals = daily.getDataRange().getValues(), head = (vals[0] || []).map(function (h) { return String(h).trim(); });
        const cD = head.indexOf('日付'), cM = head.indexOf('勉強した分');
        if (cD < 0 || cM < 0) throw new Error('「日別」の列（日付・勉強した分）がありません');
        for (let i = 1; i < vals.length; i++) {
          const d = studyDayOf_(vals[i][cD], tz), m = Math.round(Number(vals[i][cM]) || 0);
          if (d && m > 0) r.app[d] = (r.app[d] || 0) + m;
        }
      }
      const self = book.getSheetByName(STUDY_SELF_TAB_);
      if (self) {
        const vals = self.getDataRange().getValues(), head = (vals[0] || []).map(function (h) { return String(h).trim(); });
        const cD = head.indexOf('勉強した日'), cM = head.indexOf('分'), cH = head.indexOf('やり方');
        if (cD < 0 || cM < 0) throw new Error('「自分の勉強」の列がありません');
        for (let i = 1; i < vals.length; i++) {
          const d = studyDayOf_(vals[i][cD], tz), m = Math.round(Number(vals[i][cM]) || 0);
          if (!d || m <= 0) continue;
          r.self[d] = (r.self[d] || 0) + m;
          const how = cH >= 0 ? String(vals[i][cH] || '').trim() : '';
          if (how) { (r.how[d] || (r.how[d] = [])); how.split('、').forEach(function (h) { if (h && r.how[d].indexOf(h) < 0) r.how[d].push(h); }); }
        }
      }
      const exam = book.getSheetByName(STUDY_EXAM_TAB_);
      if (exam) {
        const vals = exam.getDataRange().getValues(), head = (vals[0] || []).map(function (h) { return String(h).trim(); });
        const cD = head.indexOf('日時'), cS = head.indexOf('点'), cT = head.indexOf('問題数');
        if (cD < 0 || cS < 0 || cT < 0) throw new Error('「力だめし」の列がありません');
        for (let i = 1; i < vals.length; i++) {
          const d = studyDayOf_(vals[i][cD], tz), total = Math.round(Number(vals[i][cT]) || 0);
          if (!d || total <= 0 || vals[i][cS] === '' || vals[i][cS] == null) continue;
          (r.exams[d] || (r.exams[d] = [])).push({ score: Math.round(Number(vals[i][cS]) || 0), total: total });
        }
      }
      out[x.staffId] = r;
    } catch (err) { Logger.log('⚠️ 学習のまとめ: 日本語のシートを読めません ' + x.staffId + ' ' + String(err).substring(0, 120)); }
  });
  return out;
}

/**
 * まとめの材料を作る（送らない）。now = 「きのう」を指す時刻
 * → { day, sunday, anyone, daysLeft, rows:[{ name, staffId, course, nihongo:{...}|null|'error', nyumon:{...}|null, dojo:{...}|null, dojoMain, gap, never }] }
 */
function studyDigestBuild_(now) {
  const days = trainingFbDays_(now, STUDY_LOOK_DAYS_), day = days[days.length - 1];
  const people = trainingPeople_(), courses = studyCourses_(), nh = studyNihongo_();
  const recs = trainingFbRecords_(days), today = recs.filter(function (r) { return r.day === day; });
  const byDay = trainingFbStats_(today.filter(function (r) { return !r.dojo; })), dojoDay = trainingFbDojoStats_(today);
  // NYUMON・DOJO：人ごとに「記録がある日」
  // 「やった日」＝分（TIME-1m）・問題・本番テストのどれかがある日。スタンプや「分かりにくい」だけの日は数えない
  const nyDays = {};
  recs.forEach(function (r) {
    const study = (r.type === 'view' && r.ref === 'TIME-1m') || /^(retry_)?(correct|incorrect)$/.test(r.type) || r.type === 'exam_done' || r.type === 'exam_incorrect' || r.type === 'exam_correct';
    if (study) (nyDays[r.no] || (nyDays[r.no] = {}))[r.day] = true;
  });
  // 出す人：NYUMON の「人」タブの有効な人（番号順）＋ 日本語アプリだけの人
  const rows = [], seen = {};
  Object.keys(people).filter(function (no) { return people[no].active; }).sort(function (a, b) { return Number(a) - Number(b); }).forEach(function (no) {
    seen[people[no].staffId] = true;
    rows.push({ no: no, staffId: people[no].staffId, name: people[no].name || ('番号' + no), dojoMain: !!people[no].dojo, leave: !!people[no].leave });
  });
  TRAINING_NIHONGO_SHEETS_.forEach(function (x) {
    if (seen[x.staffId]) return;
    const s = findStaffById(x.staffId);
    rows.push({ no: '', staffId: x.staffId, name: (s && (s.nameJp || s.nameEn)) || x.staffId });
  });
  const hasNihongo = {};
  TRAINING_NIHONGO_SHEETS_.forEach(function (x) { hasNihongo[x.staffId] = true; });
  const week = days.slice(-7).filter(function (d) { return studyWeekday_(d) !== 0; });   // 直近7日から日曜をのぞく
  let anyone = false;
  rows.forEach(function (p) {
    p.course = courses[p.staffId] || '';
    const st = p.no ? byDay[p.no] : null;
    p.nyumon = st && (st.minutes || st.answered || st.exams.length) ? { minutes: st.minutes, answered: st.answered, correct: st.correct, exams: st.exams.length } : null;
    p.dojo = (p.no && dojoDay[p.no]) || null;
    const n = nh[p.staffId];
    if (!hasNihongo[p.staffId]) p.nihongo = null;                 // 日本語アプリの対象ではない人
    else if (!n) p.nihongo = 'error';                             // シートを読めなかった
    else p.nihongo = { app: n.app[day] || 0, self: n.self[day] || 0, how: n.how[day] || [], exams: n.exams[day] || [],
      weekDone: week.filter(function (d) { return n.app[d] || n.self[d] || (n.exams[d] && n.exams[d].length); }).length, weekAll: week.length };
    const did = function (d) {
      if (p.no && nyDays[p.no] && nyDays[p.no][d]) return true;
      return !!(n && (n.app[d] || n.self[d] || (n.exams[d] && n.exams[d].length)));
    };
    // 続けて記録が無い日数（日曜は数えない・14日の窓の中で）
    let gap = 0, found = false;
    for (let i = days.length - 1; i >= 0; i--) {
      if (did(days[i])) { found = true; break; }
      if (studyWeekday_(days[i]) !== 0) gap++;
    }
    p.gap = gap; p.never = !found;
    if (p.nihongo === 'error') { p.gap = 0; p.never = false; }   // 読めなかった人に、まちがった ⚠️ を出さない
    if (p.leave) { p.gap = 0; p.never = false; }                 // 休暇中の人に ⚠️ を出さない
    p.resting = !!p.leave && !did(day) && !p.nyumon && !p.dojo;   // 休暇中で、その日は何もしていない → 「休暇中」とだけ出す
    if (did(day)) anyone = true;
  });
  // まちがえた問題・わかりにくい（夜の通知と同じ材料。読めなくても、まとめ自体は送る）
  let Q = {};
  try { Q = trainingFbQuestions_(); } catch (err) { Logger.log('⚠️ 学習のまとめ: 「問題」タブを読めません ' + String(err).substring(0, 120)); }
  try {
    const night = {};
    studyNightBuild_(day, Date.now()).forEach(function (x) { night[x.staffId] = x; });
    rows.forEach(function (p) { p.detail = studyDigestDetail_(night[p.staffId], Q); });
  } catch (err) { Logger.log('⚠️ 学習のまとめ: まちがえた問題を読めません ' + String(err).substring(0, 120)); }
  const sendDayMs = new Date(day + 'T12:00:00+07:00').getTime() + TRAINING_FB_DAY_MS_;
  const daysLeft = Math.round((new Date(STUDY_EXAM_DAY_ + 'T12:00:00+07:00').getTime() - sendDayMs) / TRAINING_FB_DAY_MS_);
  // ふりかえりは作れなくても、まとめ自体は送る（作れなかった時は、送ったあとに今までの形で別に1通 → maybeSendStudyDigest_）
  const reviewDue = studyDigestReviewDue_(day);
  let review = null;
  if (reviewDue) {
    try { review = studyDigestReview_(now, recs, Q); }
    catch (err) { Logger.log('⚠️ 学習のまとめ: 3日ごとのふりかえりを作れません ' + String(err).substring(0, 120)); }
  }
  return { day: day, sunday: studyWeekday_(day) === 0, anyone: anyone, daysLeft: daysLeft, rows: rows, review: review, reviewDue: reviewDue };
}


/** 問題の id → { q, a }。TrainingNames.gs の表 → 記録のシートの「問題」タブ の順にさがす。無ければ id のまま */
function studyDigestQ_(id, Q) {
  id = String(id || '');
  const x = typeof TRAINING_Q_JA_ !== 'undefined' ? TRAINING_Q_JA_[id] : null;
  if (x) return { q: x[0], a: x[1] };
  if (Q && Q[id] && Q[id].jp) return { q: Q[id].jp, a: Q[id].ansJp || '' };
  return { q: id, a: '' };
}

/** 夜の通知の材料（studyNightBuild_ の1人分）→ { wrong:[{tag,q,a}], unclear:[{tag,q}] }。無ければ null */
function studyDigestDetail_(n, Q) {
  if (!n) return null;
  const wrong = [], unclear = [];
  ['NYUMON', 'DOJO'].forEach(function (k) {
    const a = n.apps && n.apps[k];
    if (!a) return;
    a.wrong.forEach(function (id) { const x = studyDigestQ_(id, Q); wrong.push({ tag: k, q: x.q, a: x.a }); });
    a.unclear.forEach(function (id) { unclear.push({ tag: k, q: studyDigestQ_(id, Q).q }); });
  });
  const nh = n.nihongo && n.nihongo !== 'error' ? n.nihongo : null;
  if (nh) nh.wrong.forEach(function (w) {
    const tag = w.game === 'exam' ? '日本語・力だめし' + (STUDY_NIGHT_EXAM_SEC_[w.sec] ? '（' + STUDY_NIGHT_EXAM_SEC_[w.sec] + '）' : '') : '日本語・' + (STUDY_NIGHT_GAME_JA_[w.game] || w.game || 'アプリ');
    wrong.push({ tag: tag, q: w.q, a: w.a });
  });
  return wrong.length || unclear.length ? { wrong: wrong, unclear: unclear } : null;
}

/**
 * きょうの朝が NYUMON の3日ごとのふりかえりの日か（TrainingFeedback.gs と同じ数え方）。
 * ふりかえりの方が先に動いて印を付けた朝（印＝きのうの日付）も「その日」とみなす＝どちらが先に動いても同じ答え
 */
function studyDigestReviewDue_(day) {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty(TRAINING_FB_ON_PROP_) !== '1') return false;
  const last = String(props.getProperty(TRAINING_FB_REVIEW_PROP_) || '');
  if (last === day) return true;
  const lastMs = /^\d{4}-\d{2}-\d{2}$/.test(last) ? new Date(last + 'T12:00:00+07:00').getTime() : 0;
  return !lastMs || new Date(day + 'T12:00:00+07:00').getTime() - lastMs >= TRAINING_FB_REVIEW_DAYS_ * TRAINING_FB_DAY_MS_;
}

/** 3日ごとのふりかえりの材料（短く）→ { days, people:[{name, line}], hard:[id], unc:[id], unknown:[id] } */
function studyDigestReview_(now, recs, Q) {
  const days = trainingFbDays_(now, TRAINING_FB_REVIEW_DAYS_), want = {};
  days.forEach(function (d) { want[d] = true; });
  const people = trainingPeople_(), mine = recs.filter(function (r) { return want[r.day]; });
  const by = trainingFbStats_(mine), dojoBy = trainingFbDojoStats_(mine);
  const out = { days: days, people: [], hard: [], unc: [], unknown: [] };
  const wrongPeople = {}, unclear = {};
  Object.keys(people).filter(function (no) { return people[no].active; }).sort(function (a, b) { return Number(a) - Number(b); }).forEach(function (no) {
    const st = by[no], name = people[no].name || ('番号' + no);
    if (!st) { out.people.push({ name: name, line: people[no].leave ? '🌴 休暇中' : people[no].dojo ? '🥋 DOJO やっていません（ほかの記録もなし）' : '記録なし' }); return; }
    const dj = dojoBy[no] || TRAINING_FB_NO_DOJO_, parts = trainingFbTimeParts_(st, dj, people[no].dojo, days.length);
    const ans = st.answered - dj.quiz;   // DOJO の問題は DOJO の所に出したので、ここは NYUMON の分だけ
    if (ans) parts.push('問題 ' + ans + '問（正解 ' + Math.round((st.correct - dj.quizOk) * 100 / ans) + '%）');
    if (st.exams.length) parts.push('本番テスト ' + st.exams.length + '回');
    out.people.push({ name: name, line: parts.join('・') });
    Object.keys(st.wrong).forEach(function (id) { wrongPeople[id] = (wrongPeople[id] || 0) + 1; });
    Object.keys(st.unclear).forEach(function (id) { unclear[id] = (unclear[id] || 0) + 1; });
  });
  out.hard = Object.keys(wrongPeople).filter(function (id) { return wrongPeople[id] >= 2; }).sort(function (a, b) { return (wrongPeople[b] - wrongPeople[a]) || (a < b ? -1 : 1); });
  out.hardN = wrongPeople;
  out.unc = Object.keys(unclear).sort();
  out.uncN = unclear;
  out.unknown = out.hard.concat(out.unc).filter(function (id, i, a) { return !Q[id] && (typeof TRAINING_Q_JA_ === 'undefined' || !TRAINING_Q_JA_[id]) && a.indexOf(id) === i; });
  out.Q = Q;
  return out;
}

/**
 * まとめ → HTML（管理グループ向け・日本語）。cut＝長すぎた時に数だけにする段階
 *   0＝ぜんぶ／1＝まちがえた問題を数だけ／2＝「わかりにくい」も数だけ／3＝ふりかえりの見直し候補も数だけ
 */
function studyDigestHtml_(b, cut) {
  cut = cut || 0;
  const E = trainingFbEsc_, md = Number(b.day.substring(5, 7)) + '/' + Number(b.day.substring(8, 10)) + '（' + STUDY_WD_[studyWeekday_(b.day)] + '）';
  const lines = ['📚 <b>学習のようす</b>　' + md + (b.sunday ? '＝休みの日' : '') + 'の分'];
  if (b.daysLeft > 0) lines.push('🎯 日本語の試験（' + Number(STUDY_EXAM_DAY_.substring(5, 7)) + '/' + Number(STUDY_EXAM_DAY_.substring(8, 10)) + '）まで あと ' + b.daysLeft + '日');
  const warn = [];
  b.rows.forEach(function (p) {
    lines.push('', '👤 <b>' + E(p.name) + '</b>' + (p.course ? '（目標 ' + E(p.course) + '）' : '') + (p.leave ? '　🌴 休暇中' : ''));
    if (p.resting) return;
    if (p.nihongo === 'error') lines.push('　🗾 日本語：記録のシートを読めませんでした');
    else if (p.nihongo) {
      const n = p.nihongo, parts = [];
      if (n.app) parts.push('アプリ ' + n.app + '分');
      if (n.self) parts.push('自分の勉強 ' + n.self + '分' + (n.how.length ? '（' + E(n.how.slice(0, 3).join('・')) + '）' : ''));
      n.exams.forEach(function (x) { parts.push('力だめし ' + x.score + '/' + x.total); });
      lines.push('　🗾 日本語：' + (parts.length ? parts.join('・') : (b.sunday ? '休み' : '記録なし')) + '　｜直近' + n.weekAll + '日で ' + n.weekDone + '日');
    }
    if (p.no) {
      const y = p.nyumon, d = p.dojo;
      if (d) lines.push('　🥋 DOJO：' + d.minutes + '分やりました' + (d.answered ? '・' + d.answered + '問（正解 ' + d.correct + '）' : ''));
      else if (p.dojoMain) lines.push('　🥋 DOJO：' + (b.sunday ? '休み' : 'やっていません'));
      if (!y && p.dojoMain) { /* DOJO がメインの人は、NYUMON をやった日だけ出す */ }
      else if (!y) lines.push('　🧽 NYUMON：' + (b.sunday ? '休み' : '記録なし'));
      else {
        const parts = [y.minutes + '分'];
        if (y.answered) parts.push(y.answered + '問（正解 ' + y.correct + '）');
        if (y.exams) parts.push('本番テスト ' + y.exams + '回');
        lines.push('　🧽 NYUMON：' + parts.join('・'));
      }
    }
    studyDigestDetailLines_(p.detail, cut, lines);
    if (p.never) warn.push(E(p.name) + '：この' + STUDY_LOOK_DAYS_ + '日、記録がありません');
    else if (p.gap >= STUDY_GAP_DAYS_) warn.push(E(p.name) + '：' + p.gap + '日あいています');
  });
  if (warn.length) { lines.push('', '⚠️ <b>声をかけたい人</b>'); warn.forEach(function (w) { lines.push('・' + w); }); }
  if (b.review) studyDigestReviewLines_(b.review, cut, lines);
  lines.push('', '※ 日曜は休みの日です（あいた日数には数えません）。「直近○日」も日曜をのぞいています。');
  const html = lines.join('\n');
  if (html.length <= STUDY_DIGEST_MAX_LEN_) return html;
  if (cut < 3) return studyDigestHtml_(b, cut + 1);
  // それでも長い → 行の切れ目で切る（各行のタグは行の中で閉じている）
  const keep = [];
  let n = 0;
  for (let i = 0; i < lines.length; i++) { const L = String(lines[i]); if (n + L.length + 1 > STUDY_DIGEST_MAX_LEN_ - 40) break; keep.push(L); n += L.length + 1; }
  return keep.join('\n') + '\n…（長いので、ここまで）';
}

/** 1人分の「まちがえた問題」「わかりにくい」の行を lines に足す */
function studyDigestDetailLines_(d, cut, lines) {
  if (!d) return;
  const E = trainingFbEsc_, max = STUDY_DIGEST_MAX_Q_;
  if (d.wrong.length) {
    if (cut >= 1) lines.push('　❌ まちがえた問題 ' + d.wrong.length + '問（長いので省きました）');
    else {
      lines.push('　❌ まちがえた問題（' + d.wrong.length + '）');
      d.wrong.slice(0, max).forEach(function (w) {
        lines.push('　・[' + E(w.tag) + '] ' + E(studyNightCut_(w.q, 60)) + (w.a ? '\n　　→ 正しい答え：' + E(studyNightCut_(w.a, 50)) : ''));
      });
      if (d.wrong.length > max) lines.push('　・ほか ' + (d.wrong.length - max) + '問');
    }
  }
  if (d.unclear.length) {
    if (cut >= 2) lines.push('　🤔 「わかりにくい」 ' + d.unclear.length + '問（長いので省きました）');
    else {
      lines.push('　🤔 「わかりにくい」を押した問題（' + d.unclear.length + '）');
      d.unclear.slice(0, max).forEach(function (u) { lines.push('　・[' + E(u.tag) + '] ' + E(studyNightCut_(u.q, 60))); });
      if (d.unclear.length > max) lines.push('　・ほか ' + (d.unclear.length - max) + '問');
    }
  }
}

/** NYUMON の3日ごとのふりかえり（短く）の行を lines に足す */
function studyDigestReviewLines_(r, cut, lines) {
  const E = trainingFbEsc_, md = function (d) { return Number(d.substring(5, 7)) + '/' + Number(d.substring(8, 10)); };
  const qLabel = function (id) { const x = studyDigestQ_(id, r.Q); return E(id) + (x.q && x.q !== id ? ' ' + E(studyNightCut_(x.q, 50)) : ''); };
  lines.push('', '🗓 <b>教育アプリ ' + r.days.length + '日ごとのふりかえり</b>（' + md(r.days[0]) + '〜' + md(r.days[r.days.length - 1]) + '）');
  r.people.forEach(function (p) { lines.push('・' + E(p.name) + '：' + E(p.line)); });
  if (r.hard.length || r.unc.length) {
    if (cut >= 3) lines.push('　📝 見直し候補 ' + (r.hard.length + r.unc.length) + '問（長いので省きました）');
    else {
      lines.push('　📝 見直し候補');
      r.hard.slice(0, 3).forEach(function (id) { lines.push('　・' + r.hardN[id] + '人がまちがえた：' + qLabel(id)); });
      r.unc.slice(0, 3).forEach(function (id) { lines.push('　・「分かりにくい」：' + qLabel(id) + (r.uncN[id] > 1 ? '（' + r.uncN[id] + '人）' : '')); });
    }
  }
  if (r.unknown.length) lines.push('　⚠️ 問題文が見つからない番号：' + r.unknown.slice(0, 5).map(E).join('、') + '（アプリの版が変わったら「問題」タブと名前の表を入れ直す）');
}

/**
 * 管理グループへ送る。「学習」トピックへ送れなかった時（トピックを消した・閉じた）は、日報のトピックへ送り直す
 * → Telegram の返事（ok が true なら届いた）
 */
function studySendGroup_(cfg, html) {
  const opt = function (thread) { return { parse_mode: 'HTML', message_thread_id: Number(thread), disable_web_page_preview: true }; };
  const study = String(PropertiesService.getScriptProperties().getProperty(STUDY_TOPIC_PROP_) || '').trim();
  const daily = String((cfg && cfg.adminDailyReportThreadId) || '');
  let res = null;
  if (/^\d+$/.test(study)) {
    res = sendMessage(BOT_TYPE.INTERNAL, cfg.adminGroupId, html, opt(study));
    if (res && res.ok) return res;
    Logger.log('⚠️ 「学習」トピックへ送れませんでした（トピックが消えた・閉じた可能性）' + (daily ? ' → 日報のトピックへ送り直します' : ''));
  }
  if (daily) res = sendMessage(BOT_TYPE.INTERNAL, cfg.adminGroupId, html, opt(daily));
  return res || { ok: false };
}

let STUDY_LAST_REVIEW_ = '';   // 直前の studyDigestSend_ で、ふりかえりが「入った」'in' ／ 当たる日なのに入れられなかった 'missing' ／ ''
let STUDY_LAST_RESULT_ = '';   // 直前の studyDigestSend_ の結果：'sent'（届いた）/ 'skip'（送らない日）/ 'fail'（送れなかった）/ 'dry'

/** きのうの分を送る。dryRun なら文面だけ返す */
function studyDigestSend_(now, dryRun) {
  const b = studyDigestBuild_(now);
  STUDY_LAST_REVIEW_ = b.review ? 'in' : (b.reviewDue ? 'missing' : '');
  if (b.sunday && !b.anyone && !b.review) { STUDY_LAST_RESULT_ = 'skip'; Logger.log('— 学習のまとめ：日曜（休みの日）で記録が無いので送りません'); return ''; }
  const html = studyDigestHtml_(b);
  if (dryRun) { STUDY_LAST_RESULT_ = 'dry'; return html; }
  const cfg = getConfig(), thread = String(PropertiesService.getScriptProperties().getProperty(STUDY_TOPIC_PROP_) || '').trim();
  if (!cfg.adminGroupId || !/^\d+$/.test(thread)) { STUDY_LAST_RESULT_ = 'skip'; Logger.log('— 学習のまとめ：「学習」トピックがまだ無いので送りません（studyTopicCreate を実行）'); return html; }
  const res = studySendGroup_(cfg, html);
  STUDY_LAST_RESULT_ = res && res.ok ? 'sent' : 'fail';
  Logger.log((res && res.ok ? '📤 ' : '❌ ') + '学習のまとめ（学習トピック）' + b.day);
  return html;
}

/** 1分トリガー（pollInternalBot）から毎分呼ばれる。時刻窓の外・トピックが無い時は即 return */
function maybeSendStudyDigest_() {
  const real = new Date();
  const hm = Utilities.formatDate(real, 'Asia/Tokyo', 'HH:mm');
  if (hm < '09:00' || hm > '09:29') return;
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty(STUDY_ON_PROP_) === '0') return;
  if (!/^\d+$/.test(String(props.getProperty(STUDY_TOPIC_PROP_) || '').trim())) return;
  const now = new Date(real.getTime() - TRAINING_FB_DAY_MS_);   // きのう（プノンペンの日付）
  const day = trainingFbDay_(now);
  if (props.getProperty(STUDY_LAST_PROP_) === day) return;
  // 2本重なって2通送らないように。取れなければ次の1分にまかせる
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(0)) return;
  try {
    if (props.getProperty(STUDY_LAST_PROP_) === day) return;
    // 送れなかった時は次の1分でもう一度（3回まで）。3回だめなら、その日はあきらめて印を付ける（毎分シートを開きつづけない）
    const tryKey = STUDY_LAST_PROP_ + '_TRY', t = String(props.getProperty(tryKey) || '').split(':');
    const tries = t[0] === day ? Number(t[1]) || 0 : 0;
    props.setProperty(tryKey, day + ':' + (tries + 1));   // 数えるのは送る前（途中で落ちても数に入る）
    if (tries >= 3) {
      props.setProperty(STUDY_LAST_PROP_, day);
      Logger.log('❌ 学習のまとめ：3回送れなかったので、' + day + ' の分はあきらめます');
      studyDigestReviewAlone_(now, day);   // ふりかえりの当たる日なら、ふりかえりだけは今までの形で届ける
      return;
    }
    STUDY_LAST_RESULT_ = 'fail';
    STUDY_LAST_REVIEW_ = '';
    studyDigestSend_(now, false);
    if (STUDY_LAST_RESULT_ !== 'fail') {
      props.setProperty(STUDY_LAST_PROP_, day);
      // ふりかえりを入れて届けた → 3日の数え始めの印をここでも付ける（ふりかえり側が途中で止まった朝も、次の日にまた入れない）
      if (STUDY_LAST_RESULT_ === 'sent' && STUDY_LAST_REVIEW_ === 'in') props.setProperty(TRAINING_FB_REVIEW_PROP_, day);
      if (STUDY_LAST_REVIEW_ === 'missing') studyDigestReviewAlone_(now, day);
    }
  } finally { lock.releaseLock(); }
}

/**
 * 朝のまとめにふりかえりを入れられなかった時（作れなかった・まとめを3回送れなかった）だけ、今までの形で別に1通。
 * 当たる日でなければ何もしない。送ったら印を付ける（同じ日に2回は送らない）
 */
function studyDigestReviewAlone_(now, day) {
  try {
    if (!studyDigestReviewDue_(day)) return;
    const props = PropertiesService.getScriptProperties(), key = 'STUDY_DIGEST_REVIEW_ALONE';
    if (props.getProperty(key) === day) return;
    props.setProperty(key, day);
    props.setProperty(TRAINING_FB_REVIEW_PROP_, day);
    const days = trainingFbDays_(now, TRAINING_FB_REVIEW_DAYS_);
    const recs = trainingFbRecords_(days), html = trainingFbReviewHtml_(days, trainingPeople_(), trainingFbStats_(recs), trainingFbQuestions_(), trainingFbDojoStats_(recs));
    const res = studySendGroup_(getConfig(), html);
    Logger.log((res && res.ok ? '📤 ' : '❌ ') + '3日ごとのふりかえり（まとめに入れられなかったので別に1通）' + day);
  } catch (err) { Logger.log('❌ 3日ごとのふりかえり（別の1通）: ' + String(err).substring(0, 200)); }
}

/**
 * 管理グループに「学習」トピックを作る（GAS エディタから1回だけ実行）。もうあれば何もしない
 * 勤務Bot が管理グループで「トピックの管理」をできる必要がある。できない時は、その旨をログに出す
 */
function studyTopicCreate() {
  const props = PropertiesService.getScriptProperties();
  const have = String(props.getProperty(STUDY_TOPIC_PROP_) || '').trim();
  if (/^\d+$/.test(have)) { Logger.log('📚 「学習」トピックは、もうあります（もう一度は作りません）'); return; }
  const cfg = getConfig();
  if (!cfg.adminGroupId) { Logger.log('❌ 管理グループが設定されていません'); return; }
  const res = callTelegramApi(BOT_TYPE.INTERNAL, 'createForumTopic', { chat_id: cfg.adminGroupId, name: STUDY_TOPIC_NAME_ });
  const id = res && res.ok && res.result ? res.result.message_thread_id : null;
  if (!id) { Logger.log('❌ トピックを作れませんでした。勤務Bot に「トピックの管理」の権限が無い可能性があります'); return; }
  props.setProperty(STUDY_TOPIC_PROP_, String(id));
  const hello = '📚 <b>学習</b>\n\nここに、毎朝9時（日本時間）に、日本語アプリと教育アプリ NYUMON・DOJO の勉強のようすが1通で届きます。\n'
    + '・きのうの分を、人ごとにまとめます。\n・日曜は休みの日です。\n・2日あいた人には ⚠️ が付きます。\n・NYUMON の3日ごとのふりかえりと、スタッフの声も、これからはここに届きます。';
  const sent = sendMessage(BOT_TYPE.INTERNAL, cfg.adminGroupId, hello, { parse_mode: 'HTML', message_thread_id: Number(id) });
  Logger.log('📚 「学習」トピックを作りました' + (sent && sent.ok ? '（はじめの案内も送りました）' : '（はじめの案内は送れませんでした）'));
}

/** 文面だけ見る（送らない・GAS エディタから実行）。きのうの分と、きょうここまでの分 */
function studyDigestPreview() {
  const real = new Date();
  Logger.log('【きのうの分＝あすの朝ではなく、けさ届くはずだった文】\n' + (studyDigestSend_(new Date(real.getTime() - TRAINING_FB_DAY_MS_), true) || '（送らない日）'));
  Logger.log('【きょうここまでの分＝あすの朝に届く文の途中】\n' + (studyDigestSend_(real, true) || '（送らない日）'));
}
