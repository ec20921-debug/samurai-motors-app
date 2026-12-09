/**
 * InventoryManager.gs — 在庫の「少ない品目」を管理グループへ知らせる（2026-09-27 Daisuke 指示）
 *
 * 【仕組み】
 *   - 在庫の正本 = 別スプレッドシート「📦Samurai Motors 在庫管理」
 *       在庫マスター: A ID / D 品名(日本語) / G 単位 / H 少ないライン / I 最新在庫(式) / K 最終棚卸日(式) / M 有効
 *       棚卸履歴:     A 棚卸日時 / B 担当 / C ID / D 個数 / E 品名 / F メモ / G client_id（現場アプリ「在庫」タブから追記・FieldInventory.gs）
 *   - 在庫GSSのIDは、この業務GSSの「設定」タブ A列「在庫管理GSS ID」の B列から読む（コードに ID を書かない）
 *   - 毎週金曜（棚卸し日）の日報（JST 20:30）に「在庫」セクションを1ブロック追加する。
 *     今週数えた品目の数だけを並べる（未実施なら ⚠️）。少ないラインは出さない（2026-12-09・シートの列は残す）。
 *   - 読み取りに失敗しても日報全体は止めない（空文字を返す）。
 */

const INVENTORY_SETTING_LABEL_ = '在庫管理GSS ID';
const INVENTORY_COUNT_DAY_ = 5; // 金曜（プノンペン時間の曜日）

/** 業務GSS「設定」タブから在庫GSSのIDを探す */
function getInventorySpreadsheetId_() {
  try {
    const ss = SpreadsheetApp.openById(getConfig().operationsSpreadsheetId);
    const sh = ss.getSheetByName('設定');
    if (!sh) return '';
    const vals = sh.getRange(1, 1, sh.getLastRow(), 2).getValues();
    for (let i = 0; i < vals.length; i++) {
      if (String(vals[i][0]).trim() === INVENTORY_SETTING_LABEL_) return String(vals[i][1]).trim();
    }
  } catch (e) {
    Logger.log('⚠️ 在庫GSS ID 取得失敗: ' + e);
  }
  return '';
}

/**
 * 在庫の状態を読む（数だけ。少ないラインは見ない・2026-12-09 Daisuke「日報の在庫欄も数だけ」）
 *   今週（直近7日）に数えた品目 = 在庫マスター K「最終棚卸日」が7日以内の品目
 * @return {{counted: Array<{name,count,unit}>, countedThisWeek: boolean, total: number} | null}
 */
function readInventoryStatus_() {
  const id = getInventorySpreadsheetId_();
  if (!id) return null;
  const ss = SpreadsheetApp.openById(id);
  const master = ss.getSheetByName('在庫マスター');
  if (!master) return null;

  const rows = master.getLastRow() > 1 ? master.getRange(2, 1, master.getLastRow() - 1, 13).getValues() : [];
  const since = Date.now() - 7 * 24 * 3600 * 1000;
  const counted = [];
  let total = 0;
  rows.forEach(function (r) {
    const active = r[12] === true || String(r[12]).toUpperCase() === 'TRUE';
    if (!r[0] || !active) return;
    total++;
    const count = r[8];      // I 最新在庫（式）
    if (count === '' || count === null) return;
    const t = invParseTime_(r[10]); // K 最終棚卸日（式）
    if (isNaN(t) || t < since) return;
    counted.push({ name: String(r[3]), count: Number(count), unit: String(r[6]) });
  });
  return { counted: counted, countedThisWeek: counted.length > 0, total: total };
}

/** 最終棚卸日（Date か「yyyy-MM-dd HH:mm」＝プノンペン時刻の文字）を時刻の数に */
function invParseTime_(v) {
  if (v instanceof Date) return v.getTime();
  const m = String(v || '').trim().match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}):(\d{2}))?/);
  if (!m) return NaN;
  const hh = m[2] ? ('0' + m[2]).slice(-2) : '00';
  return new Date(m[1] + 'T' + hh + ':' + (m[3] || '00') + ':00+07:00').getTime();
}

/**
 * 日報に載せる在庫セクション（金曜のみ）。該当なし・失敗時は ''。
 * @param {string} ppToday プノンペン日付 yyyy-MM-dd
 */
function buildInventorySection_(ppToday) {
  try {
    const d = new Date(ppToday + 'T12:00:00+07:00');
    if (d.getUTCDay() !== INVENTORY_COUNT_DAY_) return '';
    const st = readInventoryStatus_();
    if (!st) return '';
    let text = '📦 <b>在庫（金曜の棚卸し）</b>';
    if (!st.countedThisWeek) return text + '\n⚠️ 今週の棚卸しがまだです（Run Kosal に確認）';
    text += '\n数えた: ' + st.counted.length + ' / ' + st.total + ' 品目';
    st.counted.forEach(function (x) {
      text += '\n・' + invEscapeHtml_(x.name) + '：' + x.count + invEscapeHtml_(x.unit);
    });
    return text;
  } catch (e) {
    Logger.log('⚠️ 在庫セクション生成失敗(日報は継続): ' + e);
    return '';
  }
}

function invEscapeHtml_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** デバッグ: 曜日に関係なく在庫セクションをログに出す */
function debugPreviewInventorySection() {
  const st = readInventoryStatus_();
  Logger.log(JSON.stringify(st));
}
