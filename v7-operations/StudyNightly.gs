/**
 * StudyNightly.gs — 1人1日1通。その日の勉強を、夜23時（プノンペン）＝日本時間 翌1時に、管理グループの「📚 学習」トピックへ（2026-12-12）
 *
 * Daisuke（2026-12-12）：
 *   「勉強のかたまりごとの通知をやめ、1人1日1通にする。送る時間はプノンペン23時（日本時間 翌1時）」
 *   「NYUMONと日本語アプリを1通にまとめる」「勉強しなかった日は送らない。朝9時のまとめはそのまま」
 *   「『終えました（20分さわっていません）』の文言は使わない」
 *
 * 【中身】 合計時間／アプリごとの時間（NYUMON・DOJO・日本語アプリ）／見たページ（日本語の名前）／
 *         問題数と正解数（0問なら「読むだけ」）／まちがえた問題の問題文と正しい答え／「わかりにくい」を押した問題／次のおすすめ1つ
 * 【材料】 NYUMON・DOJO＝教育アプリの記録（TrainingLog.gs の「記録」タブ）。ページ名と問題文は TrainingNames.gs（本体から作った表）
 *         日本語アプリ＝その人の記録のシート（「日別」の分・回答数／「記録」タブの1問ずつの answer）
 * 【送らない】 その日の勉強が無い人（合計2分未満で、問題も自分の勉強も無い）。だれも勉強していない日は1通も送らない
 * 【やめたもの】 NYUMON・DOJO の「20分さわらなかったら1通」（旧 TrainingDone.gs）と、日本語アプリの「今日はここまで」ですぐ1通（StudyDone.gs。
 *               受け口 study_done は残すが、Script Property「STUDY_DONE_ON」を '1' にしない限り送らない）
 * 【時刻】 毎晩 23:00（プノンペン）に、その時点までの分を送る。23時より後の分は、次の朝9時のまとめに出る
 *         送れなかった人は次の1分でもう一度（23:29 まで・3回まで）。送ったか分からない人（送る途中で止まった）には、二重にしないためもう送らない
 * 【止める】 2026-12-14 Daisuke「1日2回は多すぎる。9時の1回に」→ ふだんは止めた（Script Property「STUDY_NIGHT_ON」が '1' の時だけ送る）。
 *           大事な所（まちがえた問題と正しい答え・わかりにくい）は、朝9時のまとめ（StudyDigest.gs）に入る。材料を作る studyNightBuild_ はそちらでも使う
 * 【文面だけ見る】 studyNightPreview（送らない・印も付けない。きょうここまでの分）
 */

const STUDY_NIGHT_ON_PROP_ = 'STUDY_NIGHT_ON';        // '1' のときだけ送る（既定は止まる・2026-12-14〜）
const STUDY_NIGHT_SENT_PROP_ = 'STUDY_NIGHT_SENT';    // { day, sent:{スタッフID:true}, tries:{スタッフID:回数} }
const STUDY_NIGHT_FROM_ = '23:00';
const STUDY_NIGHT_TO_ = '23:29';
const STUDY_NIGHT_MIN_MINUTES_ = 2;                    // これより短く、問題も自分の勉強も無い日は「勉強しなかった」
const STUDY_NIGHT_MAX_TRIES_ = 3;
const STUDY_NIGHT_LOOK_ROWS_ = 3200;                   // 記録のシートの下からこれだけ読む
const STUDY_NIGHT_MAX_LEN_ = 3800;                     // Telegram の1通は 4096 字まで
const STUDY_NIGHT_MAX_WRONG_ = 10;                     // まちがえた問題は、ここまで書く（ほかは数だけ）
const STUDY_NIGHT_MAX_PAGES_ = 12;
const STUDY_NIGHT_SKEW_MS_ = 5 * 60 * 1000;            // 端末の時計が受けた時刻より5分以上先の記録は数えない
const STUDY_NIGHT_GAME_JA_ = { lesson: 'レッスン', review: 'ふくしゅう', kana: 'かな', rush: 'スピード', match: 'マッチ', write: 'かきとり', kaiwa: '会話', exam: '力だめし' };
const STUDY_NIGHT_EXAM_SEC_ = { v: '文字・語彙', g: '文法', r: '読解', l: '聴解' };

