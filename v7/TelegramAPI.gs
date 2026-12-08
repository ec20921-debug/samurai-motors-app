/**
 * TelegramAPI.gs — Telegram Bot API ラッパー
 *
 * 【責務】
 *   Telegram API への HTTP 呼び出しを一元化する。
 *   各 Bot（予約Bot / 業務Bot）のトークンは botType で切り替える。
 *
 * 【設計方針】
 *   - エラーはログ出力のみ（呼び出し側でリトライ判断）
 *   - muteHttpExceptions: true で 4xx/5xx でも throw しない
 *   - 戻り値は Telegram API の JSON レスポンス（ok フィールドで成否判定）
 */

// ====== 共通ユーティリティ ======

/**
 * Telegram API を呼び出す共通関数
 *
 * @param {string} botType - BOT_TYPE.BOOKING or BOT_TYPE.FIELD
 * @param {string} method  - getMe / sendMessage 等のメソッド名
 * @param {Object} payload - POSTペイロード
 * @return {Object} Telegram API レスポンス（JSON パース済み）
 */
function callTelegramApi(botType, method, payload) {
  const token = getBotToken(botType);
  if (!token) {
    Logger.log('❌ callTelegramApi: トークン未登録 botType=' + botType);
    return { ok: false, error: 'NO_TOKEN' };
  }

  const url = 'https://api.telegram.org/bot' + token + '/' + method;
  // お客さんのトピックへの管理用の知らせは General へ（CustomerMirror.gs・2026-12-03）
  if (typeof custTopicRoute_ === 'function') custTopicRoute_(botType, payload);
  const options = {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };

  try {
    const res = UrlFetchApp.fetch(url, options);
    const code = res.getResponseCode();
    const body = res.getContentText();
    const data = JSON.parse(body);

    if (!data.ok) {
      Logger.log('⚠️ Telegram API ' + method + ' failed: code=' + code + ' body=' + body);
    }
    // お客さんへ送ったものを、そのお客さんのトピックへ写す（CustomerMirror.gs・2026-12-03）
    // 写し自身（copyMessages）と書き換え（editMessageText など）は対象外
    if (data.ok && payload && /^(send|copyMessage$|forwardMessage)/.test(method) && typeof custMirrorNote_ === 'function') {
      custMirrorNote_(payload.chat_id, data, botType);
    }
    return data;
  } catch (err) {
    Logger.log('❌ callTelegramApi error method=' + method + ' err=' + err);
    return { ok: false, error: String(err) };
  }
}

// ====== メッセージ送信 ======

/**
 * テキストメッセージ送信
 *
 * @param {string} botType
 * @param {string|number} chatId
 * @param {string} text
 * @param {Object} [options] - parse_mode / reply_markup / message_thread_id 等
 */
function sendMessage(botType, chatId, text, options) {
  const payload = Object.assign({
    chat_id: chatId,
    text: text
  }, options || {});
  return callTelegramApi(botType, 'sendMessage', payload);
}

/**
 * 写真1枚送信
 *
 * @param {string} botType
 * @param {string|number} chatId
 * @param {string} photo - file_id or URL
 * @param {Object} [options] - caption / message_thread_id 等
 */
function sendPhoto(botType, chatId, photo, options) {
  const payload = Object.assign({
    chat_id: chatId,
    photo: photo
  }, options || {});
  return callTelegramApi(botType, 'sendPhoto', payload);
}

/**
 * Drive ファイルから直接 sendPhoto(multipart upload)
 *
 * 用途: Drive で「バージョン管理」で差し替えられたファイルを即配信する。
 * URL 経由だと Drive のリダイレクト/権限問題で Telegram が拾えないため、
 * GAS 側で Blob を取得し multipart で Telegram にアップする。
 *
 * @param {string} botType - BOT_TYPE.BOOKING or BOT_TYPE.FIELD
 * @param {string|number} chatId
 * @param {string} driveFileId - Google Drive ファイル ID
 * @param {Object} [options] - caption / message_thread_id / parse_mode
 */
