/**
 * TopicPhotoSend.gs — 管理グループのお客さんのトピックから、作業の写真をあとから送る（/photo）
 *
 * 【背景】2026-12-02 Daisuke 指示（PlateCustomer.gs と同じ件）
 *   予約なしの作業はお客さんと結び付いていないので Before/After が届かない。QR を読んでもらえなかった時
 *   （車だけ預かった・お客さんがその場にいない）の逃げ道。
 *     1. スタッフが、そのお客さんのトピックで /photo と送る（お客様へは転送しない）
 *     2. Bot が「どの車？」を直近の作業のボタンで出す（選ぶのは名前ではなく車）
 *        2026-12-03〜 Bot の返事は General に出る（お客さんのトピックはお客さんの画面と同じ中身だけ・CustomerMirror.gs）。
 *        ボタンにお客さんのチャットIDを入れて、General で押しても同じお客さんへ送る
 *     3. 押すと、その作業をお客さんに結び付けて、撮影済みの写真を送る。ナンバーも覚える
 *
 * 【守ること】
 *   - 候補に出すのは 個人のお客さんの予約なしの作業だけ（お店の仕事・レジデンス等・取り消した作業は出さない）
 *   - すでに別のお客さんと結び付いた作業は送らない
 *   - 管理グループの文面は日本語＋英語（クメール語は Panha ゲートが要るので入れない）
 */

var TOPIC_PHOTO_CMD_RE_ = /^\/photo(?:@\w+)?$/i;
var TOPIC_PHOTO_CB_PREFIX_ = 'ph:';
var TOPIC_PHOTO_DAYS_ = 3;        // 候補に出す作業の新しさ（日）
var TOPIC_PHOTO_MAX_ = 8;         // ボタンの数

/**
 * トピックの投稿が /photo なら処理して true（お客様へ転送しない）
 * CustomerChat.gs handleAdminReply から、お客さんを特定したあとに呼ばれる
 */
function handleTopicPhotoCommand_(msg, customer) {
  var text = String((msg && msg.text) || '').trim();
  if (!TOPIC_PHOTO_CMD_RE_.test(text)) return false;
  try {
    var cfg = getConfig();
    var opts = { message_thread_id: msg.message_thread_id };
    var jobs = topicPhotoCandidates_(topicPhotoReadJobs_(), new Date());
    if (jobs.length === 0) {
      sendMessage(BOT_TYPE.BOOKING, cfg.adminGroupId,
        '📸 送れる作業がありません（直近' + TOPIC_PHOTO_DAYS_ + '日の、予約なし・個人のお客さんの作業）\n' +
        'No job to send (walk-in jobs in the last ' + TOPIC_PHOTO_DAYS_ + ' days).', opts);
      return true;
    }
    opts.reply_markup = { inline_keyboard: jobs.map(function(j) {
      // お客さんのチャットIDも入れる（この知らせは General に出るので、トピックからお客さんを引けない・2026-12-03）
      return [{ text: topicPhotoLabel_(j), callback_data: TOPIC_PHOTO_CB_PREFIX_ + j.jobId + ':' + customer.chatId }];
    }) };
    sendMessage(BOT_TYPE.BOOKING, cfg.adminGroupId,
      '📸 どの車の写真を、このお客さんに送りますか？\n' +
      'Which car? The photos go to this customer.', opts);
  } catch (e) {
    Logger.log('⚠️ handleTopicPhotoCommand_: ' + e);
  }
  return true;
}

/** 作業記録を {jobId, rows:[{rowIndex,data}]} にまとめて返す（同じジョブIDの行は1つに） */
function topicPhotoReadJobs_() {
  var sheet = getSheet(SHEET_NAMES.JOBS);
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var headers = getHeaderMap(SHEET_NAMES.JOBS);
  var first = Math.max(2, lastRow - 149);   // 直近150行で足りる（1日数台）
  var vals = sheet.getRange(first, 1, lastRow - first + 1, sheet.getLastColumn()).getValues();
  var byId = {}, order = [];
  vals.forEach(function(v, i) {
    var d = {};
    Object.keys(headers).forEach(function(h) { d[h] = v[headers[h] - 1]; });
    var id = String(d['ジョブID'] || '').trim();
    if (!id) return;
    if (!byId[id]) { byId[id] = { jobId: id, rows: [] }; order.push(id); }
    byId[id].rows.push({ rowIndex: first + i, data: d });
  });
  return order.map(function(id) { return byId[id]; });
}

