/**
 * GroupLedger.gs — 顧客ごとの台帳・段階1「貯める」（2026-12-02）
 *
 * 【目的】Daisuke「各グループの内容を理解 → 顧客ごとの最新の状況がダッシュボードに流れる。属人的でなくなる」。
 *   提携店の Telegram グループに届く投稿（請求書・入金の控えの写真・やり取り）を、手で保存する代わりに貯める。
 *   ここは「貯める」だけ。読む（写真の読み取り・要約・入金の突き合わせ）と見せる（ダッシュボード）は次の段階。
 *
 * 【しくみ】
 *   1. 予約Bot に届いたグループの投稿（BookingBot.gs dispatchBookingMessage の「顧客DM以外」）→ ledgerCaptureGroupMessage_
 *      貯めてよいグループ（Supabase の表 ledger_groups）の投稿だけ、表 group_messages に書く
 *   2. 10分ごと（ledgerSaveFiles）: まだ写していない写真・ファイルを Telegram から取り出して Drive に写し、
 *      管理グループに「〇〇のグループに写真 N 枚」と1回知らせる
 *
 * 【貯めないもの】（安全側）
 *   - 設定（Script Properties）が揃っていない時は何もしない（今までどおり捨てる）
 *   - ledger_groups に行が無い・enabled でないグループ。一覧が読めない時も貯めない
 *   - shop_id が空の行・相手に「記録します」と伝えた日（told_partner_on）が空の行（伝えてから貯める）
 *   - 流入元（レジデンス等）の提携先のグループ（sourcePartnerState_）。一覧に入っていても貯めない
 *     ＝契約の関門を通るまで、コードでも止める。判定できない時（null・関数が無い）も貯めない
 *   - 管理グループ・個人の DM（呼び元が渡さない。ここでも確かめる）／ /register（連携コード入り・呼び元が先に処理）
 *   - 文字もファイルも無い投稿（メンバーの出入りなど）
 *
 * 【届く条件】Telegram の決まりで、Bot がそのグループの「管理者」でないと、ふつうの投稿と写真は届かない
 *   （プライバシーモード）。届かないグループでは、この処理は呼ばれないだけ（害はない）。docs/CUSTOMER_LEDGER.md
 *
 * 【設定】Script Properties（揃っていなければ仕組みごと止まる）
 *   SUPABASE_URL              https://<project>.supabase.co
 *   SUPABASE_SECRET_KEY       秘密の鍵（外に出さない）
 *   LEDGER_DRIVE_FOLDER_ID    写真を写す Drive のフォルダ（非公開）。無い間は表に貯めるだけで、写真は写さない
 *
 * 【失敗した時】表に書けなかった投稿は、Drive の同じフォルダの「_書き直し待ち」に1件1ファイルで残し、10分ごとの処理が書き直す
 *   （シートやログには本文を残さない）。Drive のフォルダが未設定・Drive にも書けない時は、その投稿は残らない（ログに件だけ出す）。
 *   一覧が読めなかった時は1分だけ「貯めない」を覚えて、投稿のたびに Supabase を待たない（予約Bot を遅くしない）。
 *   予約Bot のふだんの処理（/register・お客様の DM）は、ここが失敗しても止めない（呼び元が try で囲む）
 */

var LEDGER_LOG_ = '🗂 GroupLedger: ';
var LEDGER_GROUPS_CACHE_KEY_ = 'ledger_groups_v1';
var LEDGER_GROUPS_CACHE_SEC_ = 5 * 60;
var LEDGER_GROUPS_FAIL_SEC_ = 60;                // 一覧が読めなかった時に「貯めない」を覚える時間
var LEDGER_PENDING_FOLDER_ = '_書き直し待ち';
var LEDGER_PENDING_PER_RUN_ = 30;
var LEDGER_BAD_PREFIX_ = '不可_';
var LEDGER_FILES_PER_RUN_ = 20;                  // 1件あたり通信3〜4回・数秒 → 20件で1〜2分（6分の上限に余裕）
var LEDGER_MAX_FILE_BYTES_ = 20 * 1024 * 1024;   // Bot API の getFile は 20MB まで
var LEDGER_MAX_ATTEMPTS_ = 5;
var LEDGER_BODY_MAX_ = 4096;
var LEDGER_TZ_ = 'Asia/Phnom_Penh';

