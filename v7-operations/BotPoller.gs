/**
 * BotPoller.gs — 勤務Bot ポーリング
 *
 * 【責務】
 *   Telegram getUpdates をポーリングし、受信した update を
 *   QueueManager.enqueueInternalUpdate() でキューに積む。
 *
 * 【設計方針】
 *   - Webhook ではなくポーリング方式（v7 と同じく運用シンプルさを優先）
 *   - 1分間隔トリガー `pollInternalBot` で実行
 *   - offset は ScriptProperties に保存（キー: poll_offset_internal）
 *   - 1回の実行で最大 100件まで取得（Telegram API 上限）
 */

/**
 * 勤務Bot のポーリング本体（1分トリガー想定）
 */
function pollInternalBot() {
  // 日報の 20:30 JST 定時送信チェック（1分トリガー起点・時刻窓外は即 return の軽量処理）
  try { maybeSendDailyReport_(); } catch (e) { Logger.log('❌ maybeSendDailyReport_: ' + e); }
  try { maybeSendInventoryReminder_(); } catch (e) { Logger.log('❌ maybeSendInventoryReminder_: ' + e); }   // 金曜16時の棚卸しリマインド（FieldInventory.gs・2026-12-08）
  // Run Kosal の会話記録（ドっちゃんの会話記録を原文のまま・3分おきに見て、書き終えた行をすぐ送る・FieldVoiceRelay.gs）
  try { maybeSendFieldVoiceRelay_(); } catch (e) { Logger.log('❌ maybeSendFieldVoiceRelay_: ' + e); }
  // SNS 週次レビュー（GSS「12_SNS週次」の未送信行を 毎週金曜 20:00〜20:29 JST に日報トピックへ・SnsWeeklyReport.gs）
  try { maybeSendSnsWeekly_(); } catch (e) { Logger.log('❌ maybeSendSnsWeekly_: ' + e); }
  // Facebook 週次レポート（GSS「13_FB週次レポート」の未送信行を、入った次の1分で日報トピックへ・SnsWeeklyReport.gs）
  try { maybeSendFbWeekly_(); } catch (e) { Logger.log('❌ maybeSendFbWeekly_: ' + e); }
  // 週次売上レポート（毎週土曜 20:30〜20:59 JST・今週の売上とサービス明細＋先週比・WeeklySalesReport.gs）
  try { maybeSendWeeklySalesReport_(); } catch (e) { Logger.log('❌ maybeSendWeeklySalesReport_: ' + e); }
  // 月次売上レポート（毎月1日 09:00〜09:29 JST・先月の売上とサービス明細＋その前の月との比較・WeeklySalesReport.gs）
  try { maybeSendMonthlySalesReport_(); } catch (e) { Logger.log('❌ maybeSendMonthlySalesReport_: ' + e); }
  // 教育アプリの記録を返す（毎日 21:00〜21:29 JST・スイッチ TRAINING_FEEDBACK_ON が '1' のときだけ・TrainingFeedback.gs）
  try { maybeSendTrainingFeedback_(); } catch (e) { Logger.log('❌ maybeSendTrainingFeedback_: ' + e); }
  // 学習のまとめ（毎朝 9:00〜9:29 JST・「学習」トピックへ・日本語アプリと NYUMON のきのうの分・StudyDigest.gs・2026-12-09）
  try { maybeSendStudyDigest_(); } catch (e) { Logger.log('❌ maybeSendStudyDigest_: ' + e); }
  // 夜の学習の通知（1人1日1通・毎晩 23:00〜23:29 プノンペン＝日本時間 翌1時・NYUMON・DOJO・日本語アプリをまとめて「学習」トピックへ・StudyNightly.gs・2026-12-12）
  // 旧「20分さわらなかったら1通」（TrainingDone.gs）は 2026-12-12 Daisuke 指示でやめた
  try { maybeSendStudyNightly_(); } catch (e) { Logger.log('❌ maybeSendStudyNightly_: ' + e); }
  // 営業フォロー（毎週月曜 9:00〜9:29 プノンペン・もう一度訪問する会社を「提携先」トピックへ・PartnerList.gs・2026-12-17）
  try { maybeSendFollowUp_(); } catch (e) { Logger.log('❌ maybeSendFollowUp_: ' + e); }

  const props = PropertiesService.getScriptProperties();
  const offsetKey = STORAGE_KEYS.POLL_OFFSET_PREFIX + BOT_TYPE.INTERNAL;
  const offset = parseInt(props.getProperty(offsetKey) || '0', 10);

  const res = getUpdates(BOT_TYPE.INTERNAL, offset);
  if (!res || !res.ok) {
    Logger.log('⚠️ pollInternalBot: getUpdates failed res=' + JSON.stringify(res));
    return;
  }

  const updates = res.result || [];
  if (updates.length === 0) return;

  let maxUpdateId = offset - 1;
  let enqueued = 0;

  updates.forEach(function(update) {
    try {
      enqueueInternalUpdate(update);
      enqueued++;
      if (update.update_id > maxUpdateId) maxUpdateId = update.update_id;
    } catch (err) {
      Logger.log('❌ enqueueInternalUpdate error update_id=' + update.update_id + ' err=' + err);
    }
  });

  // 次回オフセット = 今回最大 update_id + 1
  props.setProperty(offsetKey, String(maxUpdateId + 1));

  Logger.log('📡 pollInternalBot: 取得=' + updates.length + ' enqueued=' + enqueued + ' nextOffset=' + (maxUpdateId + 1));
}

/**
 * 1分トリガー一括セットアップ
 * - pollInternalBot       : 1分
 * - processInternalQueue  : 1分
 * - cleanupOldProcessedIds: 1時間
 */
function setupInternalBotTriggers() {
  // 既存の同名トリガーを削除
  const existing = ScriptApp.getProjectTriggers();
  existing.forEach(function(t) {
    const fn = t.getHandlerFunction();
    if (fn === 'pollInternalBot' || fn === 'processInternalQueue' || fn === 'cleanupOldProcessedIds') {
      ScriptApp.deleteTrigger(t);
    }
  });

  ScriptApp.newTrigger('pollInternalBot').timeBased().everyMinutes(1).create();
  ScriptApp.newTrigger('processInternalQueue').timeBased().everyMinutes(1).create();
  ScriptApp.newTrigger('cleanupOldProcessedIds').timeBased().everyHours(1).create();

  Logger.log('✅ 勤務Bot トリガー設定完了');
  Logger.log('  - pollInternalBot        : 1分');
  Logger.log('  - processInternalQueue   : 1分');
  Logger.log('  - cleanupOldProcessedIds : 1時間');
}

/**
 * 全トリガー削除（初期化・停止用）
 */
function removeInternalBotTriggers() {
  const existing = ScriptApp.getProjectTriggers();
  let removed = 0;
  existing.forEach(function(t) {
    const fn = t.getHandlerFunction();
    if (fn === 'pollInternalBot' || fn === 'processInternalQueue' || fn === 'cleanupOldProcessedIds') {
      ScriptApp.deleteTrigger(t);
      removed++;
    }
  });
  Logger.log('🧹 削除トリガー数: ' + removed);
}

/**
 * ポーリングオフセットをリセット（デバッグ用）
 * 使うと直近の update を再取得するので通常は使わない
 */
function resetInternalPollOffset() {
  const props = PropertiesService.getScriptProperties();
  const key = STORAGE_KEYS.POLL_OFFSET_PREFIX + BOT_TYPE.INTERNAL;
  props.deleteProperty(key);
  Logger.log('🧹 ' + key + ' を削除しました');
}