/** 行の値を1つにまとめる（後ろの行を優先。空は前の行の値を残す） */
function topicPhotoMerge_(job) {
  var m = {};
  job.rows.forEach(function(r) {
    Object.keys(r.data).forEach(function(k) {
      var v = r.data[k];
      if (v !== '' && v !== null && v !== undefined) m[k] = v;
    });
  });
  return m;
}

/** この作業は /photo の候補か（個人のお客さんの予約なしの作業・未連携・写真あり・新しい） */
function topicPhotoEligible_(job, now, retryChatId) {
  var d = topicPhotoMerge_(job);
  if (String(d['予約ID'] || '').trim()) return false;          // 予約の作業は自動で届いている
  // もう結び付いている作業は出さない。ただし、送るのに失敗した時のやり直し（同じお客さんのトピックで同じボタン）だけは通す
  var linkedTo = String(d['顧客チャットID'] || '').trim();
  if (linkedTo && !(retryChatId && linkedTo === String(retryChatId))) return false;
  if (String(d['作業状態'] || '') === (typeof JOB_CANCEL_STATE_ !== 'undefined' ? JOB_CANCEL_STATE_ : '中断')) return false;   // 取り消した作業
  if (String(d['提携店ID'] || '').trim()) return false;
  if (/^(shop|shopref)$/.test(String(d['支払区分'] || ''))) return false;
  var v2 = {};
  try { v2 = JSON.parse(String(d['v2記録(JSON)'] || '{}')) || {}; } catch (e) { v2 = {}; }
  var st = v2.start || {}, en = v2.end || {};
  if (st.mode === 'shop' || st.shop_id || en.shop_id) return false;       // お店の仕事
  if (st.residence_id || en.residence_id) return false;                    // レジデンス等
  if (!String(d['Before写真URL'] || '').trim() && !String(d['After写真URL'] || '').trim()) return false;
  var t0 = d['開始時刻'];
  if (!(t0 instanceof Date)) t0 = t0 ? new Date(t0) : null;
  if (!t0 || isNaN(t0.getTime())) return false;
  return (now.getTime() - t0.getTime()) <= TOPIC_PHOTO_DAYS_ * 24 * 3600 * 1000;
}

function topicPhotoCandidates_(jobs, now) {
  return (jobs || []).filter(function(j) { return topicPhotoEligible_(j, now); })
    .reverse().slice(0, TOPIC_PHOTO_MAX_);
}

/** ボタンの文字: 12/01 13:20 · Toyota Prius / 2AC.88.99 */
function topicPhotoLabel_(job) {
  var d = topicPhotoMerge_(job);
  var t0 = d['開始時刻'];
  if (!(t0 instanceof Date)) t0 = new Date(t0);
  var when = '';
  try { when = Utilities.formatDate(t0, 'Asia/Phnom_Penh', 'MM/dd HH:mm'); } catch (e) {}
  var car = String(d['車種'] || '').trim() || job.jobId;
  return (when + ' · ' + car).slice(0, 60);
}

/**
 * 「どの車？」のボタンが押された（BookingBot.gs handleBookingBotUpdate から）
 */
