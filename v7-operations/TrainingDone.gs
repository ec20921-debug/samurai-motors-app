/**
 * TrainingDone.gs — 教育アプリ（NYUMON・DOJO）を「さわらなくなって20分」で、管理グループの「学習」トピックへ1通（2026-12-10）
 *
 * Daisuke（2026-12-09〜10）：
 *   「終わったら最後にボタン押すとか提出みたいなのがないとわかんない」「日報でなく学習タブね」
 *   「DOJO とか NYUMON も同じ学習でいいよ通知」→ やり方は「最適解で」（＝五木田さんの本体は変えず、押し忘れも無い自動）
 *
 * 【なぜ自動か】 五木田さんのアプリ本体には「終わった」を押す所が無い（本体は変えない約束）。
 *   使っている間は1分ごとの印（view TIME-1m）が届くので、印が止まったら「終わった」とみなす。
 *
 * 【流れ】
 *   ① 記録を受けたとき（trainingLog_ のロックの中）：番号ごとに「いまの回」の最初と最後の時刻を Script Property に残す（シートは読まない）
 *   ② 毎分（pollInternalBot）：最後に使った時刻（記録の at）と、最後に届いた時刻の両方から 20分たった回を探す
 *      → 記録のシートからその回の分だけ読んでまとめ、「学習」トピックへ1通 → 送れたら「送った」にする
 *   アプリは記録を数分まとめて送ってくる（長いと8分ほど）ので、届いた時刻だけでなく、使った時刻でも 20分を見る。
 *   20分にしたわけ：12/10 の記録で、勉強の途中に 16〜17分の休みが2回あった（10分だと1回の勉強が3通に分かれる）
 *
 * 【送らない回】 使った時間が2分未満で、問題もテストもひとことも無い回（開いただけ）。送らずに「済み」にする
 * 【送れなかった時】 次の1分でもう一度（3回まで）。「学習」トピックへ送れなければ日報のトピックへ（studySendGroup_）
 * 【止める】 Script Property「TRAINING_DONE_ON」を '0'
 * 【文面だけ見る】 trainingDonePreview（送らない・印も付けない）
 */

const TRAINING_DONE_ON_PROP_ = 'TRAINING_DONE_ON';
const TRAINING_DONE_PREFIX_ = 'TRN_SESSION_';         // + 番号 ＝ { first, last, rcv, v, sent, upto, tries }（時刻は ms）
const TRAINING_DONE_IDLE_MS_ = 20 * 60 * 1000;     // 20分（12/10 のティムンさんは勉強の途中に 16〜17分の休みが2回。10分だと1回の勉強で3通になる）
const TRAINING_DONE_MIN_MINUTES_ = 2;
const TRAINING_DONE_MAX_TRIES_ = 3;
const TRAINING_DONE_LOOK_ROWS_ = 3200;                 // 記録のシートの下からこれだけ読む（1人1日 3000件まで）
const TRAINING_DONE_MAX_LEN_ = 3800;
const TRAINING_DONE_SKEW_MS_ = 5 * 60 * 1000;          // 端末の時計が進んでいても、受けた時刻より先にはしない（それ以上先の記録は数えない）

/** 端末の付けた時刻 → ms。受けた時刻より 5分以上先なら null（時計のずれ）。少し先なら受けた時刻にそろえる */
function trainingDoneAt_(v, nowMs) {
  const t = Date.parse(String(v || ''));
  if (!isFinite(t) || t > nowMs + TRAINING_DONE_SKEW_MS_) return null;
  return Math.min(t, nowMs);
}

/** 受信日時（Date か 'yyyy-MM-dd HH:mm:ss'＝プノンペン）→ ms。読めなければ fallback */
function trainingDoneRcvMs_(v, fallback) {
  if (v instanceof Date && isFinite(v.getTime())) return v.getTime();
  const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (m) { const t = Date.parse(m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':' + m[6] + '+07:00'); if (isFinite(t)) return t; }
  return fallback || new Date().getTime();
}

