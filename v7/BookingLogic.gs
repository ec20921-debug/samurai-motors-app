/**
 * BookingLogic.gs — 予約ロジック（プラン取得・空き枠検索・予約確定）
 *
 * 【責務】
 *   - 料金設定シートからプラン一覧・出張料を取得
 *   - Google カレンダーを参照して空き枠を計算
 *   - 予約確定時に シート + カレンダー + Telegram 3方向通知
 *
 * 【設計方針】
 *   - 料金・営業時間・バッファは getBookingConfig() から取得（60秒キャッシュ）
 *   - 排他制御: createBooking 時に LockService で同時予約防止
 *   - タイムゾーン: Asia/Phnom_Penh（UTC+7）
 *
 * 【プラン名フォーマット】
 *   料金設定シート「プラン名」列: "清 KIYOME (A)" 形式
 *   parsePlanRow() で { letter:'A', jp:'清', name:'KIYOME', planFull:'清 KIYOME (A)' } に分解
 */

// ====== 定数 ======
const BOOKING_TZ = 'Asia/Phnom_Penh';

/**
 * "yyyy-MM-dd" 文字列を、スプレッドシートTZの 0:00 を表す Date に変換する。
 * 予約日(H列)を「文字列」でなく「日付値」で記録するための窓口。
 * （文字列のままだとダッシュボードの日付フィルタ SUMIFS(...予約!H:H,">="&日付...) が
 *   一切ヒットせず、売上が $0 集計になる不具合の対策。）
 * パース失敗時は元の文字列を返し、予約処理自体は止めない（安全側フォールバック）。
 */
function ymdToSheetDate_(ymd) {
  try {
    if (!ymd || typeof ymd !== 'string') return ymd;
    const tz = getSpreadsheet().getSpreadsheetTimeZone() || BOOKING_TZ;
    return Utilities.parseDate(ymd.trim(), tz, 'yyyy-MM-dd');
  } catch (e) {
    Logger.log('⚠️ ymdToSheetDate_ パース失敗、文字列のまま記録: ' + ymd + ' / ' + e);
    return ymd;
  }
}
const SLOT_STEP_MIN = 30;   // 空き枠チェックの刻み幅（分）

// ミニアプリ(英語表示)用のプラン説明
// Menu v2 (2026-05-06): 旧4プラン(A/B/C/D)廃止、SAMURAI WASH (W) 1本に集約
// GLASS は OPTIONS シート側で別管理(getActiveOptions 参照)
const PLAN_DESC_EN = {
  'W': 'Waterless body wash + Tire wax (Required base service)'
};

// 旧プラン letter (legacy) — 履歴表示時のラベル変換のみ使用、新規予約には使わない
const LEGACY_PLAN_DESC = {
  'A': 'Legacy: KIYOME (Waterless wash + Tire shine)',
  'B': 'Legacy: KAGAMI (A + Front 3 windows water-repellent)',
  'C': 'Legacy: TAKUMI (A + All windows water-repellent)',
  'D': 'Legacy: SHOGUN (A + Oil film removal + All windows water-repellent)'
};

// ====== プラン取得 ======

/**
 * プラン(WASH 系)一覧を取得
 *
 * Menu v3 (2026-05-19): 「メニュー」シート(統合シート)が存在すればそちらを優先、
 * なければ旧「料金設定」シートにフォールバックする dual-read 方式。
 *
 * 戻り値の形は従来どおり: { letter, jp, name, desc, descEn, planFull, priceSedan, ... }
 * booking.html / Router.gs は変更不要。
 *
 * @return {Array<Object>}
 */
function getActivePlans() {
  // ── Menu v3: 統合シート優先 ──
  const fromMenu = readPlansFromMenuSheet_();
  if (fromMenu !== null) return fromMenu;

  // ── レガシー(料金設定 シート)フォールバック ──
  return readPlansFromLegacyPlanPrices_();
}

/**
 * 「メニュー」統合シートから WASH 行を読む(種別=WASH のみ抽出)
 * シートが存在しない場合は null を返し、呼び出し側がフォールバックする
 */
// ── 2026-10-08: メニュー行の実行内スナップショット ──
// getActivePlans / getActiveOptions / findPlanByLetter / findOptionByCode が同じ実行内で
// 何度もシートを読み直していた（起動2回・空き枠1+N回・確定2+2N回）のを1回にする。
// 保存は同じ実行内かつ30秒以内だけ（長く走るトリガー内でもほぼ直接読みと同じ鮮度）。
var __menuSnap_ = null;   // {at, rows} / rows=null はメニューシート無し（旧シートへフォールバック）
var MENU_SNAP_TTL_MS_ = 30 * 1000;

function getMenuRows_() {
  if (__menuSnap_ && (Date.now() - __menuSnap_.at) < MENU_SNAP_TTL_MS_) return __menuSnap_.rows;
  const ss = getSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAMES.MENU);
  let rows = null;
  if (sheet) {
    const lastRow = sheet.getLastRow();
    // メニューシート列構造 (Setup_MenuV3.gs MENU_HEADERS と同期):
    // A:コード B:種別 C:名称(英) D:名称(クメール) E:名称(日)
    // F:セダン価格 G:SUV価格 H:セダン所要 I:SUV所要 J:有効 K:備考
    rows = (lastRow < 2) ? [] : sheet.getRange(2, 1, lastRow - 1, 11).getValues();
  }
  __menuSnap_ = { at: Date.now(), rows: rows };
  return rows;
}

function clearMenuSnapshot_() {
  __menuSnap_ = null;
  __bookingCalMemo_ = null;
}

// 予約カレンダーの取得結果を実行内で使い回す（予定 getEvents は毎回カレンダーから直接読む）
var __bookingCalMemo_ = null;
function getBookingCalendar_() {
  if (__bookingCalMemo_) return __bookingCalMemo_;
  const sysCfg = getConfig();
  __bookingCalMemo_ = CalendarApp.getCalendarById(sysCfg.bookingCalendarId) || null;
  return __bookingCalMemo_;
}

function readPlansFromMenuSheet_() {
  const data = getMenuRows_();
  if (data === null) return null;
  const plans = [];

  data.forEach(function(row) {
    const code = String(row[0] || '').trim();
    if (!code) return;
    const kind = String(row[1] || '').trim();
    if (kind !== 'WASH') return; // GLASS は getActiveOptions 側で扱う
    const active = row[9];
    const isActive = (active === true || String(active).toUpperCase() === 'TRUE');
    if (!isActive) return;

    // 旧コード互換: コード 'WASH' → letter='W' に変換(booking.html が letter='W' を送ってくるため)
    const letter = (code.toUpperCase() === 'WASH') ? 'W' : code;
    const nameEn = String(row[2] || '');
    plans.push({
      letter: letter,
      jp: String(row[4] || ''),                          // 名称(日)
      name: nameEn,
      desc: String(row[10] || ''),                       // 備考(管理用)
      descEn: String(row[10] || '') || nameEn,           // 顧客向け説明
      planFull: nameEn + ' (' + letter + ')',
      priceSedan: Number(row[5]) || 0,
      priceSuv: Number(row[6]) || 0,
      durationSedan: Number(row[7]) || 0,
      durationSuv: Number(row[8]) || 0
    });
  });

  return plans;
}

/**
 * 旧「料金設定」シートから WASH プランを読む(Menu v3 移行前の動作)
 * 「メニュー」シート不在時のフォールバック
 */
function readPlansFromLegacyPlanPrices_() {
  // Menu v3: 設定/料金設定 どちらの名前でも動くようヘルパー経由
  const sheet = getPlanPricesSheet_();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];

  const data = sheet.getRange(2, 1, lastRow - 1, 6).getValues();
  const plans = [];

  data.forEach(function(row) {
    const planName = String(row[0] || '').trim();
    if (!planName) return;
    if (planName === '出張料') return;
    if (planName.indexOf('【設定】') === 0) return;

    const parsed = parsePlanRow(planName);
    if (!parsed) return;

    plans.push({
      letter: parsed.letter,
      jp: parsed.jp,
      name: parsed.name,
      desc: String(row[5] || ''),
      descEn: PLAN_DESC_EN[parsed.letter] || parsed.name,
      planFull: planName,
      priceSedan: Number(row[1]) || 0,
      priceSuv: Number(row[2]) || 0,
      durationSedan: Number(row[3]) || 0,
      durationSuv: Number(row[4]) || 0
    });
  });

  return plans;
}

/**
 * プラン名行をパースして letter / jp / name に分解
 *
 * 対応フォーマット:
 *   - 旧形式: "清 KIYOME (A)"        → { jp:'清', name:'KIYOME', letter:'A' }
 *   - 新形式: "SAMURAI WASH (W)"     → { jp:'',  name:'SAMURAI WASH', letter:'W' }
 *   - 新形式: "Samurai Wash (W)"     → { jp:'',  name:'Samurai Wash', letter:'W' }
 *
 * 新規予約は Menu v2 (W) のみ生成。A/B/C/D はパースのみ対応(履歴表示用)。
 */