/** 文字を n 字で切る（絵文字の途中で切らない） */
function studyNightCut_(s, n) {
  s = String(s == null ? '' : s).replace(/^'/, '').replace(/\s+/g, ' ').trim();
  if (s.length <= n) return s;
  s = s.substring(0, n);
  return (/[\uD800-\uDBFF]$/.test(s) ? s.substring(0, n - 1) : s) + '…';
}

/** 教育アプリの記録の「対象」→ 日本語の名前（表に無ければ記録の名前のまま） */
function studyNightPageJa_(ref) {
  ref = String(ref || '');
  if (TRAINING_PAGE_JA_[ref]) return TRAINING_PAGE_JA_[ref];
  // 道具・言葉・棚などで表に無い key は、種類だけ日本語にする
  const m = ref.match(/^PAGE-(tool|word|aflow|shelf|mat)-(.+)$/);
  if (m) return ({ tool: '道具', word: '言葉', aflow: 'アシストの流れ', shelf: '専門知識の棚', mat: '専門知識' })[m[1]] + '「' + m[2] + '」';
  return ref.replace(/^PAGE-/, '');
}

/** 問題の id → { q, a }（表に無ければ id のまま） */
function studyNightQ_(id) {
  const x = TRAINING_Q_JA_[String(id || '')];
  return x ? { q: x[0], a: x[1] } : { q: String(id || ''), a: '' };
}

/** 端末の付けた時刻 → ms。受けた時刻より5分以上先なら null。少し先なら受けた時刻にそろえる */
function studyNightAt_(v, rcvMs) {
  const t = Date.parse(String(v || ''));
  if (!isFinite(t) || t > rcvMs + STUDY_NIGHT_SKEW_MS_) return null;
  return Math.min(t, rcvMs);
}

/** 受信日時（Date か 'yyyy-MM-dd HH:mm:ss'＝プノンペン）→ ms */
function studyNightRcvMs_(v, fallback) {
  if (Object.prototype.toString.call(v) === '[object Date]' && isFinite(v.getTime())) return v.getTime();
  const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (m) { const t = Date.parse(m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':' + m[6] + '+07:00'); if (isFinite(t)) return t; }
  return fallback;
}

/**
 * NYUMON・DOJO → { 番号: { NYUMON:{min,pages:[],ans,ok,wrong:[id],unclear:[id]}, DOJO:{…} } }（その日の分・プノンペンの日付）
 */
function studyNightTraining_(day, nowMs) {
  const out = {};
  const sheet = trainingSs_().getSheetByName(TRAINING_REC_SHEET_);
  if (!sheet) return out;
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return out;
  const from = Math.max(2, lastRow - STUDY_NIGHT_LOOK_ROWS_ + 1);
  const vals = sheet.getRange(from, 1, lastRow - from + 1, TRAINING_REC_HEADERS_.length).getValues();
  vals.forEach(function (r) {
    const no = String(r[1]).trim();
    const t = studyNightAt_(r[5], studyNightRcvMs_(r[0], nowMs));
    if (!no || t == null || Utilities.formatDate(new Date(t), TRAINING_FB_TZ_, 'yyyy-MM-dd') !== day) return;
    const app = /^dojo/i.test(String(r[6] || '')) ? 'DOJO' : 'NYUMON';
    const p = out[no] || (out[no] = {});
    const a = p[app] || (p[app] = { min: 0, pages: [], ans: 0, ok: 0, wrong: [], unclear: [], examAns: 0, examOk: 0 });
    const type = String(r[3]).trim(), ref = String(r[4] || '').trim();
    if (type === 'view' && ref === 'TIME-1m') a.min++;
    else if (type === 'view' && ref) { if (a.pages.indexOf(ref) < 0) a.pages.push(ref); }
    else if (/^(retry_)?(correct|incorrect)$/.test(type) || type === 'exam_correct' || type === 'exam_incorrect') {
      const good = /correct$/.test(type) && !/incorrect$/.test(type);
      a.ans++; if (good) a.ok++;
      if (/^exam_/.test(type)) { a.examAns++; if (good) a.examOk++; }
      if (!good && ref && a.wrong.indexOf(ref) < 0) a.wrong.push(ref);
    } else if (type === 'unclear' && ref) { if (a.unclear.indexOf(ref) < 0) a.unclear.push(ref); }
  });
  return out;
}

/**
 * 日本語アプリ（その人の記録のシート）→ { min, ans, ok, self, acts:[名前], wrong:[{q,a,game}], exam:[{score,total}] } ／ 読めなければ 'error'
 * 分・回答数は「日別」（アプリの集計）。まちがえた問題と、やったこと（ページ）は「記録」タブの1問ずつの answer から
 */
function studyNightNihongo_(sheetId, day) {
  try {
    const book = SpreadsheetApp.openById(sheetId);
    const r = { min: 0, ans: 0, ok: 0, self: 0, acts: [], wrong: [], exam: [], logAns: 0 };
    const daily = book.getSheetByName('日別');
    if (!daily) throw new Error('「日別」タブがありません');
    {
      const vals = daily.getDataRange().getValues(), head = (vals[0] || []).map(function (h) { return String(h).trim(); });
      const cD = head.indexOf('日付'), cM = head.indexOf('勉強した分'), cA = head.indexOf('回答数'), cC = head.indexOf('正解数');
      if (cD < 0 || cM < 0) throw new Error('「日別」の列がありません');
      for (let i = 1; i < vals.length; i++) {
        if (studyDayOf_(vals[i][cD], TRAINING_FB_TZ_) !== day) continue;
        r.min = Math.round(Number(vals[i][cM]) || 0);
        r.ans = cA >= 0 ? Math.round(Number(vals[i][cA]) || 0) : 0;
        r.ok = cC >= 0 ? Math.round(Number(vals[i][cC]) || 0) : 0;
      }
    }
    const log = book.getSheetByName('記録');
    if (log && log.getLastRow() >= 2) {
      const lastRow = log.getLastRow(), from = Math.max(2, lastRow - STUDY_NIGHT_LOOK_ROWS_ + 1);
      const vals = log.getRange(from, 1, lastRow - from + 1, 14).getValues();
      if (from > 2 && studyDayOf_(vals[0][2], TRAINING_FB_TZ_) >= day) Logger.log('⚠️ 夜の学習の通知：日本語の記録が多く、' + day + ' の前半を読めていない可能性（' + STUDY_NIGHT_LOOK_ROWS_ + '行）');
      const act = function (s) { if (s && r.acts.indexOf(s) < 0) r.acts.push(s); };
      const seenWrong = {};
      vals.forEach(function (x) {
        if (studyDayOf_(x[2], TRAINING_FB_TZ_) !== day) return;
        const type = String(x[4]).trim(), game = String(x[5] || '').trim();
        let more = {};
        try { more = x[12] ? JSON.parse(String(x[12])) : {}; } catch (e) { more = {}; }
        if (type === 'answer') {
          r.logAns++;
          act(game === 'exam' ? '力だめし' + (more.course ? ' ' + more.course : '') : (STUDY_NIGHT_GAME_JA_[game] || game));
          if (String(x[9]).trim() === '×') {
            const q = studyNightCut_(more.q || x[8] || x[7], 80);
            if (q && !seenWrong[game + '|' + q]) { seenWrong[game + '|' + q] = true; r.wrong.push({ q: q, a: studyNightCut_(more.ans || '', 60), game: game, sec: more.sec || '' }); }
          }
        } else if (type === 'quiz' || type === 'lesson') {
          const g = game || 'lesson';
          if (g === 'lesson' || type === 'lesson') act('レッスン「' + studyNightCut_(more.title || '', 30) + '」');
          else if (g === 'kaiwa') act('会話「' + studyNightCut_(more.title || '', 30) + '」');
          else if (g === 'kana') act(more.title ? studyNightCut_(more.title, 20) : 'かな');
          else act(STUDY_NIGHT_GAME_JA_[g] || g);
        } else if (type === 'exam') {
          act('力だめし' + (more.course ? ' ' + more.course : ''));
          r.exam.push({ score: Number(more.score) || 0, total: Number(more.total) || 0 });
        } else if (type === 'selfstudy') {
          r.self += Math.round(Number(more.min) || 0);
        }
      });
      // 「レッスン「…」」が出ている時は、同じ回の「レッスン」だけの行を消す
      if (r.acts.some(function (s) { return /^レッスン「/.test(s); })) r.acts = r.acts.filter(function (s) { return s !== 'レッスン'; });
    }
    return r;
  } catch (err) {
    Logger.log('⚠️ 夜の学習の通知: 日本語のシートを読めません ' + String(err).substring(0, 120));
    return 'error';
  }
}

/** 次のおすすめを1つ */
function studyNightNext_(p) {
  const ny = p.apps.NYUMON, dj = p.apps.DOJO, nh = p.nihongo && p.nihongo !== 'error' ? p.nihongo : null;
  const tw = [].concat(ny ? ny.wrong : [], dj ? dj.wrong : []);
  if (tw.length) return 'まちがえた「' + studyNightCut_(studyNightQ_(tw[0]).q, 40) + '」の正しい答えを、もう一度読んでから、同じ問題をやり直す';
  if (nh && nh.wrong.length) {
    const w = nh.wrong[0];
    return w.game === 'exam' ? '力だめしでまちがえた問題（' + nh.wrong.length + '問）の答えを見直す。とくに「' + studyNightCut_(w.q, 30) + '」'
      : 'まちがえた「' + studyNightCut_(w.q, 30) + '」を、日本語アプリの「ふくしゅう」でもう一度';
  }
  const un = [].concat(ny ? ny.unclear : [], dj ? dj.unclear : []);
  if (un.length) return '「わかりにくい」を押した「' + studyNightCut_(studyNightQ_(un[0]).q, 40) + '」を、マネージャーと一緒にたしかめる';
  const read = [ny, dj].filter(function (a) { return a && !a.ans && a.pages.length; })[0];
  if (read) {
    const pg = read.pages.filter(function (x) { return !/^PAGE-(home|learn|stamp|service|search|settings)$/.test(x); });
    return pg.length ? '読んだ ' + studyNightPageJa_(pg[pg.length - 1]) + ' の小テストをやってみる' : '読んだところの小テストをやってみる';
  }
  if (nh && nh.min < 15 && p.hasNihongo) return '日本語アプリを15分（1日の目安）。まずはレッスンを1つ';
  if (p.hasNihongo && !nh) return '日本語アプリも10分だけ開いてみる';
  return 'このまま続ける。あしたも同じくらいの時間を';
}

/** 1人の文面（管理グループ向け・日本語）。short なら、まちがえた問題を数だけにする */
function studyNightHtml_(p, day, short) {
  const E = trainingFbEsc_;
  const md = Number(day.substring(5, 7)) + '/' + Number(day.substring(8, 10)) + '（' + STUDY_WD_[studyWeekday_(day)] + '）';
  const nh = p.nihongo && p.nihongo !== 'error' ? p.nihongo : null;
  const appMin = [];
  // DOJO がメインの人（「人」タブの DOJO が TRUE）は DOJO を先に。やっていない日も、そう書く（2026-12-17 Daisuke）
  if (p.dojoMain) appMin.push(p.apps.DOJO ? 'DOJO ' + p.apps.DOJO.min + '分' : 'DOJO やっていません');
  if (p.apps.NYUMON) appMin.push('NYUMON ' + p.apps.NYUMON.min + '分');
  if (p.apps.DOJO && !p.dojoMain) appMin.push('DOJO ' + p.apps.DOJO.min + '分');
  if (nh && (nh.min || nh.ans || nh.acts.length)) appMin.push('日本語アプリ ' + nh.min + '分');
  const lines = ['📚 <b>' + E(p.name) + '</b>　' + md + 'の学習', '', '⏱ 合計 <b>' + p.total + '分</b>' + (appMin.length ? '（' + appMin.join('・') + '）' : '')];
  if (nh && nh.self) lines.push('　＋ 自分の勉強（アプリの外）' + nh.self + '分');
  if (p.nihongo === 'error') lines.push('　⚠️ 日本語アプリの記録のシートを読めませんでした');

  // 見たページ
  const pageLines = [];
  ['NYUMON', 'DOJO'].forEach(function (k) {
    const a = p.apps[k];
    if (!a || !a.pages.length) return;
    const names = [];
    a.pages.forEach(function (ref) { const n = studyNightPageJa_(ref); if (names.indexOf(n) < 0) names.push(n); });
    pageLines.push('　' + k + '：' + E(names.slice(0, STUDY_NIGHT_MAX_PAGES_).join('、')) + (names.length > STUDY_NIGHT_MAX_PAGES_ ? ' ほか' + (names.length - STUDY_NIGHT_MAX_PAGES_) + '件' : ''));
  });
  if (nh && nh.acts.length) pageLines.push('　日本語アプリ：' + E(nh.acts.join('、')));
  if (pageLines.length) lines.push('', '📖 見たページ', pageLines.join('\n'));

  // 問題数と正解数
  const qLines = [];
  ['NYUMON', 'DOJO'].forEach(function (k) {
    const a = p.apps[k];
    if (!a) return;
    // NYUMON の本番テストは正解の印が届かない（まちがいだけ届く）ので、正解の数は小テストの分だけ
    const nyExamNoOk = k === 'NYUMON' && a.examAns && !a.examOk;
    qLines.push('　' + k + '：' + (a.ans ? a.ans + '問' + (nyExamNoOk ? '（正解 ' + a.ok + '・本番テストのまちがい ' + a.examAns + '問）' : '（正解 ' + a.ok + '）') : '読むだけ'));
  });
  if (nh && (nh.min || nh.ans || nh.acts.length)) {
    const ex = nh.exam.map(function (x) { return '力だめし ' + x.score + '/' + x.total; });
    qLines.push('　日本語アプリ：' + (nh.ans ? nh.ans + '問（正解 ' + nh.ok + '）' : '読むだけ') + (ex.length ? '・' + ex.join('・') : ''));
  }
  if (qLines.length) lines.push('', '✏️ 問題', qLines.join('\n'));

  // まちがえた問題
  const wrong = [];
  ['NYUMON', 'DOJO'].forEach(function (k) {
    const a = p.apps[k];
    if (!a) return;
    a.wrong.forEach(function (id) { const q = studyNightQ_(id); wrong.push('・[' + k + '] ' + E(studyNightCut_(q.q, 80)) + (q.a ? '\n　→ 正しい答え：' + E(studyNightCut_(q.a, 80)) : '')); });
  });
  if (nh) nh.wrong.forEach(function (w) {
    const tag = w.game === 'exam' ? '日本語・力だめし' + (STUDY_NIGHT_EXAM_SEC_[w.sec] ? '（' + STUDY_NIGHT_EXAM_SEC_[w.sec] + '）' : '') : '日本語・' + (STUDY_NIGHT_GAME_JA_[w.game] || w.game || 'アプリ');
    wrong.push('・[' + E(tag) + '] ' + E(w.q) + (w.a ? '\n　→ 正しい答え：' + E(w.a) : ''));
  });
  if (wrong.length) {
    lines.push('', '❌ まちがえた問題（' + wrong.length + '）');
    if (short) lines.push('　（長いので省きました。記録のシートで見られます）');
    else { lines.push(wrong.slice(0, STUDY_NIGHT_MAX_WRONG_).join('\n')); if (wrong.length > STUDY_NIGHT_MAX_WRONG_) lines.push('　ほか ' + (wrong.length - STUDY_NIGHT_MAX_WRONG_) + '問'); }
  }
  // 日別の回答数より、1問ずつの記録が少ない＝古い版のアプリ（力だめし・スピードなどは1問ずつ送っていなかった）
  if (nh && nh.ans > nh.logAns) lines.push('　※ 日本語アプリの ' + (nh.ans - nh.logAns) + '問は、1問ずつの記録が届いていません（どれをまちがえたかは出せません）');

  // わかりにくい
  const un = [];
  ['NYUMON', 'DOJO'].forEach(function (k) {
    const a = p.apps[k];
    if (a) a.unclear.forEach(function (id) { un.push('・[' + k + '] ' + E(studyNightCut_(studyNightQ_(id).q, 80))); });
  });
  if (un.length) lines.push('', '🤔 「わかりにくい」を押した問題', un.join('\n'));

  lines.push('', '👉 次のおすすめ：' + E(studyNightNext_(p)));
  const html = lines.join('\n');
  if (html.length > STUDY_NIGHT_MAX_LEN_ && !short) return studyNightHtml_(p, day, true);
  if (html.length <= STUDY_NIGHT_MAX_LEN_) return html;
  // それでも長い（ページ・わかりにくいが多い）→ 行の切れ目で切る（タグの途中で切らない・各行のタグは行の中で閉じている）
  const keep = [];
  let n = 0;
  for (let i = 0; i < lines.length; i++) { const L = String(lines[i]); if (n + L.length + 1 > STUDY_NIGHT_MAX_LEN_ - 40) break; keep.push(L); n += L.length + 1; }
  return keep.join('\n') + '\n…（長いので、ここまで）';
}

/**
 * その日の分をまとめる（送らない）→ [{ staffId, name, total, apps:{NYUMON,DOJO}, nihongo, hasNihongo, worth }]
 */
function studyNightBuild_(day, nowMs) {
  const people = trainingPeople_(), tr = studyNightTraining_(day, nowMs);
  const nhSheet = {};
  TRAINING_NIHONGO_SHEETS_.forEach(function (x) { nhSheet[x.staffId] = x.id; });
  const rows = [], seen = {};
  Object.keys(people).filter(function (no) { return people[no].active; }).sort(function (a, b) { return Number(a) - Number(b); }).forEach(function (no) {
    const sid = people[no].staffId;
    if (!sid || seen[sid]) return;
    seen[sid] = true;
    rows.push({ no: no, staffId: sid, name: people[no].name || ('番号' + no), dojoMain: !!people[no].dojo });
  });
  TRAINING_NIHONGO_SHEETS_.forEach(function (x) {
    if (seen[x.staffId]) return;
    seen[x.staffId] = true;
    const s = findStaffById(x.staffId);
    rows.push({ no: '', staffId: x.staffId, name: (s && (s.nameJp || s.nameEn)) || x.staffId });
  });
  rows.forEach(function (p) {
    p.apps = (p.no && tr[p.no]) || {};
    p.hasNihongo = !!nhSheet[p.staffId];
    p.nihongo = p.hasNihongo ? studyNightNihongo_(nhSheet[p.staffId], day) : null;
    const nh = p.nihongo && p.nihongo !== 'error' ? p.nihongo : null;
    p.total = (p.apps.NYUMON ? p.apps.NYUMON.min : 0) + (p.apps.DOJO ? p.apps.DOJO.min : 0) + (nh ? nh.min : 0);
    const answered = (p.apps.NYUMON ? p.apps.NYUMON.ans : 0) + (p.apps.DOJO ? p.apps.DOJO.ans : 0) + (nh ? nh.ans : 0);
    p.worth = p.total >= STUDY_NIGHT_MIN_MINUTES_ || answered > 0 || !!(nh && (nh.self > 0 || nh.exam.length));
  });
  return rows;
}

function studyNightState_(props, day) {
  let s = null;
  try { s = JSON.parse(props.getProperty(STUDY_NIGHT_SENT_PROP_) || 'null'); } catch (e) { s = null; }
  return s && s.day === day ? s : { day: day, sent: {}, tries: {} };
}

/**
 * 1分トリガー（pollInternalBot）から毎分。時刻窓の外・送り終えた日は Property を1つ読むだけで戻る
 * 23:00 の最初の1回で、その時点までの分をまとめて送る（23時より後の分は、次の朝9時のまとめ StudyDigest.gs に出る）
 * 二重に送らない：送る直前に「送っている」印を残す。印が残ったまま（送れたか分からない）の人には、もう送らない
 */
function maybeSendStudyNightly_(nowMs) {
  const real = new Date(nowMs || new Date().getTime());
  const hm = Utilities.formatDate(real, TRAINING_FB_TZ_, 'HH:mm');
  if (hm < STUDY_NIGHT_FROM_ || hm > STUDY_NIGHT_TO_) return [];
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty(STUDY_NIGHT_ON_PROP_) !== '1') return [];
  const day = Utilities.formatDate(real, TRAINING_FB_TZ_, 'yyyy-MM-dd');
  if (studyNightState_(props, day).done) return [];
  // シートを読むのはロックの外（受け口 training_log を待たせない）
  const rows = studyNightBuild_(day, real.getTime());
  if (!rows.length) { Logger.log('⚠️ 夜の学習の通知：「人」タブを読めないので、次の1分にもう一度'); return []; }
  const cfg = getConfig();
  if (!cfg.adminGroupId) { Logger.log('⚠️ 夜の学習の通知：管理グループの設定が無いので待ちます'); return []; }
  const out = [];
  let busy = false;
  rows.forEach(function (p) {
    if (!p.worth) return;
    try {
      const html = studyNightHtml_(p, day);
      // ① 送ってよいかを確かめて、「送っている」印を付ける（ロックはここだけ）
      const lock = LockService.getScriptLock();
      if (!lock.tryLock(5000)) { busy = true; return; }
      let st;
      try {
        st = studyNightState_(props, day);
        if (st.sent[p.staffId] || (st.sending || {})[p.staffId] || (Number(st.tries[p.staffId]) || 0) >= STUDY_NIGHT_MAX_TRIES_) return;
        st.sending = st.sending || {};
        st.sending[p.staffId] = true;
        st.tries[p.staffId] = (Number(st.tries[p.staffId]) || 0) + 1;
        props.setProperty(STUDY_NIGHT_SENT_PROP_, JSON.stringify(st));
      } finally { lock.releaseLock(); }
      // ② 送る（ロックの外）
      const res = studySendGroup_(cfg, html);
      const ok = !!(res && res.ok);
      // ③ 結果の印（ロックの中で読み直してから）
      const lock2 = LockService.getScriptLock();
      lock2.waitLock(10000);
      try {
        st = studyNightState_(props, day);
        st.sending = st.sending || {};
        delete st.sending[p.staffId];
        if (ok) st.sent[p.staffId] = true;
        props.setProperty(STUDY_NIGHT_SENT_PROP_, JSON.stringify(st));
      } finally { lock2.releaseLock(); }
      if (ok) { out.push(html); Logger.log('📤 夜の学習の通知 ' + p.staffId + ' ' + day); }
      else Logger.log('❌ 夜の学習の通知を送れませんでした ' + p.staffId + '（' + st.tries[p.staffId] + '回目）');
    } catch (err) {
      busy = true;   // 1人の失敗で、ほかの人を止めない。送る前の失敗なら次の1分にもう一度・送る途中の失敗（届いたか分からない）は二重にしないため送らない
      Logger.log('❌ 夜の学習の通知 ' + p.staffId + ': ' + String(err).substring(0, 200));
    }
  });
  // 全員済んだ（送った・あきらめた・送れたか分からない）→ その日はもうシートを開かない。印はロックの中で
  if (!busy) {
    const lock = LockService.getScriptLock();
    if (lock.tryLock(5000)) {
      try {
        const st = studyNightState_(props, day), sending = st.sending || {};
        const pending = rows.some(function (p) { return p.worth && !st.sent[p.staffId] && !sending[p.staffId] && (Number(st.tries[p.staffId]) || 0) < STUDY_NIGHT_MAX_TRIES_; });
        if (!pending) {
          st.done = true;
          props.setProperty(STUDY_NIGHT_SENT_PROP_, JSON.stringify(st));
          const gaveUp = rows.filter(function (p) { return p.worth && !st.sent[p.staffId]; }).map(function (p) { return p.name; });
          if (gaveUp.length) Logger.log('❌ 夜の学習の通知：送れなかった人 ' + gaveUp.join('・') + '（朝9時のまとめには出ます）');
        }
      } finally { lock.releaseLock(); }
    }
  }
  return out;
}

/** GAS エディタ用：きょうここまでの文面を見るだけ（送らない・印も付けない） */
function studyNightPreview() {
  const now = new Date(), day = Utilities.formatDate(now, TRAINING_FB_TZ_, 'yyyy-MM-dd');
  const rows = studyNightBuild_(day, now.getTime());
  const html = rows.filter(function (p) { return p.worth; }).map(function (p) { return studyNightHtml_(p, day); });
  Logger.log(html.length ? html.join('\n\n— — —\n\n') : '（きょうは、まだ送る人がいません）');
  rows.filter(function (p) { return !p.worth; }).forEach(function (p) { Logger.log('— 送らない（勉強の記録なし）：' + p.name); });
}
