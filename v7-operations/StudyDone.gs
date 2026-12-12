/**
 * StudyDone.gs — 日本語アプリで「今日はここまで」を押したら、管理グループの「学習」トピックへすぐ1通（2026-12-09）
 *
 * Daisuke（2026-12-09）：
 *   「終わったら最後にボタン押すとか提出みたいなのがないとわかんない。通知が来てないかな？管理グループにテレグラム」
 *   「日報でなく学習タブね」
 *
 * 【流れ】
 *   日本語アプリ（SAMURAI NIHONGO）で「今日はここまで」→ 日本語アプリの受け口が記録のシートに書く
 *   → その受け口が、この Web アプリへ POST { action: 'study_done', staffId: 'STAFF-xxx' }
 *   → ここで、その人の記録のシートを自分で読んで文面を作り、「学習」トピックへ送る
 *
 * 【来た文字を信じない】
 *   受け取るのはスタッフID だけ。文面の中身（分・点・きもち・ひとこと）は、すべて記録のシートから読む。
 *   だれかが勝手に呼んでも、シートに新しい「今日はここまで」が無ければ何も送らない（同じ1件は1回だけ）。
 *   対象は TRAINING_NIHONGO_SHEETS_ にいる人だけ。
 *   シートを読むのはロックの外。ロックは「同じ1件か確かめる → 送る → 印を付ける」の間だけ（ほかの機能を待たせない）。
 *
 * 【送り先】 studySendGroup_（「学習」トピック。無い・送れない時は日報のトピック）
 * 【2026-12-12〜 ふだんは送らない】 Daisuke「1人1日1通にする」→ 夜23時の1通（StudyNightly.gs）にまとめた。
 *   Script Property「STUDY_DONE_ON」を '1' にした時だけ、今までどおりすぐ1通（日本語アプリの受け口からの呼び出しは受けて、何もしない）
 * 【文面だけ見る】 studyDonePreview（送らない・印も付けない）
 */

const STUDY_DONE_ON_PROP_ = 'STUDY_DONE_ON';          // '1' のときだけ送る（2026-12-12〜 既定は送らない＝夜の1通にまとめた）
const STUDY_DONE_LAST_PROP_ = 'STUDY_DONE_LAST_';     // + スタッフID ＝ 最後に知らせた「今日はここまで」の日時
const STUDY_DONE_MAX_AGE_MS_ = 24 * 3600 * 1000;      // これより古い「今日はここまで」は知らせない（初めて動かした時に昔の分を送らない）
const STUDY_DONE_LOCK_MS_ = 5000;                     // ロックを待つのはここまで（取れなければ送らない。朝のまとめには出る）
const STUDY_DONE_MAX_LEN_ = 3800;                     // Telegram の1通は 4096 字まで。こえそうなら、ひとことを省く
const STUDY_DONE_VOICE_RE_ = /^💬 .*の声$/;

/** '2026/12/09 16:01'（プノンペンの時刻）→ Date。読めなければ null */
function studyDoneWhen_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]') return isNaN(v.getTime()) ? null : v;
  const m = String(v == null ? '' : v).trim().replace(/^'/, '').match(/^(\d{4})[\/\-](\d{2})[\/\-](\d{2})[ T](\d{2}):(\d{2})/);
  if (!m) return null;
  const d = new Date(m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':00+07:00');
  return isNaN(d.getTime()) ? null : d;
}

/**
 * その人の記録のシート → 最後の「今日はここまで」と、その日の分
 * → { key, at, day, mood, tags, text, ja, voiceMin, app, answered, correct, streak, self, how, exams } / 無ければ null
 */
