/**
 * CustomerNotifier.gs — 顧客 Touchpoint 自動配信
 *
 * 【責務】
 *   - A2: 予約 1 時間前に「もうすぐ伺います」リマインダーを顧客 Telegram に送信
 *   - A4: 作業完了から 24 時間後に「フィードバックお願い」メッセージを顧客に送信
 *
 * 【トリガー】
 *   - send1HourReminders        : 15 分間隔(/exec ベース)
 *   - send24HoursFeedback       : 1 時間間隔(/exec ベース)
 *
 * 【冪等性】
 *   - 各レコードの BOOKINGS 列「1h前リマインダー送信日時」「フィードバック送信日時」を
 *     見て、既送信ならスキップ。多重送信防止。
 *
 * 【依存】
 *   Setup_MenuV2.gs の ensureBookingCampaignColumnsV2_() で
 *   BOOKINGS シートに以下 2 列が追加されていること:
 *   - 1h前リマインダー送信日時
 *   - フィードバック送信日時
 */

// ============================================================
// A2: 1 時間前リマインダー
// ============================================================

/**
 * 直近 1 時間以内に予約が始まる顧客にリマインダーを送る。
 * 15 分間隔のトリガーで動かす想定。
 *
 * 配信条件:
 *   - 進行状態 = '予約確定'
 *   - 予約日 = 今日(Asia/Phnom_Penh)
 *   - 予約時刻 = 現在から 45 分後 〜 75 分後の範囲(15分トリガーの揺れを考慮)
 *   - 1h前リマインダー送信日時 = 空(未送信)
 */