function sendPhotoFromDriveId(botType, chatId, driveFileId, options) {
  const cfg = getConfig();
  const token = (botType === BOT_TYPE.FIELD) ? cfg.fieldBotToken : cfg.bookingBotToken;
  if (!token) throw new Error('Bot token 未設定: ' + botType);

  const file = DriveApp.getFileById(driveFileId);
  const blob = file.getBlob();

  const payload = {
    chat_id: String(chatId),
    photo: blob
  };
  if (options && options.caption) payload.caption = options.caption;
  if (options && options.message_thread_id) payload.message_thread_id = options.message_thread_id;
  if (options && options.parse_mode) payload.parse_mode = options.parse_mode;
  if (typeof custTopicRoute_ === 'function') custTopicRoute_(botType, payload);

  const res = UrlFetchApp.fetch(
    'https://api.telegram.org/bot' + token + '/sendPhoto',
    {
      method: 'post',
      payload: payload,
      muteHttpExceptions: true
    }
  );
  const code = res.getResponseCode();
  if (code !== 200) {
    Logger.log('⚠️ sendPhotoFromDriveId HTTP ' + code + ': ' + res.getContentText().substring(0, 200));
  }
  const data = JSON.parse(res.getContentText());
  if (data.ok && typeof custMirrorNote_ === 'function') custMirrorNote_(chatId, data, botType);
  return data;
}

/**
 * Drive リンク or 外部URL から音声を送信する
 *
 * 用途: キャンペーン一斉送信でクメール語ボイスメッセージを添付する。
 * Drive 共有リンクは Blob を取得して multipart upload、外部URLはそのまま渡す。
 * Telegram の sendVoice は OGG/OPUS 専用のため、失敗時は sendAudio
 * (MP3/M4A 等の一般音声に対応)へ自動フォールバックする。
 *
 * @param {string} botType - BOT_TYPE.BOOKING or BOT_TYPE.FIELD
 * @param {string|number} chatId
 * @param {string} voiceUrl - Drive 共有リンク or 外部URL
 * @param {Object} [options] - message_thread_id
 * @return {Object} Telegram API レスポンス（ok フィールドで成否判定）
 */
function sendVoiceFromUrl(botType, chatId, voiceUrl, options) {
  if (!voiceUrl) return { ok: false, error: 'NO_URL' };
  const token = getBotToken(botType);
  if (!token) return { ok: false, error: 'NO_TOKEN' };

  // Drive リンク判定（?id=xxx / /file/d/xxx の両形式に対応）
  const driveMatch = voiceUrl.match(/[?&]id=([a-zA-Z0-9_-]+)|\/file\/d\/([a-zA-Z0-9_-]+)/);
  const driveFileId = driveMatch ? (driveMatch[1] || driveMatch[2]) : '';

  function buildMedia() {
    if (!driveFileId) return voiceUrl; // 外部URLはそのまま
    try {
      return DriveApp.getFileById(driveFileId).getBlob();
    } catch (err) {
      Logger.log('⚠️ sendVoiceFromUrl: Drive 取得失敗 fileId=' + driveFileId + ' err=' + err);
      return null;
    }
  }

  // sendVoice(OGG/OPUS) → sendAudio(一般音声) の順でフォールバック
  const methods = [['sendVoice', 'voice'], ['sendAudio', 'audio']];
  let last = null;
  for (let i = 0; i < methods.length; i++) {
    const media = buildMedia(); // Blob は消費されるため毎回取得し直す
    if (media === null) return { ok: false, error: 'DRIVE_FETCH_FAILED' };

    const payload = { chat_id: String(chatId) };
    payload[methods[i][1]] = media;
    if (options && options.message_thread_id) {
      payload.message_thread_id = String(options.message_thread_id);
    }
    if (typeof custTopicRoute_ === 'function') custTopicRoute_(botType, payload);
    try {
      const res = UrlFetchApp.fetch(
        'https://api.telegram.org/bot' + token + '/' + methods[i][0],
        { method: 'post', payload: payload, muteHttpExceptions: true }
      );
      const data = JSON.parse(res.getContentText());
      if (data.ok) {
        if (typeof custMirrorNote_ === 'function') custMirrorNote_(chatId, data, botType);
        return data;
      }
      last = data;
      Logger.log('⚠️ ' + methods[i][0] + ' failed: ' + res.getContentText().substring(0, 200));
    } catch (err) {
      last = { ok: false, error: String(err) };
      Logger.log('❌ ' + methods[i][0] + ' error: ' + err);
    }
  }
  return last || { ok: false, error: 'voice send failed' };
}

