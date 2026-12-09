/**
 * InventoryTopic.gs — 管理グループの「📦 在庫」トピック（2026-12-09 Daisuke 指示）
 *
 * Daisuke「勤務管理グループに、Bot でトピック『📦 在庫』を作って。棚卸しの通知は日報ではなく在庫トピックへ」
 *
 *   setupInventoryTopic() … GAS エディタで1回実行する。
 *     1) Script Properties の ADMIN_INVENTORY_THREAD_ID に番号があれば、そのトピックが本当にあるかを
 *        editForumTopic（同じ名前のまま）で確かめて使う（作らない）。
 *        ※ Telegram の Bot API にはトピックの一覧を取る方法が無い。手で作った「📦 在庫」があるときは、
 *          その番号を ADMIN_INVENTORY_THREAD_ID に入れてから実行すると、作らずにその番号を使う。
 *     2) 番号が無ければ createForumTopic で「📦 在庫」を作り、返ってきた message_thread_id を保存する。
 *     3) Bot に「トピックの管理」の権限が無くて作れないときは、作らずにログにそう出して終わる。
 *
 *   inventoryThreadId_() … 棚卸しの通知の送り先。在庫トピックが未設定の間だけ日報トピックへ（通知を落とさない）。
 */

var INV_TOPIC_NAME_ = '📦 在庫';
var INV_TOPIC_PROP_ = 'ADMIN_INVENTORY_THREAD_ID';

/** 棚卸しの通知の送り先トピック（在庫 → 未設定なら日報） */
function inventoryThreadId_() {
  var own = String(PropertiesService.getScriptProperties().getProperty(INV_TOPIC_PROP_) || '').trim();
  if (/^\d+$/.test(own)) return Number(own);
  var cfg = getConfig();
  return cfg.adminDailyReportThreadId ? Number(cfg.adminDailyReportThreadId) : null;
}

function invTopicRightsError_(res) {
  var d = String((res && (res.description || res.error)) || '');
  return /not enough rights|CHAT_ADMIN_REQUIRED|rights to manage|can_manage_topics/i.test(d);
}

/**
 * 「📦 在庫」トピックを用意する（GAS エディタで手動実行）
 * @return {{ok:boolean, status:string, threadId?:number, message:string}}
 */
function setupInventoryTopic() {
  var cfg = getConfig();
  var props = PropertiesService.getScriptProperties();
  var out;
  var existing = String(props.getProperty(INV_TOPIC_PROP_) || '').trim();

  if (existing) {
    if (!/^\d+$/.test(existing)) {
      out = { ok: false, status: 'bad_property', message: '❌ ' + INV_TOPIC_PROP_ + ' が数字ではありません（' + existing + '）。直してから実行してください' };
      Logger.log(out.message);
      return out;
    }
    var chk = callTelegramApi(BOT_TYPE.INTERNAL, 'editForumTopic', {
      chat_id: cfg.adminGroupId, message_thread_id: Number(existing), name: INV_TOPIC_NAME_
    });
    var desc = String((chk && chk.description) || '');
    if ((chk && chk.ok) || /TOPIC_NOT_MODIFIED/i.test(desc)) {
      out = { ok: true, status: 'existing', threadId: Number(existing), message: '✅ 在庫トピックはもうあります（番号 ' + existing + '）。作らずにこの番号を使います' };
    } else if (invTopicRightsError_(chk)) {
      out = { ok: false, status: 'no_rights', threadId: Number(existing), message: '⚠️ Bot に「トピックの管理」の権限が無く、番号 ' + existing + ' のトピックを確かめられません。番号はそのまま使います' };
    } else {
      out = { ok: false, status: 'not_found', message: '❌ 番号 ' + existing + ' のトピックが見つかりません（' + desc + '）。' + INV_TOPIC_PROP_ + ' を消すか正しい番号に直してから、もう一度実行してください（新しくは作っていません）' };
    }
    Logger.log(out.message);
    return out;
  }

  var res = callTelegramApi(BOT_TYPE.INTERNAL, 'createForumTopic', { chat_id: cfg.adminGroupId, name: INV_TOPIC_NAME_ });
  if (res && res.ok && res.result && res.result.message_thread_id) {
    var id = Number(res.result.message_thread_id);
    props.setProperty(INV_TOPIC_PROP_, String(id));
    out = { ok: true, status: 'created', threadId: id, message: '✅ 在庫トピックを作りました（番号 ' + id + '）。' + INV_TOPIC_PROP_ + ' に保存しました' };
  } else if (invTopicRightsError_(res)) {
    out = { ok: false, status: 'no_rights', message: '⚠️ Bot に「トピックの管理」の権限が無いので作れませんでした（作っていません）。Telegram で権限を付けるか、手で作って番号を ' + INV_TOPIC_PROP_ + ' に入れてください' };
  } else {
    out = { ok: false, status: 'error', message: '❌ トピックを作れませんでした: ' + String((res && (res.description || res.error)) || '不明') };
  }
  Logger.log(out.message);
  return out;
}