function send1HourReminders() {
  const sheet = getSheet(SHEET_NAMES.BOOKINGS);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return;

  const headers = getHeaderMap(SHEET_NAMES.BOOKINGS);
  const reminderCol = headers['1h前リマインダー送信日時'];
  if (!reminderCol) {
    Logger.log('⚠️ send1HourReminders: 「1h前リマインダー送信日時」列が無い。migrateMenuV2() を再実行してください');
    return;
  }

  const tz = 'Asia/Phnom_Penh';
  const now = new Date();
  const todayStr = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  const lowerMs = now.getTime() + 45 * 60 * 1000;   // 45分後
  const upperMs = now.getTime() + 75 * 60 * 1000;   // 75分後

  // 2026-12-19: 自動実行の時間を減らす。先に「予約日」の列だけを読み、今日の予約がある行の範囲だけを全部の列で読む
  //   （15分ごとに予約タブの全行・全列を読まない）。範囲の外は「予約日が今日ではない」行だけ＝下の判定で必ず外れる行なので、
  //   リマインドが届く時刻・相手・文面は変わらない。今日の予約が1件も無ければ、ここで終わる
  const span = reminderTodaySpan_(sheet, headers['予約日'] || 1, lastRow, tz, todayStr);
  if (!span) return;
  const data = sheet.getRange(span.first, 1, span.last - span.first + 1, sheet.getLastColumn()).getValues();

  let sentCount = 0;
  data.forEach(function(row, idx) {
    const rowIndex = idx + span.first;
    const status   = String(row[(headers['進行状態'] || 1) - 1] || '');
    const dateStr  = formatBookingDateCell_(row[(headers['予約日'] || 1) - 1], tz);
    // 2026-05-20 fix: スプレッドシートの時刻セルが Date オブジェクト(1899-12-30 ベース)の
    // 可能性に対応。Date なら HH:mm に整形、文字列ならそのまま。
    const rawTime  = row[(headers['予約時刻'] || 1) - 1];
    const timeStr  = (rawTime instanceof Date)
      ? Utilities.formatDate(rawTime, tz, 'HH:mm')
      : String(rawTime || '').trim();
    const chatId   = String(row[(headers['チャットID'] || 1) - 1] || '');
    const reminderSent = row[reminderCol - 1];

    if (status !== '予約確定') return;
    if (dateStr !== todayStr) return;
    if (!timeStr) return;
    if (!chatId) return;
    if (reminderSent) return; // 既送信

    // 予約時刻のミリ秒
    const hm = timeStr.split(':');
    if (hm.length < 2) return;
    const hh = parseInt(hm[0], 10);
    const mm = parseInt(hm[1], 10);
    if (isNaN(hh) || isNaN(mm)) {
      Logger.log('⚠️ 1h reminder skip: invalid timeStr "' + timeStr + '" row=' + rowIndex);
      return;
    }
    const slotStart = parseDateTimePhnomPenh(dateStr, hh, mm);
    const slotMs = slotStart.getTime();
    if (isNaN(slotMs)) return;
    if (slotMs < lowerMs || slotMs > upperMs) return; // 範囲外

    // 場所情報
    const mapsUrl = String(row[(headers['マップリンク'] || 1) - 1] || '');
    const bookingId = String(row[(headers['予約ID'] || 1) - 1] || '');
    // 2026-05-20 add: serviceType を見て店舗/出張で文面を分岐
    const serviceType = String(row[(headers['サービスタイプ'] || 1) - 1] || '出張');
    const isInStore = (serviceType === '店舗');

    // 送信(店舗/出張で文面を分岐)
    const text = isInStore
      ? (
          '⏰ <b>Arrival reminder / កំពុងមកដល់</b>\n' +
          '━━━━━━━━━━━━━━━━\n' +
          '🏪 Your appointment is in about 1 hour at ' + timeStr + '\n' +
          '🏪 ការណាត់ជួបរបស់អ្នកនឹងចាប់ផ្តើមនៅម៉ោង ' + timeStr + '\n' +
          '━━━━━━━━━━━━━━━━\n' +
          '📋 Booking: ' + bookingId + '\n' +
          '📍 Please come to: Samurai Motors Office\n' +
          '   https://maps.app.goo.gl/wEHuqw2fry4QJQ5y6\n' +
          '━━━━━━━━━━━━━━━━\n' +
          '💡 Please drive safely on your way to our office.\n' +
          'សូមបើកបរដោយប្រុងប្រយ័ត្នពេលមកការិយាល័យ។\n' +
          '\n' +
          'See you soon! / ជួបនឹងពេលឆាប់ៗ!'
        )
      : (
          '⏰ <b>Arrival reminder / កំពុងមកដល់</b>\n' +
          '━━━━━━━━━━━━━━━━\n' +
          '🚗 Run Kosal will arrive in about 1 hour at ' + timeStr + '\n' +
          'Run Kosal នឹងមកដល់ប្រហែល 1 ម៉ោងទៀតនៅម៉ោង ' + timeStr + '\n' +
          '━━━━━━━━━━━━━━━━\n' +
          '📋 Booking: ' + bookingId + '\n' +
          (mapsUrl ? '📍 Location: ' + mapsUrl + '\n' : '') +
          '━━━━━━━━━━━━━━━━\n' +
          '💡 Please be ready a few minutes before arrival.\n' +
          'សូមត្រៀមរួចរាល់មុនពេលមកដល់ប្រហែលប៉ុន្មាននាទី។\n' +
          '\n' +
          'See you soon! / ជួបនឹងពេលឆាប់ៗ!'
        );

    try {
      sendMessage(BOT_TYPE.BOOKING, chatId, text, { parse_mode: 'HTML' });
      // 送信日時を記録
      sheet.getRange(rowIndex, reminderCol).setValue(new Date());
      sentCount++;
      Logger.log('✅ 1h reminder sent: ' + bookingId + ' chat=' + chatId);
    } catch (err) {
      Logger.log('❌ 1h reminder 失敗 ' + bookingId + ': ' + err);
    }
  });

  if (sentCount > 0) {
    Logger.log('📤 send1HourReminders: ' + sentCount + ' 件送信');
  }
}

// ============================================================
// A4: 完了後 24 時間フィードバック依頼
// ============================================================

/**
 * 作業完了から 24 時間経過した顧客にフィードバックを依頼。
 * 1 時間間隔のトリガーで動かす想定。
 *
 * 配信条件:
 *   - 進行状態 = '作業完了'
 *   - 完了日時 + 24h <= 現在(つまり 24h 以上経過)
 *   - フィードバック送信日時 = 空(未送信)
 *   - 完了から 7 日以内(古すぎるものは対象外、運用切り戻し時の暴走防止)
 */