/** 文字を n 字で切る（絵文字の途中で切らない） */
function trainingDoneCut_(s, n) {
  s = String(s || '');
  if (s.length <= n) return s;
  s = s.substring(0, n);
  return /[\uD800-\uDBFF]$/.test(s) ? s.substring(0, n - 1) : s;
}

function trainingDoneGet_(props, no) {
  try { return JSON.parse(props.getProperty(TRAINING_DONE_PREFIX_ + no) || 'null'); } catch (e) { return null; }
}

/**
 * ① 記録を受けたとき（trainingLog_ のロックの中から呼ぶ）。rows = 書いた行 [受信, 番号, スタッフID, 種類, 対象, 起きた日時, 版, 言語, ID]
 * 「送った」回より前の時刻の記録（遅れて届いた分）は、新しい回にしない
 */
function trainingDoneTouch_(no, rows, nowMs) {
  const props = PropertiesService.getScriptProperties();
  let first = 0, last = 0, v = '';
  const cur = trainingDoneGet_(props, no);
  const upto = cur ? Number(cur.upto) || 0 : 0;
  rows.forEach(function (r) {
    const t = trainingDoneAt_(r[5], nowMs);
    if (t == null || t <= upto) return;
    if (!first || t < first) first = t;
    if (t > last) { last = t; v = String(r[6] || ''); }
  });
  if (!last) return;
  let s;
  // まだ送っていない回に、20分より後の記録が来た＝見回りが止まっていた間に次の回が始まった。前の回は送らずに区切る（朝のまとめには出る）
  const gap = cur && !cur.sent && first - (Number(cur.last) || 0) >= TRAINING_DONE_IDLE_MS_;
  if (gap) Logger.log('⚠️ 教育アプリ：番号' + no + ' の前の回を送らないまま、新しい回にしました（見回りが止まっていた可能性）');
  if (!cur || cur.sent || gap) s = { first: first, last: last, rcv: nowMs, v: v, sent: false, upto: gap ? Number(cur.last) || upto : upto, tries: 0 };
  else s = { first: Math.min(Number(cur.first) || first, first), last: Math.max(Number(cur.last) || 0, last), rcv: nowMs, v: last >= (Number(cur.last) || 0) ? v : cur.v, sent: false, upto: upto, tries: Number(cur.tries) || 0 };
  props.setProperty(TRAINING_DONE_PREFIX_ + no, JSON.stringify(s));
}

/** 記録のシート → その人のその回の記録 [{type, ref, at, v}] */
function trainingDoneRecords_(no, first, last, nowMs) {
  const sheet = trainingSs_().getSheetByName(TRAINING_REC_SHEET_);
  if (!sheet) return [];
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  const from = Math.max(2, lastRow - TRAINING_DONE_LOOK_ROWS_ + 1);
  const vals = sheet.getRange(from, 1, lastRow - from + 1, TRAINING_REC_HEADERS_.length).getValues();
  const out = [];
  vals.forEach(function (r) {
    if (String(r[1]).trim() !== String(no)) return;
    // 時計のずれは、その行を受けた時刻（受信日時・プノンペン）でそろえる（受けた時と同じ数え方にする）
    const t = trainingDoneAt_(r[5], trainingDoneRcvMs_(r[0], nowMs));
    if (t == null || t < first || t > last) return;
    out.push({ type: String(r[3]).trim(), ref: String(r[4] || ''), at: t, v: String(r[6] || '') });
  });
  return out;
}

