/**
 * ReferralThanks.gs — 個人提携の紹介者のグループへ「ご紹介ありがとうございます」と紹介料を知らせる（2026-12-18）
 *
 * 【背景】Daisuke 2026-12-18「グループの中に『アニーさんに紹介してくれてありがとう』ということでこの金額が出る形でいいんだっけ？」
 *   予約なしの作業（ManualSales.gs）は紹介者のグループに何も出ず、予約の通知（IndividualPartnerNotice.gs）にも紹介料は出ない。
 *   月次レポートは 2026-10-31 から停止中なので、紹介者が紹介料を知る方法がなかった
 *
 * 【流れ】毎時（CustomerNotifier.gs send24HoursFeedback に相乗り・売上の安全網シンクのあと）に予約タブを見て、
 *   「紹介元shop_id」が個人提携・作業完了・清算済み・まだ知らせていない行に1回だけ送る。
 *   作業終了の時に送らず毎時にまとめるのは、予約あり／予約なし／あとから紹介元を手で直した行 を同じ1か所で拾うため。
 *   送った日時は予約タブ「紹介お礼送信日時」列（無ければ末尾に足す）。送り直す時はそのセルを空にする。
 *
 * 【決まり】
 *   - 紹介料 = 請求額（無ければ料金）× 率。率は予約した時の写し → 無ければ店マスター。
 *     月初の記帳 v7-operations/IndividualPartnerOps.gs syncIndividualPartnerCommissions_ と同じ計算（変える時は両方直す）
 *   - お客様の名前・ナンバー・場所・払った金額は載せない（車種とメニューだけ・予約の通知と同じ方針）
 *   - 紹介者ご本人の利用は「紹介元shop_id」が空なので対象外。飲食店は対象外（今回の指示は個人の紹介者）
 *   - 店マスターが読めず個人提携か分からない時は送らない（次の毎時でやり直す）
 *   - 二重送信を防ぐため、送る前にロックの中で「送信中 <時刻>」と書く。Telegram が断ったら空に戻して次の毎時にやり直す。
 *     届いたか分からない時（通信の失敗・実行の強制終了）は「要確認」にして管理グループに1回知らせ、自動では送り直さない
 *
 * クメール語は Panha 校閲（2026-12-18・provisional・Run Kosal 確認待ち）。文言を直すときは Panha を通す
 */

var REFERRAL_THANKS_COL = '紹介お礼送信日時';
var REFERRAL_THANKS_SINCE = '2026-12-19';   // この予約日から（それより前の分をさかのぼって送らない）
var REFERRAL_THANKS_SENDING = '送信中 ';     // 後ろに送り始めた時刻（ミリ秒）
var REFERRAL_THANKS_CHECK = '要確認（届いたか不明）';
var REFERRAL_THANKS_STUCK_MS = 30 * 60 * 1000;   // これより長い「送信中」は途中で止まったとみなす（GAS の実行は最長6分）
var REFERRAL_THANKS_MAX_DAYS = 45;          // これより古い作業は送らない（あとから直した古い行で急に届かないように）

var REFERRAL_THANKS_TEXT = {
  thanks: { ja: 'ご紹介ありがとうございます！', en: 'Thank you for your referral!', km: 'សូមអរគុណដែលបានណែនាំភ្ញៀវមកយើង!' },
  done:   { ja: 'ご紹介のお客様の作業が完了しました。', en: 'We have finished the service for the customer you referred.', km: 'យើងបានបញ្ចប់ការងារសម្រាប់ភ្ញៀវដែលអ្នកបានណែនាំរួចរាល់ហើយ។' },
  amount: { ja: '今回の紹介料', en: 'Your commission this time', km: 'កម្រៃជើងសារ របស់អ្នកលើកនេះ' },
  payout: { ja: '1か月分をまとめて、翌月10日までにお支払いします。', en: 'We add up each month\'s commission and pay it by the 10th of the following month.', km: 'យើងនឹងបូកសរុបកម្រៃជើងសារទាំងមួយខែ ហើយបង់ជូនអ្នកត្រឹមថ្ងៃទី10 នៃខែបន្ទាប់។' }
};