function send24HoursFeedback() {
  // 本体（フィードバック送信）と相乗りの安全網シンクを分離し、
  // どちらかが失敗・早期 return してももう一方が必ず走るようにする
  try {
    send24HoursFeedbackCore_();
  } catch (e) {
    Logger.log('❌ send24HoursFeedbackCore_ error: ' + e);
  }
  // ── 手動ジョブ売上の毎時安全網シンク（2026-08-25 Incident 対策・相乗り実行）──
  // 登録済みの本トリガー（毎時）は常に最新 push コードで走るため、
  // 新規トリガー登録なしで即日有効化できる。シンクは重複キーで冪等。
  try {
    if (typeof syncMissingManualJobSales === 'function') syncMissingManualJobSales();
  } catch (e) {
    Logger.log('⚠️ syncMissingManualJobSales (相乗り) 失敗: ' + e);
  }
  // ── 店舗グループあいさつ文の安全網（2026-10-24・相乗り実行）── 最近連携して未送信の店にだけ送る
  try {
    if (typeof sendPendingShopGreetings === 'function') sendPendingShopGreetings();
  } catch (e) {
    Logger.log('⚠️ sendPendingShopGreetings (相乗り) 失敗: ' + e);
  }
  // ── 紹介元の付いた日（紹介の期限 12か月）を、日付の無い既存の紐付けに一括で付ける（2026-10-27・初回だけ・相乗り実行）──
  try {
    if (typeof ensureShopRefDatesMigrated_ === 'function') ensureShopRefDatesMigrated_();
  } catch (e) {
    Logger.log('⚠️ ensureShopRefDatesMigrated_ (相乗り) 失敗: ' + e);
  }
  // ── 個人提携の紹介者のグループへ、紹介のお礼と紹介料（2026-12-18・相乗り実行）── 売上の安全網シンクのあとに置く
  try {
    if (typeof sendPendingReferralThanks === 'function') sendPendingReferralThanks();
  } catch (e) {
    Logger.log('⚠️ sendPendingReferralThanks (相乗り) 失敗: ' + e);
  }
  // ── 業務Bot が置いた、個人の紹介者のグループへの案内（毎月1日の紹介料のお支払い・2026-12-19・相乗り実行）──
  try {
    if (typeof sendGroupOutbox_ === 'function') sendGroupOutbox_();
  } catch (e) {
    Logger.log('⚠️ sendGroupOutbox_ (相乗り) 失敗: ' + e);
  }
}

function send24HoursFeedbackCore_() {
  const sheet = getSheet(SHEET_NAMES.BOOKINGS);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return;

  const headers = getHeaderMap(SHEET_NAMES.BOOKINGS);
  const feedbackCol = headers['フィードバック送信日時'];
  if (!feedbackCol) {
    Logger.log('⚠️ send24HoursFeedback: 「フィードバック送信日時」列が無い。migrateMenuV2() を再実行してください');
    return;
  }

  const completedAtCol = headers['完了日時'] || headers['作業完了日時'] || headers['入金確認日時']; // フォールバック
  // 「完了日時」列が無い場合は予約日 +1 を完了と見なす(暫定)。
  // 厳密には JOBS シートを引くべきだが、まず簡易版で運用。

  const now = new Date();
  const nowMs = now.getTime();
  const cutoffMs24h = nowMs - 24 * 60 * 60 * 1000;     // 24h 経過の境界
  const cutoffMs7d  = nowMs - 7 * 24 * 60 * 60 * 1000; // 7 日経過の境界(対象外)

  const data = sheet.getRange(2, 1, lastRow - 1, sheet.getLastColumn()).getValues();

  let sentCount = 0;
  data.forEach(function(row, idx) {
    const rowIndex = idx + 2;
    const status   = String(row[(headers['進行状態'] || 1) - 1] || '');
    const chatId   = String(row[(headers['チャットID'] || 1) - 1] || '');
    const bookingId = String(row[(headers['予約ID'] || 1) - 1] || '');
    const feedbackSent = row[feedbackCol - 1];

    if (status !== '作業完了') return;
    if (!chatId) return;
    if (feedbackSent) return; // 既送信

    // 完了タイミング判定(完了日時が無ければ予約登録日時を代替に使う)
    let completedAt = null;
    if (completedAtCol) {
      const v = row[completedAtCol - 1];
      if (v instanceof Date) completedAt = v;
    }
    if (!completedAt) {
      const regV = row[(headers['予約登録日時'] || 1) - 1];
      if (regV instanceof Date) completedAt = regV;
    }
    if (!completedAt) return;

    const compMs = completedAt.getTime();
    if (compMs > cutoffMs24h) return;     // まだ 24h 経過してない
    if (compMs < cutoffMs7d)  return;     // 7 日以上経過は対象外(暴走防止)

    // 送信
    const text =
      '🙏 <b>How was your service? / សេវាកម្មយ៉ាងណាដែរ?</b>\n' +
      '━━━━━━━━━━━━━━━━\n' +
      'Thank you for choosing SAMURAI MOTORS.\n' +
      'We hope your car shines beautifully!\n' +
      '\n' +
      'សូមអរគុណដែលជ្រើសរើស SAMURAI MOTORS។\n' +
      'យើងសង្ឃឹមថាឡានរបស់អ្នកភ្លឺថ្លាល្អ!\n' +
      '━━━━━━━━━━━━━━━━\n' +
      '📋 ' + bookingId + '\n' +
      '\n' +
      '⭐ <b>Your feedback helps us improve:</b>\n' +
      'Please reply with: ⭐⭐⭐⭐⭐ (1-5 stars)\n' +
      'or share thoughts / photos with friends.\n' +
      '\n' +
      'សូមឆ្លើយតបជាមួយផ្កាយ ⭐ (1-5) ឬចែករំលែក រូបថត ឱ្យមិត្ត។\n' +
      '━━━━━━━━━━━━━━━━\n' +
      '🎁 Refer a friend → both get bonus rewards!\n' +
      '🎁 ណែនាំមិត្ត → ទាំងពីរនាក់ទទួលរង្វាន់!';

    try {
      sendMessage(BOT_TYPE.BOOKING, chatId, text, { parse_mode: 'HTML' });
      // 送信日時を記録
      sheet.getRange(rowIndex, feedbackCol).setValue(new Date());
      sentCount++;
      Logger.log('✅ 24h feedback sent: ' + bookingId + ' chat=' + chatId);
    } catch (err) {
      Logger.log('❌ 24h feedback 失敗 ' + bookingId + ': ' + err);
    }
  });

  if (sentCount > 0) {
    Logger.log('📤 send24HoursFeedback: ' + sentCount + ' 件送信');
  }
}

