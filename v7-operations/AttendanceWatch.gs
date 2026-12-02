/**
 * AttendanceWatch.gs — 出勤・退勤が届いていない時、管理グループの勤怠トピックへ知らせる（2026-12-02）
 *
 * 背景: 2026-12-02 朝、Run Kosal の出勤の知らせが来ないと Daisuke から。勤怠記録を見ると、その日の出勤は
 *   サーバーに届いていなかった（知らせの部分ではなく、記録そのものが無い）。10/20〜12/1 に退勤が届かない日が 9 日、
 *   11/28 の退勤は翌朝 08:53 に届いた（押したのは 18:02）＝スマホの送信待ち箱に一晩とどまっていた。
 *   日本側は、現場から連絡が来るまで止まっていることに気づけなかった。
 *
 * 作り:
 *   - 1分ごとの pollInternalBot から呼ぶ（新しいトリガーは作らない）。時刻の窓の外はすぐ戻る（シートを読まない）
 *   - 出勤: プノンペン 09:30〜11:59 に、今日の出勤が無い人を1回だけ知らせる
 *   - 退勤: プノンペン 20:30〜23:29 に、今日の出勤はあるのに退勤が無い人を1回だけ知らせる
 *   - 見張る人 = スタッフマスターで有効・役割 field・Chat ID あり、かつ直近 14 日に1回でも出勤が届いた人
 *     （休みの表がシートに無いため。まだ出勤を使っていない人・長いお休みの人には知らせない）
 *   - 同じ曜日が3週続けて出勤なし（決まった休みの曜日）の人は、その曜日は見ない
 *   - 同じ回に届いていない人が何人いても、知らせは1通にまとめる
 *   - 知らせ先は勤怠トピック（出勤・退勤の知らせと同じ所）。現場スタッフ・お客様・お店には何も出さない
 *   - シートは読むだけで書かない
 *
 * 作りの限界:
 *   - 決まっていない休みの日も 09:30 に1回知らせる（文面に「お休みなら気にしないで」と書く）
 *   - 勤怠記録の列が見つからない時は知らせない（実行ログに残す）
 *   - 知らせ済みの印は CacheService（最長6時間）。窓（最長3時間）の間は消えない
 *
 * 止め方: BotPoller.gs の attendanceWatch_ の行をコメントにして clasp push
 */

var ATT_WATCH_IN_FROM_ = '09:30';    // 出勤を見る窓（プノンペン・この時刻から）
var ATT_WATCH_IN_TO_ = '12:00';      // （この時刻の前まで）
var ATT_WATCH_OUT_FROM_ = '20:30';   // 退勤を見る窓
var ATT_WATCH_OUT_TO_ = '23:30';
var ATT_WATCH_LOOKBACK_DAYS_ = 14;   // この日数の間に出勤が届いた人だけ見張る
var ATT_WATCH_WEEKS_OFF_ = 3;        // 同じ曜日がこの週数続けて出勤なしなら、その曜日は休みとみなす
var ATT_WATCH_ROWS_ = 400;           // 勤怠記録の下からこの行数だけ読む（3週間 × 十数人ぶん）
var ATT_WATCH_TTL_ = 21600;          // 知らせ済みの印（秒・6時間＝CacheService の上限）
var ATT_WATCH_CLEAR_SEC_ = 900;      // 「新しく知らせる人はいない」をおぼえておく時間（秒）。その間はシートを読まない
var ATT_WATCH_RETRY_SEC_ = 600;      // 送れなかった時、次に送り直すまで待つ時間（秒）

/** 見張りの入口。知らせた人数を返す */
function attendanceWatch_(now) {
  now = now || new Date();
  var hm = Utilities.formatDate(now, OPS_TZ, 'HH:mm');
  var kind = '';
  if (hm >= ATT_WATCH_IN_FROM_ && hm < ATT_WATCH_IN_TO_) kind = 'in';
  else if (hm >= ATT_WATCH_OUT_FROM_ && hm < ATT_WATCH_OUT_TO_) kind = 'out';
  if (!kind) return 0;

  // 勤怠記録の日付はプノンペンの日付（シートのタイムゾーンも Asia/Phnom_Penh）
  var today = Utilities.formatDate(now, OPS_TZ, 'yyyy-MM-dd');
  var cache = CacheService.getScriptCache();
  var clearKey = 'attwatch_clear:' + kind + ':' + today;
  if (cache.get(clearKey)) return 0;
  var failKey = 'attwatchx:' + kind + ':' + today;
  if (cache.get(failKey)) return 0;

  var rows = attendanceWatchRows_();
  if (!rows) return 0;
  var staff = attendanceWatchStaff_(rows, now, today);

  // 今日まだ届いていて、まだ知らせていない人
  var targets = [];
  staff.forEach(function(s) {
    var r = null;
    rows.forEach(function(x) { if (x.date === today && x.staffId === s.staffId) r = x; });
    var miss = (kind === 'in') ? !(r && r.clockIn) : !!(r && r.clockIn && !r.clockOut);
    if (!miss) return;
    if (cache.get(attendanceWatchKey_(kind, today, s.staffId))) return;
    targets.push({ s: s, r: r });
  });
  if (!targets.length) {
    // 新しく知らせる人がいない（全員そろった・残りは知らせ済み）→ しばらくシートを読まない
    cache.put(clearKey, '1', ATT_WATCH_CLEAR_SEC_);
    return 0;
  }

  // 印を付けるところだけロックで囲む（1分の実行が重なっても同じ人を2回知らせない）。
  //   打刻（AttendanceManager.gs）と同じロックなので、送信はロックの外で行う
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return 0;
  var marked = [];
  try {
    targets.forEach(function(t) {
      var key = attendanceWatchKey_(kind, today, t.s.staffId);
      if (cache.get(key)) return;
      cache.put(key, '1', ATT_WATCH_TTL_);
      marked.push(t);
    });
  } finally {
    lock.releaseLock();
  }
  if (!marked.length) return 0;

  var res = null;
  try { res = attendanceWatchSend_(attendanceWatchText_(kind, marked, now)); } catch (e) { res = null; }
  if (!res || !res.ok) {
    marked.forEach(function(t) { cache.remove(attendanceWatchKey_(kind, today, t.s.staffId)); });
    cache.put(failKey, '1', ATT_WATCH_RETRY_SEC_);
    Logger.log('⚠️ attendanceWatch_: 勤怠トピックへ送れず ' + JSON.stringify(res || {}).slice(0, 200));
    return 0;
  }
  return marked.length;
}