/** その回のまとめ → { app, minutes, answered, correct, testAns, testOk, exams:[ref], unclear, notes:[{type,text}] } */
function trainingDoneStats_(recs) {
  const st = { app: 'NYUMON', minutes: 0, answered: 0, correct: 0, testAns: 0, testOk: 0, exams: [], unclear: 0, notes: [] };
  let dojo = 0;
  recs.forEach(function (r) {
    if (/^dojo/i.test(r.v)) dojo++;
    if (r.type === 'view' && r.ref === 'TIME-1m') st.minutes++;
    else if (/^(retry_)?(correct|incorrect)$/.test(r.type)) { st.answered++; if (/correct$/.test(r.type) && !/incorrect$/.test(r.type)) st.correct++; }
    else if (r.type === 'exam_correct' || r.type === 'exam_incorrect') { st.testAns++; if (r.type === 'exam_correct') st.testOk++; }
    else if (r.type === 'exam_done') st.exams.push(r.ref);
    else if (r.type === 'unclear') st.unclear++;
    else if (r.type === 'idea' || r.type === 'question' || r.type === 'today') st.notes.push({ type: r.type, text: r.ref });
  });
  if (dojo * 2 > recs.length) st.app = 'DOJO';
  return st;
}

function trainingDoneWorth_(st) {
  return st.minutes >= TRAINING_DONE_MIN_MINUTES_ || st.answered > 0 || st.testAns > 0 || st.exams.length > 0 || st.notes.length > 0 || st.unclear > 0;
}