function parsePlanRow(planName) {
  // (X) の letter を抽出
  const letterMatch = planName.match(/^(.+?)\s*\(([A-Z]+)\)\s*$/);
  if (!letterMatch) return null;
  const fullName = letterMatch[1].trim();
  const letter = letterMatch[2];

  // 旧形式判定: 先頭が漢字1〜2文字 + 半角スペース + 英字単語
  // 例: "清 KIYOME" / "鏡 KAGAMI"
  const oldFormatMatch = fullName.match(/^([一-龥]{1,3})\s+(\S+)$/);
  if (oldFormatMatch) {
    return {
      jp: oldFormatMatch[1],
      name: oldFormatMatch[2],
      letter: letter,
      planFull: planName
    };
  }

  // 新形式: 英字メイン(複数語可)、JP は空
  return {
    jp: '',
    name: fullName,
    letter: letter,
    planFull: planName
  };
}

/**
 * letter（A/B/C/D）から plan オブジェクトを返す
 */
function findPlanByLetter(letter) {
  const plans = getActivePlans();
  for (let i = 0; i < plans.length; i++) {
    if (plans[i].letter === letter) return plans[i];
  }
  return null;
}

/**
 * 出張料を取得
 */
function getDispatchFee() {
  const cfg = getBookingConfig();
  return { sedan: cfg.travelFee, suv: cfg.travelFee };
}

// ====== オプション取得 (Menu v2: GLASS add-on) ======

/**
 * GLASS 等の追加サービス一覧を取得(顧客フローでは WASH と並列扱い)
 *
 * Menu v3 (2026-05-19): 「メニュー」シート優先、なければ旧「オプション」シートにフォールバック
 *
 * 注: 関数名/戻り値の形は後方互換のため維持(booking.html / Router.gs 変更不要)。
 * 概念整理(Daisuke 指示 2026-05-19): GLASS は「オプション(add-on)」ではなく
 * 「WASH と同列の選択肢」。シート上は同じ場所(メニュー)で管理する。
 *
 * @return {Array<Object>} [{code, nameEn, nameKm, nameJp, priceSedan, priceSuv,
 *                            durationSedan, durationSuv, requiresPlan, description}]
 */
function getActiveOptions() {
  // ── Menu v3: 統合シート優先 ──
  const fromMenu = readGlassFromMenuSheet_();
  if (fromMenu !== null) return fromMenu;

  // ── レガシー(オプション シート)フォールバック ──
  return readGlassFromLegacyOptions_();
}

/**
 * 「メニュー」統合シートから WASH 以外の行を読む(種別=GLASS / HEADLIGHT / ...)
 * Menu v4 (2026-09-22): HEADLIGHT 追加に伴い、GLASS 固定から「WASH 以外すべて」に拡張。
 * 戻り値に kind(種別) を含め、ミニアプリ側でカテゴリ分けに使う。
 */
function readGlassFromMenuSheet_() {
  const data = getMenuRows_();
  if (data === null) return null;
  const out = [];

  data.forEach(function(row) {
    const code = String(row[0] || '').trim();
    if (!code) return;
    const kind = String(row[1] || '').trim().toUpperCase();
    if (!kind || kind === 'WASH') return; // WASH は getActivePlans 側
    const active = row[9];
    const isActive = (active === true || String(active).toUpperCase() === 'TRUE');
    if (!isActive) return;

    out.push({
      code:           code,
      kind:           kind,                      // 'GLASS' / 'HEADLIGHT' など(カテゴリ)
      nameEn:         String(row[2] || ''),
      nameKm:         String(row[3] || ''),
      nameJp:         String(row[4] || ''),
      priceSedan:     Number(row[5]) || 0,
      priceSuv:       Number(row[6]) || 0,
      durationSedan:  Number(row[7]) || 0,
      durationSuv:    Number(row[8]) || 0,
      requiresPlan:   '',                        // Menu v2.1 以降 GLASS は WASH 不要
      description:    String(row[10] || '')
    });
  });

  return out;
}

/**
 * 旧「オプション」シートから GLASS を読む(Menu v3 移行前の動作)
 */
function readGlassFromLegacyOptions_() {
  let sheet;
  try {
    sheet = getSheet(SHEET_NAMES.OPTIONS);
  } catch (e) {
    Logger.log('⚠️ getActiveOptions: ' + SHEET_NAMES.OPTIONS + ' シート未作成。migrateMenuV2() か migrateMenuV3_createUnifiedMenu() を実行してください');
    return [];
  }
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];

  const lastCol = Math.max(11, sheet.getLastColumn());
  const data = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
  const options = [];

  data.forEach(function(row) {
    const code = String(row[0] || '').trim();
    if (!code) return;
    const active = row[9];
    if (active !== true && String(active).toUpperCase() !== 'TRUE') return;

    options.push({
      code:           code,
      kind:           'GLASS',                   // 旧オプションシートは GLASS のみ
      nameEn:         String(row[1] || ''),
      nameKm:         String(row[2] || ''),
      nameJp:         String(row[3] || ''),
      priceSedan:     Number(row[4]) || 0,
      priceSuv:       Number(row[5]) || 0,
      durationSedan:  Number(row[6]) || 0,
      durationSuv:    Number(row[7]) || 0,
      requiresPlan:   String(row[8] || '').trim(),
      description:    String(row[10] || '')
    });
  });

  return options;
}

/**
 * コード('GLASS_3' 等)からオプションを検索
 */
function findOptionByCode(code) {
  if (!code) return null;
  const options = getActiveOptions();
  for (let i = 0; i < options.length; i++) {
    if (options[i].code === code) return options[i];
  }
  return null;
}

/**
 * オプションコード群(配列 or カンマ区切り文字列)を解決して option オブジェクト配列にする
 * Menu v4 (2026-09-22): GLASS + HEADLIGHT など複数同時選択に対応
 *
 * @param {Array<string>|string} codes - ['GLASS_3','HEADLIGHT'] または 'GLASS_3,HEADLIGHT'
 * @return {{ok:boolean, options:Array<Object>, invalid?:string}}
 */
function resolveOptionCodes_(codes) {
  let list = [];
  if (Array.isArray(codes)) list = codes;
  else if (typeof codes === 'string' && codes.trim() !== '') list = codes.split(',');

  const seen = {};
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const code = String(list[i] || '').trim();
    if (!code || seen[code]) continue;
    seen[code] = true;
    const opt = findOptionByCode(code);
    if (!opt) return { ok: false, options: [], invalid: code };
    out.push(opt);
  }
  return { ok: true, options: out };
}

/**
 * 種別(kind)から通知・カレンダー用の表示ラベルを返す
 */
function optionKindLabel_(opt) {
  const kind = String((opt && opt.kind) || 'GLASS').toUpperCase();
  if (kind === 'HEADLIGHT') return 'HEADLIGHT';
  if (kind === 'GLASS') return 'GLASS';
  return kind;
}

/**
 * 顧客向け表示名: 'SAMURAI GLASS (3 Windows + Mirrors)' / 'SAMURAI HEADLIGHT'
 * 品目名がカテゴリ名と同じ(単品カテゴリ)なら括弧を付けない
 */
function optionDisplayName_(opt) {
  const cat = 'SAMURAI ' + optionKindLabel_(opt);
  const name = String((opt && opt.nameEn) || '').trim();
  if (!name || name.toUpperCase() === cat) return cat;
  return cat + ' (' + name + ')';
}

/**
 * オプション+車種から追加料金(USD)を取得
 */
function getOptionPriceFor(option, miniappVt) {
  if (!option) return 0;
  return miniappVt === 'SUV以上' ? option.priceSuv : option.priceSedan;
}

/**
 * オプション+車種から追加所要時間(分)を取得
 */
function getOptionDurationFor(option, miniappVt) {
  if (!option) return 0;
  return miniappVt === 'SUV以上' ? option.durationSuv : option.durationSedan;
}

// ====== 車種タイプ変換 ======

/**
 * ミニアプリ側の車種表記 → シート保存用の表記
 * 'セダン以下' → 'セダン', 'SUV以上' → 'SUV'
 */
function normalizeVehicleType(miniappVt) {
  if (miniappVt === 'SUV以上' || miniappVt === 'SUV') return 'SUV';
  return 'セダン';
}

/**
 * プラン+車種から所要時間(分)を取得
 */
function getDurationFor(plan, miniappVt) {
  return miniappVt === 'SUV以上' ? plan.durationSuv : plan.durationSedan;
}

/**
 * プラン+車種から基本料金(USD)を取得（出張料を含まない）
 */
function getBasePriceFor(plan, miniappVt) {
  return miniappVt === 'SUV以上' ? plan.priceSuv : plan.priceSedan;
}

/**
 * プラン+車種から出張料(USD)を取得（料金設定シート「出張料」行から動的取得）
 * 【重要】$2 などの金額はコード内にハードコードしない。
 *         料金設定シートの「出張料」行（セダン/SUV列）の値のみを使う。
 *         シートを書き換えるだけで全フロー（ミニアプリ表示・顧客通知・請求額）に反映される。
 */
