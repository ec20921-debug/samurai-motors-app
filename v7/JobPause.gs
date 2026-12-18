/**
 * JobPause.gs — 現場アプリの「いったん中断／作業を再開」を、理由つきで管理グループへ知らせる（2026-12-18）
 *
 * 2026-12-18: 停電で作業を止めていたことが、事務所からは分からなかった（アプリの中断は端末の中だけの記録だった）。
 *   - job_pause { client_id, job_client_id, state: 'pause'|'resume', reason, at, from }
 *   - 知らせるのは管理グループ（一般）だけ。お客様・お店のグループには出さない
 *   - 作業記録の 作業状態 は変えない（シートの「中断」は「取り消し」の意味・JobCancel.gs）。
 *     売上・請求・作業時間にも触らない（中断した時間は今までどおり作業終了の pause_sec / pauses で届く）
 *   - 作業記録「v2記録(JSON)」の pause_log に直近10件を残す。同じ送信（client_id）が2回来ても知らせは1回
 *   - 大事な記録（開始・終了）ではないので、知らせられない時も端末を「要確認」にしない（ok を返す）。
 *     例外は ロック待ち・シートに書けない時（送り直し）と、通し番号の形がおかしい時だけ。
 *     送り直しても届かない時は、端末が黙ってあきらめる（field/outbox.js settleReview）
 */
var JOB_PAUSE_REASONS_ = { power: '停電・断水', rain: '雨', cust: 'お客さんの都合', 'break': '休憩・食事', other: 'その他' };
var JOB_PAUSE_LOG_MAX_ = 10;

function apiJobPauseV2(body) {
  var cid = String(body.client_id || '');
  var jcid = String(body.job_client_id || '');
  if (!JOB_CLIENT_ID_RE_.test(cid)) return jobErr_(body, 'INVALID_CLIENT_ID', false);
  if (!JOB_CLIENT_ID_RE_.test(jcid) || jcid === cid) return jobErr_(body, 'INVALID_JOB_CLIENT_ID', false);
  var resume = String(body.state || '') === 'resume';
  var reason = Object.prototype.hasOwnProperty.call(JOB_PAUSE_REASONS_, String(body.reason || '')) ? String(body.reason) : 'other';

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return jobErr_(body, 'BUSY', true);
  var d;
  try {
    var row = findRow(SHEET_NAMES.JOBS, 'client_id', jcid);
    if (!row) return jobEcho_({ status: 'ok', result: 'no_job' }, body);
    d = row.data || {};
    var log = jobPauseLog_(d['v2記録(JSON)']);
    if (log.some(function(x) { return x && x.cid === cid; })) return jobEcho_({ status: 'duplicate' }, body);
    // もう終わった・取り消した作業（圏外でたまっていた分が後から届いた等）は、今さら知らせない
    if (String(d['作業状態'] || '') !== '作業中') return jobEcho_({ status: 'ok', result: 'not_working' }, body);
    log.push({ cid: cid, state: resume ? 'resume' : 'pause', reason: reason, at: jobDate_(body.at, new Date()).toISOString() });
    updateRow(SHEET_NAMES.JOBS, row.rowIndex, {
      'v2記録(JSON)': jobV2Json_(d['v2記録(JSON)'], { pause_log: log.slice(-JOB_PAUSE_LOG_MAX_) })
    });
    SpreadsheetApp.flush();
  } catch (e) {
    Logger.log('⚠️ apiJobPauseV2: 記録に失敗 ' + e);
    return jobErr_(body, 'BUSY', true);
  } finally {
    lock.releaseLock();
  }

  // ── ロックの外: 管理グループへ（届かなくても作業は続けられる＝ok） ──
  try {
    var res = sendMessage(BOT_TYPE.BOOKING, getConfig().adminGroupId, jobPauseText_(d, body, resume, reason), {});
    if (!res || !res.ok) return jobEcho_({ status: 'ok', warning: 'NOTICE_NOT_SENT' }, body);
  } catch (e2) {
    Logger.log('⚠️ apiJobPauseV2: 管理グループへの通知に失敗（記録は済み） ' + e2);
    return jobEcho_({ status: 'ok', warning: 'NOTICE_NOT_SENT' }, body);
  }
  return jobEcho_({ status: 'ok' }, body);
}

/** 作業記録の v2記録(JSON) から中断の記録を読む。読めない時は空 */
function jobPauseLog_(cell) {
  try {
    var log = (JSON.parse(String(cell || '{}')) || {}).pause_log;
    return Array.isArray(log) ? log : [];
  } catch (e) { return []; }
}

/** 管理グループの文面（時刻はプノンペン時間・5分以上遅れて届いた時は遅れも書く） */
function jobPauseText_(d, body, resume, reason) {
  var st = (typeof staffByChatId_ === 'function') ? staffByChatId_(body._staffUserId || body._authUserId || '') : null;
  var who = (st && (st.nameJp || st.nameEn)) || String(d['スタッフ名'] || '');
  var min = resume ? Math.round((new Date(body.at).getTime() - new Date(body.from).getTime()) / 60000) : NaN;
  return (resume ? '▶️ 作業を再開しました' : '⏸ 作業を中断しました') + '\n' +
    '🆔 ' + (String(d['予約ID'] || '').replace(/^'/, '') || String(d['ジョブID'] || '-')) + '\n' +
    '🚗 ' + String(d['車種'] || '-') + '\n' +
    (who ? '👷 ' + who + '\n' : '') +
    '📝 理由: ' + JOB_PAUSE_REASONS_[reason] + '\n' +
    '🕐 ' + jobTimePP_(body.at) + (min >= 0 ? '（中断 ' + min + '分）' : '') + '\n' +
    jobDelayLine_(body.at, new Date()) +
    (resume ? '' : '作業時間は止まっています。お客様には自動では知らせていません');
}
