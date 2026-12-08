/**
 * GroupMigration.gs — グループの番号が変わった時（ふつうのグループ → スーパーグループ）の付け替え（2026-12-08）
 *
 * 【なぜ要るか】
 *   Telegram は、ふつうのグループの設定（管理者の権限・履歴の公開など）を変えると、グループをスーパーグループに
 *   作り替えることがある。その時 **グループの番号（chat_id）が変わる**。Bot連携シートの「グループchat_id」が古いままだと、
 *   お店のグループへの 開始・完了・請求 の知らせが届かなくなる。
 *
 * 【しくみ】
 *   作り替えの時、Telegram は Bot に知らせを2通送る:
 *     - 古いグループに   migrate_to_chat_id   （新しい番号）
 *     - 新しいグループに migrate_from_chat_id （古い番号）
 *   どちらが来ても、Bot連携シート・本人登録リンクの控え・台帳の一覧（Supabase ledger_groups）の古い番号を新しい番号に書き換え、
 *   管理グループに1回知らせる。2通目は書き換える行がもう無いので何もしない（同じ結果になる）。
 *
 * 【守り方】
 *   - 書き換えるのは「古い番号と完全に一致する行」だけ。新旧どちらもマイナスの整数でなければ何もしない
 *   - 管理グループ自身の作り替えはここでは扱わない（設定 ADMIN_GROUP_ID を人が直す）→ 呼び元が先に振り分ける
 *   - ログにグループの番号を出さない
 *
 * 呼び元: BookingBot.gs dispatchBookingMessage（グループの投稿の最初）
 * テスト: tests/v7_group_migration.test.js
 */

var GROUP_MIG_LOG_ = '🔁 GroupMigration: ';

/** グループの番号として使える文字列か（マイナスの整数） */
function groupMigValidId_(s) {
  return /^-\d{5,15}$/.test(String(s));   // 15桁まで（数として正確に扱える範囲）
}

/**
 * 作り替えの知らせなら付け替えて true（呼び元は return）。それ以外は false。
 * @param {Object} msg Telegram の message
 */
