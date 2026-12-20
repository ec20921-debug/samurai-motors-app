/**
 * LeaveNotify.gs — スタッフ名鑑で休暇申請が出たら、管理グループ（勤怠のトピック）へ理由つきで知らせる（2026-12-19）
 *
 * Daisuke「休暇申請されたら、管理グループに通知してほしい。理由とともに」
 *
 * 【流れ】
 *   名鑑の現場スタッフの画面（samurai-staff-app の staff.js）が、申請を保存したあとに
 *   ログイン中の人の通行証（Supabase のアクセストークン）を付けて action=leave_notify を呼ぶ
 *   → ここで通行証を確かめ（PortalToday.gs の portalRoleOf_）、その通行証で申請の行を読み直す
 *     （＝本人に見える行だけ。呼ぶ側が送ってきた日付や理由は使わない）
 *   → 管理グループへ1通。同じ申請は2回送らない
 *
 * 【守り】
 *   - 鍵はここに置かない（apikey は名鑑の画面に載っている公開用の鍵）。聞きに行く先は PORTAL_SB_URL_ だけ
 *   - 知らせるのは、出してから48時間以内の申請だけ（古い番号を送られても何も出ない）
 *   - 送る文は素の文字（HTML にしない）。理由は長い時は先頭だけ
 *   - 失敗しても申請そのものには影響しない（名鑑の保存は先に終わっている）
 */

const LEAVE_NOTIFY_PROP_ = 'LEAVE_NOTIFIED_IDS';   // 知らせ済みの申請番号（新しい順に100件まで）
const LEAVE_NOTIFY_MAX_AGE_H_ = 48;
const LEAVE_NOTIFY_REASON_MAX_ = 600;
const LEAVE_KIND_JA_ = { dayoff: '休み', sick: '病気', family: '家族の用事', other: 'その他' };
const LEAVE_STATUS_JA_ = { pending: '承認待ち', approved: '承認済み', rejected: '却下', cancelled: '取り消し' };

/** 'YYYY-MM-DD' → '12/19（土）' */
function leaveDateJa_(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  if (!m) return String(ymd || '');
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return (+m[2]) + '/' + (+m[3]) + '（' + '日月火水木金土'.charAt(d.getUTCDay()) + '）';
}

function leaveDays_(row) {
  const a = Date.parse(String(row.start_date) + 'T00:00:00Z'); const b = Date.parse(String(row.end_date) + 'T00:00:00Z');
  if (isNaN(a) || isNaN(b) || b < a) return 1;
  return Math.round((b - a) / 86400000) + 1;
}

/** 管理グループに出す文（素の文字） */
function leaveNotifyText_(row, name) {
  const same = String(row.start_date) === String(row.end_date);
  const half = row.part === 'am' ? '午前休' : row.part === 'pm' ? '午後休' : '';   // 2026-12-19: 午前休・午後休は1日だけ（0.5日）
  const days = half ? leaveDateJa_(row.start_date) + '・' + half + '（0.5日）'
    : leaveDateJa_(row.start_date) + (same ? '' : ' 〜 ' + leaveDateJa_(row.end_date)) + '・' + leaveDays_(row) + '日';
  let reason = String(row.reason || '').trim();
  if (reason.length > LEAVE_NOTIFY_REASON_MAX_) reason = reason.substring(0, LEAVE_NOTIFY_REASON_MAX_) + '…';
  let at = '';
  try { at = Utilities.formatDate(new Date(row.created_at), OPS_TZ, 'M/d HH:mm'); } catch (e) { at = ''; }
  const lines = [
    '🏖 休暇申請（スタッフ名鑑）',
    '👤 ' + (name || row.staff_id) + (name ? '（' + row.staff_id + '）' : ''),
    '📅 ' + days,
    '種類: ' + (LEAVE_KIND_JA_[row.kind] || row.kind),
    '理由: ' + (reason || '（書かれていません）'),
    '状態: ' + (LEAVE_STATUS_JA_[row.status] || row.status)
  ];
  if (at) lines.push('申請: ' + at + '（カンボジア時間）');
  if (row.status === 'pending') lines.push('→ 名鑑の「休暇申請」で承認・却下できます');
  return lines.join('\n');
}

function leaveNotifiedIds_() {
  try { const v = JSON.parse(PropertiesService.getScriptProperties().getProperty(LEAVE_NOTIFY_PROP_) || '[]'); return Array.isArray(v) ? v.map(String) : []; }
  catch (e) { return []; }
}

