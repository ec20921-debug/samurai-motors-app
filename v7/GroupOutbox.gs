/**
 * GroupOutbox.gs — 業務Bot が置いた案内を、予約Bot が個人の紹介者のグループへ送る（2026-12-19）
 *
 * 【流れ】v7-operations/GroupOutboxOps.gs が「グループへの送信待ち」タブに1行足す → ここが毎時（send24HoursFeedback に相乗り）送る。
 * 【守り】
 *   - 宛先はタブに書かない。shop_id から、今つながっているグループを引く（グループの番号が変わっても届く・よそへ送らない）
 *   - 個人提携の紹介者だけ。車屋・流入元の提携先には送らない
 *   - 送る前に「送信中」と書く。途中で止まった行は送り直さず、管理グループに知らせる（二重に送らない）
 *   - 5日より古い行は送らない（支払いは毎月10日まで。古い案内が急に届かないように）
 */
var GROUP_OUTBOX_SHEET_ = 'グループへの送信待ち';   // v7-operations/GroupOutboxOps.gs と同じ
var GROUP_OUTBOX_DAYS_ = 5;

/** @return {number} 今回送った数 */
function sendGroupOutbox_() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return 0;   // 次の毎時処理で送る
  var sent = 0, notes = [];
  try {
    var sheet = getSpreadsheet().getSheetByName(GROUP_OUTBOX_SHEET_);
    if (!sheet || sheet.getLastRow() < 2) return 0;
    var values = sheet.getDataRange().getValues(), col = {};
    values.shift().forEach(function(h, i) { col[String(h).trim()] = i; });
    var need = ['作成日時', 'shop_id', '店名', '本文', '状態', '送信日時', 'メモ'].filter(function(h) { return col[h] === undefined; });
    if (need.length) { Logger.log('⚠️ sendGroupOutbox_: 列がありません ' + need.join('・')); return 0; }
    values.forEach(function(r, i) {
      var state = String(r[col['状態']] || '').trim(), name = String(r[col['店名']] || r[col['shop_id']] || '');
      if (state !== '送信待ち' && state !== '送信中') return;
      var put = function(h, v) { sheet.getRange(i + 2, col[h] + 1).setValue(v); };
      var stop = function(s, why) { put('状態', s); put('メモ', why); notes.push('⚠️ ' + name + ' さんのグループへの案内: ' + why); };
      if (state === '送信中') return stop('要確認', '送る途中で止まりました。グループに届いたかを見てください（自動では送り直しません）');
      var at = new Date(r[col['作成日時']]).getTime(), text = String(r[col['本文']] || '');
      if (!(Date.now() - at < GROUP_OUTBOX_DAYS_ * 86400000)) return stop('止めた', '作ってから' + GROUP_OUTBOX_DAYS_ + '日を過ぎたので送っていません');
      var shopId = String(r[col['shop_id']] || '').trim();
      var link = findShopLinkByShopId_(shopId);
      var chatId = (link && String(link.obj['状態']) === '連携済') ? String(link.obj['グループchat_id'] || '') : '';
      if (!text || !chatId || !isIndividualPartnerShop_(shopId)) return stop('止めた', !text ? '文が空です' : !chatId ? 'グループがつながっていません' : '個人の紹介者と確かめられません');
      put('状態', '送信中'); SpreadsheetApp.flush();
      var res = sendMessage(BOT_TYPE.BOOKING, chatId, text);
      if (res && res.ok) { put('状態', '送信済み'); put('送信日時', new Date()); sent++; }
      else stop('要確認', '送れませんでした。グループに届いたかを見てください（自動では送り直しません）');
      SpreadsheetApp.flush();
    });
  } finally {
    lock.releaseLock();
  }
  if (notes.length) sendMessage(BOT_TYPE.BOOKING, getConfig().adminGroupId, notes.join('\n'));   // ロックの外で送る
  return sent;
}
