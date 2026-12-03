/**
 * CustomerMirror.gs — お客さんのトピック ＝ お客さんのスマホと同じ中身
 *
 * 【背景】2026-12-02 → 2026-12-03 Daisuke 指示
 *   12/02: 予約Bot がお客さんへ送ったものを、管理グループのそのお客さんのトピックにも出す（写し）。
 *   12/03: 「#（General）に日本語が届くだけでいい。お客さんのとこを押したら、お客さんに通知されたのと
 *          同じものにして欲しい」→ 次の2つのルールにした。
 *
 * 【ルール】
 *   ① 予約Bot がお客さん（1対1のチャット）へ送ったものは、送れたその場で、そのお客さんのトピックへ
 *      Telegram の copyMessages で写す（見出しは付けない＝お客さんの画面と同じ並び・同じ中身）。
 *      写真のアルバムはアルバムのまま。ボタンは写らない（押し間違いが起きない）。
 *   ② 管理グループのお客さんのトピックへ予約Bot が出そうとした管理用の知らせ（日本語）は、
 *      トピックではなく General へ出す。誰の件か分かるよう、本文に名前が無ければ先頭に
 *      「👤 名前 (チャットID)」を付ける。
 *   トピックに残るのは ①の写し と、お客さんが送ってきたもの（CustomerChat.gs が keepTopic で送る）、
 *   スタッフがトピックで返信した文（スタッフ本人の投稿）だけ。
 *
 * 【例外】
 *   - キャンペーンの一斉配信（Campaign.gs の deliverCampaign_）は写さない
 *     （数百人へ一度に送るため、写しを足すと GAS の6分制限を越えるおそれ）。
 *   - お客さんへ送ったあとに Bot が文を書き換えた分（editMessageText）は、写しには反映されない。
 *   - トピックをまだ持たないお客さんは写さない（General にも流さない）。
 *
 * 【守ること】
 *   - お客さんへの送信そのものは変えない（写しに失敗しても、お客さんへの送信には影響させない）
 *   - お客さんのトピックかどうか分からない時（シートの読み取り失敗など）は、今までどおりトピックへ出す
 */

var CUST_MIRROR_PAUSED_ = false;   // キャンペーン一斉配信の間だけ true
var CUST_MIRROR_CACHE_SEC_ = 300;  // チャットID ⇔ トピックID の控え（5分）

/** キャンペーン一斉配信の間は写さない（Campaign.gs から呼ぶ） */
function custMirrorPause_(on) {
  CUST_MIRROR_PAUSED_ = !!on;
}

/** 予約Bot の1対1のチャット（お客さん）か。グループ・チャンネルは ID が負の数 */
function custIsPrivateChat_(chatId) {
  return /^\d+$/.test(String(chatId || ''));
}

function custCache_() {
  try { return (typeof CacheService !== 'undefined') ? CacheService.getScriptCache() : null; } catch (e) { return null; }
}

/** お客さんのチャットID → トピックID（無ければ ''）。fresh=true で控えを使わない */
function custTopicOfChat_(chatId, fresh) {
  var key = 'cmt_' + chatId;
  var cache = custCache_();
  if (cache && !fresh) {
    var hit = cache.get(key);
    if (hit) return hit;
  }
  var row = findCustomerRow(chatId);
  var thread = row && row.data['トピックID'] ? String(row.data['トピックID']) : '';
  // 「トピック無し」は控えない（初めてのお客さんは、このすぐあとにトピックが出来ることがある）
  if (cache && thread) { try { cache.put(key, thread, CUST_MIRROR_CACHE_SEC_); } catch (e) {} }
  return thread;
}

/**
 * トピックID → お客さん { chatId, name }（お客さんのトピックでなければ null）
 * 読み取りに失敗したら例外を投げる（呼び出し側は「分からない＝今までどおり」にする）
 */
function custOfTopic_(threadId) {
  var key = 'ctn_' + threadId;
  var cache = custCache_();
  if (cache) {
    var hit = cache.get(key);
    if (hit !== null && hit !== undefined) return hit === '-' ? null : JSON.parse(hit);
  }
  var c = findCustomerByThreadId(threadId);
  var val = null;
  if (c) {
    var d = c.customerData || {};
    var name = String(d['氏名'] || '').trim() || (d['ユーザー名'] ? '@' + d['ユーザー名'] : '') || ('User_' + c.chatId);
    val = { chatId: String(c.chatId), name: name };
  }
  if (cache) { try { cache.put(key, val ? JSON.stringify(val) : '-', CUST_MIRROR_CACHE_SEC_); } catch (e) {} }
  return val;
}

// ====== ① お客さんへ送ったものをトピックへ写す ======

/**
 * 送信が通った直後に呼ばれる（TelegramAPI.gs / JobManager.gs。文の書き換え editMessageText などは呼ばない）。お客さん宛てなら、そのトピックへ写す。
 * @param {string|number} chatId - 送った先
 * @param {Object} res - Telegram の応答（result が1件 or 配列）
 * @param {string} botType - 予約Bot の送信だけ写す（業務Bot のチャットの番号は予約Bot からは写せない）
 * @return {number} 写した件数（0 = 何もしなかった）
 */
