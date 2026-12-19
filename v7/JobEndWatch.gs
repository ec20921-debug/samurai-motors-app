/**
 * JobEndWatch.gs — 作業後の写真が届いたのに作業終了が届かない時、管理グループへ知らせる（2026-12-01）
 *
 * 背景: 2026-12-01 LEXUS RX350（ハッヘン168・JOB-20261201-002）。現場で終了を押してから終了が届くまで 52 分。
 *   作業後の写真は 17:55〜18:07（プノンペン）に届いていたが、終了が届いたのは 18:15。その間お店に写真と請求が出ず、
 *   日本側は現場から連絡が来るまで気づけなかった。
 *
 * 作り:
 *   - 見回り pollTelegramUpdates から呼ぶ（新しいトリガーは作らない。見回りは毎分か5分ごと＝PollCadence.gs・2026-12-19）
 *   - 作業記録の下の方で「作業中」のままの作業について、先に届いた作業後の写真（JobPhotoPre.gs の pre_<作業の client_id>_after_…）を探す
 *   - 最初の1枚が届いてから JOB_END_WATCH_MIN_ 分たっても「作業中」なら、管理グループ（一般）へ1回だけ知らせる
 *   - お客様・お店のグループには何も出さない。シートは読むだけで書かない
 *   - 作業中の作業が無い時は Drive を見ない（ふだんはシートを少し読むだけ）
 *
 * 見つけられないもの（作りの限界）:
 *   - 作業後の写真が1枚も届いていない作業（圏外のまま・写真を本文に入れて送る古い形）は知らせない
 *   - 知らせ済みの印は CacheService（最長6時間）。印が早く消えた時は、写真が届いてから5時間以内ならもう一度知らせることがある
 *
 * 用が無い時はシートを開かない（2026-12-19・自動実行の時間を減らす）:
 *   - 作業記録を読んで見張る作業が1つも無かった時、「いまは無い」の印（CacheService・最長1時間）を付ける。印がある間は作業記録を開かない
 *   - 作業開始の行を足す所（JobIdempotency.gs jobAppendStartRow_・JobManager.gs apiJobStart）が印を消し、開始の時刻を残す
 *     → 次の見回りからまた開く。印を付ける直前（10分以内）に開始が届いていた時も開く（開始の行がまだ見えないうちに読んだ時のため）
 *   - 印が消えた・読めない時は開く（安全側）。印は1時間で切れるので、1時間に1回は必ず開く
 *   - 引き換え: シートを手で「作業中」に直した行・開始の印を残せなかった作業は、気づくのが最長1時間遅れる
 */

var JOB_END_WATCH_MIN_ = 5;         // 作業後の写真が届いてから、これ以上たったら知らせる（分）
var JOB_END_WATCH_MAX_H_ = 12;      // 開始からこれより古い「作業中」は見ない（押し忘れの古い行で毎分 Drive を見ない）
var JOB_END_WATCH_ROWS_ = 30;       // 作業記録の下からこの行数だけ見る
var JOB_END_WATCH_TTL_ = 21600;     // 同じ作業を知らせ直さない時間（秒・6時間＝CacheService の上限）
var JOB_END_WATCH_MAX_MIN_ = 300;   // 写真が届いてからこれより長くたった作業は知らせない（分。上の印が切れる前に対象から外す）
var JOB_END_WATCH_EMPTY_SEC_ = 120; // 「作業後の写真はまだ無い」をおぼえておく時間（秒）
var JOB_END_WATCH_RETRY_SEC_ = 600; // 管理グループへ送れなかった時、次に送り直すまで待つ時間（秒）
var JOB_END_WATCH_IDLE_SEC_ = 3600; // 「見張る作業はいま無い」の印をおぼえておく時間（秒）。切れたら必ず作業記録を開く
var JOB_END_WATCH_IDLE_KEY_ = 'jobendwatch_idle';    // 値 = 作業記録を読み始めた時刻（ミリ秒）
var JOB_END_WATCH_START_KEY_ = 'jobendwatch_start';  // 値 = いちばん新しい作業開始の時刻（ミリ秒）
// 作業開始の行は、開始の処理（写真の保存・Telegram への送信）が終わるまで、ほかの実行から見えないことがある（シートへの書き込みはまとめて出る）。
// 開始の印からこの時間は、「いまは無い」の印があっても作業記録を開く（GAS の実行は最長6分。余裕を見て10分）
var JOB_END_WATCH_START_GRACE_MS_ = 10 * 60 * 1000;