/** 紹介料（USD）。計算できない・0 の時は 0 */
function referralThanksCommission_(row, masterRate) {
  var billed = row['請求額(USD)'];
  var paid = Number(billed !== '' && billed !== null && billed !== undefined ? billed : row['料金(USD)']);
  if (!isFinite(paid) || paid <= 0) return 0;
  var copied = row[BOOKING_REFERRAL_RATE_COL];
  var blank = copied === '' || copied === null || copied === undefined;
  var rate = blank ? NaN : Number(String(copied).replace('%', '').trim());
  if (typeof copied === 'number' && rate > 0 && rate < 1) rate = rate * 100;   // 表示形式が % のセル
  if (!isFinite(rate) || rate < 0 || rate > 100) rate = Number(masterRate);
  if (!isFinite(rate)) return 0;
  rate = Math.round(rate * 100) / 100;   // parsePercentCell_ と同じ丸め
  return Math.round(Math.round(paid * 100) * rate / 100) / 100;
}

/** 予約日 → 'yyyy-MM-dd'（読めなければ ''） */
function referralThanksDay_(v, tz) {
  if (Object.prototype.toString.call(v) === '[object Date]') return isNaN(v.getTime()) ? '' : Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  var m = String(v || '').match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
  return m ? m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2) : '';
}

/** グループへ送る文 */
function referralThanksText_(langs, carModel, commission) {
  var T = REFERRAL_THANKS_TEXT;
  return '🙏 ' + individualLine_(langs, T.thanks) + '\n' +
    individualJoin_(langs, T.done, '\n') + '\n' +
    (carModel ? '🚗 ' + carModel + '\n' : '') +
    '💰 ' + individualLine_(langs, T.amount) + ': ' + individualNoticeUsd_(commission) + '\n' +
    '📅 ' + individualJoin_(langs, T.payout, '\n');
}

/**
 * まだ知らせていない紹介の作業を、紹介者のグループへ知らせる（毎時・冪等）
 * @return {number} 送った件数
 */
function sendPendingReferralThanks() {
  var sheet = getSheet(SHEET_NAMES.BOOKINGS);
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;
  var h = getHeaderMap(SHEET_NAMES.BOOKINGS);
  var need = ['予約ID', '予約日', '進行状態', '決済状態', '紹介元shop_id'];
  var missing = need.filter(function(n) { return !h[n]; });
  if (missing.length) throw new Error('予約タブに列がありません: ' + missing.join('・'));

  var tz = getSpreadsheet().getSpreadsheetTimeZone() || 'Asia/Phnom_Penh';
  var oldest = Utilities.formatDate(new Date(Date.now() - REFERRAL_THANKS_MAX_DAYS * 24 * 60 * 60 * 1000), tz, 'yyyy-MM-dd');
  var from = oldest > REFERRAL_THANKS_SINCE ? oldest : REFERRAL_THANKS_SINCE;

  var targets = [];
  sheet.getRange(2, 1, lastRow - 1, sheet.getLastColumn()).getValues().forEach(function(r, i) {
    var row = {};
    Object.keys(h).forEach(function(k) { row[k] = r[h[k] - 1]; });
    if (!String(row['紹介元shop_id'] || '').trim()) return;
    var mark = String(row[REFERRAL_THANKS_COL] || '');
    if (mark.indexOf(REFERRAL_THANKS_SENDING) === 0 &&
        Date.now() - Number(mark.substring(REFERRAL_THANKS_SENDING.length)) > REFERRAL_THANKS_STUCK_MS) {
      referralThanksUncertain_(sheet.getRange(i + 2, h[REFERRAL_THANKS_COL]), row['予約ID']);
    }
    if (mark) return;
    if (String(row['進行状態']) !== '作業完了' || String(row['決済状態']) !== '清算済み') return;
    var day = referralThanksDay_(row['予約日'], tz);
    if (!day || day < from) return;
    targets.push({ rowIndex: i + 2, row: row });
  });
  if (!targets.length) return 0;

  if (!h[REFERRAL_THANKS_COL]) {
    var last = sheet.getLastColumn();
    if (sheet.getMaxColumns() <= last) sheet.insertColumnAfter(last);
    sheet.getRange(1, last + 1).setValue(REFERRAL_THANKS_COL);
    h = getHeaderMap(SHEET_NAMES.BOOKINGS);
    if (!h[REFERRAL_THANKS_COL]) throw new Error('「' + REFERRAL_THANKS_COL + '」列を足せませんでした（二重に送らないよう止めます）');
  }

  var sent = 0;
  targets.forEach(function(t) {
    try {
      if (sendReferralThanksRow_(sheet, h, t.rowIndex, t.row)) sent++;
    } catch (err) {
      Logger.log('⚠️ 紹介のお礼 ' + t.row['予約ID'] + ': ' + err);
    }
  });
  if (sent) Logger.log('🙏 紹介のお礼を送信: ' + sent + '件');
  return sent;
}