function getDispatchFeeFor(miniappVt) {
  const fees = getDispatchFee(); // { sedan, suv } from getBookingConfig().travelFee
  return miniappVt === 'SUV以上' ? (fees.suv || 0) : (fees.sedan || 0);
}

/**
 * プラン+車種から総額(USD)を取得（基本料金 + 出張料）
 * シートの「出張料」値を動的加算するため、将来の料金改定はシート更新のみでOK。
 */
function getPriceFor(plan, miniappVt) {
  return getBasePriceFor(plan, miniappVt) + getDispatchFeeFor(miniappVt);
}

// ====== 空き枠検索 ======

/**
 * 指定日・プラン・車種で空き時間枠を返す
 *
 * @param {string} dateStr - 'YYYY-MM-DD'
 * @param {string} planLetter - 'A' | 'B' | 'C' | 'D'
 * @param {string} miniappVt - 'セダン以下' | 'SUV以上'
 * @return {{ok:boolean, slots?:Array<string>, durationMin?:number, error?:string}}
 */
// 定休日 (0=日, 1=月, ..., 6=土)  ※日曜休業
const CLOSED_WEEKDAYS = [0];

/**
 * カンボジアの祝日（YYYY-MM-DD 形式）
 * 【重要】移動祝日（仏教・水祭り等）は毎年少しずれるため、年度ごとに見直すこと。
 *         公式発表: https://www.mlvt.gov.kh/ / プラカート
 * 下記は 2026 年公式リスト（固定祝日＋概算の移動祝日）。
 */
const CAMBODIA_HOLIDAYS = [
  // 2026
  '2026-01-01', // International New Year Day
  '2026-01-07', // Victory over Genocide Day
  '2026-03-08', // International Women's Day
  '2026-04-14', // Khmer New Year
  '2026-04-15', // Khmer New Year
  '2026-04-16', // Khmer New Year
  '2026-05-01', // International Labour Day
  '2026-05-01', // Visak Bochea Day（移動・要確認）
  '2026-05-08', // Royal Ploughing Ceremony（移動・要確認）
  '2026-05-13', // King Sihamoni's Birthday
  '2026-05-14', // King Sihamoni's Birthday
  '2026-05-15', // King Sihamoni's Birthday
  '2026-06-18', // Queen Mother's Birthday
  '2026-09-24', // Constitution Day
  '2026-10-10', // Pchum Ben Holiday（移動・要確認）
  '2026-10-11', // Pchum Ben Day（移動・要確認）
  '2026-10-12', // Pchum Ben Holiday（移動・要確認）
  '2026-10-15', // King Father Commemoration Day
  '2026-10-29', // King's Coronation Day
  '2026-10-31', // King Father Sihanouk's Birthday
  '2026-11-09', // Independence Day
  '2026-11-23', // Water Festival（移動・要確認）
  '2026-11-24', // Water Festival
  '2026-11-25', // Water Festival
  // 2027 固定祝日（他年分は別途追加）
  '2027-01-01',
  '2027-01-07',
  '2027-03-08'
];

function findAvailableSlots(dateStr, planLetter, miniappVt, optionCodes, opts) {
  // opts（省略可・2026-10-15）: { openClosedDay: true } = 定休日でも枠を出す（専用QRの流入元・期間中のみ）
  // Menu v2.1 (2026-05-08): GLASS 単体予約に対応するため、plan/glass それぞれを optional 化
  // Menu v4 (2026-09-22): optionCodes は複数(カンマ区切り or 配列)。GLASS + HEADLIGHT 同時も可
  // plan または option の少なくとも一方は必要、両方なし = エラー
  let baseDuration = 0;
  let optionDuration = 0;

  if (planLetter && String(planLetter).trim() !== '') {
    const plan = findPlanByLetter(planLetter);
    if (!plan) return { ok: false, error: 'INVALID_PLAN' };
    baseDuration = getDurationFor(plan, miniappVt);
  }

  if (optionCodes) {
    const resolved = resolveOptionCodes_(optionCodes);
    resolved.options.forEach(function(opt) {
      optionDuration += getOptionDurationFor(opt, miniappVt);
    });
  }

  const duration = baseDuration + optionDuration;
  if (!duration) return { ok: false, error: 'INVALID_DURATION' };

  // ── 定休日チェック（日曜）──
  // 'YYYY-MM-DD' からローカル日付の曜日を算出（カンボジア時間）
  const dp = dateStr.split('-');
  const weekday = new Date(Date.UTC(
    parseInt(dp[0], 10),
    parseInt(dp[1], 10) - 1,
    parseInt(dp[2], 10)
  )).getUTCDay(); // 0..6
  if (CLOSED_WEEKDAYS.indexOf(weekday) >= 0 && !(opts && opts.openClosedDay)) {
    return {
      ok: true,
      slots: [],
      durationMin: duration,
      debug: 'closed_day: Closed (Sunday)'
    };
  }

  // ── カンボジア祝日: 営業可(2026-05-06 Daisuke 判断: 日曜だけ休み、祝日は通常営業) ──
  // 旧: ブロックしていた / 新: 祝日でもスロット生成、UI 側はラベルのみ表示

  const cfg = getBookingConfig();
  const buffer = cfg.bufferMinutes || 30;
  const bizStart = cfg.businessHourStart || 9;
  const bizEnd = cfg.businessHourEnd || 18;

  // ── 対象日の既存予約（カレンダー）を取得 ──
  const calendar = getBookingCalendar_();
  if (!calendar) return { ok: false, error: 'CALENDAR_NOT_FOUND' };

  const dayStart = parseDateTimePhnomPenh(dateStr, bizStart, 0);
  const dayEnd = parseDateTimePhnomPenh(dateStr, bizEnd, 0);

  const events = calendar.getEvents(dayStart, dayEnd);
  // 診断用: ブロック元のイベント情報を残す
  const evDiag = events.map(function(ev) {
    try {
      var title = ev.getTitle();
      var s = ev.getStartTime();
      var e = ev.getEndTime();
      var allDay = (typeof ev.isAllDayEvent === 'function' && ev.isAllDayEvent());
      var fmt = function(d) {
        return Utilities.formatDate(d, 'Asia/Phnom_Penh', 'MM/dd HH:mm');
      };
      return (allDay ? '[ALL-DAY]' : '') + title + ' ' + fmt(s) + '-' + fmt(e);
    } catch (err) {
      return '(evt-parse-err)';
    }
  });
  const busyRanges = events.map(function(ev) {
    return {
      start: ev.getStartTime().getTime() - buffer * 60 * 1000,
      end:   ev.getEndTime().getTime() + buffer * 60 * 1000
    };
  });

  Logger.log('🔎 findAvailableSlots date=' + dateStr + ' weekday=' + weekday +
    ' events=' + events.length + ' buffer=' + buffer +
    ' biz=' + bizStart + '-' + bizEnd + ' duration=' + duration +
    (evDiag.length ? ' evts=[' + evDiag.join(' | ') + ']' : ''));

  // ── 候補時刻を 30分刻みで生成 ──
  const now = new Date().getTime();
  const slots = [];
  let skipPast = 0, skipConflict = 0, skipOverflow = 0;
  for (let h = bizStart; h < bizEnd; h++) {
    for (let m = 0; m < 60; m += SLOT_STEP_MIN) {
      const slotStart = parseDateTimePhnomPenh(dateStr, h, m);
      const slotEnd = new Date(slotStart.getTime() + duration * 60 * 1000);

      // 営業終了時刻を超えるならスキップ
      if (slotEnd > dayEnd) { skipOverflow++; continue; }
      // 過去時刻スキップ
      if (slotStart.getTime() < now) { skipPast++; continue; }

      // 既存予約と重複チェック（バッファ込み）
      let conflict = false;
      for (let i = 0; i < busyRanges.length; i++) {
        const b = busyRanges[i];
        if (slotStart.getTime() < b.end && slotEnd.getTime() > b.start) {
          conflict = true;
          break;
        }
      }
      if (conflict) { skipConflict++; continue; }

      slots.push(formatHHmm(h, m));
    }
  }

  // フロントに診断情報を返す（件数のみ）
  // 2026-10-08: 予定タイトル(他の客の名前)は顧客向け API に出さない。サーバーログ(上の Logger.log)には残る
  let debug = 'events=' + events.length +
    ' past=' + skipPast + ' conflict=' + skipConflict + ' overflow=' + skipOverflow;

  return { ok: true, slots: slots, durationMin: duration, debug: debug };
}

// ====== 予約作成 ======

/**
 * 予約を確定する
 *
 * @param {Object} params - {chatId, name, username, customerId, vehicleType, planLetter, date, startTime, location}
 * @return {Object} {status:'ok', bookingId, endTime, amount} or {status:'error', message, slots?}
 */