function handleGroupMigration_(msg) {
  if (!msg || !msg.chat) return false;
  var oldId = '', newId = '';
  if (msg.migrate_to_chat_id != null) {
    oldId = String(msg.chat.id); newId = String(msg.migrate_to_chat_id);
  } else if (msg.migrate_from_chat_id != null) {
    oldId = String(msg.migrate_from_chat_id); newId = String(msg.chat.id);
  } else {
    return false;
  }
  if (!groupMigValidId_(oldId) || !groupMigValidId_(newId) || oldId === newId) {
    Logger.log(GROUP_MIG_LOG_ + '番号の形が合わないので何もしない');
    return true;
  }

  // 管理グループ自身が作り替えられた時は、設定 ADMIN_GROUP_ID を人が直す必要がある（ここでは直せない）
  try {
    if (oldId === String(getConfig().adminGroupId)) {
      Logger.log(GROUP_MIG_LOG_ + '⚠️ 管理グループが作り替えられた。v7 と v7-operations の ADMIN_GROUP_ID を新しい番号に直すこと');
      return true;
    }
  } catch (ignore) {}

  var changed = [];   // 書き換えた店 [{ shopId, name }]
  var sheetOk = true, kvOk = true;
  var lock = LockService.getScriptLock();
  var locked = false;
  try { lock.waitLock(10 * 1000); locked = true; } catch (errLock) {
    Logger.log(GROUP_MIG_LOG_ + 'lock を取れなかった（書き換えは続ける）');
  }
  try {
    var sheet = getShopLinkSheet_();
    if (sheet && sheet.getLastRow() >= 2) {
      var values = sheet.getDataRange().getValues();
      var headers = values.shift();
      var col = {};
      headers.forEach(function(h, i) { col[h] = i; });
      if (col['グループchat_id'] != null) {
        for (var i = 0; i < values.length; i++) {
          if (String(values[i][col['グループchat_id']]) !== oldId) continue;
          sheet.getRange(i + 2, col['グループchat_id'] + 1).setValue(newId);
          changed.push({
            shopId: col['shop_id'] != null ? String(values[i][col['shop_id']] || '') : '',
            name: col['店名'] != null ? String(values[i][col['店名']] || '') : ''
          });
        }
      }
    }
    if (changed.length && typeof SpreadsheetApp !== 'undefined') { try { SpreadsheetApp.flush(); } catch (ignore) {} }
  } catch (errSheet) {
    sheetOk = false;
    Logger.log(GROUP_MIG_LOG_ + 'Bot連携シートの書き換えに失敗');
  } finally {
    if (locked) { try { lock.releaseLock(); } catch (ignore) {} }
  }
  if (changed.length) {
    try { invalidateShopLinkCache_(); } catch (ignore) {}
  }

  // 本人登録リンクの控え（「このリンクはこのグループ用」）も新しい番号に
  changed.forEach(function(c) {
    if (!c.shopId) return;
    try {
      if (typeof kvGet_ === 'function' && typeof kvSet_ === 'function' && typeof SELF_REG_GID_PREFIX !== 'undefined' &&
          String(kvGet_(SELF_REG_GID_PREFIX + c.shopId) || '') === oldId) {
        kvSet_(SELF_REG_GID_PREFIX + c.shopId, newId);
      }
    } catch (errKv) {
      kvOk = false;
      Logger.log(GROUP_MIG_LOG_ + '本人登録リンクの控えの書き換えに失敗');
    }
  });

  // 台帳の一覧（Supabase ledger_groups）。設定が無ければ何もしない。行が無ければ 0 件の書き換えで終わる
  var ledgerOk = null;   // null=設定なし / true / false
  try {
    if (typeof ledgerConfig_ === 'function' && typeof ledgerSb_ === 'function') {
      var cfg = ledgerConfig_();
      if (cfg) {
        var res = ledgerSb_(cfg, 'patch', '/rest/v1/ledger_groups?chat_id=eq.' + encodeURIComponent(oldId),
          { chat_id: Number(newId) }, 'return=minimal');
        ledgerOk = !!res.ok;
        try { CacheService.getScriptCache().remove(LEDGER_GROUPS_CACHE_KEY_); } catch (ignore) {}
      }
    }
  } catch (errLedger) {
    ledgerOk = false;
    Logger.log(GROUP_MIG_LOG_ + '台帳の一覧の書き換えに失敗');
  }

  Logger.log(GROUP_MIG_LOG_ + '付け替え ' + changed.length + '件' + (ledgerOk === null ? '' : '／台帳の一覧 ' + (ledgerOk ? 'OK' : '失敗')));

  // 管理グループへ（書き換えた時か、どこかを直せなかった時だけ。うまくいった後の2通目は黙る）
  if (changed.length || ledgerOk === false || !sheetOk || !kvOk) {
    try {
      var names = changed.map(function(c) { return c.name || c.shopId; }).join('、');
      var text = '🔁 お店のグループが Telegram 側で作り替えられ、グループの番号が変わりました。\n' +
        (changed.length ? '・Bot連携シートを新しい番号に書き換えました: ' + names + '\n' : '') +
        (!sheetOk ? '・⚠️ Bot連携シートを書き換えられませんでした。お店への知らせが止まります。「グループchat_id」を手で直してください。\n' : '') +
        (!kvOk ? '・⚠️ 本人登録リンクの控えを書き換えられませんでした（リンクが使えなくなることがあります）。\n' : '') +
        (ledgerOk === false ? '・⚠️ 台帳の一覧（ledger_groups）は書き換えられませんでした。Supabase で直してください。\n' : '') +
        (sheetOk ? 'お店への知らせはこのまま届きます。' : '');
      sendMessage(BOT_TYPE.BOOKING, getConfig().adminGroupId, text);
    } catch (errSend) {
      Logger.log(GROUP_MIG_LOG_ + '管理グループへの知らせに失敗');
    }
  }
  return true;
}