// ====== 設定と Supabase ======

/** 設定（揃っていなければ null = 仕組みを止める） */
function ledgerConfig_() {
  try {
    var p = PropertiesService.getScriptProperties();
    var url = String(p.getProperty('SUPABASE_URL') || '').trim().replace(/\/+$/, '');
    var sec = String(p.getProperty('SUPABASE_SECRET_KEY') || '').trim();
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url) || !sec) return null;
    return { url: url, sec: sec, folderId: String(p.getProperty('LEDGER_DRIVE_FOLDER_ID') || '').trim() };
  } catch (e) {
    Logger.log(LEDGER_LOG_ + 'config の読み取りに失敗');
    return null;
  }
}

/** Supabase REST を秘密の鍵で呼ぶ。{ ok, data, code }（例外は出さない。本文・例外の文はログに出さない） */
function ledgerSb_(cfg, method, path, body, prefer) {
  try {
    var headers = { apikey: cfg.sec };
    if (/^eyJ/.test(cfg.sec)) headers.Authorization = 'Bearer ' + cfg.sec;
    if (prefer) headers.Prefer = prefer;
    var opt = { method: method, headers: headers, muteHttpExceptions: true, contentType: 'application/json' };
    if (body !== undefined) opt.payload = JSON.stringify(body);
    var res = UrlFetchApp.fetch(cfg.url + path, opt);
    var code = res.getResponseCode();
    if (code < 200 || code >= 300) {
      Logger.log(LEDGER_LOG_ + method + ' ' + path.split('?')[0] + ' → ' + code);
      return { ok: false, data: null, code: code };
    }
    var data = null;
    if (method === 'get' || /return=representation/.test(prefer || '')) {
      try { data = JSON.parse(res.getContentText()); } catch (ignore) { return { ok: false, data: null, code: 0 }; }
    }
    return { ok: true, data: data, code: code };
  } catch (e) {
    Logger.log(LEDGER_LOG_ + method + ' ' + path.split('?')[0] + ' 通信の失敗');
    return { ok: false, data: null, code: 0 };
  }
}

/**
 * 貯めてよいグループ { chat_id文字列: { shopId, label } }（5分キャッシュ）。
 * 貯めてよい＝ enabled=true・shop_id あり・相手に伝えた日（told_partner_on）あり。
 * 読めない時は {}（＝貯めない）。読めなかったことは1分覚える（投稿のたびに Supabase を待たない）
 */
function ledgerGroups_(cfg) {
  var cache = null;
  try {
    cache = CacheService.getScriptCache();
    var hit = cache.get(LEDGER_GROUPS_CACHE_KEY_);
    if (hit) return JSON.parse(hit);
  } catch (ignore) {}
  var res = ledgerSb_(cfg, 'get', '/rest/v1/ledger_groups?enabled=eq.true&select=chat_id,shop_id,label,told_partner_on');
  var map = {}, sec = LEDGER_GROUPS_FAIL_SEC_;
  if (res.ok && Array.isArray(res.data)) {
    sec = LEDGER_GROUPS_CACHE_SEC_;
    res.data.forEach(function(r) {
      if (!r || r.chat_id == null || !(Number(r.chat_id) < 0)) return;   // グループの番号はマイナス
      if (!String(r.shop_id || '').trim() || !r.told_partner_on) return;
      map[String(r.chat_id)] = { shopId: String(r.shop_id).trim(), label: String(r.label || '') };
    });
  }
  try { if (cache) cache.put(LEDGER_GROUPS_CACHE_KEY_, JSON.stringify(map), sec); } catch (ignore) {}
  return map;
}