/** 文面（管理グループ向け・日本語） */
function trainingDoneHtml_(name, s, st, short) {
  const E = trainingFbEsc_, tz = TRAINING_FB_TZ_;
  const a = new Date(s.first), b = new Date(s.last);
  const day = Utilities.formatDate(b, tz, 'yyyy-MM-dd');
  const md = Number(day.substring(5, 7)) + '/' + Number(day.substring(8, 10)) + '（' + STUDY_WD_[studyWeekday_(day)] + '）';
  const icon = st.app === 'DOJO' ? '🥋' : '🧽';
  const lines = ['✅ <b>' + E(name) + '</b>が、' + st.app + ' を終えました（20分さわっていません）',
    '　' + md + ' ' + Utilities.formatDate(a, tz, 'H:mm') + '〜' + Utilities.formatDate(b, tz, 'H:mm') + '（プノンペン時間）'];
  const parts = [st.minutes + '分'];
  if (st.answered) parts.push(st.answered + '問（正解 ' + st.correct + '）');
  // 本番テスト：DOJO は正解も届く。NYUMON は正解の印が届くか未確認なので、正解が1つも無い時は点にせず「まちがい」の数だけ出す
  if (st.testOk) parts.push('本番テスト ' + st.testOk + '/' + st.testAns);
  else if (st.testAns) parts.push('本番テストのまちがい ' + st.testAns + '問');
  lines.push('', icon + ' ' + parts.join('・'));
  if (st.exams.length) lines.push('🏁 テストを最後まで終えました' + (st.exams.length > 1 ? '（' + st.exams.length + '回）' : ''));
  if (st.unclear) lines.push('🤔 「わかりにくい」' + st.unclear + '件');
  const label = { idea: '💡 アイデア', question: '❓ 質問', today: '💬 ひとこと' };
  if (short && st.notes.length) lines.push('💬 本人の書いたこと ' + st.notes.length + '件（長いので、記録のシートで）');
  else st.notes.slice(0, 3).forEach(function (n) {
    const text = trainingDoneCut_(String(n.text || '').replace(/^'/, ''), 300);
    let ja = '';
    try { ja = LanguageApp.translate(text, '', 'ja'); } catch (e) { ja = ''; }
    lines.push(label[n.type] + '：' + E(text) + (ja && ja !== text ? '\n　（訳）' + E(trainingDoneCut_(ja, 400)) : ''));
  });
  const html = lines.join('\n');
  return html.length > TRAINING_DONE_MAX_LEN_ && !short ? trainingDoneHtml_(name, s, st, true) : html;
}

/**
 * ② 毎分（pollInternalBot）。nowMs は試しのために渡せる
 * dryRun なら送らず、印も付けず、文面の配列を返す
 */
function maybeSendTrainingDone_(nowMs, dryRun) {
  const props = PropertiesService.getScriptProperties();
  if (!dryRun && props.getProperty(TRAINING_DONE_ON_PROP_) === '0') return [];
  const now = nowMs || new Date().getTime();
  const all = props.getProperties();
  const due = Object.keys(all).filter(function (k) { return k.indexOf(TRAINING_DONE_PREFIX_) === 0; }).map(function (k) {
    let s = null; try { s = JSON.parse(all[k]); } catch (e) {}
    return { no: k.substring(TRAINING_DONE_PREFIX_.length), s: s };
  }).filter(function (x) {
    return x.s && !x.s.sent && now - Number(x.s.last) >= TRAINING_DONE_IDLE_MS_ && now - Number(x.s.rcv) >= TRAINING_DONE_IDLE_MS_;
  });
  if (!due.length) return [];
  const people = trainingPeople_(), out = [];
  let cfg = null;
  due.forEach(function (x) {
    try {
      // シートを読むのはロックの外
      const st = trainingDoneStats_(trainingDoneRecords_(x.no, Number(x.s.first), Number(x.s.last), now));
      const who = people[x.no] || {};
      const worth = trainingDoneWorth_(st);
      const html = worth ? trainingDoneHtml_(who.name || ('番号' + x.no), x.s, st) : '';
      if (dryRun) { out.push(html || '（開いただけ・送らない）番号' + x.no); return; }
      const lock = LockService.getScriptLock();
      if (!lock.tryLock(5000)) return;   // 次の1分にまかせる
      try {
        const cur = trainingDoneGet_(props, x.no);
        // ロックを待つ間に新しい記録が来た（まだ使っている）・もう送った → 何もしない
        // 回の中の時刻の遅れ記録が届いた時も（rcv が変わる）、読み直すために今回は送らない
        if (!cur || cur.sent || Number(cur.last) !== Number(x.s.last) || Number(cur.first) !== Number(x.s.first) || Number(cur.rcv) !== Number(x.s.rcv)) return;
        const done = function () { cur.sent = true; cur.upto = cur.last; props.setProperty(TRAINING_DONE_PREFIX_ + x.no, JSON.stringify(cur)); };
        if (!worth) { done(); return; }
        cfg = cfg || getConfig();
        if (!cfg.adminGroupId) { Logger.log('⚠️ 教育アプリの「終わった」：管理グループの設定が無いので待ちます'); return; }   // 回数に数えない
        const res = studySendGroup_(cfg, html);
        if (res && res.ok) { done(); out.push(html); Logger.log('📤 教育アプリの「終わった」（学習トピック）番号' + x.no); return; }
        cur.tries = (Number(cur.tries) || 0) + 1;
        if (cur.tries >= TRAINING_DONE_MAX_TRIES_) { Logger.log('❌ 教育アプリの「終わった」を3回送れませんでした 番号' + x.no + '（朝のまとめには出ます）'); done(); }
        else props.setProperty(TRAINING_DONE_PREFIX_ + x.no, JSON.stringify(cur));
      } finally {
        lock.releaseLock();
      }
    } catch (err) { Logger.log('❌ 教育アプリの「終わった」番号' + x.no + ': ' + String(err).substring(0, 200)); }
  });
  return out;
}

/** GAS エディタ用：いま「終わった」とみなせる回の文面を見るだけ（送らない・印も付けない） */
function trainingDonePreview() {
  const props = PropertiesService.getScriptProperties().getProperties();
  Object.keys(props).filter(function (k) { return k.indexOf(TRAINING_DONE_PREFIX_) === 0; }).forEach(function (k) { Logger.log(k + ' = ' + props[k]); });
  const r = maybeSendTrainingDone_(new Date().getTime(), true);
  Logger.log(r.length ? r.join('\n\n— — —\n\n') : '（いま「終わった」とみなせる回はありません）');
}