/**
 * Drive リンク or 外部URL から動画を送信する
 *
 * 用途: キャンペーン一斉送信で before/after 動画やプロモ動画を添付する。
 * Drive 共有リンクは Blob を取得して multipart upload、外部URLはそのまま渡す。
 *
 * ⚠️ Telegram Bot のアップロード上限は 50MB。これを超える動画は送れないため、
 *    配信用に短く・低解像度に圧縮しておくこと（呼び出し側でサイズ警告を出す想定）。
 *
 * @param {string} botType - BOT_TYPE.BOOKING or BOT_TYPE.FIELD
 * @param {string|number} chatId
 * @param {string} videoUrl - Drive 共有リンク or 外部URL
 * @param {Object} [options] - caption / message_thread_id
 * @return {Object} Telegram API レスポンス（ok フィールドで成否判定）
 */
function sendVideoFromUrl(botType, chatId, videoUrl, options) {
  if (!videoUrl) return { ok: false, error: 'NO_URL' };
  const token = getBotToken(botType);
  if (!token) return { ok: false, error: 'NO_TOKEN' };

  // Drive リンク判定（?id=xxx / /file/d/xxx の両形式に対応）
  const driveMatch = videoUrl.match(/[?&]id=([a-zA-Z0-9_-]+)|\/file\/d\/([a-zA-Z0-9_-]+)/);
  const driveFileId = driveMatch ? (driveMatch[1] || driveMatch[2]) : '';

  const payload = { chat_id: String(chatId), supports_streaming: true };
  if (driveFileId) {
    try {
      payload.video = DriveApp.getFileById(driveFileId).getBlob();
    } catch (err) {
      Logger.log('⚠️ sendVideoFromUrl: Drive 取得失敗 fileId=' + driveFileId + ' err=' + err);
      return { ok: false, error: 'DRIVE_FETCH_FAILED: ' + err };
    }
  } else {
    payload.video = videoUrl; // 外部URLはそのまま（Telegram が取得）
  }
  if (options && options.caption) payload.caption = options.caption;
  if (options && options.message_thread_id) payload.message_thread_id = String(options.message_thread_id);
  if (typeof custTopicRoute_ === 'function') custTopicRoute_(botType, payload);

  try {
    const res = UrlFetchApp.fetch(
      'https://api.telegram.org/bot' + token + '/sendVideo',
      { method: 'post', payload: payload, muteHttpExceptions: true }
    );
    const data = JSON.parse(res.getContentText());
    if (!data.ok) {
      Logger.log('⚠️ sendVideo failed: ' + res.getContentText().substring(0, 300));
    } else if (typeof custMirrorNote_ === 'function') {
      custMirrorNote_(chatId, data, botType);
    }
    return data;
  } catch (err) {
    Logger.log('❌ sendVideoFromUrl error: ' + err);
    return { ok: false, error: String(err) };
  }
}

/**
 * 複数写真をまとめて送信（アルバム形式）
 *
 * @param {string} botType
 * @param {string|number} chatId
 * @param {Array<Object>} media - [{type:'photo', media: file_id_or_url, caption?: string}, ...]
 * @param {Object} [options]
 */
function sendMediaGroup(botType, chatId, media, options) {
  const payload = Object.assign({
    chat_id: chatId,
    media: media
  }, options || {});
  return callTelegramApi(botType, 'sendMediaGroup', payload);
}

/**
 * メッセージ編集（テキスト）
 */
function editMessageText(botType, chatId, messageId, text, options) {
  const payload = Object.assign({
    chat_id: chatId,
    message_id: messageId,
    text: text
  }, options || {});
  return callTelegramApi(botType, 'editMessageText', payload);
}

/**
 * メッセージ転送
 */
function forwardMessage(botType, chatId, fromChatId, messageId, options) {
  const payload = Object.assign({
    chat_id: chatId,
    from_chat_id: fromChatId,
    message_id: messageId
  }, options || {});
  return callTelegramApi(botType, 'forwardMessage', payload);
}

// ====== コールバック ======