function handleTopicPhotoCallback_(cq) {
  var data = String((cq && cq.data) || '');
  if (data.indexOf(TOPIC_PHOTO_CB_PREFIX_) !== 0) return false;
  var cfg = getConfig();
  var msg = cq.message || {};
  var say = function(text) {
    try { answerCallbackQuery(BOT_TYPE.BOOKING, cq.id, { text: String(text).slice(0, 190) }); } catch (e) {}
  };
  var tell = function(text) {
    try { sendMessage(BOT_TYPE.BOOKING, cfg.adminGroupId, text, { message_thread_id: msg.message_thread_id }); } catch (e2) {}
  };
  var finish = function(text) {
    // ボタンを消して結果に書き換える（書き換えられない時はトピックへ新しく送る）
    try {
      var r = editMessageText(BOT_TYPE.BOOKING, cfg.adminGroupId, msg.message_id, text, { reply_markup: { inline_keyboard: [] } });
      if (r && r.ok === false) throw new Error('edit failed');
    } catch (e) {
      try { sendMessage(BOT_TYPE.BOOKING, cfg.adminGroupId, text, { message_thread_id: msg.message_thread_id }); } catch (e2) {}
    }
  };
  try {
    // ボタンのデータ = ph:<ジョブID>:<お客さんのチャットID>（2026-12-03〜・General に出す）
    //                 ph:<ジョブID>（それより前・お客さんのトピックに出ていたボタン）
    var parts = data.slice(TOPIC_PHOTO_CB_PREFIX_.length).split(':');
    var jobId = parts[0];
    var custChatId = parts[1] || '';
    if (!msg.chat || String(msg.chat.id) !== String(cfg.adminGroupId) || !(custChatId || msg.message_thread_id)) {
      say('Not available here.');
      return true;
    }
    if (custChatId && !/^\d+$/.test(custChatId)) { say('Bad data.'); return true; }
    var customer = custChatId
      ? (findCustomerRow(custChatId) ? { chatId: custChatId } : null)
      : findCustomerByThreadId(msg.message_thread_id);
    if (!customer) { say('お客さんが見つかりません / Customer not found.'); return true; }
    if (!/^JOB-[0-9]{8}-[0-9]{3,}$/.test(jobId)) { say('Bad data.'); return true; }

    // 二重押しで2回送らない
    var cache = CacheService.getScriptCache();
    var key = 'phsend:' + jobId;
    var failKey = 'phfail:' + jobId;   // 前に押して1枚も送れなかった印（この時だけ、結び付いたあとでも同じお客さんへやり直せる）
    if (cache.get(key)) { say('送信中です / Sending…'); return true; }
    cache.put(key, '1', 180);

    var rows = findJobsRowsByColumn_('ジョブID', jobId);
    if (rows.length === 0) { cache.remove(key); say('作業が見つかりません / Job not found.'); return true; }
    if (!topicPhotoEligible_({ jobId: jobId, rows: rows }, new Date(), cache.get(failKey) ? customer.chatId : '')) {
      cache.remove(key);
      say('この作業は送れません（もう送ってあるか、対象外です）');
      finish('⚠️ この作業は送れません（もう別のお客さんに送ってあるか、対象外の作業です）\nThis job cannot be sent.');
      return true;
    }
    say('送ります… / Sending…');
    ensureJobsLinkColumns_();
    var res = linkJobRowsToCustomer_(rows, customer.chatId, 'topic');
    var car = String(topicPhotoMerge_({ rows: rows })['車種'] || jobId);
    var sentAny = (res.before + res.after) > 0;
    if (!sentAny) {
      // ボタンは残す（少し待って同じボタンをもう一度押せる）
      cache.put(failKey, '1', 3600);
      cache.remove(key);
      tell('⚠️ 写真を送れませんでした: ' + car + '（' + jobId + '）→ お客さん ' + customer.chatId + '\n少し待って、さっきの同じボタンをもう一度押してください。\nCould not send the photos. Please press the same button again.');
      return true;
    }
    cache.remove(failKey);
    finish('✅ 写真をお客さんに送りました\n' +
      '🚗 ' + car + '（' + jobId + '）\n' +
      '📸 Before ' + res.before + '枚 / After ' + res.after + '枚' +
      (res.paid > 0 ? '\n💵 支払いのご案内も送りました: ' + res.paid + '$' : '') +
      '\n次からは、現場アプリでナンバーを打つとこのお客さんが候補に出ます。\nPhotos sent to the customer.');
  } catch (err) {
    Logger.log('❌ handleTopicPhotoCallback_: ' + err + ' stack=' + (err.stack || ''));
    say('Error');
  }
  return true;
}