// ============================================================
// トリガーセットアップ
// ============================================================

/**
 * トリガーを一括設定(冪等)
 *  - send1HourReminders   → 15 分間隔
 *  - send24HoursFeedback  → 1 時間間隔
 *
 * 既存トリガーは削除してから再作成。
 */
function setupCustomerNotifierTriggers() {
  Logger.log('⏰ CustomerNotifier トリガー設定開始');

  // 既存トリガー削除
  const targets = ['send1HourReminders', 'send24HoursFeedback'];
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (targets.indexOf(t.getHandlerFunction()) >= 0) {
      ScriptApp.deleteTrigger(t);
    }
  });

  // 1 時間前リマインダー: 15分間隔
  ScriptApp.newTrigger('send1HourReminders')
    .timeBased().everyMinutes(15).create();
  Logger.log('  ✅ send1HourReminders: 15分間隔');

  // 完了後 24h フィードバック: 1時間間隔
  ScriptApp.newTrigger('send24HoursFeedback')
    .timeBased().everyHours(1).create();
  Logger.log('  ✅ send24HoursFeedback: 1時間間隔');

  Logger.log('✅ CustomerNotifier トリガー設定完了');
}

// ============================================================
// 内部ヘルパー
// ============================================================

/**
 * 「予約日」が今日の行の範囲（最初と最後の行番号）。1件も無ければ null（2026-12-19）
 * 列を1本だけ読む。日付の読み方は本体と同じ formatBookingDateCell_
 */
function reminderTodaySpan_(sheet, dateCol, lastRow, tz, todayStr) {
  const dates = sheet.getRange(2, dateCol, lastRow - 1, 1).getValues();
  let first = 0, last = 0;
  for (let i = 0; i < dates.length; i++) {
    if (formatBookingDateCell_(dates[i][0], tz) !== todayStr) continue;
    if (!first) first = i + 2;
    last = i + 2;
  }
  return first ? { first: first, last: last } : null;
}

/**
 * 予約日セルを 'yyyy-MM-dd' に正規化(Asia/Phnom_Penh)
 */
function formatBookingDateCell_(val, tz) {
  if (!val) return '';
  if (val instanceof Date) {
    return Utilities.formatDate(val, tz, 'yyyy-MM-dd');
  }
  return String(val).trim().substring(0, 10);
}
