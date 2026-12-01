/**
 * RoutineExpense.gs — 月次ルーティン経費の自動計上
 *
 * 「ルーティン経費」シートの 計上方法=🤖自動 の行を、毎月1日に経費マスターへ自動転記する。
 * 対象: L列が🤖自動の行すべて（どの行かはシートが決める。コードに ID は書かない）。
 *       🖐手動・⏹終了 の行は対象外。
 * 終了月（J列）: 「継続中」か空欄なら計上。年月が入っていて、計上する月がそれより後なら計上しない
 *       （終了月と同じ月は計上する）。シートは「2026-11」と打つと日付に変えるので、日付でも文字でも読む
 *       （2026-12-01、日付になっていた終了月を読めず、解約済みの RT-005 を計上した）。読めない値は計上しない。
 * 給与は「当月1日の計上＝前月分の給与（10日支給）」の数え方（例: RT-006-2026-12 がナビン君の11月分）。
 * 給与・家賃の ABA スクショが来ても新規行は足さず、自動計上行の備考に Trx.ID 等を追記する（二重計上防止）。
 *
 * 二重計上防止: 元ID "RT-XXX-YYYY-MM" が経費マスター(O列)に既存ならスキップ。
 * トリガー: setupRoutineExpenseTrigger() で毎月1日6時に autoPostRoutineExpenses を実行。
 */

const ROUTINE_SHEET_ = 'ルーティン経費';

/** L列（計上方法）が自動か。「🤖 自動」は true。「⏹ 終了（2026-11）」「🖐 手動」・空欄は false */
function isRoutineAuto_(v) {
  const s = String(v == null ? '' : v);
  if (s.indexOf('自動') < 0) return false;
  return !/終了|停止|中止|解約|手動/.test(s);
}

/**
 * 月のセルを 'yyyy-MM' にする。読めなければ ''。
 * シートが日付に変えた値（Date）は、シートのタイムゾーンで読む（別のタイムゾーンで読むと月が1つずれる）。
 * 文字は 2026-11 / 2026-11-30 / 2026/11 / 2026年11月 を読む。
 */
function routineYm_(v, tz) {
  if (Object.prototype.toString.call(v) === '[object Date]') {
    return isNaN(v.getTime()) ? '' : Utilities.formatDate(v, tz, 'yyyy-MM');
  }
  const m = String(v == null ? '' : v).trim().match(/^(\d{4})\s*[-\/.年]\s*(\d{1,2})(?!\d)/);
  if (!m) return '';
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return '';
  return m[1] + '-' + (mo < 10 ? '0' : '') + mo;
}

/**
 * 終了月（J列）から、ym（'yyyy-MM'）の月を計上してよいかを決める。
 * 'open' = 計上する（空欄・継続中・終了月が ym と同じか後）
 * 'ended' = 計上しない（ym が終了月より後）
 * 'unreadable' = 計上しない（何か入っているが年月として読めない。お金の話なので、読めないまま計上しない）
 */
function routineEndState_(endCell, ym, tz) {
  const isDate = Object.prototype.toString.call(endCell) === '[object Date]';
  if (!isDate) {
    const s = String(endCell == null ? '' : endCell).trim();
    if (!s || s === '継続中') return 'open';
  }
  const endYm = routineYm_(endCell, tz);
  if (!endYm) return 'unreadable';
  return ym > endYm ? 'ended' : 'open';
}

