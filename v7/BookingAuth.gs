/**
 * BookingAuth.gs — 予約の受け口の本人確認（2026-12-19）
 *
 * これまで: booking_init / booking_register_customer / booking_create は、画面が名乗ったチャットID をそのまま信じていた。
 *           チャットID は秘密ではないので、知っている人なら他人として予約を作れたり、名前を引けたりした。
 * これから: Telegram が予約画面に渡す署名つきの本人証明（initData・TelegramAuth.gs で検証）が
 *           「正しい」かつ「名乗ったチャットID と同じ人」の時だけ通す。
 *   - booking_register_customer / booking_create : 通らなければ AUTH_REQUIRED を返す（何も書かない）
 *   - booking_init : メニューと料金（だれでも見てよいもの）は返す。お客様の情報・紹介の割引は返さない
 *
 * 止めたい時（予約画面から予約できない等）: Script Property「BOOKING_AUTH_MODE」を 'audit' にすると、今までどおり記録だけに戻る。
 * 管理グループ・スタッフが Bot の中で作る予約（createBooking を直接呼ぶ道）は、ここを通らないので変わらない。
 */
var BOOKING_AUTH_MODE_PROP_ = 'BOOKING_AUTH_MODE';
var BOOKING_AUTH_MAX_AGE_SEC_ = 3 * 24 * 3600;   // 予約画面を開いたままにする人がいるので、スタッフ用（24時間）より長くする（電話番号を返すのは今までどおり24時間以内）
var BOOKING_AUTH_CLOCK_SKEW_SEC_ = 300;
var BOOKING_AUTH_ACTIONS_ = { booking_init: 1, booking_register_customer: 1, booking_create: 1 };
// 予約の空き枠（booking_slots）は止めない。本人と確かめられない時は、その人に付いた流入元を引かないだけ（Router.gs）
var BOOKING_AUTH_DENIED_MESSAGE_ = 'Please close this screen and open it again from the Telegram bot.';

function isBookingAuthAction_(action) {
  return Object.prototype.hasOwnProperty.call(BOOKING_AUTH_ACTIONS_, String(action || ''));
}

/** 本人確認で止めるか（標準は止める。Script Property が 'audit' の時だけ記録のみ） */
function bookingAuthEnforced_() {
  try {
    return String(PropertiesService.getScriptProperties().getProperty(BOOKING_AUTH_MODE_PROP_) || '').trim().toLowerCase() !== 'audit';
  } catch (e) {
    return true;   // 設定が読めない時は安全な側（止める）
  }
}

/**
 * 署名の検証結果（verifyTelegramInitData_ の戻り値）が、名乗ったチャットID の本人のものか
 * @return {{ok:boolean, reason:string}}
 */
function bookingAuthCheck_(verified, claimedChatId) {
  var chatId = String(claimedChatId || '');
  if (!chatId) return { ok: false, reason: 'no_chat_id' };
  if (!verified || !verified.ok) return { ok: false, reason: (verified && verified.reason) || 'missing' };
  if (String(verified.userId || '') !== chatId) return { ok: false, reason: 'mismatch' };
  var age = Number(verified.ageSec);
  if (isNaN(age) || age < -BOOKING_AUTH_CLOCK_SKEW_SEC_ || age > BOOKING_AUTH_MAX_AGE_SEC_) return { ok: false, reason: 'expired' };
  return { ok: true, reason: '' };
}

function bookingAuthDenied_(reason) {
  Logger.log('🚫 booking auth denied: ' + reason);   // チャットID はログに残さない
  return { status: 'error', code: 'AUTH_REQUIRED', message: BOOKING_AUTH_DENIED_MESSAGE_ };
}
