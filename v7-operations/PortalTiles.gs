/**
 * PortalTiles.gs — 日本側の入口（スタッフ名鑑の「入口」）のタイルに出す数字（2026-12-09）
 *
 * Daisuke「数字で置けるものは数字を置いてもらった方が分かりやすい。パッと詳細を見たかったら飛ぶ」
 *
 * 【流れ】PortalToday.gs と同じ。名鑑がログイン中の人の通行証を付けて action=portal_tiles を呼ぶ
 *   → 役割を確かめる（portalRoleOf_）→ 役割に出してよい分だけ返す
 *       admin（全部）・exec（経営）… お金の数字（入金待ち・週の売上・今月の売上）＋ 下の全部
 *       member（メンバー）……………… 予約・車の作業・出勤・そうじ（お金は出さない）
 *       staff・それ以外 ………………… 何も出さない
 *
 * 【返す形】{ ok, date, at, tiles: { 合言葉: { v: 大きく出す数字, s: 小さく出す1行 } } }
 *   合言葉は名鑑の portal_links.metric と同じ（pay_wait・week_sales・month_sales・bookings・jobs・attendance・osouji）
 *   読めなかった数字は入れない（名鑑は今までどおり ひとこと を出す）。書き込みはしない
 *
 * 【数え方】日報・経営ダッシュボードと同じ
 *   入金待ち＝summarizePaymentWait_（作業完了・清算済みでない・金額あり）
 *   売上＝予約日で数える・料金(USD)・キャンセルは除く。週は日曜〜土曜（シート「週の売上」と同じ）
 */

const PORTAL_TILES_TTL_ = 180;   // 数字のキャッシュ（秒）

/** 'yyyy-MM-dd' に日数を足す */
function portalTilesAddDays_(s, n) {
  const p = String(s).split('-');
  return new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + n)).toISOString().substring(0, 10);
}

/** 予約の行から、タイルの数字を作る（シートに触らない・テストしやすい形） */
function portalTilesFromBookings_(rows, tz, ppToday, withMoney) {
  const tiles = {};
  const usd = paymentWaitUsd_;
  const dow = new Date(ppToday + 'T00:00:00Z').getUTCDay();          // 0＝日曜
  const weekFrom = portalTilesAddDays_(ppToday, -dow), weekTo = portalTilesAddDays_(weekFrom, 6);
  const lastFrom = portalTilesAddDays_(weekFrom, -7), lastTo = portalTilesAddDays_(weekFrom, -1);
  const month = ppToday.substring(0, 7);
  const lastMonth = portalTilesAddDays_(month + '-01', -1).substring(0, 7);
  const tomorrow = portalTilesAddDays_(ppToday, 1);
  const sum = { week: [0, 0], last: [0, 0], month: [0, 0], lastMonth: [0, 0] };
  let today = 0, tmr = 0, done = 0, working = 0;
  rows.forEach(function (r) {
    const d = paymentWaitDateStr_(r['予約日'], tz);
    if (!d || isCancelledStatus_(r['進行状態'])) return;
    const amt = Number(r['料金(USD)']) || 0;
    const add = function (k) { sum[k][0] += amt; sum[k][1] += 1; };
    if (d >= weekFrom && d <= weekTo) add('week');
    if (d >= lastFrom && d <= lastTo) add('last');
    if (d.substring(0, 7) === month) add('month');
    if (d.substring(0, 7) === lastMonth) add('lastMonth');
    if (d === tomorrow) tmr++;
    if (d === ppToday) {
      today++;
      const k = bookingStatusKey_(r['進行状態']);
      if (k === 'completed') done++; else if (k === 'in_progress') working++;
    }
  });
  tiles.bookings = { v: '今日 ' + today + '件', s: '明日 ' + tmr + '件' };
  tiles.jobs = { v: '今日 ' + done + '台 完了', s: '作業中 ' + working + '台' };
  if (withMoney) {
    const one = function (a) { return usd(a[0]) + '・' + a[1] + '台'; };
    tiles.week_sales = { v: '今週 ' + one(sum.week), s: '先週 ' + one(sum.last) };
    tiles.month_sales = { v: '今月 ' + one(sum.month), s: '先月 ' + one(sum.lastMonth) };
    const groups = summarizePaymentWait_(rows, tz);
    let cnt = 0, amount = 0, from = '';
    groups.forEach(function (g) { cnt += g.count; amount += g.amount; if (g.from && (!from || g.from < from)) from = g.from; });
    tiles.pay_wait = cnt
      ? { v: usd(amount) + '・' + cnt + '台', s: (from ? paymentWaitMd_(from) + ' から・' : '') + groups.length + '社' }
      : { v: 'なし', s: '入金待ちはありません' };
  }
  return tiles;
}

