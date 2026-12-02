/**
 * CustomerMirror.gs — お客さんの画面に届いた内容を、管理グループのそのお客さんのトピックにも出す
 *
 * 【背景】2026-12-02 Daisuke 指示
 *   予約Bot がお客さんへ送った写真や文は、お客さんとBot の個別チャットにしか出ない。
 *   管理側からは「お客さんの画面に何が出ているか」が分からなかった（/photo で送った写真が見えない）。
 *   → 送ったものを、そのお客さんのトピックへ同じ形でコピーする。
 *
 * 【使い方】
 *   custMirrorBegin_(chatId);          … ここからお客さんへ送ったものを覚える
 *   （sendMessage / sendPhotoAlbum などで普通に送る）
 *   custMirrorFlush_('作業開始');       … 覚えた分をトピックへコピーして終わる
 *
 * 【守ること】
 *   - お客さんへの送信そのものは変えない（失敗しても、遅れても、お客さんへの送信には影響させない）
 *   - トピックをまだ持たないお客さんには何もしない（General には流さない）
 *   - コピーは Telegram の copyMessages を使う（写真を作り直さない＝お客さんの画面と同じ並び）
 */

var CUST_MIRROR_STATE_ = null;   // { chatId: string, ids: number[] }

/** ここから、このお客さんへ送ったメッセージの番号を覚える */
function custMirrorBegin_(chatId) {
  CUST_MIRROR_STATE_ = chatId ? { chatId: String(chatId), ids: [] } : null;
}

/** 送信の応答から番号を拾う（TelegramAPI.gs / JobManager.gs の送信の直後に呼ばれる。覚えていない時は何もしない） */
function custMirrorNote_(chatId, res) {
  try {
    var st = CUST_MIRROR_STATE_;
    if (!st || String(chatId) !== st.chatId || !res || !res.ok || !res.result) return;
    var list = Array.isArray(res.result) ? res.result : [res.result];
    for (var i = 0; i < list.length; i++) {
      var id = list[i] && Number(list[i].message_id);
      if (id > 0 && st.ids.indexOf(id) < 0) st.ids.push(id);
    }
  } catch (e) { /* 覚えるのに失敗しても送信は止めない */ }
}

/**
 * 覚えた分を、お客さんのトピックへコピーして終わる
 * @param {string} label - 何の送信か（作業開始 / 作業完了 / 写真の追い送り）
 * @return {number} コピーを頼んだ件数（0 = 何もしなかった）
 */
function custMirrorFlush_(label) {
  var st = CUST_MIRROR_STATE_;
  CUST_MIRROR_STATE_ = null;
  try {
    if (!st || st.ids.length === 0) return 0;
    var row = findCustomerRow(st.chatId);
    var threadId = row && row.data['トピックID'];
    if (!threadId) return 0;
    var cfg = getConfig();
    var ids = st.ids.slice().sort(function(a, b) { return a - b; }).slice(0, 100);
    var head = sendMessage(BOT_TYPE.BOOKING, cfg.adminGroupId,
      '📤 お客さんの画面に届いた内容（' + String(label || '') + '）↓\nSent to the customer ↓',
      { message_thread_id: threadId, disable_notification: true });
    if (!head || !head.ok) {
      Logger.log('⚠️ custMirrorFlush_: トピックへ出せませんでした chat=' + st.chatId + ' ' + JSON.stringify(head || {}).slice(0, 200));
      return 0;
    }
    var res = callTelegramApi(BOT_TYPE.BOOKING, 'copyMessages', {
      chat_id: cfg.adminGroupId,
      message_thread_id: threadId,
      from_chat_id: st.chatId,
      message_ids: ids,
      disable_notification: true
    });
    if (!res || !res.ok) {
      Logger.log('⚠️ custMirrorFlush_: コピー失敗 chat=' + st.chatId + ' ' + JSON.stringify(res || {}).slice(0, 200));
      try {
        sendMessage(BOT_TYPE.BOOKING, cfg.adminGroupId,
          '⚠️ お客さんへは送りましたが、ここへの写しを出せませんでした（' + ids.length + '件）',
          { message_thread_id: threadId, disable_notification: true });
      } catch (e2) {}
      return 0;
    }
    return ids.length;
  } catch (e) {
    Logger.log('⚠️ custMirrorFlush_: ' + e);
    return 0;
  }
}