/** そのグループを貯めてよいか。貯めてよい時だけ { shopId, label }、それ以外は null */
function ledgerGroupFor_(cfg, chat) {
  if (!chat || chat.id == null) return null;
  if (chat.type === 'private') return null;
  try { if (String(chat.id) === String(getConfig().adminGroupId)) return null; } catch (e) { return null; }
  var g = ledgerGroups_(cfg)[String(chat.id)];
  if (!g || !g.shopId) return null;
  // 流入元（レジデンス等）の提携先は、一覧に入っていても貯めない。判定できない時（null・関数が無い）も貯めない
  if (typeof sourcePartnerState_ !== 'function' || sourcePartnerState_(g.shopId) !== false) {
    Logger.log(LEDGER_LOG_ + '流入元の提携先（または判定できない）ので貯めない shop=' + g.shopId);
    return null;
  }
  return g;
}

// ====== 1. 届いた投稿を貯める ======

/** Telegram の秒 → ISO。読めなければ null */
function ledgerIso_(sec) {
  var n = Number(sec);
  return (isFinite(n) && n > 0) ? new Date(n * 1000).toISOString() : null;
}

/**
 * Telegram の message → group_messages の1行。貯めるものが無い（文字もファイルも無い）時は null。
 * drive_* と file_attempts / file_error は入れない（編集で書き直した時に、写した記録を消さないため）
 */
function ledgerRowFromMessage_(msg, shopId) {
  if (!msg || !msg.chat || msg.chat.id == null || msg.message_id == null) return null;
  var kind = 'text', f = null;
  if (msg.photo && msg.photo.length > 0) {
    kind = 'photo';
    // いちばん大きい大きさ（面積で選ぶ。並びに頼らない）
    f = msg.photo.reduce(function(a, b) {
      return (Number(b.width || 0) * Number(b.height || 0)) >= (Number(a.width || 0) * Number(a.height || 0)) ? b : a;
    });
  } else if (msg.document) { kind = 'document'; f = msg.document; }
  else if (msg.voice) { kind = 'voice'; f = msg.voice; }
  else if (msg.audio) { kind = 'audio'; f = msg.audio; }
  else if (msg.video) { kind = 'video'; f = msg.video; }
  else if (msg.video_note) { kind = 'video'; f = msg.video_note; }
  else if (msg.animation) { kind = 'video'; f = msg.animation; }
  var body = String(msg.text || msg.caption || '');
  if (!f && !body) return null;
  if (!f && !msg.text) kind = 'other';
  var from = msg.from || {};
  var name = [from.first_name, from.last_name].filter(function(s) { return !!s; }).join(' ');
  var sentAt = ledgerIso_(msg.date);
  if (!sentAt) return null;
  return {
    chat_id: msg.chat.id,
    message_id: msg.message_id,
    shop_id: shopId || null,
    sent_at: sentAt,
    edited_at: ledgerIso_(msg.edit_date),
    from_id: from.id != null ? from.id : null,
    from_name: name || null,
    from_username: from.username || null,
    from_is_bot: !!from.is_bot,
    kind: kind,
    body: body ? body.substring(0, LEDGER_BODY_MAX_) : null,
    reply_to_message_id: (msg.reply_to_message && msg.reply_to_message.message_id != null) ? msg.reply_to_message.message_id : null,
    media_group_id: msg.media_group_id ? String(msg.media_group_id) : null,
    file_id: f ? String(f.file_id || '') || null : null,
    file_unique_id: f ? String(f.file_unique_id || '') || null : null,
    file_name: (f && f.file_name) ? String(f.file_name).substring(0, 200) : null,
    file_mime: (f && f.mime_type) ? String(f.mime_type) : (kind === 'photo' ? 'image/jpeg' : null),
    file_size: (f && f.file_size != null) ? Number(f.file_size) : null
  };
}

