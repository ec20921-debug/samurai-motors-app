/**
 * PortalLocations.gs — 日本側の入口（スタッフ名鑑の「入口」画面）に出す「みんなの場所」（2026-12-07）
 *
 * Daisuke「位置情報をスタッフ名鑑の日本の人ならリアルタイムにみれるように」「近いチームが磨きの応援とかいける」
 *   → 第1段: 各スタッフが「最後に打刻した場所」（勤怠記録の出勤・退勤の位置）を地図に出す
 *     （Apple の「探す」はアプリから読めないため、現場アプリ FIELD が記録している位置を使う）
 *
 * 【流れ】PortalToday.gs と同じ
 *   名鑑が、ログイン中の人の通行証（Supabase のアクセストークン）を付けて action=portal_locations を呼ぶ
 *   → portalRoleOf_ で役割を確かめる → admin（全部）・exec（経営）だけに返す（member・staff には返さない）
 *
 * 【守り】
 *   - 返すのは直近 PORTAL_LOC_DAYS_ 日の中で、1人につき最後の1点だけ（足あとの履歴は返さない）
 *   - 座標は小数5桁（約1m）に丸める。書き込みはしない。通行証は保存しない
 */

const PORTAL_LOC_DAYS_ = 14;    // 何日前までの打刻を見るか
const PORTAL_LOC_TTL_ = 120;    // キャッシュ（秒）

/** 勤怠記録 → スタッフごとの最後の位置 */
function portalLocationsBuild_(now) {
  const tz = getSheetTz_();
  const today = Utilities.formatDate(now, OPS_TZ, 'yyyy-MM-dd');
  const from = Utilities.formatDate(new Date(now.getTime() - PORTAL_LOC_DAYS_ * 86400000), OPS_TZ, 'yyyy-MM-dd');
  const rows = getAllRows('勤怠記録');
  const seen = {}, people = [];
  const num = function (v) { const n = Number(v); return isFinite(n) && n !== 0 ? n : null; };
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    const d = r['日付'];
    const ds = Object.prototype.toString.call(d) === '[object Date]' ? Utilities.formatDate(d, tz, 'yyyy-MM-dd') : String(d || '').trim().substring(0, 10);
    if (!ds) continue;
    if (ds < from) break;   // 下ほど新しい前提（PortalToday と同じ読み方）
    if (ds > today) continue;
    const id = String(r['スタッフID'] || '').trim();
    if (!id || seen[id]) continue;
    // 退勤の位置があれば退勤（あとの時刻）、なければ出勤
    let kind = '', lat = null, lng = null, time = '';
    if (num(r['退勤緯度']) !== null && num(r['退勤経度']) !== null) {
      kind = 'out'; lat = num(r['退勤緯度']); lng = num(r['退勤経度']); time = formatTimeCell_(r['退勤時刻']);
    } else if (num(r['出勤緯度']) !== null && num(r['出勤経度']) !== null) {
      kind = 'in'; lat = num(r['出勤緯度']); lng = num(r['出勤経度']); time = formatTimeCell_(r['出勤時刻']);
    }
    if (kind === '' || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;   // 位置の無い日は、その前の日を探しに行く
    seen[id] = true;
    people.push({
      staffId: id.substring(0, 40),
      name: String(r['氏名(JP)'] || id).substring(0, 30),
      date: ds, time: time, kind: kind,
      working: kind === 'in' && ds === today,   // 今日出勤して、まだ退勤していない
      lat: Math.round(lat * 1e5) / 1e5, lng: Math.round(lng * 1e5) / 1e5,
      acc: Math.round(Number(r['位置精度(m)']) || 0)
    });
  }
  people.sort(function (a, b) { return (b.date + b.time).localeCompare(a.date + a.time); });
  return people;
}

/**
 * 入口の「みんなの場所」
 * @param {Object} body - { token: Supabase のアクセストークン, apikey: 名鑑の公開用の鍵 }
 * @return {{ok:boolean, at?:string, days?:number, people?:Array, error?:string}}
 */
function portalLocations_(body) {
  try {
    const role = portalRoleOf_(String((body && body.token) || ''), String((body && body.apikey) || ''));
    if (role !== 'admin' && role !== 'exec') return { ok: false, error: 'FORBIDDEN' };
    const cache = CacheService.getScriptCache();
    const hit = cache.get('ptl_loc');
    if (hit) { try { return JSON.parse(hit); } catch (e) { /* 作り直す */ } }
    const now = new Date();
    const out = { ok: true, at: Utilities.formatDate(now, OPS_TZ, 'M/d H:mm'), days: PORTAL_LOC_DAYS_, people: portalLocationsBuild_(now) };
    try { cache.put('ptl_loc', JSON.stringify(out), PORTAL_LOC_TTL_); } catch (e) { /* 大きすぎる時はキャッシュしない */ }
    return out;
  } catch (err) {
    Logger.log('❌ 入口（場所）: ' + String(err).substring(0, 200));
    return { ok: false, error: 'SERVER' };
  }
}