function autoPostRoutineExpenses() {
  const cfg = getConfig();
  const ss = SpreadsheetApp.openById(cfg.operationsSpreadsheetId);
  const rtSheet = ss.getSheetByName(ROUTINE_SHEET_);
  const msSheet = ss.getSheetByName(EXPENSE_MASTER_SHEET_);
  if (!rtSheet || !msSheet) { Logger.log('⚠️ routine: シート不足'); return 0; }

  const ym = Utilities.formatDate(new Date(), OPS_TZ, 'yyyy-MM');  // 例 2026-07
  const sheetTz = ss.getSpreadsheetTimeZone() || OPS_TZ;           // シートの日付セルを読むタイムゾーン
  const firstOfMonth = ym + '-01';

  // 経費マスター 既存元ID（O列=15, データ4行目以降）
  const mLast = msSheet.getLastRow();
  const posted = {};
  if (mLast >= 4) {
    msSheet.getRange(4, 15, mLast - 3, 1).getValues().forEach(function(r) {
      const v = String(r[0]).trim(); if (v) posted[v] = true;
    });
  }

  // ルーティン定義（行5以降 A:M）
  const rtLast = rtSheet.getLastRow();
  if (rtLast < 5) { Logger.log('ℹ️ routine: 定義なし'); return 0; }
  const defs = rtSheet.getRange(5, 1, rtLast - 4, 13).getValues();

  let count = 0;
  defs.forEach(function(d, idx) {
    const id = String(d[0] || '').trim();                 // A: ID (RT-XXX)
    if (!/^RT-/.test(id)) return;                          // 定義行のみ
    if (!isRoutineAuto_(d[11])) return;                    // L:計上方法 が 🤖自動 のみ
    const item = String(d[1] || '').trim();               // B: 項目
    const amount = Number(d[2]);                          // C: 金額
    if (!amount || amount <= 0) return;
    const currency = String(d[3] || 'USD').trim().toUpperCase(); // D: 通貨
    const category = String(d[5] || 'その他').trim();     // F: カテゴリ
    const payer = String(d[6] || '会社').trim();          // G: 負担先
    const payMethod = String(d[7] || '').trim();          // H: 支払方法

    // J: 終了月（継続中 or 年月。シートが日付に変えていても読む）。当月が終了月より後なら対象外
    const endState = routineEndState_(d[9], ym, sheetTz);
    if (endState === 'ended') return;
    if (endState === 'unreadable') {
      Logger.log('⚠️ routine 終了月が読めないので計上しない ' + id + ': ' + d[9]);
      return;
    }

    const oid = id + '-' + ym;                            // 元ID: RT-XXX-YYYY-MM
    if (posted[oid]) return;                              // 二重計上防止

    // 1件の失敗で残りの計上が止まらないよう個別に捕捉する（2026-10-01 は家賃の失敗で RT-002〜004 が全滅した）
    try {
      appendRoutineToMaster_(msSheet, {
        date: firstOfMonth,
        category: category,
        item: item + '（' + ym + '・自動計上）',
        amount: amount, currency: currency, payer: payer, payMethod: payMethod,
        note: 'ルーティン ' + id + ' / 月次自動計上', oid: oid
      });
    } catch (e) {
      Logger.log('⚠️ routine 計上失敗 ' + oid + ': ' + e);
      return;
    }
    posted[oid] = true;
    rtSheet.getRange(5 + idx, 13).setValue(firstOfMonth); // M:最終自動計上 更新
    count++;
  });
  Logger.log('🔁 routine: ' + count + '件を経費マスターへ自動計上 (' + ym + ')');
  return count;
}

/** ルーティン1件を経費マスターへ追記（冪等・書式コピー付き） */
function appendRoutineToMaster_(sheet, p) {
  const lastRow = sheet.getLastRow();
  if (lastRow >= 4) {
    const oidCol = sheet.getRange(4, 15, lastRow - 3, 1).getValues();
    for (let i = 0; i < oidCol.length; i++) {
      if (String(oidCol[i][0]).trim() === p.oid) { Logger.log('⏭️ routine既存: ' + p.oid); return; }
    }
  }
  const newRow = lastRow + 1, r = newRow;
  const jpyFormula =
    '=IF(P' + r + '<>"○",0,IF(Q' + r + '<>"●",0,' +
    'IF(E' + r + '="USD",D' + r + '*設定!$B$4,' +
    'IF(E' + r + '="KHR",D' + r + '*設定!$B$5,' +
    'IF(E' + r + '="JPY",D' + r + ',0)))))';
  const monthFormula = '=IFERROR(TEXT(A' + r + ',"yyyy-mm"),"")';
  const nextId = nextMasterId_(sheet);
  writeMasterRow_(sheet, newRow, [[
    p.date, p.category, p.item, p.amount, p.currency, p.payer, p.payMethod, '',
    p.note, '自動', jpyFormula, monthFormula, nextId, 'ルーティン自動計上', p.oid, '○', '●'
  ]]);
  if (lastRow >= 4) {
    sheet.getRange(lastRow, 1, 1, 17).copyTo(
      sheet.getRange(newRow, 1, 1, 17), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    sheet.setRowHeight(newRow, 36);
  }
  Logger.log('📋 routine転記: row=' + newRow + ' ' + p.oid + ' ' + p.item);
}

/** 毎月1日6時のトリガーを設定（初回のみ手動実行） */
function setupRoutineExpenseTrigger() {
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'autoPostRoutineExpenses') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('autoPostRoutineExpenses').timeBased().onMonthDay(1).atHour(6).create();
  Logger.log('✅ autoPostRoutineExpenses 毎月1日6時トリガー設定完了');
}

/** デバッグ: 手動で当月分を自動計上 */
function debugAutoPostRoutineExpenses() {
  Logger.log('結果: ' + autoPostRoutineExpenses() + '件');
}