/** 管理グループへ1通（同じ申請は2回送らない）。返り値: 'sent' | 'already' | 'failed' | 'no_group' */
function leaveNotifySend_(row, name) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return 'failed';
  try {
    const id = String(row.id);
    const done = leaveNotifiedIds_();
    if (done.indexOf(id) !== -1) return 'already';
    const cfg = getConfig();
    if (!cfg.adminGroupId) { Logger.log('⚠️ 休暇の知らせ: adminGroupId 未設定'); return 'no_group'; }
    const options = { disable_web_page_preview: true };
    if (cfg.attendanceTopicId) options.message_thread_id = parseInt(cfg.attendanceTopicId, 10);
    const res = sendMessage(BOT_TYPE.INTERNAL, cfg.adminGroupId, leaveNotifyText_(row, name), options);
    if (!res || !res.ok) { Logger.log('❌ 休暇の知らせ: 送れませんでした id=' + id); return 'failed'; }
    done.unshift(id);   // 印は送れたあとに付ける
    PropertiesService.getScriptProperties().setProperty(LEAVE_NOTIFY_PROP_, JSON.stringify(done.slice(0, 100)));
    return 'sent';
  } finally { try { lock.releaseLock(); } catch (e) { /* 何もしない */ } }
}

/** 通行証で名鑑の表を読む（本人に見える行だけが返る）。だめな時は null */
function leaveSbGet_(path, token, apikey) {
  try {
    const res = UrlFetchApp.fetch(PORTAL_SB_URL_ + path, { method: 'get', muteHttpExceptions: true,
      headers: { apikey: apikey, Authorization: 'Bearer ' + token } });
    if (res.getResponseCode() !== 200) return null;
    const v = JSON.parse(res.getContentText());
    return Array.isArray(v) ? v : null;
  } catch (e) { return null; }
}

/**
 * 申請した人の名前。名鑑の staff 表は管理者しか読めず、本人の通行証では空になる（2026-12-20 に名前が出なかった原因）
 * → 先にスタッフマスターから引く。無い時だけ名鑑を読む。どちらも無ければ ''（番号だけで知らせる）
 */
function leaveStaffName_(staffId, token, apikey) {
  const id = String(staffId || '');
  try {
    const s = findStaffById(id);
    const n = s ? String(s.nameJp || s.nameEn || '').trim() : '';
    if (n) return n.substring(0, 60);
  } catch (e) { Logger.log('⚠️ 休暇の知らせ: スタッフマスターを読めませんでした'); }   // 名前が引けなくても知らせは出す
  const st = leaveSbGet_('/rest/v1/staff?id=eq.' + encodeURIComponent(id) + '&select=profile', token, apikey);
  const p = st && st[0] && st[0].profile;
  return p ? String(p.nickname || p.nameEn || '').trim().substring(0, 60) : '';
}

/** 窓口: action=leave_notify（body: token, apikey, id） */
function leaveNotify_(body) {
  try {
    const token = String((body && body.token) || ''); const apikey = String((body && body.apikey) || '');
    const id = String((body && body.id) || '');
    if (!/^\d{1,12}$/.test(id)) return { ok: false, error: 'BAD_ID' };
    const role = portalRoleOf_(token, apikey);
    if (!role) return { ok: false, error: 'FORBIDDEN' };
    if (leaveNotifiedIds_().indexOf(id) !== -1) return { ok: true, result: 'already' };
    const rows = leaveSbGet_('/rest/v1/leave_requests?id=eq.' + id + '&select=id,staff_id,start_date,end_date,kind,part,reason,status,created_at', token, apikey);
    if (!rows || !rows.length) return { ok: false, error: 'NOT_FOUND' };
    const row = rows[0];
    const age = Date.now() - Date.parse(row.created_at);
    if (isNaN(age) || age > LEAVE_NOTIFY_MAX_AGE_H_ * 3600000 || age < -600000) return { ok: true, result: 'old' };
    if (row.status === 'cancelled') return { ok: true, result: 'cancelled' };
    const name = leaveStaffName_(row.staff_id, token, apikey);
    const result = leaveNotifySend_(row, name);
    return { ok: result === 'sent' || result === 'already', result: result };
  } catch (err) {
    Logger.log('❌ 休暇の知らせ: ' + String(err).substring(0, 200));
    return { ok: false, error: 'SERVER' };
  }
}