function createBooking(params) {
  // 流入元の提携先グループへの「予約が入った」は、予約のロックを外してから送る（2026-10-26 SourceGroupNotify.gs）
  const after = {};
  const res = createBookingLocked_(params, after);
  // 予約確定の3方向通知（お客様・管理グループ）もロックの外で。提携先グループより先に送る（2026-10-29 ForumTopicManager.gs）
  // 予約はもう登録済みなので、通知で例外が出ても予約は成功として返す
  if (after.bookingCreated && res && res.status === 'ok') {
    try {
      notifyBookingCreated(after.bookingCreated);
    } catch (e) {
      Logger.log('❌ createBooking: 予約確定の通知失敗（予約は登録済み）bookingId=' + after.bookingCreated.bookingId + ' err=' + e);
    }
  }
  if (after.sourceGroup && res && res.status === 'ok' && typeof notifySourceGroupBooking_ === 'function') {
    notifySourceGroupBooking_(after.sourceGroup.cfg, after.sourceGroup.info);
  }
  // 個人提携の紹介者のグループへの「予約が入った」も同じくロックの外で（2026-10-26 IndividualPartner.gs）
  if (after.individualPartner && res && res.status === 'ok' && typeof notifyIndividualPartnerBooking_ === 'function') {
    notifyIndividualPartnerBooking_(after.individualPartner.shopId, after.individualPartner.info);
  }
  return res;
}

