/**
 * ShopProvisioningManager.gs — 提携店5分プロビジョニング（2026-08-09）
 *
 * 【目的】提携が決まったら現地スタッフだけで「店舗専用QR＋店舗グループ連携」を完了させる。
 *   フロー: Googleフォーム入力 → shop_id採番(店マスター) → 専用QR自動生成(Drive)
 *         → ワンタイムコード発行 → 店舗グループで /register <コード> → 連携完了
 *
 * 【設計の根拠】Vault/04_Projects/Samurai/04_Businesses/Motors/
 *   - 2026-08-09-partner-stamp-bot-scheme.md（スタンプ×Bot連携スキーム）
 *   - 2026-08-09-partner-bot-provisioning-design.md（1ボット多店舗・トークン発行ゼロが標準）
 *
 * 【データ配置】
 *   - 店マスター（v7 Database）: 既存の shop_id 体系をそのまま使用（SalesLogManager.createShopRow_ を再利用）
 *   - Bot連携シート（v7 Database に新設）: shop_id ⇄ ワンタイムコード ⇄ グループchat_id の橋渡し台帳。
 *     v7（予約Bot側 ShopRouting.gs）と v7-operations（本ファイル）の両プロジェクトから読めるよう GSS に置く
 *     （Script Properties はプロジェクト間で共有できないため）
 *   - コミッション台帳（勤務用GSS）: 月次レポートの集計元（既存 CommissionManager と同一シート）
 *
 * 【セキュリティ】トークンはコード・シートに書かない（GAS_PATTERNS #3）。
 *   月次レポート送信用の BOT_TOKEN_BOOKING は本プロジェクトの Script Properties に登録する（手順書参照）。
 */

// ====== 定数 ======

var SHOP_PROV_LINK_SHEET = 'Bot連携';   // v7 Database に新設
// 提携先のグループへ月次レポートを送るか（車屋・個人提携・飲食店のすべて。レジデンス等は元から送らない）。
// 2026-10-31 Daisuke「月次レポートは一旦無しにしよう。すべての提携で。まだいろいろ変わるかもしれないから」→ false。
// false の間も毎月1日の 紹介料の記帳・パートナー精算・管理グループへの日本語まとめ は続ける（グループには何も送らない）
var PARTNER_MONTHLY_REPORT_TO_GROUPS = false;
// 個人の紹介者だけは、毎月1日に「紹介料のお支払いのご案内」（件数・施工・合計・10日まで・ABA の QR のお願い）を送る
// （2026-12-19 Daisuke 指示・IndividualPartnerOps.gs buildIndividualPayoutNotice_）。false にすると止まる
var INDIVIDUAL_PAYOUT_NOTICE_TO_GROUPS = true;
var SHOP_PROV_LINK_HEADERS = [
  'shop_id', '店名', 'ワンタイムコード', 'グループchat_id', 'グループ名', '紐付け日時', '状態', 'QRリンク', '登録日時'
];
// 状態: 待機中（コード発行済・未連携） / 連携済 / 停止

var SHOP_PROV_FORM_TITLE = 'Samurai Motors 提携店登録 / Partner Shop Registration';
var SHOP_PROV_QR_FOLDER = 'SamuraiMotors_ShopQR';

// フォーム項目ラベル（handleShopFormSubmit と 1文字違わず一致させること）
var SHOP_PROV_FIELDS = {
  SHOP_NAME: '店名 / Shop name',
  SHOP_TYPE: '業種 / Business type',
  OWNER: 'オーナー名 / Owner name',
  PHONE: '電話番号 / Phone',
  LOCATION: '場所（住所 or Google Mapsリンク） / Location',
  STAFF_TG: '担当者のTelegramユーザー名 / Contact Telegram username',
  BRAND_BOT: 'ブランドBot希望 / Want a branded bot?',
  NOTE: 'メモ / Note'
};

// ====== 設定取得（新規キーは本モジュール内で完結させ Config.gs を汚さない） ======

function getShopProvProps_() {
  var p = PropertiesService.getScriptProperties();
  return {
    formId: p.getProperty('SHOP_FORM_ID') || '',
    botUsername: p.getProperty('SHOP_BOOKING_BOT_USERNAME') || 'SAMURAI_MOTORS_BOOKING_BOT',
    bookingBotToken: p.getProperty('BOT_TOKEN_BOOKING') || ''   // 月次レポート送信用（手順書の手順で登録）
  };
}

// ====== ① 初期セットアップ（日本側・一度だけ実行） ======

/**
 * 提携店登録フォームを自動作成し、送信トリガーを設定する。
 * 実行後、ログに出るフォームURLを現地スタッフに共有すれば運用開始できる。
 */