/**
 * 同じ投稿は1行。keepExisting=true の時は、もう行があれば何もしない
 * （書き直し待ちの古い内容で、あとから届いた編集を上書きしないため）
 * @return {{ok:boolean, code:number}}
 */
function ledgerUpsert_(cfg, rows, keepExisting) {
  return ledgerSb_(cfg, 'post', '/rest/v1/group_messages?on_conflict=chat_id,message_id', rows,
    'resolution=' + (keepExisting ? 'ignore-duplicates' : 'merge-duplicates') + ',return=minimal');
}

/** 書けなかった1行を Drive の「_書き直し待ち」に残す。残せたら true */
function ledgerStashPending_(cfg, row) {
  if (!cfg.folderId) return false;
  try {
    var folder = ledgerGroupFolder_(DriveApp.getFolderById(cfg.folderId), LEDGER_PENDING_FOLDER_, {});
    folder.createFile(row.chat_id + '_' + row.message_id + '_' + Date.now() + '.json', JSON.stringify(row), 'application/json');
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * グループの投稿を貯める（BookingBot.gs から。管理グループ・DM・/register は呼び元が先に除く。ここでも確かめる）。
 * @return {boolean} 台帳のグループの投稿として受け取った時 true（表に書けた・書き直し待ちに残した・残せなかった、のどれでも）
 */
function ledgerCaptureGroupMessage_(msg) {
  var cfg = ledgerConfig_();
  if (!cfg || !msg || !msg.chat) return false;
  var g = ledgerGroupFor_(cfg, msg.chat);
  if (!g) return false;
  var row = ledgerRowFromMessage_(msg, g.shopId);
  if (!row) return false;
  if (ledgerUpsert_(cfg, [row], false).ok) {
    // 音声は、このあと毎分の処理が文字にする（VoiceText.gs・2026-12-17。設定が無ければ何も起きない）
    if (row.kind === 'voice' && typeof voiceTextNudge_ === 'function') voiceTextNudge_();
    return true;
  }
  if (!ledgerStashPending_(cfg, row)) {
    Logger.log(LEDGER_LOG_ + '表に書けず、書き直し待ちにも残せなかった（この投稿は残らない） msg=' + row.message_id);
  }
  return true;
}

/**
 * 書き直し待ちを書く（1回 LEDGER_PENDING_PER_RUN_ 件まで）。
 * 書けたら消す。もう貯めないグループの分・形が壊れたもの・表が受け付けない内容（4xx）は「不可_」を付けて残し、やり直さない
 * @return {number} 書けた件数
 */
function ledgerFlushPending_(cfg) {
  if (!cfg.folderId) return 0;
  var done = 0;
  try {
    var it = DriveApp.getFolderById(cfg.folderId).getFoldersByName(LEDGER_PENDING_FOLDER_);
    if (!it.hasNext()) return 0;
    var files = it.next().getFiles();
    var n = 0;
    while (files.hasNext() && n < LEDGER_PENDING_PER_RUN_) {
      var file = files.next();
      if (String(file.getName()).indexOf(LEDGER_BAD_PREFIX_) === 0) continue;
      n++;
      var row = null;
      try { row = JSON.parse(file.getBlob().getDataAsString()); } catch (ignore) {}
      var allowed = row && row.chat_id != null && row.message_id != null &&
        ledgerGroupFor_(cfg, { id: row.chat_id, type: 'supergroup' });
      if (!allowed) { file.setName(LEDGER_BAD_PREFIX_ + file.getName()); continue; }
      // 編集でない行は、もう行があれば触らない（あとから届いた編集を古い内容で上書きしない）
      var r = ledgerUpsert_(cfg, [row], !row.edited_at);
      if (r.ok) { file.setTrashed(true); done++; }
      else if (r.code >= 400 && r.code < 500 && r.code !== 408 && r.code !== 429) file.setName(LEDGER_BAD_PREFIX_ + file.getName());
      else break;   // Supabase が止まっている → 残りは次の回
    }
  } catch (e) {
    Logger.log(LEDGER_LOG_ + '書き直し待ちの処理に失敗');
  }
  return done;
}

// ====== 2. 写真・ファイルを Drive に写す（10分ごと） ======

/** フォルダ名・ファイル名に使えない文字を除く */
function ledgerSafeName_(s) {
  return String(s || '').replace(/[\\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().substring(0, 60);
}

/** 拡張子（元のファイル名 → 種類 → bin） */
function ledgerExt_(row) {
  var m = String(row.file_name || '').match(/\.([A-Za-z0-9]{1,5})$/);
  if (m) return m[1].toLowerCase();
  var byMime = { 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'video/mp4': 'mp4' };
  if (byMime[row.file_mime]) return byMime[row.file_mime];
  return ({ photo: 'jpg', voice: 'ogg', video: 'mp4' })[row.kind] || 'bin';
}

/** 例: 2026-12-02_1028_Shop Name_12345.jpg（時刻はプノンペン）。同じ投稿なら必ず同じ名前 */
function ledgerFileName_(row, label) {
  var stamp = Utilities.formatDate(new Date(row.sent_at), LEDGER_TZ_, 'yyyy-MM-dd_HHmm');
  return stamp + '_' + (ledgerSafeName_(label) || 'group') + '_' + row.message_id + '.' + ledgerExt_(row);
}

/** 親フォルダの下の、その名前のフォルダ（無ければ作る） */
function ledgerGroupFolder_(root, label, memo) {
  var name = ledgerSafeName_(label) || 'group';
  if (memo[name]) return memo[name];
  var it = root.getFoldersByName(name);
  memo[name] = it.hasNext() ? it.next() : root.createFolder(name);
  return memo[name];
}

/** Telegram からファイルを取り出す。{ ok, blob, error } */
function ledgerFetchFile_(fileId) {
  var info = getFileUrl(BOT_TYPE.BOOKING, fileId);
  if (!info || !info.ok) return { ok: false, error: 'get_file_failed' };
  try {
    var res = UrlFetchApp.fetch(info.url, { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return { ok: false, error: 'download_' + res.getResponseCode() };
    return { ok: true, blob: res.getBlob() };
  } catch (e) {
    return { ok: false, error: 'download_error' };   // 例外の文には鍵入りの URL が出ることがあるので残さない
  }
}

/** まだ写していない行だけを書き換える（別の実行が先に写していたら何もしない） */
function ledgerPatch_(cfg, row, fields) {
  return ledgerSb_(cfg, 'patch', '/rest/v1/group_messages?chat_id=eq.' + encodeURIComponent(row.chat_id) +
    '&message_id=eq.' + encodeURIComponent(row.message_id) + '&drive_file_id=is.null', fields, 'return=minimal').ok;
}

/**
 * 10分ごと: 書き直し待ちを書く → まだ写していない写真・ファイルを Drive に写す → 管理グループに知らせる。
 * 同時に2本は動かさない（前の回が長引いた・手で実行した時に、同じ写真を2つ作らない）
 * @return {{saved:number, failed:number, flushed:number}}
 */
function ledgerSaveFiles() {
  var out = { saved: 0, failed: 0, flushed: 0 };
  var cfg = ledgerConfig_();
  if (!cfg) return out;
  // ScriptLock（キュー処理は UserLock・状態タブは DocumentLock なので、ぶつからない）
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(0)) return out;
  try {
    ledgerSaveFilesLocked_(cfg, out);
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
  // 音声の文字起こしの取りこぼし・やり直し（VoiceText.gs。ロックを離してから）
  try {
    if (typeof voiceTextRun_ === 'function') voiceTextRun_();
  } catch (e) {
    Logger.log(LEDGER_LOG_ + '音声の文字起こしに失敗');
  }
  return out;
}

function ledgerSaveFilesLocked_(cfg, out) {
  out.flushed = ledgerFlushPending_(cfg);
  if (!cfg.folderId) return out;

  // 今も貯めてよいグループの分だけ（OFF にしたグループの古い写真が先頭に居座って、ほかが写らなくなるのを防ぐ）
  var groups = {};
  var listed = ledgerGroups_(cfg);
  Object.keys(listed).forEach(function(id) {
    if (/^-[0-9]+$/.test(id) && ledgerGroupFor_(cfg, { id: id, type: 'supergroup' })) groups[id] = listed[id];
  });
  var ids = Object.keys(groups);
  if (ids.length === 0) return out;

  var res = ledgerSb_(cfg, 'get', '/rest/v1/group_messages?file_id=not.is.null&drive_file_id=is.null&file_error=is.null' +
    '&chat_id=in.(' + ids.join(',') + ')' +
    '&select=chat_id,message_id,sent_at,kind,file_id,file_name,file_mime,file_size,file_attempts' +
    '&order=sent_at.asc&limit=' + LEDGER_FILES_PER_RUN_);
  if (!res.ok || !Array.isArray(res.data) || res.data.length === 0) return out;

  var root;
  try { root = DriveApp.getFolderById(cfg.folderId); } catch (e) {
    Logger.log(LEDGER_LOG_ + 'Drive のフォルダを開けない（LEDGER_DRIVE_FOLDER_ID を確認）');
    return out;
  }
  var folderMemo = {}, perGroup = {};
  var tally = function(label) { return perGroup[label] || (perGroup[label] = { n: 0, gaveUp: 0, url: '' }); };

  res.data.forEach(function(row) {
    var g = groups[String(row.chat_id)];
    if (!g) return;
    var attempts = Number(row.file_attempts || 0) + 1;
    if (Number(row.file_size || 0) > LEDGER_MAX_FILE_BYTES_) {
      ledgerPatch_(cfg, row, { file_error: 'too_large', file_attempts: attempts });
      tally(g.label).gaveUp++;
      out.failed++;
      return;
    }
    var driveId = '', error = '';
    try {
      var folder = ledgerGroupFolder_(root, g.label, folderMemo);
      var name = ledgerFileName_(row, g.label);
      // 前の回で Drive には作れたのに表に記録できなかった時は、同じ名前のファイルをそのまま使う（2つ作らない）
      var same = folder.getFilesByName(name);
      if (same.hasNext()) {
        driveId = same.next().getId();
      } else {
        var got = ledgerFetchFile_(row.file_id);
        if (got.ok) driveId = folder.createFile(got.blob.setName(name)).getId();
        else error = got.error || 'failed';
      }
      if (driveId) tally(g.label).url = folder.getUrl();
    } catch (e) {
      driveId = '';
      error = 'drive_error';
      Logger.log(LEDGER_LOG_ + 'Drive に書けない msg=' + row.message_id);
    }
    if (driveId) {
      if (ledgerPatch_(cfg, row, { drive_file_id: driveId, drive_saved_at: new Date().toISOString(), file_attempts: attempts })) {
        tally(g.label).n++;
        out.saved++;
      } else {
        out.failed++;   // 表に記録できなかった → 次の回が同じ名前のファイルを見つけて記録する
      }
      return;
    }
    var patch = { file_attempts: attempts };
    if (attempts >= LEDGER_MAX_ATTEMPTS_) { patch.file_error = error; tally(g.label).gaveUp++; }
    ledgerPatch_(cfg, row, patch);
    out.failed++;
  });

  // 管理グループへ（グループごとに1行。中身は書かない）
  var saved = Object.keys(perGroup).filter(function(k) { return perGroup[k].n > 0; }).map(function(k) {
    return '・' + k + ': ' + perGroup[k].n + ' 件\n　' + perGroup[k].url;
  });
  var gaveUp = Object.keys(perGroup).filter(function(k) { return perGroup[k].gaveUp > 0; }).map(function(k) {
    return '・' + k + ': ' + perGroup[k].gaveUp + ' 件';
  });
  var text = '';
  if (saved.length > 0) {
    text += '📥 提携先のグループに写真・ファイルが届きました（Drive に保存済み）\n' + saved.join('\n') +
      '\n請求書・入金の控えなら、予約タブの入金待ちと照らしてください。';
  }
  if (gaveUp.length > 0) {
    text += (text ? '\n\n' : '') + '⚠️ 保存できなかった写真・ファイルがあります（Telegram のグループで直接見てください）\n' + gaveUp.join('\n');
  }
  if (text) {
    try {
      sendMessage(BOT_TYPE.BOOKING, getConfig().adminGroupId, text);
    } catch (e) {
      Logger.log(LEDGER_LOG_ + '管理グループへの知らせに失敗');
    }
  }
  return out;
}

// ====== GAS エディタから実行する ======

/** 10分ごとのトリガーを作る（何度実行しても1本） */
function ledgerInstallTrigger() {
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'ledgerSaveFiles') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('ledgerSaveFiles').timeBased().everyMinutes(10).create();
  Logger.log('✅ ledgerSaveFiles を10分ごとに動かします');
}

/** 止める（トリガーを外す。表と Drive はそのまま） */
function ledgerRemoveTrigger() {
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'ledgerSaveFiles') ScriptApp.deleteTrigger(t);
  });
  Logger.log('↩️ ledgerSaveFiles のトリガーを外しました');
}

/**
 * 今の状態をログに出す（鍵・グループの番号・本文は出さない）。
 * 予約Bot がグループの全部の投稿を受け取れる設定か（プライバシーモード）も見る。設定は変えない
 */
function ledgerStatus() {
  var cfg = ledgerConfig_();
  Logger.log('━━━━━━━━━━━━━━━━━━━━');
  Logger.log('🗂 顧客ごとの台帳（貯める）の状態');
  Logger.log('設定: ' + (cfg ? '揃っている' + (cfg.folderId ? '' : '（Drive のフォルダは未設定＝写真は写さない）') : '未設定 → 何も貯めない'));
  var meId = null;
  try {
    var me = callTelegramApi(BOT_TYPE.BOOKING, 'getMe', {});
    meId = (me && me.ok && me.result) ? me.result.id : null;
    var all = !!(me && me.ok && me.result && me.result.can_read_all_group_messages);
    Logger.log('予約Bot のプライバシーモード: ' + (all ? 'オフ（どのグループでも全部届く）' : 'オン（管理者にしたグループだけ全部届く）'));
  } catch (e) {
    Logger.log('予約Bot の設定を確かめられない');
  }
  if (cfg) {
    try { CacheService.getScriptCache().remove(LEDGER_GROUPS_CACHE_KEY_); } catch (ignore) {}
    var groups = ledgerGroups_(cfg);
    Object.keys(groups).forEach(function(id) {
      var admin = '確かめられない';
      try {
        var m = callTelegramApi(BOT_TYPE.BOOKING, 'getChatMember', { chat_id: id, user_id: meId });
        if (m && m.ok && m.result) admin = (m.result.status === 'administrator' || m.result.status === 'creator') ? '管理者（全部届く）' : '管理者でない（届かない）';
      } catch (ignore) {}
      var ok = !!ledgerGroupFor_(cfg, { id: id, type: 'supergroup' });
      Logger.log('・' + groups[id].label + ' → 予約Bot は' + admin + (ok ? '' : '／流入元の提携先（または判定できない）ので貯めない'));
    });
    if (Object.keys(groups).length === 0) {
      Logger.log('貯めるグループ: 0（ledger_groups に enabled=true・shop_id・told_partner_on が揃った行が無い・または読めない）');
    }
    Logger.log('書き直し待ちは Drive の「' + LEDGER_PENDING_FOLDER_ + '」フォルダを見てください（空なら無し）');
  }
  Logger.log('━━━━━━━━━━━━━━━━━━━━');
}