/** 見張りの入口。知らせた件数を返す */
function jobEndWatch_(now) {
  now = now || new Date();
  // 2026-12-19: 見張る作業が無いと分かっている間は、作業記録を開かない（印が無い・読めない時は開く）
  if (jobEndWatchIdle_()) return 0;
  var readAt = Date.now();
  var cands = jobEndWatchRows_(now);
  if (!cands.length) { jobEndWatchSetIdle_(readAt); return 0; }
  var cache = CacheService.getScriptCache();
  var sentCount = 0;
  cands.forEach(function(r) {
    var key = 'jobendwatch:' + r.jcid;
    if (cache.get(key)) return;
    // 作業中の間は毎分ここに来るので、「作業後の写真はまだ無い」は少しの間おぼえて Drive を見る回数を減らす
    var emptyKey = 'jobendwatch0:' + r.jcid;
    if (cache.get(emptyKey)) return;
    var first = jobEndWatchFirstAfter_(r.jcid);
    if (!first) { cache.put(emptyKey, '1', JOB_END_WATCH_EMPTY_SEC_); return; }
    var min = Math.floor((now.getTime() - first.at.getTime()) / 60000);
    if (min < JOB_END_WATCH_MIN_) return;
    // 印（6時間）が切れた後に同じ作業をもう一度知らせない: 写真が届いてから長くたった作業はもう知らせない
    if (min > JOB_END_WATCH_MAX_MIN_) return;
    // 送れなかった直後は、少しの間は送り直さない（毎分 Telegram をたたかない）
    var failKey = 'jobendwatchx:' + r.jcid;
    if (cache.get(failKey)) return;
    var adminId = String(getConfig().adminGroupId || '');
    if (!adminId) { Logger.log('⚠️ jobEndWatch_: 管理グループの設定が無いので知らせられない'); return; }
    // 送る直前に行を読み直す（この間に終了が届いた・取り消された作業は知らせない）
    var fresh = readRow(SHEET_NAMES.JOBS, r.rowIndex);
    if (!fresh || String(fresh['作業状態'] || '') !== '作業中' || String(fresh['client_id'] || '') !== r.jcid) return;
    // 先に印を付けてから送る（前の回が長引いて実行が重なっても、同じ知らせを2回出さない）。送れなかったら印を外す
    cache.put(key, '1', JOB_END_WATCH_TTL_);
    var res = null;
    try { res = sendMessage(BOT_TYPE.BOOKING, adminId, jobEndWatchText_(r, first, min, now), {}); } catch (eSend) { res = null; }
    if (!res || res.ok === false) {
      cache.remove(key);
      cache.put(failKey, '1', JOB_END_WATCH_RETRY_SEC_);
      Logger.log('⚠️ jobEndWatch_: 管理グループへ送れず ' + r.jobId + ' ' + JSON.stringify(res || {}).slice(0, 200));
      return;
    }
    sentCount++;
  });
  return sentCount;
}

/**
 * 「見張る作業はいま無い」と分かっているか（2026-12-19）。true の時だけ作業記録を開かない。
 * 印が無い・読めない・印より新しい作業開始がある時は false（開く）
 */
function jobEndWatchIdle_() {
  try {
    var cache = CacheService.getScriptCache();
    var got = cache.getAll([JOB_END_WATCH_IDLE_KEY_, JOB_END_WATCH_START_KEY_]) || {};
    var idleAt = Number(got[JOB_END_WATCH_IDLE_KEY_] || 0);
    if (!(idleAt > 0)) return false;
    var startAt = Number(got[JOB_END_WATCH_START_KEY_] || 0);
    // 作業記録を読んでいる間に届いた開始（印を消した後で、こちらが印を付け直した時）を見落とさない。
    // 開始の行がまだ見えないうちに読んで印を付けた時のため、開始の少し後に付けた印も信じない
    if (startAt > 0 && startAt >= idleAt - JOB_END_WATCH_START_GRACE_MS_) return false;
    return true;
  } catch (e) {
    return false;
  }
}

/** 見張る作業が無かった時の印。readAt = 作業記録を読み始めた時刻（ミリ秒）。付けられなくても害は無い（次も開くだけ） */
function jobEndWatchSetIdle_(readAt) {
  try { CacheService.getScriptCache().put(JOB_END_WATCH_IDLE_KEY_, String(readAt), JOB_END_WATCH_IDLE_SEC_); } catch (e) {}
}

/**
 * 作業開始の行を足した所から呼ぶ（2026-12-19）。「いまは無い」の印を消して、次の見回りから作業記録を開かせる。
 * 失敗しても作業開始は止めない（その時は最長1時間後の見回りで気づく）
 */