function setupShopProvisioning() {
  var form = FormApp.create(SHOP_PROV_FORM_TITLE);
  form.setDescription(
    '提携が決まったお店の情報を入力してください。送信すると自動でQRコードができます。\n' +
    'Fill in the new partner shop info. A QR code will be created automatically.'
  );

  form.addTextItem().setTitle(SHOP_PROV_FIELDS.SHOP_NAME).setRequired(true);

  var typeItem = form.addMultipleChoiceItem().setTitle(SHOP_PROV_FIELDS.SHOP_TYPE).setRequired(true);
  // SalesLogManager の業種と一致させる（店マスターの既存分類）
  typeItem.setChoices([
    typeItem.createChoice('中古車販売'),
    typeItem.createChoice('整備・修理'),
    typeItem.createChoice('洗車'),
    typeItem.createChoice('パーツ'),
    typeItem.createChoice('タイヤ'),
    typeItem.createChoice('板金・塗装'),
    typeItem.createChoice('ゴルフ場・ゴルフ練習場'),
    typeItem.createChoice('レジデンス'),
    typeItem.createChoice('その他')
  ]);

  form.addTextItem().setTitle(SHOP_PROV_FIELDS.OWNER).setRequired(true);
  form.addTextItem().setTitle(SHOP_PROV_FIELDS.PHONE).setRequired(true);
  form.addTextItem().setTitle(SHOP_PROV_FIELDS.LOCATION);
  form.addTextItem().setTitle(SHOP_PROV_FIELDS.STAFF_TG);

  var brandItem = form.addMultipleChoiceItem().setTitle(SHOP_PROV_FIELDS.BRAND_BOT).setRequired(true);
  brandItem.setChoices([
    brandItem.createChoice('いいえ（標準。これで十分です） / No (standard)'),
    brandItem.createChoice('はい（店名義の専用Botが必要） / Yes (branded bot)')
  ]);

  form.addParagraphTextItem().setTitle(SHOP_PROV_FIELDS.NOTE);

  var p = PropertiesService.getScriptProperties();
  p.setProperty('SHOP_FORM_ID', form.getId());

  // 送信トリガー（冪等: 同関数の既存トリガーを消してから作る）
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'handleShopFormSubmit') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('handleShopFormSubmit').forForm(form).onFormSubmit().create();

  ensureShopLinkSheet_();

  Logger.log('✅ 提携店登録フォーム作成完了');
  Logger.log('📝 入力URL（現地スタッフに共有）: ' + form.getPublishedUrl());
  Logger.log('🛠 編集URL: ' + form.getEditUrl());
}

// ====== ② フォーム送信 → 自動プロビジョニング ======

/**
 * フォーム送信ハンドラ: shop_id採番 → Bot連携行作成 → QR生成 → 管理グループ通知
 */
function handleShopFormSubmit(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20 * 1000);
  } catch (err) {
    // PartnerManager の作法: ロック失敗でもフォーム送信は取りこぼさない（採番衝突リスクは許容）
    Logger.log('⚠️ ShopForm: Lock 取得失敗 — 処理継続: ' + err);
  }

  var shopId = '', shopName = '', qrUrl = '', otc = '', brandBot = false;
  try {
    var nv = e.namedValues || {};
    var get = function(label) {
      var v = nv[label];
      return (v && v.length) ? String(v[0]).trim() : '';
    };

    shopName = get(SHOP_PROV_FIELDS.SHOP_NAME);
    if (!shopName) { Logger.log('⚠️ 店名が空のため中断'); return; }

    var shopType = get(SHOP_PROV_FIELDS.SHOP_TYPE);
    // 店マスターに保存を許可する業種（フォーム選択肢と一致させること）。
    // ※「ゴルフ場・ゴルフ練習場」は提携用の新分類。営業ログミニアプリの SALESLOG_SHOP_TYPES とは独立
    var knownTypes = ['中古車販売', '整備・修理', '洗車', 'パーツ', 'タイヤ', '板金・塗装', 'ゴルフ場・ゴルフ練習場', 'レジデンス', 'その他'];
    var typeForMaster = (knownTypes.indexOf(shopType) >= 0) ? shopType : 'その他';

    brandBot = get(SHOP_PROV_FIELDS.BRAND_BOT).indexOf('はい') === 0;

    var noteParts = [];
    noteParts.push('提携店登録フォーム経由 ' + formatOpsDateTime_(new Date()));
    if (typeForMaster !== shopType && shopType) noteParts.push('業種詳細: ' + shopType);
    var loc = get(SHOP_PROV_FIELDS.LOCATION);
    if (loc) noteParts.push('場所: ' + loc);
    var staffTg = get(SHOP_PROV_FIELDS.STAFF_TG);
    if (staffTg) noteParts.push('担当TG: ' + staffTg);
    if (brandBot) noteParts.push('★ブランドBot希望');
    var note = get(SHOP_PROV_FIELDS.NOTE);
    if (note) noteParts.push(note);

    // 店マスターに登録（既存の採番・スキーマを再利用。ステータスは提携済で開始）
    shopId = createShopRow_({
      '店名': shopName,
      '業種': typeForMaster,
      'オーナー名': get(SHOP_PROV_FIELDS.OWNER),
      '電話': get(SHOP_PROV_FIELDS.PHONE),
      'ステータス': '提携済',
      'メモ': noteParts.join(' / ')
    });

    // ワンタイムコード（6桁・数字のみ。/register で使用）
    otc = String(Math.floor(100000 + Math.random() * 900000));

    // 店舗専用ディープリンク → QR画像を Drive に保存
    var props = getShopProvProps_();
    var deepLink = 'https://t.me/' + props.botUsername + '?start=shop_' + shopId;
    qrUrl = createShopQrPng_(deepLink, shopName, shopId);

    // Bot連携台帳へ行追加（v7 Database）。店名はフォームの入力なので safeCellValue_ を通す（2026-10-27）
    var sheet = ensureShopLinkSheet_();
    sheet.appendRow([
      shopId, shopName, otc, '', '', '', '待機中', qrUrl, formatOpsDateTime_(new Date())
    ].map(safeCellValue_));
    SpreadsheetApp.flush();
  } finally {
    // Telegram 送信前にロック解放（PartnerManager の作法を踏襲）
    try { lock.releaseLock(); } catch (ignore) {}
  }

  // 管理グループへ完了通知（パートナートピックがあればそこへ）
  try {
    notifyShopProvisioned_(shopId, shopName, qrUrl, otc, brandBot);
  } catch (err) {
    Logger.log('⚠️ 提携店プロビジョニング通知失敗: ' + err);
  }
}