/** v7「予約」の全部の行（見出しの名前で引ける形） */
function portalTilesReadBookings_() {
  const cfg = getConfig();
  if (!cfg.v7SpreadsheetId) throw new Error('V7_SPREADSHEET_ID 未設定');
  const ss = SpreadsheetApp.openById(cfg.v7SpreadsheetId);
  const sheet = ss.getSheetByName('予約');
  if (!sheet) throw new Error('v7「予約」シート未発見');
  const tz = ss.getSpreadsheetTimeZone() || OPS_TZ;
  const lastRow = sheet.getLastRow();
  const rows = [];
  if (lastRow >= 2) {
    const values = sheet.getRange(1, 1, lastRow, sheet.getLastColumn()).getValues();
    const hdr = values[0];
    for (let i = 1; i < values.length; i++) {
      const o = {};
      hdr.forEach(function (h, j) { if (h) o[String(h)] = values[i][j]; });
      rows.push(o);
    }
  }
  return { rows: rows, tz: tz };
}

/** 役割に合わせたタイルの数字 */
function portalTilesBuild_(level, ppToday) {
  let tiles = {};
  try { const b = portalTilesReadBookings_(); tiles = portalTilesFromBookings_(b.rows, b.tz, ppToday, level === 'exec'); }
  catch (err) { Logger.log('⚠️ 入口: 予約の数字を読めませんでした: ' + err); }
  try {
    const att = portalAttendanceLines_(ppToday);
    tiles.attendance = { v: '出勤 ' + att.length + '人', s: att.slice(0, 3).join('・') };
  } catch (err) { Logger.log('⚠️ 入口: 出勤の数字を読めませんでした: ' + err); }
  try {
    const os = portalLines_(buildOsoujiSection_(ppToday));
    if (os.length) {
      const m = os[0].match(/（(.+?)）\s*(\d+(?:\/\d+)?)\s*か所(.*)$/);
      tiles.osouji = m ? { v: '今日 ' + m[2] + ' か所', s: (m[1] + m[3]).substring(0, 60) } : { v: '今日 記録あり', s: '' };
    } else {
      tiles.osouji = { v: '今日 まだ', s: '' };
    }
  } catch (err) { Logger.log('⚠️ 入口: そうじの数字を読めませんでした: ' + err); }
  return tiles;
}

/**
 * 入口の「タイルの数字」
 * @param {Object} body - { token: Supabase のアクセストークン, apikey: 名鑑の公開用の鍵 }
 * @return {{ok:boolean, date?:string, at?:string, tiles?:Object, error?:string}}
 */
function portalTiles_(body) {
  try {
    const role = portalRoleOf_(String((body && body.token) || ''), String((body && body.apikey) || ''));
    if (role !== 'admin' && role !== 'exec' && role !== 'member') return { ok: false, error: 'FORBIDDEN' };
    const level = role === 'member' ? 'member' : 'exec';   // admin と exec は同じ中身
    const ppToday = Utilities.formatDate(new Date(), OPS_TZ, 'yyyy-MM-dd');
    const cache = CacheService.getScriptCache();
    const key = 'ptl_t_' + level + '_' + ppToday;
    const hit = cache.get(key);
    if (hit) { try { return JSON.parse(hit); } catch (e) { /* 作り直す */ } }
    const out = { ok: true, date: ppToday, at: Utilities.formatDate(new Date(), OPS_TZ, 'H:mm'), tiles: portalTilesBuild_(level, ppToday) };
    try { cache.put(key, JSON.stringify(out), PORTAL_TILES_TTL_); } catch (e) { /* 大きすぎる時はキャッシュしない */ }
    return out;
  } catch (err) {
    Logger.log('❌ 入口（タイル）: ' + String(err).substring(0, 200));
    return { ok: false, error: 'SERVER' };
  }
}