/** createBooking の本体（ScriptLock の中）。after にはロックの外で送る通知を入れる */
function createBookingLocked_(params, after) {
  const lock = LockService.getScriptLock();
  const acquired = lock.tryLock(15 * 1000);
  if (!acquired) {
    return { status: 'error', message: 'システム混雑中。もう一度お試しください。' };
  }

  try {
    // ── 1. バリデーション (Menu v2.1: 2026-05-08 GLASS 単体予約も可) ──
    // planLetter は optional化、ただし plan/glassOption の少なくとも一方は必須
    const vehicleType = params.vehicleType;
    if (vehicleType !== 'セダン以下' && vehicleType !== 'SUV以上') {
      return { status: 'error', message: '車種タイプ不正' };
    }

    // plan は optional (empty string も null として扱う)
    let plan = null;
    if (params.planLetter && String(params.planLetter).trim() !== '') {
      plan = findPlanByLetter(params.planLetter);
      if (!plan) return { status: 'error', message: 'プラン不正: ' + params.planLetter };
    }

    // ── 1-b. オプション(GLASS / HEADLIGHT 等)の解決 ──
    // Menu v4 (2026-09-22): optionCodes(配列) を正とし、旧 glassOption(単一) も互換で受ける
    const codeList = [];
    if (Array.isArray(params.optionCodes)) {
      params.optionCodes.forEach(function(c) { if (c) codeList.push(String(c)); });
    } else if (typeof params.optionCodes === 'string' && params.optionCodes.trim() !== '') {
      params.optionCodes.split(',').forEach(function(c) { if (c.trim()) codeList.push(c.trim()); });
    }
    if (params.glassOption && codeList.indexOf(String(params.glassOption)) < 0) {
      codeList.push(String(params.glassOption));
    }
    const resolved = resolveOptionCodes_(codeList);
    if (!resolved.ok) {
      return { status: 'error', message: 'オプション不正: ' + resolved.invalid };
    }
    const options = resolved.options;             // [{code, kind, nameEn, ...}]
    const optionCodesCsv = options.map(function(o) { return o.code; }).join(',');
    // 互換: 既存の通知・ログが参照する「GLASS 1件」(複数 GLASS は想定外、先頭のみ)
    const glassOpt = options.filter(function(o) { return optionKindLabel_(o) === 'GLASS'; })[0] || null;

    // ── 1-b'. 「最低 1 つ」のバリデーション ──
    if (!plan && options.length === 0) {
      return {
        status: 'error',
        message: 'SAMURAI WASH / GLASS / HEADLIGHT のいずれか1つは選択してください。'
      };
    }

    // ── 1-b''. サービスタイプ判定 (2026-05-20: 店舗作業オプション追加) ──
    // '店舗' = 顧客が店舗に来店してサービスを受ける → 出張料 $0
    // '出張' = 既存通り、顧客指定場所へ出向く → 出張料あり
    // デフォルトは '出張'（既存予約との互換性維持）
    // 2026-10-15: 専用QR（流入元）。場所が決まっている流入元（Picasso 等）は出張扱い＋部屋番号必須
    const srcCfg = (typeof resolveBookingSource_ === 'function') ? resolveBookingSource_(params.chatId, params.src) : null;
    const srcFixedPlace = !!(srcCfg && srcCfg.active && srcCfg.placeName);
    // 顧客入力はシートで数式として解釈されないよう先頭の = + - @ を外す
    const unitNo = srcCfg ? sourceSafeText_(params.unitNo, 40) : '';
    const carModel = srcCfg ? sourceSafeText_(params.carModel, 80) : '';
    if (srcFixedPlace && !unitNo) {
      return { status: 'error', message: 'Please enter your unit number. / 部屋番号を入力してください。' };
    }
    const serviceType = srcFixedPlace ? '出張' : ((params.serviceType === '店舗') ? '店舗' : '出張');
    // 2026-10-29: 出張の「場所のメモ」（建物名・入口・駐車場の階など・任意）。予約タブ 場所補足・管理通知・現場アプリへ
    const placeNote = bookingPlaceNote_(params.placeNote, srcFixedPlace, serviceType);

    // ── 1-c. 料金・所要時間の合算 ──
    const baseDuration = plan ? getDurationFor(plan, vehicleType) : 0;
    let optionDuration = 0;
    let optionAmount = 0;
    const optionLines = [];                       // [{opt, amount, duration}] 通知・カレンダー用
    options.forEach(function(opt) {
      const d = getOptionDurationFor(opt, vehicleType);
      const a = getOptionPriceFor(opt, vehicleType);
      optionDuration += d;
      optionAmount += a;
      optionLines.push({ opt: opt, amount: a, duration: d });
    });
    const duration = baseDuration + optionDuration;

    const baseAmount = plan ? getBasePriceFor(plan, vehicleType) : 0;
    const glassAmount = getOptionPriceFor(glassOpt, vehicleType); // 互換(ファネルログ等)
    // 店舗作業は出張料ゼロ、出張作業のみ料金設定シートの「出張料」を加算
    // 2026-10-26: 流入元タブで「出張料なし」の流入元（Picasso 住民）は出張料ゼロ
    const srcNoFee = !!(srcCfg && srcCfg.active && srcCfg.noDispatchFee);
    const dispatchFeeAmount = (serviceType === '店舗' || srcNoFee) ? 0 : getDispatchFeeFor(vehicleType);
    const serviceSubtotal = baseAmount + optionAmount;           // 割引対象(WASH+GLASS+HEADLIGHT)
    const subtotal = serviceSubtotal + dispatchFeeAmount;        // 表示上の合計(出張料含む、割引前)

    // ── 1-d. キャンペーン割引(Menu v2 / 2026-05-06: GRAND OPENING -30%) ──
    // 採用: 案a — サービス料金(WASH+GLASS)のみに -X%。出張料は通常価格(透明性)。
    // 2026-10-15: 流入元の特典（品目別の割引率）が効く予約は全体キャンペーンを使わない（併用不可）。期間は SourceCampaign.gs が判定
    //   （2026-10-25: 「サービス割引は常時」の流入元は期間外もサービス割引(%)）
    const srcDisc = (srcCfg && typeof computeSourceDiscount_ === 'function')
      ? computeSourceDiscount_(srcCfg, params.date,
          (plan ? [{ code: 'WASH', amount: baseAmount }] : []).concat(
            optionLines.map(function(l) { return { code: l.opt.code, amount: l.amount }; })))
      : null;
    const cfg = getBookingConfig();
    // 2026-10-26: 提携店QR経由のお客様は定価・全体キャンペーン対象外（2026-08-10 裁可⑩。お客様は店に定価を払う）。
    //   車屋の紹介元と流入元（src）は同時に付かない（どちらかを読むともう一方を外す）。個人提携は流入元と両立する（2026-10-27）。
    //   個人提携（IndividualPartner.gs）のお客様も紹介料が付くので同じく対象外（getReferralPartnerRef_ は個人提携を含む・2026-10-26）
    //   代わりに紹介割引（配分の設定）があれば使う（2026-10-27 ReferralAttribution.gs）
    const campCfg = cfg.campaign || { active: false, percent: 0 };
    const partnerRef = (typeof getReferralPartnerRef_ === 'function') ? getReferralPartnerRef_(params.chatId) : '';
    const shopNoCamp = !srcDisc && !!partnerRef;
    // 紹介元の提携先（予約タブ「紹介元shop_id」）。個人提携は紹介料の月次集計に使う（v7-operations/IndividualPartnerOps.gs）
    //   流入元の予約には車屋の紹介元は付けない。個人提携は当社集金なので流入元の予約にも付ける（2026-10-27 ReferralAttribution.gs）
    const partnerIsIndiv = !!(partnerRef && typeof isIndividualPartnerShop_ === 'function' && isIndividualPartnerShop_(partnerRef));
    // 紹介者ご本人の予約（2026-10-27 ReferralAttribution.gs ⑦）: 予約の時に割引・紹介料は付けない（紹介元shop_id を空に）
    //   本人かどうかは Telegram の署名で確かめた user.id（Router.gs が _authUserId に入れる）と chat_id が一致する時だけ
    const selfPartner = (typeof selfPartnerDiscount_ === 'function') ? selfPartnerDiscount_(params.chatId, params._authUserId) : null;
    const referralShopId = selfPartner ? '' : ((srcCfg && !partnerIsIndiv) ? '' : partnerRef);
    const indivPartner = (referralShopId && typeof individualPartnerInfo_ === 'function') ? individualPartnerInfo_(referralShopId) : null;
    // 配分の設定（2026-10-27）: 個人提携の紹介割引。割引は1つだけ＝流入元の特典が効く予約では使わない
    const referralPct = (indivPartner && !srcDisc && typeof effectiveReferralDiscount_ === 'function')
      ? effectiveReferralDiscount_(indivPartner, referralShopId) : 0;
    const referralCamp = (referralPct > 0 && typeof referralCampaign_ === 'function') ? referralCampaign_(referralPct, indivPartner.name) : null;
    // 紹介のお客様は全体キャンペーンの代わりに紹介割引（無ければ定価）。紹介者ご本人は本人割引。流入元の特典が効く予約はどれも使わない
    const camp = srcDisc ? { active: false, percent: 0 }
      : (selfPartner && typeof selfPartnerCampaign_ === 'function') ? selfPartnerCampaign_(selfPartner)
      : (shopNoCamp ? (referralCamp || { active: false, percent: 0 }) : campCfg);
    // 画面で見せた割引と、ここで使う割引が食い違う（QR → START の直後に開いた・配分やキャンペーンが変わった等）
    //   → 予約は作らず、画面に取り直してもらう。campaignPct が無い古い画面は「見せたのに無い」だけ確かめる
    //   画面はキャンペーン／紹介割引を見せたが、ここでは流入元の特典が効く（画面を開いた後に流入元が付いた）も同じ
    if (srcDisc && params.campaignShown === true) {
      return { status: 'error', code: 'PRICE_CHANGED', message: 'Prices have been updated. Please check your selection again.' };
    }
    if (!srcDisc && params.campaignShown === true) {
      const effPct = (camp.active && camp.percent > 0) ? Number(camp.percent) : 0;
      const shownPct = (params.campaignPct === undefined || params.campaignPct === null || params.campaignPct === '')
        ? null : Number(params.campaignPct);
      if (!effPct || (shownPct !== null && isFinite(shownPct) && Math.abs(shownPct - effPct) > 0.001)) {
        return { status: 'error', code: 'PRICE_CHANGED', message: 'Prices have been updated. Please check your selection again.' };
      }
    }
    let discountAmount = 0;
    if (srcDisc) {
      discountAmount = srcDisc.total;
    } else if (camp.active && camp.percent > 0) {
      discountAmount = Math.round(serviceSubtotal * camp.percent) / 100;
    }
    const amount = Math.max(0, Math.round((subtotal - discountAmount) * 100) / 100); // 請求総額(WASH+GLASS×(1-%) + Delivery)
    const srcPerkText = !srcCfg ? '' :
      (srcDisc ? sourcePerkSummaryJa_(srcCfg, params.date) + ' -$' + srcDisc.total : '期間外・特典なし');

    // ── 2. 空き枠再確認(ロック後に取り直し) ──
    // 2026-10-08: WASH なし(GLASS/HEADLIGHT 単体)の予約も再確認する（メニューシートの所要時間 H/I 列が全行 >0 であること）。
    //   画面側で空き枠を先読み・キャッシュするようになったため、最終判断は常にここで行う。
    {
      const avail = findAvailableSlots(params.date, plan ? params.planLetter : '', vehicleType, optionCodesCsv,
        { openClosedDay: !!(srcCfg && sourceOpensClosedDay_(srcCfg, params.date)) });
      if (!avail.ok) return { status: 'error', message: '空き枠取得失敗: ' + avail.error };
      if (avail.slots.indexOf(params.startTime) < 0) {
        return {
          status: 'error',
          message: 'その時間は先約が入りました。別の時刻を選択してください。',
          slots: avail.slots
        };
      }
    }

    // ── 3. 時刻計算 ──
    // ⚠️ タイムゾーン注意: GAS実行環境のロケールに依存しないよう、
    //   終了時刻は Utilities.formatDate + Asia/Phnom_Penh で確実にPP時刻に整形する。
    //   （以前 toPhnomPenhHM() を使っていたがUTC計算が混入し誤表示した経緯あり）
    const hm = params.startTime.split(':');
    const startDt = parseDateTimePhnomPenh(params.date, parseInt(hm[0], 10), parseInt(hm[1], 10));
    const endDt = new Date(startDt.getTime() + duration * 60 * 1000);
    const endTimeStr = Utilities.formatDate(endDt, BOOKING_TZ, 'HH:mm');
    Logger.log('🕒 createBooking time calc: start=' + params.startTime +
      ' duration=' + duration + 'min end=' + endTimeStr +
      ' (startDt=' + startDt.toISOString() + ' endDt=' + endDt.toISOString() + ')');

    // ── 4. 位置情報をパース ──
    const locationStr = srcFixedPlace ? sourceLocationString_(srcCfg) : params.location;
    const loc = parseLocationString(locationStr);
    if (srcFixedPlace && !loc.lat && srcCfg.lat && srcCfg.lng) { loc.lat = srcCfg.lat; loc.lng = srcCfg.lng; }

    // ── 5. 予約ID採番 ──
    const bookingId = generateDateSeqId('BK', SHEET_NAMES.BOOKINGS, '予約ID');

    // ── 6. カレンダー登録 ──
    const calendar = getBookingCalendar_();
    // タイトル / ラベル: plan / options の有無で分岐(WASH なしの単体予約も対応)
    const titleParts = [];
    if (plan) titleParts.push(plan.letter);
    options.forEach(function(o) { titleParts.push(o.code); });
    const eventTitle = (srcCfg ? '🏢' + srcCfg.label + (unitNo ? ' #' + unitNo : '') + ' ' : '') +
                       '【' + titleParts.join('+') + '】' +
                       (params.name || 'Guest') + ' / ' + normalizeVehicleType(vehicleType);

    const planDescLine = plan ? ('プラン: ' + plan.planFull + '\n') : '';
    const optionDescLines = optionLines.map(function(l) {
      return optionKindLabel_(l.opt) + ': ' + l.opt.nameEn + ' (' + l.opt.code + ')\n';
    }).join('');
    const calPriceParts = [];
    if (plan) calPriceParts.push('WASH $' + baseAmount);
    optionLines.forEach(function(l) { calPriceParts.push(optionKindLabel_(l.opt) + ' $' + l.amount); });
    const calendarDesc =
      '予約ID: ' + bookingId + '\n' +
      planDescLine +
      optionDescLines +
      '車種: ' + vehicleType + '\n' +
      '顧客: ' + params.name + ' (chat_id=' + params.chatId + ')\n' +
      '場所: ' + locationStr + '\n' +
      (placeNote ? '場所メモ: ' + placeNote + '\n' : '') +
      (srcCfg ? '流入元: ' + sourceDisplay_(srcCfg) + (unitNo ? '・部屋 ' + unitNo : '') + '\n特典: ' + srcPerkText + '\n' : '') +
      (carModel ? '車: ' + carModel + '\n' : '') +
      '料金: ' + calPriceParts.join(' + ') +
      ' + 出張料 $' + dispatchFeeAmount +
      ' = 合計 $' + amount;
    const event = calendar.createEvent(eventTitle, startDt, endDt, {
      description: calendarDesc,
      location: loc.mapsUrl || locationStr
    });
    const calendarEventId = event.getId();

    // ── 7. シートへ記録 ──
    const bookingRow = {
      '予約ID':         bookingId,
      '顧客ID':         params.customerId || '',
      'チャットID':     String(params.chatId),
      '車種タイプ':     normalizeVehicleType(vehicleType),
      '車種名':         carModel,
      'プラン':         plan ? plan.planFull : '',
      'オプション':     optionCodesCsv,                              // 'GLASS_3' / 'GLASS_3,HEADLIGHT' / ''
      '予約日':         ymdToSheetDate_(params.date),  // 文字列でなく日付値で記録（ダッシュボード $0 集計バグ対策）
      '予約時刻':       params.startTime,
      '所要時間(分)':   duration,
      '料金(USD)':      amount,                                    // 割引後の最終請求額
      '進行状態':       '予約確定',
      '緯度':           loc.lat || '',
      '経度':           loc.lng || '',
      '住所':           '',
      '場所補足':       placeNote ? "'" + placeNote : '',   // 文字として書く（「3/4」を日付にしない）
      'マップリンク':   loc.mapsUrl || '',
      'カレンダーID':   calendarEventId,
      '予約登録日時':   new Date(),
      '決済状態':       '未清算',
      '請求額(USD)':    amount,
      'スクショURL':    '',
      '入金確認日時':   '',
      'QR送信日時':     '',
      '催促回数':       0,
      '最終催促日時':   '',
      '管理者メモ':     '',
      // ── キャンペーン分析用 3 列 (Menu v2: 2026-05-06) ──
      '割引前金額(USD)': subtotal,                                  // WASH+GLASS+Delivery の合計(割引前)
      '割引額(USD)':    discountAmount,                            // 割引で引かれた額(0 = キャンペーンなし)
      'キャンペーン名': srcDisc ? (srcCfg.label + ' 特典')
                      : ((camp && camp.active && discountAmount > 0)
                        ? (camp.referral ? '紹介割引（' + camp.partnerName + '）'
                          : camp.self ? '紹介者ご本人割引（' + camp.partnerName + '）' : (camp.nameEn || '')) : ''),
      // ── サービスタイプ (2026-05-20: 店舗/出張区分) ──
      'サービスタイプ': serviceType,                                // '店舗' or '出張'
      // ── 専用QR（流入元）(2026-10-15 SourceCampaign.gs) ──
      '流入元':         srcCfg ? srcCfg.code : '',                 // チャネル別コード（picasso_signage 等）
      '特典':           srcPerkText,
      '部屋番号':       unitNo,
      // ── 紹介元の提携先（店QR）(2026-10-26 IndividualPartner.gs) ──
      '紹介元shop_id':  referralShopId
    };
    // 個人提携は予約した時の紹介料率を写す（配分を月の途中で変えても、変える前の予約の率が変わらない・2026-10-27）
    if (indivPartner) bookingRow[BOOKING_REFERRAL_RATE_COL] = indivPartner.rate;
    appendRow(SHEET_NAMES.BOOKINGS, bookingRow);
    // 画面の ?src= だけで来た（/start を経ていない）場合も、以後の案内のために紐付けを残す
    if (srcCfg && !getSourceRefForCustomer(params.chatId)) setSourceRefForCustomer_(String(params.chatId), srcCfg.code);
    if (srcCfg) warnIfSourceColumnsMissing_();
    if (referralShopId && typeof warnIfReferralColumnMissing_ === 'function') warnIfReferralColumnMissing_(!!indivPartner);

    // ── 7-b. ファネル計測ログ(失敗してもメイン処理は継続) ──
    // 2026-05-20 fix: GLASS 単体予約時 plan が null になるため、null ガードを追加
    if (typeof logFunnelEvent === 'function') {
      logFunnelEvent(params.chatId, 'booking_completed', 'booking.html', bookingId, {
        plan: plan ? plan.letter : null,
        glass: glassOpt ? glassOpt.code : null,
        options: optionCodesCsv || null,
        amount: amount,
        vehicleType: vehicleType,
        serviceType: serviceType,
        source: srcCfg ? srcCfg.code : null
      });
    }

    // ── 8. 3方向通知（送るのはロックの外 createBooking。消えたトピックの作り直しがロックを取るため・2026-10-29） ──
    const createdInfo = {
      bookingId: bookingId,
      chatId: params.chatId,
      name: params.name,
      plan: plan,
      glassOption: glassOpt,        // 互換(単一 GLASS)
      glassAmount: glassAmount,     // 互換
      options: optionLines,         // Menu v4: [{opt, amount, duration}] 全オプション
      vehicleType: vehicleType,
      date: params.date,
      startTime: params.startTime,
      endTime: endTimeStr,
      duration: duration,
      baseAmount: baseAmount,
      dispatchFee: dispatchFeeAmount,
      subtotal: subtotal,
      discountAmount: discountAmount,
      campaign: (camp && camp.active && camp.percent > 0) ? camp : null,
      amount: amount,
      mapsUrl: loc.mapsUrl || locationStr,
      serviceType: serviceType,                      // '店舗' or '出張' (2026-05-20)
      // 2026-10-15: 専用QR（流入元）
      source: srcCfg ? { code: srcCfg.code, label: srcCfg.label, display: sourceDisplay_(srcCfg), lang: srcCfg.lang, placeName: srcCfg.placeName } : null,
      srcDiscount: srcDisc,
      srcPerkText: srcPerkText,
      unitNo: unitNo,
      carModel: carModel,
      placeNote: placeNote,
      // 2026-10-26: 個人提携の紹介（管理通知に1行）
      referralShopId: referralShopId,                // 予約の「紹介元shop_id」と同じ値（確定文の支払い案内の判定・2026-12-03）
      referralAdminLine: selfPartner
        ? '🙋 紹介者ご本人のご予約: ' + selfPartner.name + '（' + selfPartner.pct + '%引き・紹介料なし・お支払いは当社へ）\n'
        : (indivPartner && typeof individualAdminLine_ === 'function') ? individualAdminLine_(indivPartner.name, indivPartner.rate, indivPartner.kind) : ''
    };
    if (after) after.bookingCreated = createdInfo;
    else notifyBookingCreated(createdInfo);

    // ── 9. 流入元（レジデンス等）の提携先グループへ「予約が入った」（2026-10-26 SourceGroupNotify.gs） ──
    // 予約確定文に「管理側にも共有されます」を出した予約だけ（同じ時点で判定）。送るのはロックの外（createBooking）
    if (after && srcCfg && typeof sourceGroupSharesBooking_ === 'function' && sourceGroupSharesBooking_(srcCfg)) {
      after.sourceGroup = { cfg: srcCfg, info: {
        bookingId: bookingId, plan: plan, options: optionLines, vehicleType: vehicleType, carModel: carModel,
        date: params.date, startTime: params.startTime, endTime: endTimeStr, unitNo: unitNo
      } };
      markSourceGroupBooking_(srcCfg, after.sourceGroup.info);   // 作業の通知に使う印は、ここ（ロック内）で付ける
    }
    // ── 9-b. 個人提携の紹介者のグループへ「予約が入った」（2026-10-26 IndividualPartner.gs）。送るのはロックの外（createBooking） ──
    if (after && indivPartner) {
      after.individualPartner = { shopId: referralShopId, info: {
        bookingId: bookingId, plan: plan, options: optionLines, vehicleType: vehicleType, carModel: carModel,
        date: params.date, startTime: params.startTime, endTime: endTimeStr
      } };
    }
    // ── 9-c. 紹介者ご本人の予約も、ご本人のグループへ（2026-10-28 Daisuke・金額・地図・駐車のお願い入り）。紹介元shop_id は空のまま ──
    if (after && selfPartner) {
      after.individualPartner = { shopId: selfPartner.shopId, info: {
        bookingId: bookingId, plan: plan, options: optionLines, vehicleType: vehicleType, carModel: carModel,
        date: params.date, startTime: params.startTime, endTime: endTimeStr,
        self: true, name: selfPartner.name,
        selfPct: (camp && camp.self && discountAmount > 0) ? camp.percent : 0,
        serviceSubtotal: serviceSubtotal, discountAmount: discountAmount, dispatchFee: dispatchFeeAmount, amount: amount,
        mapsUrl: loc.mapsUrl || locationStr, inStore: serviceType === '店舗'
      } };
    }

    return {
      status: 'ok',
      bookingId: bookingId,
      endTime: endTimeStr,
      amount: amount
    };

  } catch (err) {
    Logger.log('❌ createBooking error: ' + err + ' stack=' + (err.stack || ''));
    return { status: 'error', message: 'システムエラー: ' + err.message };
  } finally {
    lock.releaseLock();
  }
}