/**
 * QRコードPNGを生成して Drive に保存し、閲覧URLを返す。
 * 生成は外部API（api.qrserver.com）を使用。データはディープリンクURLのみで機密情報を含まない。
 */
function createShopQrPng_(data, shopName, shopId) {
  var api = 'https://api.qrserver.com/v1/create-qr-code/?size=600x600&margin=2&data=' + encodeURIComponent(data);
  var res = UrlFetchApp.fetch(api, { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) {
    throw new Error('QR生成API失敗: HTTP ' + res.getResponseCode());
  }
  var folder = getOrCreateFolder_(SHOP_PROV_QR_FOLDER);
  var blob = res.getBlob().setName('QR_' + shopName + '_' + shopId + '.png');
  var file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return file.getUrl();
}

function getOrCreateFolder_(name) {
  var it = DriveApp.getFoldersByName(name);
  return it.hasNext() ? it.next() : DriveApp.createFolder(name);
}

/**
 * Bot連携シート（v7 Database）を取得。無ければヘッダー付きで作成
 */
function ensureShopLinkSheet_() {
  var cfg = getConfig();
  if (!cfg.v7SpreadsheetId) throw new Error('V7_SPREADSHEET_ID 未設定');
  var ss = SpreadsheetApp.openById(cfg.v7SpreadsheetId);
  var sheet = ss.getSheetByName(SHOP_PROV_LINK_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(SHOP_PROV_LINK_SHEET);
    sheet.getRange(1, 1, 1, SHOP_PROV_LINK_HEADERS.length).setValues([SHOP_PROV_LINK_HEADERS]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/**
 * 管理グループ（パートナートピック）へ「QRできました＋次の手順」を通知
 */
function notifyShopProvisioned_(shopId, shopName, qrUrl, otc, brandBot) {
  var cfg = getConfig();
  var lines = [
    '🏪 新規提携店を登録しました',
    '',
    '店名: ' + shopName,
    'shop_id: ' + shopId,
    'QRコード: ' + qrUrl,
    'ワンタイムコード: ' + otc,
    ''
  ];
  if (brandBot) {
    lines.push('⚠️ ブランドBot希望あり → 日本側ランブック（docs/SHOP_PROVISIONING_RUNBOOK_JP.md）で対応');
    lines.push('');
  }
  lines.push('【現地スタッフの残り手順（2ステップ）】');
  lines.push('1. お店の人とのTelegramグループを作り、予約Botを招待する');
  lines.push('2. そのグループで「/register ' + otc + '」と送る → Botが✅を返したら完了');

  var opts = { disable_web_page_preview: true };
  var threadId = cfg.adminPartnerThreadId || '';
  if (threadId) opts.message_thread_id = Number(threadId);
  sendMessage(BOT_TYPE.INTERNAL, cfg.adminGroupId, lines.join('\n'), opts);
}

// ②-b 既存の shop_id で店舗グループ連携コードを出す → ShopLinkCodes.gs（2026-10-20）

// ====== ③ 月次レポート（透明性の核: 「今月◯台→◯$」を双方に同じ数字で） ======

/**
 * 前月分のコミッションを shop_id 別に集計し、
 *   - 各店舗グループ（連携済）へレポート（PARTNER_MONTHLY_REPORT_TO_GROUPS が true の時だけ。2026-10-31〜 停止中）
 *   - 管理グループへ日本語サマリー
 * を送信する。毎月1日のトリガーで実行（支払いは毎月10日・ABA）。
 */
function sendShopMonthlyReports() {
  sendShopMonthlyReportsCore_({});
}

/**
 * 個人の紹介者のグループにだけ、前月分の「お支払いのご案内」を送る。もう送った相手には送らない（2026-12-19〜）（2026-10-26 IndividualPartnerOps.gs）。
 * 紹介料の記帳に失敗した月の手での送り直し用（車屋のグループには二重に送らない）。
 * 先に syncIndividualPartnerCommissionsNow() で記帳できることを確かめてから実行する
 */
function sendIndividualPartnerReportsNow() {
  sendShopMonthlyReportsCore_({ individualOnly: true });
}

/** @param {{individualOnly?: boolean}} opt */
function sendShopMonthlyReportsCore_(opt) {
  opt = opt || {};
  var tz = 'Asia/Phnom_Penh';
  var now = new Date();
  var firstOfThisMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  var lastMonthEnd = new Date(firstOfThisMonth.getTime() - 1);
  var ymLabel = Utilities.formatDate(lastMonthEnd, tz, 'yyyy-MM');

  // 個人提携の判定（IndividualPartnerOps.gs・2026-10-26）。判定できない時は、個人提携のグループに
  // 車屋用の英語レポートを送ってしまわないよう全店の送信を止める（流入元タブが読めない時と同じ）
  var indivPartners = null;
  try {
    indivPartners = individualPartnersById_();
  } catch (err) {
    Logger.log('⚠️ 個人提携の判定失敗: ' + err);
  }
  if (!indivPartners) {
    try {
      var cfgInd = getConfig();
      var optsInd = { disable_web_page_preview: true };
      if (cfgInd.adminPartnerThreadId) optsInd.message_thread_id = Number(cfgInd.adminPartnerThreadId);
      sendMessage(BOT_TYPE.INTERNAL, cfgInd.adminGroupId,
        '⚠️ 提携店 月次レポート（' + ymLabel + '）を送っていません: 店マスターの「' + INDIVIDUAL_PARTNER_KIND_COL + '」列を読めず、個人提携か判定できませんでした。\n' +
        '個人提携のグループに車屋用のレポートを送らないため、全店の送信を止めています。店マスターを直してから sendShopMonthlyReports() を手で実行してください', optsInd);
    } catch (err) {
      Logger.log('⚠️ 月次レポート停止の管理通知失敗: ' + err);
    }
    return;
  }
  // 個人提携の紹介料を台帳へ記帳（作業完了・清算済みの予約から）。精算・レポートより先に。
  // 失敗したら個人提携へのレポートは止める（数字が欠けたまま送らない）
  var indivSyncOk = true;
  try {
    syncIndividualPartnerCommissions_();
  } catch (err) {
    indivSyncOk = false;
    Logger.log('⚠️ 個人提携の紹介料の記帳失敗: ' + err);
  }

  // 前月分のパートナー精算（提携先・紹介者）を先に作る。失敗してもレポート送信は続行
  try {
    buildPartnerSettlement(ymLabel);
  } catch (err) {
    Logger.log('⚠️ パートナー精算の自動集計失敗: ' + err);
  }

  // 連携済み店舗の一覧
  var linkSheet = ensureShopLinkSheet_();
  var linkRows = linkSheet.getDataRange().getValues();
  var headers = linkRows.shift();
  var idx = {};
  headers.forEach(function(h, i) { idx[h] = i; });

  var linkedShops = linkRows.filter(function(r) {
    return String(r[idx['状態']]) === '連携済' && String(r[idx['グループchat_id']]) !== '';
  });
  // 流入元（レジデンス等）の提携先には送らない（グループには予約・作業の通知だけ・Daisuke 2026-10-26）
  // 流入元タブが読めない時は、提携先に金額を送ってしまわないよう全店の送信を止めて管理グループへ知らせる
  var srcPartners = sourcePartnerShopIds_();
  if (!srcPartners) {
    try {
      var cfgStop = getConfig();
      var optsStop = { disable_web_page_preview: true };
      if (cfgStop.adminPartnerThreadId) optsStop.message_thread_id = Number(cfgStop.adminPartnerThreadId);
      sendMessage(BOT_TYPE.INTERNAL, cfgStop.adminGroupId,
        '⚠️ 提携店 月次レポート（' + ymLabel + '）を送っていません: v7 Database「流入元」タブ（shop_id 列）を読めませんでした。\n' +
        'レジデンス等の提携先に金額入りのレポートを送らないため、全店の送信を止めています。タブを直してから sendShopMonthlyReports() を手で実行してください', optsStop);
    } catch (err) {
      Logger.log('⚠️ 月次レポート停止の管理通知失敗: ' + err);
    }
    return;
  }
  var skippedSrc = [];
  linkedShops = linkedShops.filter(function(r) {
    var sid = String(r[idx['shop_id']]);
    if (!srcPartners[sid]) return true;
    skippedSrc.push(String(r[idx['店名']] || sid));
    return false;
  });
  if (skippedSrc.length) Logger.log('⏭ 月次レポートを送らない（流入元の提携先）: ' + skippedSrc.join(' / '));
  if (!linkedShops.length) { Logger.log('ℹ️ 連携済み店舗なし。レポート送信スキップ'); return; }

  // コミッション台帳から前月分を shop_id 別に集計
  // 【精算フロー（2026-08-09 Daisuke 決定・2026-09-28 率を店ごとに）】店集金: お客様は店に全額支払い →
  //   店が紹介料を確保 → 当社取り分は施工完了時にその場回収（現金 or ABA）。未回収分だけがレポートに残る。
  //   当社集金（レジデンス等）: 当社が集金 → 紹介料を翌月10日に店へ支払う。
  var agg = aggregateCommissionsByShop_(ymLabel);
  // 施工ゼロの店の率表示用（店マスターの現在の条件）
  var termsByShop = {};
  var langsByShop = {};   // 店マスター「グループへの通知の言語」（PartnerLangOps.gs・2026-10-26）
  var indivLangsByShop = {};   // 個人提携は英語＋クメール語が標準（IndividualPartnerOps.gs individualGroupLangsOps_・2026-10-28）
  readSheetObjects_(getShopSheet_()).forEach(function(sr) {
    termsByShop[String(sr.obj['shop_id'])] = shopCommissionTerms_(sr.obj);
    langsByShop[String(sr.obj['shop_id'])] = shopGroupLangsOps_(sr.obj);
    indivLangsByShop[String(sr.obj['shop_id'])] = individualGroupLangsOps_(sr.obj);
  });

  var props = getShopProvProps_();
  var toGroups = PARTNER_MONTHLY_REPORT_TO_GROUPS;
  var mark = function(ok) { return !toGroups ? '⏸ ' : (ok ? '✅ ' : '❌ '); };   // ⏸ = 集計だけ（グループには送っていない）
  var adminLines = [toGroups
    ? '📊 提携店 月次レポート（' + ymLabel + '）送信結果' + (opt.individualOnly ? '（個人提携だけ送り直し）' : '')
    : '📊 提携先 月次まとめ（' + ymLabel + '）— 車屋・飲食店のグループへのレポートは停止中（2026-10-31〜）', ''];
  if (skippedSrc.length) adminLines.push('⏭ 送らない（流入元の提携先）: ' + skippedSrc.join(' / '));
  // 個人提携: 前月より前の月の未払いも支払い予定に含める（月をまたいで清算済みになった予約など）
  var indivOwed = {};
  if (indivSyncOk && Object.keys(indivPartners).length) {
    try {
      indivOwed = individualOwedUpTo_(ymLabel, indivPartners);
    } catch (err) {
      indivSyncOk = false;
      Logger.log('⚠️ 個人提携の未払い集計失敗: ' + err);
    }
  }

  linkedShops.forEach(function(r) {
    var shopId = String(r[idx['shop_id']]);
    var shopName = String(r[idx['店名']]);
    var groupChatId = String(r[idx['グループchat_id']]);
    var a = agg[shopId] || { count: 0, sales: 0, commission: 0, ourShare: 0, outstanding: 0, owedToShop: 0, rates: {} };
    // 率は台帳の行ごとの写しから。月内で混在なら mixed、施工ゼロなら店マスターの条件
    var rateKeys = Object.keys(a.rates);
    var rate = rateKeys.length === 1 ? Number(rateKeys[0])
             : (rateKeys.length ? null : (termsByShop[shopId] || { rate: COMMISSION_DEFAULT_RATE }).rate);
    var yourPct = rate === null ? 'mixed' : rate + '%';
    var ourPct = rate === null ? 'mixed' : (Math.round((100 - rate) * 100) / 100) + '%';

    // 個人提携だけの送り直し（sendIndividualPartnerReportsNow）では車屋に送らない
    if (opt.individualOnly && !indivPartners[shopId]) return;
    // 個人提携（IndividualPartnerOps.gs）: グループの言語（英語＋クメール語が標準）のレポート。記帳に失敗した月は送らない（管理グループに知らせる）
    if (indivPartners[shopId]) {
      // 飲食店（2026-10-29）も同じレポート。管理グループの表示だけ出し分ける
      var kindLabel = indivPartners[shopId].kind === 'restaurant' ? '（飲食店）' : '（個人提携）';
      if (!indivSyncOk) {
        adminLines.push('⚠️ ' + shopName + kindLabel + ': 紹介料の記帳・集計に失敗したため送っていません → 原因を直し、syncIndividualPartnerCommissionsNow() のあと sendIndividualPartnerReportsNow() を手で実行（車屋には二重に送らない）');
        return;
      }
      var owedAll = indivOwed[shopId] || 0;
      if (INDIVIDUAL_PAYOUT_NOTICE_TO_GROUPS && indivPartners[shopId].kind === 'individual') {
        adminLines.push(sendIndividualPayoutNotice_(props.bookingBotToken, groupChatId, shopId, shopName, ymLabel, owedAll, indivLangsByShop[shopId]));
        return;
      }
      var okIndiv = toGroups && sendViaBookingBot_(props.bookingBotToken, groupChatId,
        buildIndividualMonthlyReport_(shopName, ymLabel, a, yourPct, owedAll, indivLangsByShop[shopId]));
      adminLines.push(mark(okIndiv) + (indivPartners[shopId].kind === 'restaurant' ? '🍽 ' : '🙋 ') + shopName + kindLabel + ': ' + a.count + '件 / 売上' + a.sales.toFixed(2) +
        '$ / 紹介料(' + yourPct + ')' + a.commission.toFixed(2) + '$ / 当社→' + (indivPartners[shopId].kind === 'restaurant' ? 'お店' : '紹介者') + ' 未払い' + owedAll.toFixed(2) + '$（10日までに ABA）');
      return;
    }

    // 店舗向け。店マスター「グループへの通知の言語」の順（標準 クメール語＋英語・PartnerLangOps.gs。2026-10-26〜30 は＋日本語、それまでは英語のみ）
    var shopLangs = langsByShop[shopId] || PARTNER_LANG_SHOP_DEFAULT.slice();
    var ok = toGroups && sendViaBookingBot_(props.bookingBotToken, groupChatId, buildShopMonthlyReportText_(shopLangs, {
      shopName: shopName, ymLabel: ymLabel, a: a, yourPct: yourPct, ourPct: ourPct
    }));
    adminLines.push(mark(ok) + shopName + ': ' + a.count + '台 / 売上' + a.sales.toFixed(2) +
      '$ / 店取分(' + yourPct + ')' + a.commission.toFixed(2) + '$ / 未回収' + a.outstanding.toFixed(2) + '$' +
      (a.owedToShop > 0 ? ' / 当社→店 未払い' + a.owedToShop.toFixed(2) + '$' : ''));
  });

  // グループがつながっていない紹介者に払うものがある時は、黙って抜けないよう管理グループへ
  var linkedIds = {};
  linkedShops.forEach(function(r) { linkedIds[String(r[idx['shop_id']])] = true; });
  Object.keys(indivOwed).forEach(function(sid) {
    if (!linkedIds[sid] && indivOwed[sid] > 0 && indivPartners[sid]) {
      adminLines.push('⚠️ ' + (indivPartners[sid].name || sid) + ': 紹介料の未払い' + indivOwed[sid].toFixed(2) + '$ がありますが、グループがつながっていないため案内を送っていません');
    }
  });

  // 管理グループへ日本語サマリー
  try {
    var cfg = getConfig();
    var opts = { disable_web_page_preview: true };
    if (cfg.adminPartnerThreadId) opts.message_thread_id = Number(cfg.adminPartnerThreadId);
    adminLines.push('');
    adminLines.push('💰 精算ルール: 率は店ごと（店マスター「紹介料率(%)」）。店集金 → 当社取り分を施工完了時にその場回収 / 当社集金 → 紹介料を翌月10日に店へ支払い。');
    adminLines.push('未回収・未払いは台帳の支払ステータスを更新すること。紹介者への報酬は「パートナー精算」タブ参照');
    sendMessage(BOT_TYPE.INTERNAL, cfg.adminGroupId, adminLines.join('\n'), opts);
  } catch (err) {
    Logger.log('⚠️ 管理サマリー送信失敗: ' + err);
  }
}

/**
 * 個人の紹介者1人へ、お支払いのご案内を送る（2026-12-19）。払うものが無い月は送らない・同じ月に2回送らない
 * @return {string} 管理グループのまとめに出す1行
 */
function sendIndividualPayoutNotice_(token, groupChatId, shopId, shopName, ymLabel, owedAll, langs) {
  var head = '🙋 ' + shopName + '（個人の紹介者）: ';
  if (!(owedAll > 0)) return '➖ ' + head + 'お支払いする紹介料はありません（グループには送っていません）';
  var key = individualPayoutSentKey_(shopId, ymLabel);
  var sp = PropertiesService.getScriptProperties();
  var sum = '紹介料 ' + owedAll.toFixed(2) + '$ を10日までに ABA で支払い';
  if (sp.getProperty(key)) return 'ℹ️ ' + head + '案内は送信済み。' + sum;
  var rows = individualUnpaidRows_(shopId, ymLabel);
  var ok = rows.length > 0 && sendViaBookingBot_(token, groupChatId, buildIndividualPayoutNotice_(shopName, rows, langs));
  if (!ok) return '❌ ' + head + '案内を送れませんでした（グループに届いていないか確かめてから sendIndividualPartnerReportsNow を手で実行）。' + sum;
  sp.setProperty(key, formatOpsDateTime_(new Date()));
  return '✅ ' + head + '案内を送りました（' + rows.length + '件・ABA の QR をお願いしました）。' + sum + ' → 払ったらコミッション台帳を「支払済み」に';
}

/**
 * 流入元（レジデンス等）の提携先の shop_id を { shop_id: true } で返す（v7 Database「流入元」タブの shop_id 列・2026-10-26）。
 * タブ・shop_id 列が無い、または読めない時は null（呼び元は送信を止める）。行が無いだけなら {}
 */
function sourcePartnerShopIds_() {
  try {
    var sheet = getSalesLogSs_().getSheetByName('流入元');
    if (!sheet) return null;
    if (sheet.getLastRow() < 2) return {};
    var values = sheet.getDataRange().getValues();
    var col = values.shift().map(function(h) { return String(h).trim(); }).indexOf('shop_id');
    if (col < 0) return null;
    var out = {};
    values.forEach(function(r) {
      var sid = String(r[col] || '').trim();
      if (sid) out[sid] = true;
    });
    return out;
  } catch (err) {
    Logger.log('⚠️ 流入元タブの読み取り失敗: ' + err);
    return null;
  }
}

/**
 * コミッション台帳から指定月（yyyy-MM）の shop_id 別集計を返す。
 * 未回収 = 集金者が「店」（客のお金が店にある）かつ 支払ステータス「未払い」の当社受取額。
 * 当社→店 未払い = 集金者が「当社」かつ「未払い」のコミッション額。
 * @return {Object} { shopId: { count, sales, commission, ourShare, outstanding, owedToShop, rates } }
 */
function aggregateCommissionsByShop_(ymLabel) {
  var cfg = getConfig();
  var ss = SpreadsheetApp.openById(cfg.operationsSpreadsheetId);
  var sheet = ss.getSheetByName('コミッション台帳');
  var agg = {};
  if (!sheet || sheet.getLastRow() < 2) return agg;

  var values = sheet.getDataRange().getValues();
  var headers = values.shift();
  var col = {};
  headers.forEach(function(h, i) { col[h] = i; });

  values.forEach(function(row) {
    var d = row[col['施工日']];
    if (!d) return;
    var label = (d instanceof Date)
      ? Utilities.formatDate(d, 'Asia/Phnom_Penh', 'yyyy-MM')
      : String(d).slice(0, 7).replace('/', '-');
    if (label !== ymLabel) return;
    var shopId = String(row[col['shop_id']] || '');
    if (!shopId) return;
    if (!agg[shopId]) agg[shopId] = { count: 0, sales: 0, commission: 0, ourShare: 0, outstanding: 0, owedToShop: 0, rates: {} };
    var a = agg[shopId];
    a.count++;
    a.rates[Number(row[col['率(%)']] || 0)] = true;
    a.sales += Number(row[col['売上(USD)']] || 0);
    a.commission += Number(row[col['コミッション額(USD)']] || 0);
    var ourShare = Number(row[col['当社受取額(USD)']] || 0);
    a.ourShare += ourShare;
    var collector = String(row[col['集金者']] || '');
    var payStatus = String(row[col['支払ステータス']] || '');
    if (collector === '店' && payStatus === '未払い') {
      a.outstanding += ourShare;
    }
    // ⚠️ 集金者→向きの判定は CommissionManager.commissionList と同期必須
    if (collector === '当社' && payStatus === '未払い') {
      a.owedToShop += Number(row[col['コミッション額(USD)']] || 0);
    }
  });
  return agg;
}

/**
 * 予約Botトークンで直接送信（店舗グループには予約Botが入っているため）。
 * v7-operations の TelegramAPI は INTERNAL 用なので、ここだけ UrlFetch 直叩き。
 */
function sendViaBookingBot_(token, chatId, text) {
  if (!token) {
    Logger.log('⚠️ BOT_TOKEN_BOOKING 未登録（v7-operations側）。手順書②を実施してください');
    return false;
  }
  try {
    var res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ chat_id: chatId, text: text }),
      muteHttpExceptions: true
    });
    var body = JSON.parse(res.getContentText() || '{}');
    return !!body.ok;
  } catch (err) {
    Logger.log('⚠️ sendViaBookingBot_ 失敗: ' + err);
    return false;
  }
}