function custMirrorNote_(chatId, res, botType) {
  try {
    if (typeof BOT_TYPE !== 'undefined' && botType !== BOT_TYPE.BOOKING) return 0;
    if (CUST_MIRROR_PAUSED_ || !custIsPrivateChat_(chatId) || !res || !res.ok || !res.result) return 0;
    var list = Array.isArray(res.result) ? res.result : [res.result];
    var ids = [];
    for (var i = 0; i < list.length; i++) {
      var id = list[i] && Number(list[i].message_id);
      if (id > 0 && ids.indexOf(id) < 0) ids.push(id);
    }
    if (ids.length === 0) return 0;
    ids.sort(function(a, b) { return a - b; });

    var thread = custTopicOfChat_(String(chatId), false);
    if (!thread) return 0;
    var r = custCopyToTopic_(String(chatId), thread, ids);
    if (!(r && r.ok)) {
      // 控えが古い（別の処理でトピックが作り直された）→ シートを読み直して1回だけやり直す
      var fresh = custTopicOfChat_(String(chatId), true);
      if (fresh && fresh !== thread) {
        thread = fresh;
        r = custCopyToTopic_(String(chatId), thread, ids);
      }
    }
    if (!(r && r.ok) && typeof isStaleThreadError_ === 'function' && isStaleThreadError_(r) &&
        typeof getOrCreateTopic === 'function') {
      // トピックが消されていた → 作り直して1回だけ写す（管理用の知らせは General に出るので、
      // トピックの作り直しはここと、お客さんからのメッセージの転送でしか起きない）
      var row = findCustomerRow(String(chatId));
      var d = (row && row.data) || {};
      var topic = getOrCreateTopic({
        chatId: String(chatId), firstName: String(d['氏名'] || ''), lastName: '', username: String(d['ユーザー名'] || '')
      }, thread);
      if (topic && topic.threadId) {
        thread = String(topic.threadId);
        var c = custCache_();
        if (c) { try { c.put('cmt_' + chatId, thread, CUST_MIRROR_CACHE_SEC_); } catch (e2) {} }
        r = custCopyToTopic_(String(chatId), thread, ids);
      }
    }
    if (!(r && r.ok)) {
      Logger.log('⚠️ custMirrorNote_: 写せませんでした chat=' + chatId + ' ' + JSON.stringify(r || {}).slice(0, 200));
      return 0;
    }
    return ids.length;
  } catch (e) {
    Logger.log('⚠️ custMirrorNote_: ' + e);   // 写しの失敗でお客さんへの送信は止めない
    return 0;
  }
}

function custCopyToTopic_(chatId, thread, ids) {
  var cfg = getConfig();
  return callTelegramApi(BOT_TYPE.BOOKING, 'copyMessages', {
    chat_id: cfg.adminGroupId,
    message_thread_id: thread,
    from_chat_id: chatId,
    message_ids: ids,
    disable_notification: true,
    _keepTopic: true
  });
}

// ====== ② 管理用の知らせは General へ ======

/**
 * 送信の直前に payload を整える（TelegramAPI.gs の callTelegramApi・写真のアップロード送信から呼ぶ）。
 *   - _keepTopic（会話・写し）はトピックのまま。印は消してから送る
 *   - 予約Bot が管理グループのお客さんのトピックへ出そうとした知らせ → トピックを外して General へ
 * payload をその場で書き換える。
 */
function custTopicRoute_(botType, payload) {
  if (!payload || typeof payload !== 'object') return payload;
  var keep = !!payload._keepTopic;
  if ('_keepTopic' in payload) delete payload._keepTopic;
  try {
    if (keep || !payload.message_thread_id) return payload;
    if (typeof BOT_TYPE !== 'undefined' && botType !== BOT_TYPE.BOOKING) return payload;
    var cfg = getConfig();
    if (String(payload.chat_id) !== String(cfg.adminGroupId)) return payload;
    var cust = custOfTopic_(String(payload.message_thread_id));
    if (!cust) return payload;   // お客さんのトピックではない → そのまま
    delete payload.message_thread_id;
    var name = cust.name;
    var pm = String(payload.parse_mode || '');
    if (pm === 'HTML') name = name.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    else if (pm) name = name.replace(/[_*\[\]()~`>#+\-=|{}.!\\]/g, '');   // Markdown 記号は外す
    var label = '👤 ' + name + ' (' + cust.chatId + ')';
    var field = (typeof payload.text === 'string') ? 'text' : (typeof payload.caption === 'string' && payload.caption ? 'caption' : '');
    if (field) {
      var t = payload[field];
      if (t.indexOf(cust.chatId) < 0 && t.indexOf(cust.name) < 0) {
        var limit = field === 'text' ? 4096 : 1024;
        var next = label + '\n' + t;
        if (next.length <= limit) payload[field] = next;
      }
    }
  } catch (e) {
    Logger.log('⚠️ custTopicRoute_: 判定できないので今までどおり送ります ' + e);
  }
  return payload;
}