function attendanceWatchKey_(kind, today, staffId) {
  return 'attwatch:' + kind + ':' + today + ':' + staffId;
}

/** 勤怠記録の下の方を読む → [{ date, staffId, clockIn, clockOut }]。列が見つからない時は null */
function attendanceWatchRows_() {
  var sheet = getSheet(SHEET_NAMES.ATTENDANCE);
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var headers = getHeaders(SHEET_NAMES.ATTENDANCE);
  var di = headers.indexOf('日付'), si = headers.indexOf('スタッフID');
  var ii = headers.indexOf('出勤時刻'), oi = headers.indexOf('退勤時刻');
  if (di < 0 || si < 0 || ii < 0 || oi < 0) {
    Logger.log('❌ attendanceWatch_: 勤怠記録に「日付・スタッフID・出勤時刻・退勤時刻」のどれかの列が無いので見張れない');
    return null;
  }
  var from = Math.max(2, last - ATT_WATCH_ROWS_ + 1);
  var values = sheet.getRange(from, 1, last - from + 1, headers.length).getValues();
  return values.map(function(v) {
    return { date: formatDateCell_(v[di]), staffId: String(v[si] || ''),
             clockIn: formatTimeCell_(v[ii]), clockOut: formatTimeCell_(v[oi]) };
  });
}

/**
 * 見張る人: 有効・field・Chat ID あり・直近 14 日に出勤が届いたことのある人。
 * ただし、今日と同じ曜日が ATT_WATCH_WEEKS_OFF_ 週続けて出勤なし（決まった休みの曜日）の人は外す
 */
function attendanceWatchStaff_(rows, now, today) {
  var since = Utilities.formatDate(new Date(now.getTime() - ATT_WATCH_LOOKBACK_DAYS_ * 86400000), OPS_TZ, 'yyyy-MM-dd');
  var sameDays = [];
  for (var w = 1; w <= ATT_WATCH_WEEKS_OFF_; w++) {
    sameDays.push(Utilities.formatDate(new Date(now.getTime() - w * 7 * 86400000), OPS_TZ, 'yyyy-MM-dd'));
  }
  var recent = {}, onSameDay = {};
  rows.forEach(function(r) {
    if (!r.clockIn) return;
    if (r.date >= since && r.date < today) recent[r.staffId] = true;
    if (sameDays.indexOf(r.date) >= 0) onSameDay[r.staffId] = true;
  });
  var list = getActiveStaff().filter(function(s) {
    return s.role === 'field' && s.chatId && recent[s.staffId] && onSameDay[s.staffId];
  });
  if (!list.length) Logger.log('ℹ️ attendanceWatch_: 今日見張る人はいない（直近の出勤なし・決まった休みの曜日）');
  return list;
}

/** 勤怠トピックへ送る（出勤・退勤の知らせと同じ所・勤務Bot） */
function attendanceWatchSend_(text) {
  var cfg = getConfig();
  if (!cfg.adminGroupId) return { ok: false, error: 'NO_ADMIN_GROUP' };
  var options = { disable_web_page_preview: true };
  if (cfg.attendanceTopicId) options.message_thread_id = parseInt(cfg.attendanceTopicId, 10);
  return sendMessage(BOT_TYPE.INTERNAL, cfg.adminGroupId, text, options);
}

/** 文面（日本語・社内向け・何人いても1通）。時刻はプノンペン */
function attendanceWatchText_(kind, list, now) {
  var pp = Utilities.formatDate(now, OPS_TZ, 'HH:mm');
  var jp = Utilities.formatDate(now, 'Asia/Tokyo', 'HH:mm');
  var who = list.map(function(t) {
    var name = t.s.nameJp || t.s.staffId;
    return '👤 ' + name + (kind === 'out' ? '（出勤 ' + ((t.r && t.r.clockIn) || '-') + '）' : '');
  }).join('\n');
  var hint = '出勤・退勤を押したのに届いていない時は、スマホの中で止まっていることがあります。\n' +
    'アプリを電波のある所で開いてもらい、上に「未送信」の帯が出ていたら、帯のボタンで送ってもらってください。';
  if (kind === 'in') {
    return '⚠️ 出勤がまだ届いていません\n' + who + '\n' +
      '🕘 プノンペン ' + pp + '（日本 ' + jp + '）になっても、今日の出勤の記録がありません。\n' +
      'お休みの日なら、気にしないでください。\n' + hint;
  }
  return '⚠️ 退勤がまだ届いていません\n' + who + '\n' +
    '🕘 プノンペン ' + pp + '（日本 ' + jp + '）になっても、今日の退勤の記録がありません。\n' + hint;
}