function jobEndWatchNoteStart_() {
  try {
    var cache = CacheService.getScriptCache();
    cache.put(JOB_END_WATCH_START_KEY_, String(Date.now()), JOB_END_WATCH_TTL_);
    cache.remove(JOB_END_WATCH_IDLE_KEY_);
  } catch (e) {
    Logger.log('⚠️ jobEndWatchNoteStart_: 印を残せず（最長1時間後の見回りで気づく） ' + e);
  }
}

/** 作業記録の下の方から、見張る作業（作業中・現場アプリの作業・開始が新しい）を拾う */
function jobEndWatchRows_(now) {
  var sheet = getSheet(SHEET_NAMES.JOBS);
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var h = getHeaderMap(SHEET_NAMES.JOBS);
  if (!h['作業状態'] || !h['client_id']) return [];
  var from = Math.max(2, last - JOB_END_WATCH_ROWS_ + 1);
  var values = sheet.getRange(from, 1, last - from + 1, sheet.getLastColumn()).getValues();
  var col = function(row, name) { return h[name] ? row[h[name] - 1] : ''; };
  var out = [];
  values.forEach(function(row, i) {
    if (String(col(row, '作業状態') || '') !== '作業中') return;
    var jcid = String(col(row, 'client_id') || '');
    if (!JOB_CLIENT_ID_RE_.test(jcid)) return;   // 古いアプリの行（client_id なし）は見ない。Drive の検索文字にも使うので形を確かめる
    var started = jobEndWatchDate_(col(row, '受信日時')) || jobEndWatchDate_(col(row, '開始時刻'));
    if (!started || now.getTime() - started.getTime() > JOB_END_WATCH_MAX_H_ * 3600000) return;
    var shopId = '';
    try { shopId = String((JSON.parse(String(col(row, 'v2記録(JSON)') || '{}')).start || {}).shop_id || ''); } catch (e) {}
    out.push({ rowIndex: from + i, jcid: jcid, jobId: String(col(row, 'ジョブID') || ''), car: String(col(row, '車種') || ''),
               service: String(col(row, 'サービス') || ''), staff: String(col(row, 'スタッフ名') || ''), shopId: shopId });
  });
  return out;
}

function jobEndWatchDate_(v) {
  if (!v) return null;
  var d = v instanceof Date ? v : new Date(v);
  return isNaN(d.getTime()) ? null : d;
}

/** 先に届いた作業後の写真の、最初の1枚の時刻と枚数。無ければ null */
function jobEndWatchFirstAfter_(jcid) {
  var prefix = jobPhotoPrefix_(jcid, 'after');
  var firstAt = null, count = 0;
  try {
    // 検索は名前の先頭（pre_<client_id>）で引き、作業後の写真かどうかは名前で確かめる
    var it = DriveApp.getFolderById(getConfig().driveFolderWashPhotos).searchFiles('title contains "pre_' + jcid + '" and trashed = false');
    while (it.hasNext() && count < 40) {
      var f = it.next();
      if (String(f.getName()).indexOf(prefix) !== 0) continue;
      var d = f.getDateCreated();
      count++;
      if (!firstAt || d.getTime() < firstAt.getTime()) firstAt = d;
    }
  } catch (e) {
    Logger.log('⚠️ jobEndWatchFirstAfter_: Drive を読めず ' + e);
    return null;
  }
  return firstAt ? { at: firstAt, count: count } : null;
}

/** 管理グループへの文面（日本語・社内向け）。時刻はプノンペン時間 */
function jobEndWatchText_(r, first, min, now) {
  var shop = '';
  try { if (r.shopId && typeof getShopNameById_ === 'function') shop = String(getShopNameById_(r.shopId) || ''); } catch (e) {}
  var at = Utilities.formatDate(first.at, 'Asia/Phnom_Penh', 'HH:mm') + '・日本 ' + Utilities.formatDate(first.at, 'Asia/Tokyo', 'HH:mm');
  return '⚠️ 作業終了がまだ届いていません\n' +
    '🆔 ' + (r.jobId || '-') + '\n' +
    '🚗 ' + (r.car || '-') + (r.service ? ' · ' + r.service : '') + '\n' +
    (shop ? '🏪 ' + shop + '\n' : '') +
    (r.staff ? '👤 ' + r.staff + '\n' : '') +
    '📷 作業後の写真 ' + first.count + '枚が届いてから ' + min + '分たちました（最初の1枚 プノンペン ' + at + '）\n' +
    'シートでは「作業中」のままで、お客様・お店への写真と請求はまだ出ていないはずです。\n' +
    '現場の電波が弱いか、最後の「送る／保存」がまだ押されていない可能性があります。\n' +
    'スタッフに「アプリを開いたまま、電波のある所で待つ」よう声をかけてください。';
}