// ====== 3方向通知 ======

/**
 * この予約の代金を店が集めるか（集めるなら店の shop_id、当社が集めるなら ''）。
 * 決済 QR を送らない判定（PaymentManager.gs sendPaymentQR → getValidShopRefForBooking_）と同じ見方:
 *   予約の「紹介元shop_id」があればそれ、無ければ今の紐付け。個人提携は当社集金。判定できない時は ''（今までの文のまま）
 */
function bookingShopPayId_(info) {
  try {
    if (!info || typeof getValidShopRefForBooking_ !== 'function') return '';
    return String(getValidShopRefForBooking_({ '紹介元shop_id': info.referralShopId || '' }, info.chatId) || '');
  } catch (e) {
    Logger.log('⚠️ bookingShopPayId_: ' + e);
    return '';
  }
}

/** 確定文に出す店名（取れなければ ''＝「ご紹介のお店」の文にする） */
function bookingShopPayName_(shopId) {
  try {
    return (typeof getShopNameById_ === 'function') ? String(getShopNameById_(shopId) || '').trim() : '';
  } catch (e) {
    return '';
  }
}

/**
 * 予約確定通知（顧客 + 管理グループ）
 */
function notifyBookingCreated(info) {
  const cfg = getConfig();

  // ── サービスタイプ (2026-05-20: 店舗/出張区分) ──
  // 互換性のためデフォルトは '出張'。'店舗' のときは出張料を表示しない。
  const serviceType = info.serviceType || '出張';
  const isInStore = (serviceType === '店舗');

  // ── 顧客へ(英語メイン + クメール語サブ / Menu v2 / 2026-05-06)──
  // Menu v2.1 (2026-05-08): plan が null の場合(GLASS 単体予約)もハンドル
  const baseAmt = (typeof info.baseAmount === 'number') ? info.baseAmount : 0;
  const feeAmt  = (typeof info.dispatchFee === 'number') ? info.dispatchFee : 0;
  const glassAmt = (typeof info.glassAmount === 'number') ? info.glassAmount : 0;
  const subtotal = (typeof info.subtotal === 'number') ? info.subtotal : (baseAmt + glassAmt + feeAmt);
  const discount = (typeof info.discountAmount === 'number') ? info.discountAmount : 0;
  const camp = info.campaign || null;
  const glassOpt = info.glassOption || null;
  // Menu v4 (2026-09-22): options = [{opt, amount, duration}] 全オプション(GLASS/HEADLIGHT)。
  // 旧呼び出し(glassOption 単一)との互換のため、options 未指定なら glassOption から組み立てる
  const optionLines = Array.isArray(info.options)
    ? info.options
    : (glassOpt ? [{ opt: glassOpt, amount: glassAmt, duration: 0 }] : []);
  const optionAmtTotal = optionLines.reduce(function(s, l) { return s + (Number(l.amount) || 0); }, 0);
  // plan が null の場合は WASH なしの単体予約
  const hasPlan = !!(info.plan);
  // 顧客向け表示名: 各サービスは対等(GLASS は add-on ではなく単品メニュー)
  const serviceNames = [];
  if (hasPlan) serviceNames.push(info.plan.name || 'SAMURAI WASH');
  optionLines.forEach(function(l) {
    serviceNames.push(optionDisplayName_(l.opt));
  });
  const planDisplayName = serviceNames.length ? serviceNames.join(' + ') : 'SAMURAI Service';

  // 対外(顧客向け)の USD 表記は「数字+$」後置で統一(カンボジア慣習)
  const usd = function(n) { return (typeof n === 'number' ? n : Number(n) || 0) + '$'; };
  const usd2 = function(n) { return (Number(n) || 0).toFixed(2) + '$'; };

  // 案a: サービス料金のみ -30%、Delivery は通常価格
  const serviceSubtotal = baseAmt + optionAmtTotal;
  const serviceAfterDiscount = serviceSubtotal - discount;

  // 店に払うお客様か（提携している車屋の QR から来た予約。個人提携は当社に払うので対象外・2026-12-03）
  const shopPayId = bookingShopPayId_(info);

  let customerText =
    '✅ Booking confirmed! / ការកក់ទទួលបានជោគជ័យ!\n' +
    '━━━━━━━━━━━━━━━━\n' +
    '📋 ' + info.bookingId + '\n' +
    '📦 Service: ' + planDisplayName + '\n';
  customerText +=
    '📅 ' + info.date + ' ' + info.startTime + ' - ' + info.endTime + '\n' +
    '━━━━━━━━━━━━━━━━\n';
  // WASH 行(plan ありの時だけ)
  if (hasPlan) {
    customerText += '💰 ' + (info.plan.name || 'WASH') + ':   ' + usd(baseAmt) + '\n';
  }
  // オプション行(GLASS / HEADLIGHT ごとに1行)
  optionLines.forEach(function(l) {
    const icon = (optionKindLabel_(l.opt) === 'HEADLIGHT') ? '💡' : '✨';
    customerText += icon + ' ' + optionDisplayName_(l.opt).replace(/^SAMURAI /, '') + ':  ' + usd(l.amount) + '\n';
  });
  if (camp && discount > 0) {
    customerText +=
      '─────────────────\n' +
      '📊 Service subtotal:        ' + usd2(serviceSubtotal) + '\n' +
      ((camp.referral || camp.self) ? '🎁 ' : '🎌 ') + (camp.nameEn || 'Campaign') + ' (-' + camp.percent + '%):  -' + usd2(discount) + '\n' +
      '✓ Service (after discount): ' + usd2(serviceAfterDiscount) + '\n';
  }
  // サービスタイプによってデリバリー費の表示を分岐
  if (isInStore) {
    customerText += '🏪 In-store service / សេវានៅហាង:  0$\n';
  } else if (feeAmt > 0) {
    // 2026-10-08: 出張料 0（当面徴収しない・Daisuke 指示）のときは行ごと出さない
    customerText += '🚚 Delivery fee / ថ្លៃដឹកជញ្ជូន:  ' + usd(feeAmt) + '\n';
  }
  customerText +=
    '─────────────────\n' +
    '💵 Total / សរុប:                  ' + (typeof info.amount === 'number' ? usd2(info.amount) : info.amount + '$') + '\n' +
    '━━━━━━━━━━━━━━━━\n';

  // ── 店舗作業: 来店案内 / 出張作業: 通常フロー ──
  if (isInStore) {
    customerText +=
      '🏪 Please come to our office\n' +
      '   សូមអញ្ជើញមកការិយាល័យ\n' +
      '━━━━━━━━━━━━━━━━\n' +
      '📍 Samurai Motors Office\n' +
      '   https://maps.app.goo.gl/wEHuqw2fry4QJQ5y6\n' +
      '\n' +
      '⏰ Please arrive at ' + info.startTime + '\n' +
      '   សូមមកដល់នៅម៉ោង ' + info.startTime + '\n' +
      '━━━━━━━━━━━━━━━━\n' +
      '👤 Your specialist: Run Kosal\n' +
      '   (Field-trained · Premium care)\n' +
      '━━━━━━━━━━━━━━━━\n' +
      '📋 What happens next:\n' +
      '⏰ 1h before: Reminder + map link\n' +
      '🏪 On arrival: We greet you at the office\n' +
      '📷 Service: Before photos via Telegram\n' +
      '✨ After: After photos' + (shopPayId ? '' : ' + QR for payment') + '\n' +
      '🙏 24h later: Feedback request\n' +
      '━━━━━━━━━━━━━━━━\n';
  } else {
    customerText +=
      '👤 Your specialist: Run Kosal\n' +
      '   (Field-trained · Premium care)\n' +
      '━━━━━━━━━━━━━━━━\n' +
      '📋 What happens next:\n' +
      '⏰ 1h before: Reminder + map link\n' +
      '📷 Service: Before photos via Telegram\n' +
      '✨ After: After photos' + (shopPayId ? '' : ' + QR for payment') + '\n' +
      '🙏 24h later: Feedback request\n' +
      '━━━━━━━━━━━━━━━━\n';
  }

  if (shopPayId) {
    // 提携店（車屋）の QR から来たお客様は店に払う＝当社の QR は送らない（PaymentManager.gs sendPaymentQR と同じ判定）。
    // クメール語は Panha 校閲ずみ（2026-12-03・お金の向き＝ឱ្យហាង。Run Kosal の確認待ち）
    const shopPayName = bookingShopPayName_(shopPayId);
    const kmShop = /^ហាង/.test(shopPayName) ? shopPayName : 'ហាង ' + shopPayName;   // ហាង を重ねない
    customerText +=
      '💳 Payment / ការបង់ប្រាក់\n' +
      (shopPayName ? 'Please pay at ' + shopPayName + '.\n' : 'Please pay at the shop that referred you.\n') +
      'We will not send you a payment QR.\n' +
      '\n' +
      (shopPayName ? 'សូមបង់ប្រាក់ឱ្យ' + kmShop + '។\n' : 'សូមបង់ប្រាក់ឱ្យហាងដែលបានណែនាំអ្នកមក។\n') +
      'យើងនឹងមិនផ្ញើ QR Code សម្រាប់បង់ប្រាក់ទេ។\n' +
      '━━━━━━━━━━━━━━━━\n' +
      'Thank you! / សូមអរគុណ!';
  } else {
    customerText +=
      '💳 Payment / ការបង់ប្រាក់\n' +
      'After service completion, we will send you a QR code via Telegram.\n' +
      'Please make payment using that QR code.\n' +
      '\n' +
      'បន្ទាប់ពីលាងសម្អាតរួច យើងនឹងផ្ញើ QR Code\n' +
      'តាម Telegram។ សូមបង់ប្រាក់តាម QR Code នោះ។\n' +
      '━━━━━━━━━━━━━━━━\n' +
      'Thank you! / សូមអរគុណ!';
  }
  // 2026-10-15: 英語メインの流入元（Picasso 等）は英語＋日本語の確定文（駐車場所のお願いも同梱）
  // （info.source は有効な流入元のときだけ入る＝ resolveBookingSource_ が無効な紐付けを返さない）
  const enjaSource = !!(info.source && info.source.lang === 'en-ja' && typeof buildSourceCustomerConfirm_ === 'function');
  if (enjaSource) customerText = buildSourceCustomerConfirm_(info);
  sendMessage(BOT_TYPE.BOOKING, info.chatId, customerText);

  // ── 駐車場所のヒアリング（出張作業のみ、店舗作業は不要） ──
  // 出張: カンボジアはビル駐車場で階が多いため、車両前面の写真と階数を聞く
  // 店舗: 顧客が車を持って来るので、階数等は不要
  if (!isInStore && !enjaSource) {
    const parkingInfoText =
      '📍 សូមផ្ញើបន្ថែម / Please also send:\n' +
      '━━━━━━━━━━━━━━━━\n' +
      '1️⃣ 📸 រូបថតពីខាងមុខរថយន្តនៅកន្លែងចត\n' +
      '    Front photo of your car (at parking spot)\n' +
      '2️⃣ 🏢 ជាន់ទីប៉ុន្មាន?\n' +
      '    Which floor is your car parked on?\n' +
      '━━━━━━━━━━━━━━━━\n' +
      '🙏 ដើម្បីឱ្យក្រុមការងាររបស់យើងរកឃើញរថយន្តរបស់អ្នកបានឆាប់\n' +
      '🙏 So our team can locate your car quickly.';
    sendMessage(BOT_TYPE.BOOKING, info.chatId, parkingInfoText);
  }

  // ── 管理グループへ（顧客トピック内） ──
  // stale thread_id が残っている（例: 管理グループのチャットログを消してトピック削除した）ケースに備え、
  // getOrCreateTopic + 自動再作成フォールバック付きの sendToCustomerTopicWithRecovery を使う
  const custRow = findCustomerRow(info.chatId);
  const customerObj = (custRow && custRow.data) ? {
    chatId:    info.chatId,
    firstName: (custRow.data['氏名'] || info.name || '').toString(),
    lastName:  '',
    username:  custRow.data['ユーザー名'] || ''
  } : {
    chatId:    info.chatId,
    firstName: info.name || '',
    lastName:  '',
    username:  ''
  };

  const serviceTypeTag = isInStore ? '🏪 店舗作業' : '🚗 出張作業';

  let adminText =
    '🆕 新規予約 [' + serviceTypeTag + ']\n' +
    '━━━━━━━━━━━━━━━━\n' +
    '予約番号: ' + info.bookingId + '\n' +
    '顧客: ' + (info.name || 'Guest') + ' (chat_id=' + info.chatId + ')\n';
  if (info.source && typeof sourceAdminLinesForBooking_ === 'function') adminText += sourceAdminLinesForBooking_(info);
  if (info.referralAdminLine) adminText += info.referralAdminLine;
  if (hasPlan) {
    adminText += 'プラン: ' + info.plan.planFull + '\n';
  } else {
    adminText += '⚠️ プラン: なし (WASH なしの単体予約)\n';
  }
  optionLines.forEach(function(l) {
    adminText += optionKindLabel_(l.opt) + ': ' + l.opt.nameEn + ' (' + l.opt.code + ')\n';
  });
  adminText +=
    '車種: ' + info.vehicleType + '\n' +
    '日時: ' + info.date + ' ' + info.startTime + '〜' + info.endTime + ' (' + info.duration + '分)\n';
  // 料金内訳: hasPlan / options の有無で組み立て
  const priceParts = [];
  if (hasPlan) priceParts.push('WASH $' + baseAmt);
  optionLines.forEach(function(l) { priceParts.push(optionKindLabel_(l.opt) + ' $' + l.amount); });
  const priceJoin = priceParts.join(' + ');

  // サービスタイプによって料金内訳の表示を分岐
  const feeLabel = isInStore ? '店舗作業(出張料なし)' : ('出張料 $' + feeAmt);
  if (camp && discount > 0) {
    adminText +=
      '料金: ' + priceJoin + ' = サービス計 $' + serviceSubtotal.toFixed(2) +
      (camp.referral
        ? '\n🎁 紹介割引 (' + (camp.partnerName || '') + ' -' + camp.percent + '%): -$' + discount.toFixed(2)
        : camp.self
        ? '\n🎁 紹介者ご本人割引 (' + (camp.partnerName || '') + ' -' + camp.percent + '%): -$' + discount.toFixed(2)
        : '\n🎌 キャンペーン (' + (camp.nameEn || '') + ' -' + camp.percent + '%): -$' + discount.toFixed(2)) +
      '\n→ サービス計(割引後): $' + serviceAfterDiscount.toFixed(2) +
      (isInStore ? '\n🏪 店舗作業のため出張料なし' : ('\n+ 出張料: $' + feeAmt)) +
      '\n→ 請求額: $' + (typeof info.amount === 'number' ? info.amount.toFixed(2) : info.amount);
  } else if (info.srcDiscount && discount > 0) {
    // 流入元の特典（品目別の割引率・2026-10-15）
    adminText +=
      '料金: ' + priceJoin + ' = サービス計 $' + serviceSubtotal +
      '\n🎁 ' + info.source.label + ' 特典: -$' + discount + '（' +
      info.srcDiscount.detail.map(function(d) { return d.code + ' -' + d.pct + '%'; }).join(' / ') + '）' +
      '\n+ ' + feeLabel +
      '\n→ 請求額: $' + info.amount;
  } else {
    adminText +=
      '料金: ' + priceJoin + ' + ' + feeLabel + ' = 合計 $' + info.amount;
  }
  adminText +=
    '\n場所: ' + (isInStore ? '🏪 店舗 (Samurai Motors 事務所)' : info.mapsUrl) + '\n' +
    (info.placeNote ? '📝 場所メモ: ' + info.placeNote + '\n' : '') +
    '━━━━━━━━━━━━━━━━';

  try {
    const sendRes = sendToCustomerTopicWithRecovery(customerObj, adminText);
    if (!sendRes.ok) {
      Logger.log('⚠️ notifyBookingCreated: 管理グループ通知失敗（トピック送信が最終的に失敗）');
      // 最終フォールバック: General（thread 指定なし）に投げて消失を防ぐ
      sendMessage(BOT_TYPE.BOOKING, cfg.adminGroupId,
        '⚠️ トピック送信失敗のため General へ投稿\n' + adminText);
    } else if (sendRes.recreated) {
      Logger.log('♻️ notifyBookingCreated: 古いトピック検出 → 再作成して通知成功');
    }
  } catch (err) {
    Logger.log('❌ notifyBookingCreated: sendToCustomerTopicWithRecovery 例外: ' + err);
    // 例外でも最低限 General に投げて予約通知を失わない
    sendMessage(BOT_TYPE.BOOKING, cfg.adminGroupId, adminText);
  }
}