/**
 * 毎月1回、提携先の月次を動かす（毎時の hourlyTaskScheduler から・2026-12-19）。
 * 専用のトリガーが本番に登録されていなかった（月次が一度も自動で動いていなかった）ため、動いている毎時処理に乗せた。
 * 1日の日本時間10時以降。1日に動かなかった時は5日までに追いつく（支払いは10日まで）
 * @return {boolean} 今回動かしたか
 */
function maybeRunMonthlyPartnerReports_(now) {
  precheckPartnerMonthly_(now);
  var day = Number(Utilities.formatDate(now, 'Asia/Tokyo', 'd'));
  var hour = Number(Utilities.formatDate(now, 'Asia/Tokyo', 'H'));
  if (day > 5 || hour < 10 || hour > 20) return false;
  var ym = Utilities.formatDate(now, 'Asia/Tokyo', 'yyyy-MM');
  var sp = PropertiesService.getScriptProperties();
  if (sp.getProperty('PARTNER_MONTHLY_RUN') === ym) return false;
  sp.setProperty('PARTNER_MONTHLY_RUN', ym);   // 先に印。途中で失敗しても、まとめが毎時くり返し届かないように
  try {
    sendShopMonthlyReports();
  } catch (err) {
    Logger.log('⚠️ 提携先の月次に失敗: ' + err);
    var cfg = getConfig();
    var opts = { disable_web_page_preview: true };
    if (cfg.adminPartnerThreadId) opts.message_thread_id = Number(cfg.adminPartnerThreadId);
    sendMessage(BOT_TYPE.INTERNAL, cfg.adminGroupId, '⚠️ 提携先の月次（紹介料の集計とお支払いのご案内）が途中で止まりました: ' + err +
      '\n→ 原因を直し、sendShopMonthlyReports を手で実行してください（案内を送った紹介者には二重に送りません）', opts);
  }
  return true;
}

