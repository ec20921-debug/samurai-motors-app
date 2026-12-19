/**
 * PollCadence.gs — 見回り（pollTelegramUpdates）の間隔を、受付の状態に合わせて自動で切り替える（2026-12-19）
 *
 * 【理由】自動実行の合計が1日437分（Google の公表の上限は個人90分）。その85%が、用が無くても毎分動く見回りだった。
 *   v7 の Bot（予約Bot・業務Bot）がどちらも受付（Supabase・TgRelay.gs）で受けている間は、メッセージは届いた時に処理される。
 *   見回りは「受付の見張り」と「取りこぼしの拾い直し」だけなので、5分ごとで足りる。
 *
 * 【動き】
 *   - どちらの Bot も受付で、戻しのやり直しも無い → 見回りは5分ごと・processTelegramQueue の毎分は外す
 *   - 1つでも1分ごと（poll）に戻った・設定が消えた → その場で毎分に戻す（見張りが戻した同じ実行の中で切り替える）
 *   - 切り替えは、新しいトリガーを先に作ってから古いものを消す（途中で失敗しても、見回りがゼロにならない）
 *   - 今の間隔は Script Properties の poll_cadence_min_v1（無ければ 1＝今までどおり）
 *
 * 【手で戻す】GAS エディタで pollCadenceForceEveryMinute() を実行 → 毎分に戻り、自動の切り替えも止まる。
 *   もう一度自動にする時は pollCadenceAuto()。今の様子は pollCadenceStatus()
 */
var POLL_CADENCE_KEY_ = 'poll_cadence_min_v1';
var POLL_CADENCE_HOLD_KEY_ = 'poll_cadence_hold_v1';   // '1' の間は自動で5分にしない
var POLL_CADENCE_SLOW_MIN_ = 5;
var POLL_CADENCE_LOG_ = '⏱ PollCadence: ';

/** 望ましい間隔（分）。受付の関数が無い・読めない時は 1（安全側） */
function pollCadenceWant_() {
  try {
    if (typeof tgRelayState_ !== 'function' || typeof tgRelayConfig_ !== 'function') return 1;
    if (PropertiesService.getScriptProperties().getProperty(POLL_CADENCE_HOLD_KEY_) === '1') return 1;
    if (!tgRelayConfig_()) return 1;
    var s = tgRelayState_(), bots = [BOT_TYPE.BOOKING, BOT_TYPE.FIELD];
    for (var i = 0; i < bots.length; i++) {
      if (s[bots[i]] !== 'relay') return 1;
      if (s.pendingFallback && s.pendingFallback[bots[i]]) return 1;
    }
    return POLL_CADENCE_SLOW_MIN_;
  } catch (e) {
    return 1;
  }
}

/**
 * 今の間隔が望ましい間隔と違えば、トリガーを張り替える。毎回の見回りから呼ぶ（同じなら Script Properties を1回読むだけ）
 * @return {number} 張り替えたらその間隔（分）、何もしなければ 0
 */
function pollCadenceSync_() {
  var p = PropertiesService.getScriptProperties();
  var want = pollCadenceWant_();
  var cur = Number(p.getProperty(POLL_CADENCE_KEY_) || 1) === POLL_CADENCE_SLOW_MIN_ ? POLL_CADENCE_SLOW_MIN_ : 1;
  if (cur === want && !pollCadenceOdd_(want)) return 0;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return 0;   // ほかの実行が張り替え中。次の見回りで見直す
  try {
    pollCadenceApply_(want);
  } finally {
    lock.releaseLock();
  }
  p.setProperty(POLL_CADENCE_KEY_, String(want));
  Logger.log(POLL_CADENCE_LOG_ + '見回りを' + (want === 1 ? '毎分に戻しました' : want + '分ごとにしました'));
  return want;
}

/** トリガーを張り替える（新しいものを先に作る → 前からあったものを消す） */
function pollCadenceApply_(min) {
  var names = ['pollTelegramUpdates', 'processTelegramQueue'];
  var old = ScriptApp.getProjectTriggers().filter(function(t) { return names.indexOf(t.getHandlerFunction()) >= 0; });
  var made = [];
  try {
    made.push(ScriptApp.newTrigger('pollTelegramUpdates').timeBased().everyMinutes(min).create());
    if (min === 1) made.push(ScriptApp.newTrigger('processTelegramQueue').timeBased().everyMinutes(1).create());
  } catch (err) {
    // 途中で作れなかった時は、作った分を消して元のままにする（見回りが増え続けないように）
    made.forEach(function(t) { try { ScriptApp.deleteTrigger(t); } catch (ignore) {} });
    throw err;
  }
  old.forEach(function(t) {
    try { ScriptApp.deleteTrigger(t); } catch (e) { Logger.log(POLL_CADENCE_LOG_ + '古いトリガーを消せませんでした（害は無い・次の切り替えで消す）: ' + e); }
  });
}

/**
 * 1時間に1回、トリガーの本数が合っているかを見る（二重に残った・手で作り直された時に直す）。
 * 見られない時は false（何もしない）。本数だけを見る（間隔は GAS から読めない）
 */
function pollCadenceOdd_(want) {
  try {
    var cache = CacheService.getScriptCache();
    if (cache.get('poll_cadence_audit_at')) return false;
    cache.put('poll_cadence_audit_at', '1', 3600);
    var n = { pollTelegramUpdates: 0, processTelegramQueue: 0 };
    ScriptApp.getProjectTriggers().forEach(function(t) { var f = t.getHandlerFunction(); if (n[f] !== undefined) n[f]++; });
    var odd = n.pollTelegramUpdates !== 1 || n.processTelegramQueue !== (want === 1 ? 1 : 0);
    if (odd) Logger.log(POLL_CADENCE_LOG_ + 'トリガーの本数が合わないので張り直します ' + JSON.stringify(n));
    return odd;
  } catch (e) {
    return false;
  }
}

// ====== GAS エディタから実行する（トリガーの持ち主＝ec20921 のアカウントで。ほかの人が実行すると二重になる） ======

/** 毎分に戻し、自動の切り替えも止める（困った時の非常口） */
function pollCadenceForceEveryMinute() {
  var p = PropertiesService.getScriptProperties();
  p.setProperty(POLL_CADENCE_HOLD_KEY_, '1');
  pollCadenceApply_(1);
  p.setProperty(POLL_CADENCE_KEY_, '1');
  Logger.log(POLL_CADENCE_LOG_ + '毎分に戻しました（自動の切り替えは止めています。再開は pollCadenceAuto）');
}

/** 自動の切り替えを再開する（次の見回りで、受付の状態に合わせる） */
function pollCadenceAuto() {
  PropertiesService.getScriptProperties().deleteProperty(POLL_CADENCE_HOLD_KEY_);
  Logger.log(POLL_CADENCE_LOG_ + '自動に戻しました。望ましい間隔=' + pollCadenceWant_() + '分');
  pollCadenceSync_();
}

function pollCadenceStatus() {
  var p = PropertiesService.getScriptProperties();
  var trig = ScriptApp.getProjectTriggers().map(function(t) { return t.getHandlerFunction(); })
    .filter(function(n) { return n === 'pollTelegramUpdates' || n === 'processTelegramQueue'; });
  Logger.log(POLL_CADENCE_LOG_ + '記録の間隔=' + (p.getProperty(POLL_CADENCE_KEY_) || '1') + '分 / 望ましい間隔=' + pollCadenceWant_() +
    '分 / 自動の停止=' + (p.getProperty(POLL_CADENCE_HOLD_KEY_) === '1' ? 'あり' : 'なし') + ' / トリガー=' + trig.join(','));
}