/** 届いたか分からない行: 印を「要確認」にして管理グループに知らせる（自動では送り直さない） */
function referralThanksUncertain_(mark, bookingId) {
  mark.setValue(REFERRAL_THANKS_CHECK);
  warnOncePer_('warn_referral_thanks_' + bookingId, 6 * 60 * 60,
    '⚠️ 紹介のお礼が届いたか分かりません（' + bookingId + '）\n' +
    '→ 紹介者のグループを見て、届いていなければ予約タブ「' + REFERRAL_THANKS_COL + '」を空にしてください（次の毎時に送り直します）');
}

/** この行を送る権利を取る（同時に動いた実行が同じ行を2回送らないよう、確認と印をロックの中で行う） */
function claimReferralThanks_(sheet, h, rowIndex, bookingId, mark) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10 * 1000)) return false;   // 次の毎時にやり直す
  try {
    if (String(sheet.getRange(rowIndex, h['予約ID']).getValue()) !== String(bookingId)) return false;   // 読んだあとに行が動いた
    if (mark.getValue()) return false;
    mark.setValue(REFERRAL_THANKS_SENDING + Date.now());
    SpreadsheetApp.flush();
    return true;
  } finally {
    lock.releaseLock();
  }
}

/** 1行分。送れた時だけ true */
function sendReferralThanksRow_(sheet, h, rowIndex, row) {
  var shopId = String(row['紹介元shop_id']).trim();
  if (!isIndividualPartnerShop_(shopId) || isRestaurantPartnerShop_(shopId)) return false;
  var info = individualPartnerInfo_(shopId);
  var commission = referralThanksCommission_(row, info && info.rate);
  if (!(commission > 0)) return false;
  var link = findShopLinkByShopId_(shopId);
  var chatId = (link && String(link.obj['状態']) === '連携済') ? String(link.obj['グループchat_id'] || '') : '';
  if (!chatId) return false;   // グループがまだ。つながったら次の毎時で送る

  var mark = sheet.getRange(rowIndex, h[REFERRAL_THANKS_COL]);
  if (!claimReferralThanks_(sheet, h, rowIndex, row['予約ID'], mark)) return false;

  var res = null;
  try {
    res = sendMessage(BOT_TYPE.BOOKING, chatId,
      referralThanksText_(individualGroupLangs_(shopId), String(row['車種名'] || '').trim(), commission));
  } catch (err) {
    Logger.log('⚠️ 紹介のお礼の送信で例外 ' + row['予約ID'] + ': ' + err);
  }
  if (!(res && res.ok)) {
    // Telegram が断った（description あり）・トークンなし＝届いていない → 空に戻して次の毎時にやり直す。
    // それ以外（通信の失敗。callTelegramApi は例外にせず ok:false を返す）は届いたか分からない
    if (!(res && (res.description || res.error === 'NO_TOKEN'))) {
      referralThanksUncertain_(mark, row['予約ID']);
      return false;
    }
    mark.setValue('');
    // warnSourceGroupFailed_ は「自動では送り直しません」と出るので使わない。知らせるのは6時間に1回
    warnOncePer_('warn_referral_thanks_' + row['予約ID'], 6 * 60 * 60,
      '⚠️ 紹介のお礼を送れませんでした: ' + info.name + '（' + row['予約ID'] + '）\n' +
      (res.description ? String(res.description) + '\n' : '') +
      '→ 予約Botがグループに入っているか確かめてください（1時間ごとに送り直します）');
    return false;
  }
  mark.setValue(new Date());
  return true;
}