function studyDoneRead_(sheetId) {
  const book = SpreadsheetApp.openById(sheetId);
  const tz = TRAINING_FB_TZ_;   // 日本語アプリの記録はプノンペンの時刻の文字。シートの時刻帯の設定にはよらない
  const voice = book.getSheets().filter(function (s) { return STUDY_DONE_VOICE_RE_.test(s.getName()); })[0];
  if (!voice) return null;
  const vv = voice.getDataRange().getValues();
  let last = null;
  for (let i = vv.length - 1; i >= 1; i--) {
    const at = studyDoneWhen_(vv[i][0]);
    if (at) { last = { row: vv[i], at: at, rowNo: i + 1 }; break; }
  }
  if (!last) return null;
  const day = Utilities.formatDate(last.at, tz, 'yyyy-MM-dd');
  const out = {
    key: Utilities.formatDate(last.at, tz, 'yyyy-MM-dd HH:mm') + '#' + last.rowNo, at: last.at, day: day, hm: Utilities.formatDate(last.at, tz, 'H:mm'),
    mood: String(last.row[1] || '').trim(), tags: String(last.row[2] || '').trim(), text: String(last.row[3] || '').trim(), ja: String(last.row[4] || '').trim(),
    voiceMin: Math.round(Number(String(last.row[5] || '').replace(/[^\d.]/g, '')) || 0),
    app: 0, answered: 0, correct: 0, streak: 0, self: 0, how: [], exams: []
  };
  const daily = book.getSheetByName('日別');
  if (daily) {
    const vals = daily.getDataRange().getValues(), head = (vals[0] || []).map(function (h) { return String(h).trim(); });
    const cD = head.indexOf('日付'), cM = head.indexOf('勉強した分'), cA = head.indexOf('回答数'), cC = head.indexOf('正解数'), cS = head.indexOf('連続日数');
    if (cD >= 0 && cM >= 0) for (let i = 1; i < vals.length; i++) {
      if (studyDayOf_(vals[i][cD], tz) !== day) continue;
      out.app = Math.round(Number(vals[i][cM]) || 0);
      out.answered = cA >= 0 ? Math.round(Number(vals[i][cA]) || 0) : 0;
      out.correct = cC >= 0 ? Math.round(Number(vals[i][cC]) || 0) : 0;
      out.streak = cS >= 0 ? Math.round(Number(vals[i][cS]) || 0) : 0;
    }
  }
  const self = book.getSheetByName(STUDY_SELF_TAB_);
  if (self) {
    const vals = self.getDataRange().getValues(), head = (vals[0] || []).map(function (h) { return String(h).trim(); });
    const cD = head.indexOf('勉強した日'), cM = head.indexOf('分'), cH = head.indexOf('やり方');
    if (cD >= 0 && cM >= 0) for (let i = 1; i < vals.length; i++) {
      const m = Math.round(Number(vals[i][cM]) || 0);
      if (studyDayOf_(vals[i][cD], tz) !== day || m <= 0) continue;
      out.self += m;
      String(cH >= 0 ? vals[i][cH] || '' : '').split('、').forEach(function (h) { h = h.trim(); if (h && out.how.indexOf(h) < 0) out.how.push(h); });
    }
  }
  const exam = book.getSheetByName(STUDY_EXAM_TAB_);
  if (exam) {
    const vals = exam.getDataRange().getValues(), head = (vals[0] || []).map(function (h) { return String(h).trim(); });
    const cD = head.indexOf('日時'), cS = head.indexOf('点'), cT = head.indexOf('問題数');
    if (cD >= 0 && cS >= 0 && cT >= 0) for (let i = 1; i < vals.length; i++) {
      const total = Math.round(Number(vals[i][cT]) || 0);
      if (studyDayOf_(vals[i][cD], tz) !== day || total <= 0 || vals[i][cS] === '' || vals[i][cS] == null) continue;
      out.exams.push({ score: Math.round(Number(vals[i][cS]) || 0), total: total });
    }
  }
  return out;
}

