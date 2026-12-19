/**
 * GroupOutboxOps.gs — 個人の紹介者のグループへの案内を、予約Bot に送ってもらう（2026-12-19）
 *
 * 【理由】グループに入っているのは予約Bot。業務Bot 側に予約Bot の鍵を置かないで済むように、
 *   文だけを v7 Database の「グループへの送信待ち」タブに置く。送るのは予約Bot（v7/GroupOutbox.gs・毎時）。
 *   列の名前と状態の言葉は v7/GroupOutbox.gs と同じ値にする（別 GAS プロジェクトのため複製）
 */
var GROUP_OUTBOX_SHEET_ = 'グループへの送信待ち';
var GROUP_OUTBOX_HEADERS_ = ['受付キー', '作成日時', 'shop_id', '店名', '本文', '状態', '送信日時', 'メモ'];

/** 送信待ちのタブ（無ければ作る） */
function groupOutboxSheet_() {
  var cfg = getConfig();
  if (!cfg.v7SpreadsheetId) throw new Error('V7_SPREADSHEET_ID 未設定');
  var ss = SpreadsheetApp.openById(cfg.v7SpreadsheetId);
  var sheet = ss.getSheetByName(GROUP_OUTBOX_SHEET_);
  if (!sheet) {
    sheet = ss.insertSheet(GROUP_OUTBOX_SHEET_);
    sheet.getRange(1, 1, 1, GROUP_OUTBOX_HEADERS_.length).setValues([GROUP_OUTBOX_HEADERS_]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/**
 * 案内を送信待ちに入れる。同じ受付キーは2回入れない
 * @return {boolean} 入った（または、もう入っている）か
 */
function queueGroupNotice_(key, shopId, shopName, text) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return false;
  try {
    var sheet = groupOutboxSheet_(), last = sheet.getLastRow();
    var keys = last < 2 ? [] : sheet.getRange(2, 1, last - 1, 1).getValues().map(function(r) { return String(r[0]); });
    if (keys.indexOf(key) >= 0) return true;
    sheet.appendRow([key, new Date(), shopId, shopName, text, '送信待ち', '', '']);
    SpreadsheetApp.flush();
    return true;
  } catch (err) {
    Logger.log('⚠️ queueGroupNotice_: ' + err);
    return false;
  } finally {
    lock.releaseLock();
  }
}
