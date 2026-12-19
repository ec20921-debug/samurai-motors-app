/**
 * FieldPayQr.gs — 現場アプリの支払い画面に当社の ABA QR を出し、同じ QR と金額をお客様の Telegram にも届ける（2026-12-19）
 *
 * 【Daisuke 2026-12-19】「QR がそこに出るようにしちゃっていい」「スタッフから見せてもいいし、お客さんにも同じものが届く。両方いっちゃっていい」
 *
 *   1. GET  field_pay_qr … 「QRコード」シートの有効な行の画像を返す（スタッフだけ）。端末が覚えるので圏外でも出せる。
 *                          画像を替える時はシートの行を替えるだけ。口座の画像は公開リポに置かない
 *   2. POST job_pay_qr   … 現場が「ABA QR を見せる」を押した時。お客様が Telegram とつながっていれば、その場で送る。
 *                          まだなら覚えておき、写真用の QR を読んだ時（linkJobRowsToCustomer_）に送る
 *
 * 売上・決済状態・作業記録には触らない（受け取ったことは今までどおり「ABA QR で受け取った」→ 保存 で記録する）。
 * 同じ作業・同じ金額は1回だけ。終わった作業（保存した後）には送らない。お店の仕事・店QR経由のお客様には送らない。
 */
var PAY_QR_MAX_BYTES_ = 1500000;
var PAY_QR_KEEP_SEC_ = 21600;   // 6時間（CacheService の上限）

/** @param {string} have 端末が持っている画像の番号。同じなら画像は返さない */
function apiFieldPayQr_(have) {
  var qr = getActiveQR();
  var m = qr && String(qr.imageUrl || '').match(/[?&]id=([a-zA-Z0-9_-]+)|\/file\/d\/([a-zA-Z0-9_-]+)/);
  var id = m ? (m[1] || m[2]) : '';
  if (!id) return { status: 'ok', none: true };   // 有効な行が無い＝端末の古い QR も消す
  if (String(have || '') === id) return { status: 'ok', id: id, same: true };
  try {
    var blob = DriveApp.getFileById(id).getBlob();
    var bytes = blob.getBytes();
    if (!/^image\/(jpeg|png)$/.test(String(blob.getContentType())) || bytes.length > PAY_QR_MAX_BYTES_) return { status: 'error', message: 'QR_IMAGE_UNUSABLE' };
    return { status: 'ok', id: id, img: 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(bytes) };
  } catch (e) {
    Logger.log('⚠️ apiFieldPayQr_: ' + e);
    return { status: 'error', message: 'QR_IMAGE_UNREADABLE' };
  }
}

function apiJobPayQrV2(body) {
  var cid = String(body.client_id || ''), jcid = String(body.job_client_id || '');
  if (!JOB_CLIENT_ID_RE_.test(cid)) return jobErr_(body, 'INVALID_CLIENT_ID', false);
  if (!JOB_CLIENT_ID_RE_.test(jcid) || jcid === cid) return jobErr_(body, 'INVALID_JOB_CLIENT_ID', false);
  var amount = Math.round(Number(body.amount) * 100) / 100;
  if (!(amount > 0) || amount > FIELD_AMOUNT_MAX_) return jobErr_(body, 'INVALID_AMOUNT', false);
  // 先に覚える → 行を読む。この間にお客様が QR を読んでも、どちらかが必ず送る（二重は payQrSend_ が止める）
  CacheService.getScriptCache().put('payqr:' + jcid, String(amount), PAY_QR_KEEP_SEC_);
  var row = findRow(SHEET_NAMES.JOBS, 'client_id', jcid);
  if (!row) return jobEcho_({ status: 'ok', result: 'no_job' }, body);
  var result = payQrSend_(row.data, payQrChat_(row.data));
  if (result === 'busy') return jobErr_(body, 'BUSY', true);   // 混んでいて送れていない＝端末が少し後に送り直す
  return jobEcho_({ status: 'ok', result: result }, body);
}

/** 作業のお客様の Telegram（作業記録 → 予約の順）。つながっていなければ '' */
function payQrChat_(d) {
  var chat = String(d[JOBS_COL_CUSTOMER_CHAT] || '').replace(/^'/, '').trim();
  var bk = String(d['予約ID'] || '').replace(/^'/, '').trim();
  if (!chat && bk) {
    var b = findRow(SHEET_NAMES.BOOKINGS, '予約ID', bk);
    chat = b ? String(b.data['チャットID'] || '').trim() : '';
  }
  return chat;
}

/** 写真用の QR を読んでつながった直後に呼ぶ。支払い画面で QR を出した作業なら送る（失敗しても連携は止めない） */
function payQrAfterLink_(rows, chatId) {
  try {
    (rows || []).forEach(function(r) { payQrSend_(r.data, chatId); });
  } catch (e) {
    Logger.log('⚠️ payQrAfterLink_: ' + e);
  }
}

/** @return {string} sent / not_linked / not_working / not_asked / duplicate / not_for_customer / busy */
function payQrSend_(d, chatId) {
  if (!chatId) return 'not_linked';
  if (String(d['作業状態'] || '') !== '作業中') return 'not_working';   // 保存した後・取り消した作業に、払うお願いを送らない
  var jcid = String(d['client_id'] || ''), cache = CacheService.getScriptCache();
  var amount = jcid ? Number(cache.get('payqr:' + jcid)) : 0;
  if (!(amount > 0)) return 'not_asked';
  var key = 'payqrsent:' + jcid, lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return 'busy';
  try {
    if (Number(cache.get(key)) === amount) return 'duplicate';
    cache.put(key, String(amount), PAY_QR_KEEP_SEC_);
  } finally {
    lock.releaseLock();
  }
  try {
    return sendManualPaymentInfo_(chatId, amount, '') ? 'sent' : 'not_for_customer';
  } catch (e) {
    Logger.log('⚠️ payQrSend_: ' + e);
    cache.remove(key);   // 送れていないので印を外す（もう一度出した時・送り直しで届く）
    return 'busy';
  }
}