/** 文面（管理グループ向け・日本語） */
function studyDoneHtml_(name, course, r, noText) {
  const E = trainingFbEsc_;
  const md = Number(r.day.substring(5, 7)) + '/' + Number(r.day.substring(8, 10)) + '（' + STUDY_WD_[studyWeekday_(r.day)] + '）';
  const lines = ['✅ <b>' + E(name) + '</b>' + (course ? '（目標 ' + E(course) + '）' : '') + 'が、今日の日本語を終えました', '　' + md + ' ' + r.hm + '（プノンペン時間）'];
  const parts = [], min = r.app || r.voiceMin;
  parts.push('アプリ ' + min + '分');
  if (r.answered) parts.push(r.answered + '問（正解 ' + r.correct + '）');
  r.exams.forEach(function (x) { parts.push('力だめし ' + x.score + '/' + x.total); });
  lines.push('', '🗾 ' + parts.join('・'));
  if (r.self) lines.push('📖 自分の勉強 ' + r.self + '分' + (r.how.length ? '（' + E(r.how.slice(0, 3).join('・')) + '）' : ''));
  if (r.mood) lines.push('きもち：' + E(r.mood));
  if (r.tags) lines.push('項目：' + E(r.tags));
  if (r.text && noText) lines.push('ひとこと：（長いので、記録のシートの「声」タブで）');
  else if (r.text) {
    lines.push('ひとこと：' + E(r.text.substring(0, 400)));
    if (r.ja && r.ja !== r.text) lines.push('日本語訳（自動）：' + E(r.ja.substring(0, 600)));
  }
  if (r.streak > 1) lines.push('🔥 ' + r.streak + '日つづけています');
  const html = lines.join('\n');
  return html.length > STUDY_DONE_MAX_LEN_ && !noText ? studyDoneHtml_(name, course, r, true) : html;
}

/**
 * 受け口。body = { staffId }
 * → { ok:true, sent:true } 送った ／ { ok:true, sent:false, why } 送らなかった ／ { ok:false, error }
 */
function studyDone_(body, dryRun) {
  try {
    const staffId = String((body && body.staffId) || '').trim();
    if (!/^STAFF-\d{1,4}$/.test(staffId)) return { ok: false, error: 'STAFF' };
    const hit = TRAINING_NIHONGO_SHEETS_.filter(function (x) { return x.staffId === staffId; })[0];
    if (!hit) return { ok: false, error: 'STAFF' };
    const props = PropertiesService.getScriptProperties();
    if (!dryRun && props.getProperty(STUDY_DONE_ON_PROP_) !== '1') return { ok: true, sent: false, why: 'off' };
    // シートを読むのはロックの外（数秒かかる。ほかの機能を待たせない）
    const r = studyDoneRead_(hit.id);
    if (!r) return { ok: true, sent: false, why: 'none' };
    if (new Date().getTime() - r.at.getTime() > STUDY_DONE_MAX_AGE_MS_) return { ok: true, sent: false, why: 'old' };
    const lastKey = STUDY_DONE_LAST_PROP_ + staffId;
    if (!dryRun && props.getProperty(lastKey) === r.key) return { ok: true, sent: false, why: 'same' };
    const s = findStaffById(staffId);
    const html = studyDoneHtml_((s && (s.nameJp || s.nameEn)) || staffId, studyCourses_()[staffId] || '', r);
    if (dryRun) return { ok: true, sent: false, why: 'dry', html: html };
    const cfg = getConfig();
    if (!cfg.adminGroupId) return { ok: true, sent: false, why: 'group' };
    // ロックは「同じ1件か確かめる → 送る → 印を付ける」の間だけ（2本重なって2通送らない）
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(STUDY_DONE_LOCK_MS_)) return { ok: true, sent: false, why: 'busy' };
    try {
      if (props.getProperty(lastKey) === r.key) return { ok: true, sent: false, why: 'same' };
      const res = studySendGroup_(cfg, html);
      if (!(res && res.ok)) { Logger.log('❌ 今日はここまで（学習トピック）送れませんでした ' + staffId); return { ok: true, sent: false, why: 'send' }; }
      props.setProperty(lastKey, r.key);
      Logger.log('📤 今日はここまで（学習トピック）' + staffId + ' ' + r.key);
      return { ok: true, sent: true };
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    Logger.log('❌ 今日はここまで: ' + String(err).substring(0, 200));
    return { ok: false, error: 'SERVER' };
  }
}

/** GAS エディタ用：いまの文面を見るだけ（送らない・印も付けない）。古い分は「old」と出る */
function studyDonePreview() {
  TRAINING_NIHONGO_SHEETS_.forEach(function (x) {
    const r = studyDone_({ staffId: x.staffId }, true);
    Logger.log('— ' + x.staffId + '\n' + (r.html || JSON.stringify(r)));
  });
}