function answerCallbackQuery(botType, callbackQueryId, options) {
  const payload = Object.assign({
    callback_query_id: callbackQueryId
  }, options || {});
  return callTelegramApi(botType, 'answerCallbackQuery', payload);
}

// ====== フォーラムトピック ======

/**
 * フォーラムトピック作成
 *
 * @param {string} botType
 * @param {string|number} chatId - 管理グループの chat_id
 * @param {string} name - トピック名
 * @param {Object} [options] - icon_color / icon_custom_emoji_id
 */
function createForumTopic(botType, chatId, name, options) {
  const payload = Object.assign({
    chat_id: chatId,
    name: name
  }, options || {});
  return callTelegramApi(botType, 'createForumTopic', payload);
}

/**
 * フォーラムトピック名編集
 */
function editForumTopic(botType, chatId, messageThreadId, options) {
  const payload = Object.assign({
    chat_id: chatId,
    message_thread_id: messageThreadId
  }, options || {});
  return callTelegramApi(botType, 'editForumTopic', payload);
}

/**
 * フォーラムトピックをクローズ
 */
function closeForumTopic(botType, chatId, messageThreadId) {
  return callTelegramApi(botType, 'closeForumTopic', {
    chat_id: chatId,
    message_thread_id: messageThreadId
  });
}

// ====== ファイル取得 ======

/**
 * file_id から Telegram 上のファイル情報を取得し、ダウンロード URL を返す
 *
 * @param {string} botType
 * @param {string} fileId
 * @return {{ok: boolean, url?: string, filePath?: string, error?: string}}
 */
function getFileUrl(botType, fileId) {
  const res = callTelegramApi(botType, 'getFile', { file_id: fileId });
  if (!res.ok || !res.result || !res.result.file_path) {
    return { ok: false, error: 'GET_FILE_FAILED' };
  }
  const token = getBotToken(botType);
  const url = 'https://api.telegram.org/file/bot' + token + '/' + res.result.file_path;
  return { ok: true, url: url, filePath: res.result.file_path };
}

/**
 * file_id のファイルを Blob として取得（Drive 保存用）
 *
 * @param {string} botType
 * @param {string} fileId
 * @return {{ok: boolean, blob?: Blob, error?: string}}
 */
function fetchTelegramFile(botType, fileId) {
  const info = getFileUrl(botType, fileId);
  if (!info.ok) return info;
  try {
    const res = UrlFetchApp.fetch(info.url, { muteHttpExceptions: true });
    return { ok: true, blob: res.getBlob() };
  } catch (err) {
    Logger.log('❌ fetchTelegramFile error: ' + err);
    return { ok: false, error: String(err) };
  }
}

// ====== Polling（Long/Short poll） ======

/**
 * getUpdates で保留中の update を取得する（Polling方式）
 *
 * @param {string} botType
 * @param {number} offset - 取得開始する update_id（前回最大 update_id + 1）
 * @param {Object} [options] - { limit, timeout, allowed_updates }
 */
function getUpdates(botType, offset, options) {
  const payload = Object.assign({
    offset: offset || 0,
    limit: 100,
    timeout: 0  // GAS は long-poll と相性悪いので short-poll 固定
  }, options || {});
  return callTelegramApi(botType, 'getUpdates', payload);
}

// ====== チャットメニューボタン（ミニアプリ直起動） ======

/**
 * Bot 左下の「メニューボタン」を設定する
 * chatId を省略するとデフォルト（全ユーザー共通）として登録される
 *
 * @param {string} botType
 * @param {Object} menuButton - {type:'web_app', text, web_app:{url}} or {type:'commands'} or {type:'default'}
 * @param {string|number} [chatId] - 個別ユーザー限定時のみ
 */
function setChatMenuButton(botType, menuButton, chatId) {
  const payload = { menu_button: menuButton };
  if (chatId) payload.chat_id = chatId;
  return callTelegramApi(botType, 'setChatMenuButton', payload);
}

// ====== Webhook 管理 ======

function setWebhook(botType, url) {
  return callTelegramApi(botType, 'setWebhook', { url: url });
}

function getWebhookInfo(botType) {
  return callTelegramApi(botType, 'getWebhookInfo', {});
}

function deleteWebhook(botType) {
  return callTelegramApi(botType, 'deleteWebhook', {});
}
