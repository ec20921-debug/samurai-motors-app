/**
 * JobBookingGuard.gs — 同じ予約を2台のスマホで二重に始めないための確認（2026-12-18）
 *
 * 背景: スタッフが3人になり、それぞれのスマホで同時に作業するようになった。作業開始は端末ごとの client_id で
 *   行を分けるので、同じ予約を2人が始めると作業記録が2行になり、お客様への「作業開始」も2回届いていた。
 *
 *   - 対象は予約つきの作業だけ（予約なし・お店の仕事は、同じ車かどうかをサーバーで決められない）
 *   - 同じ予約IDの別の行が 作業中 → BOOKING_TAKEN ／ 完了 → BOOKING_DONE（どちらも retryable=false＝端末で「要確認」）
 *   - 「中断」の行は数えない。スマホの故障などで別のスマホからやり直す時は、作業記録の元の行の 作業状態 を手で「中断」にする
 *   - シートが読めない時は止めない（今までどおり始められる）
 */

function jobBookingIdOf_(v) {
  return String(v || '').replace(/^'/, '').trim();
}

/** 作業記録の列を1本読む（無い列は空の配列） */
function jobGuardCol_(sheet, headers, name, n) {
  return headers[name] ? sheet.getRange(2, headers[name], n, 1).getValues().map(function(r) { return r[0]; }) : [];
}

/**
 * この予約に、別の端末の作業（作業中・完了）があるか。開始の入口のロックの中で呼ぶ
 * @return {{code:string, jobId:string}|null}
 */
function jobBookingConflict_(bookingId, jcid) {
  var id = jobBookingIdOf_(bookingId);
  if (!id) return null;
  try {
    var sheet = getSheet(SHEET_NAMES.JOBS), n = sheet.getLastRow() - 1;
    if (n < 1) return null;
    var h = getHeaderMap(SHEET_NAMES.JOBS);
    var bk = jobGuardCol_(sheet, h, '予約ID', n), st = jobGuardCol_(sheet, h, '作業状態', n);
    var cids = jobGuardCol_(sheet, h, 'client_id', n), ids = jobGuardCol_(sheet, h, 'ジョブID', n);
    var done = null;
    for (var i = n - 1; i >= 0; i--) {
      if (jobBookingIdOf_(bk[i]) !== id || String(cids[i] || '') === String(jcid)) continue;
      var state = String(st[i] || '');
      if (state === '作業中') return { code: 'BOOKING_TAKEN', jobId: String(ids[i] || '') };
      if (state === '完了' && !done) done = { code: 'BOOKING_DONE', jobId: String(ids[i] || '') };
    }
    return done;
  } catch (e) {
    Logger.log('⚠️ jobBookingConflict_（確かめられないので止めない）: ' + e);
    return null;
  }
}

/**
 * 作業中の予約 → { 予約ID: {cid, cids, staff} }。現場アプリの予約一覧（apiBookingToday）に付ける
 * staff は画面に出す名前（スタッフマスターの英語名 → 作業記録のスタッフ名）。読めない時は {}
 */
function jobActiveByBooking_() {
  var out = {};
  try {
    var sheet = getSheet(SHEET_NAMES.JOBS), n = sheet.getLastRow() - 1;
    if (n < 1) return out;
    var h = getHeaderMap(SHEET_NAMES.JOBS);
    var bk = jobGuardCol_(sheet, h, '予約ID', n), st = jobGuardCol_(sheet, h, '作業状態', n);
    var cids = null, names = null, chats = null;
    for (var i = 0; i < n; i++) {
      var id = jobBookingIdOf_(bk[i]);
      if (!id || String(st[i] || '') !== '作業中') continue;
      if (!cids) {   // 作業中の予約がある時だけ残りの列を読む
        cids = jobGuardCol_(sheet, h, 'client_id', n);
        names = jobGuardCol_(sheet, h, 'スタッフ名', n);
        chats = jobGuardCol_(sheet, h, 'スタッフチャットID', n);
      }
      var who = (typeof staffByChatId_ === 'function') ? staffByChatId_(chats[i]) : null;
      var cid = String(cids[i] || ''), before = out[id];
      // 作業中の行が2つ以上ある予約（この仕組みの前に二重で始まったもの）: cids に全部入れ、端末が自分の作業を見分けられるようにする
      out[id] = { cid: cid, cids: (before ? before.cids : []).concat(cid), staff: String((who && (who.nameEn || who.nameJp)) || names[i] || '') };
    }
  } catch (e) {
    Logger.log('⚠️ jobActiveByBooking_: ' + e);
  }
  return out;
}