// ====== ヘルパー ======

/**
 * 'YYYY-MM-DD' + h + m を Asia/Phnom_Penh の Date に変換
 * カンボジア(UTC+7) には DST がないので固定オフセットで計算
 */
function parseDateTimePhnomPenh(dateStr, h, m) {
  // dateStr="2026-04-20" h=9 m=0 → UTC 02:00 のDateを作る
  const parts = dateStr.split('-');
  const y = parseInt(parts[0], 10);
  const mo = parseInt(parts[1], 10) - 1;
  const d = parseInt(parts[2], 10);
  // Phnom Penh = UTC+7, so local h:m = UTC (h-7):m
  return new Date(Date.UTC(y, mo, d, h - 7, m, 0));
}

/**
 * UTC の Date オブジェクトから カンボジア時間（UTC+7）の時・分を取得
 * GASサーバーのローカルTZに依存しない安全な変換
 */
function toPhnomPenhHM(date) {
  var h = date.getUTCHours() + 7;
  if (h >= 24) h -= 24;
  return { h: h, m: date.getUTCMinutes() };
}

/**
 * h:m を 'HH:mm' 形式に
 */
function formatHHmm(h, m) {
  return ('0' + h).slice(-2) + ':' + ('0' + m).slice(-2);
}

/**
 * 予約画面の「場所のメモ」（2026-10-29・任意）。出張だけ使い、店舗・流入元の固定場所（Picasso 等）は空。
 * - 先頭の - + は消さない（「-2 parking」=地下2階、「+855…」）。数式にならない対策はシートに書く appendRow（sheetSafeValue_）
 * - 改行・制御文字・行区切り・文字の向きを変える記号は空白に。ゼロ幅の文字（U+200B〜200D）はクメール語で使うので残す
 * - 200字まで（絵文字の途中で切らない）
 */
function bookingPlaceNote_(raw, srcFixedPlace, serviceType) {
  if (srcFixedPlace || serviceType !== '出張') return '';
  var s = String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .replace(/\s{2,}/g, ' ').trim();
  var chars = Array.from(s);
  return chars.length > 200 ? chars.slice(0, 200).join('').trim() : s;
}

/**
 * "📍 https://www.google.com/maps?q=11.55,104.92" から緯度経度を抽出
 */
function parseLocationString(locStr) {
  const result = { lat: '', lng: '', mapsUrl: '' };
  if (!locStr) return result;
  const s = String(locStr);

  // URL抽出
  const urlMatch = s.match(/https?:\/\/[^\s]+/);
  if (urlMatch) result.mapsUrl = urlMatch[0];

  // ?q=lat,lng 形式
  const q = s.match(/[?&]q=(-?\d+\.?\d*),(-?\d+\.?\d*)/);
  if (q) {
    result.lat = q[1];
    result.lng = q[2];
  }
  return result;
}