/** 案内を送る予約Botの鍵が業務Bot側にあるか、月に1回だけ先に確かめる（有る・無いだけを見る。無ければ管理グループへ・2026-12-19） */
function precheckPartnerMonthly_(now) {
  var sp = PropertiesService.getScriptProperties();
  var ym = Utilities.formatDate(now, 'Asia/Tokyo', 'yyyy-MM');
  if (sp.getProperty('PARTNER_MONTHLY_PRECHECK') === ym) return;
  sp.setProperty('PARTNER_MONTHLY_PRECHECK', ym);
  if (getShopProvProps_().bookingBotToken) { Logger.log('✅ 提携先の月次: 予約Botの鍵あり'); return; }
  Logger.log('⚠️ 提携先の月次: 予約Botの鍵が業務Bot側にありません');
  try {
    sendMessage(BOT_TYPE.INTERNAL, getConfig().adminGroupId, '⚠️ 毎月1日の「紹介料のお支払いのご案内」を送るための予約Botの鍵が、業務Bot側に入っていません。\n' +
      '→ 業務Botのスクリプト プロパティ BOT_TOKEN_BOOKING に、予約Botと同じ鍵を入れてください（Daisuke・鍵はチャットに書かない）', {});
  } catch (err) {
    Logger.log('⚠️ 鍵の点検の通知に失敗: ' + err);
  }
}

/**
 * 月次の専用トリガーを設定（毎月1日 10時・冪等）。
 * 2026-12-19〜 使わない（上の maybeRunMonthlyPartnerReports_ が動かす）。登録すると管理グループのまとめが2回届く
 */
function installShopMonthlyReportTrigger() {
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'sendShopMonthlyReports') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendShopMonthlyReports')
    .timeBased().onMonthDay(1).atHour(10).create();
  Logger.log('✅ 月次レポートトリガー設定完了（毎月1日 10時）');
}

// ====== ユーティリティ ======

function formatOpsDateTime_(d) {
  return Utilities.formatDate(d, 'Asia/Phnom_Penh', 'yyyy-MM-dd HH:mm:ss');
}
