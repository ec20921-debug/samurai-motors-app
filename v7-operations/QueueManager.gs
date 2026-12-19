/**
 * QueueManager.gs — 非同期キュー管理（v7-ops版、簡素化）
 *
 * 【責務】
 *   勤務Bot からの Telegram update を ScriptProperties に溜め込み、
 *   pollInternalBot の中から `processInternalQueue` で順次処理する（2026-12-19〜・それまでは別の1分トリガー）。
 *
 * 【v7 との違い】
 *   勤務Bot はスタッフ数名 × ほぼ打刻のみ、という低頻度ユースケース。
 *   v7 のような大量メッセージ転送は無いため、処理ロジックを簡素化。
 *
 * 【キー形式】
 *   queue_{timestamp}_{update_id}    : キュー本体
 *   processed_{update_id}            : 重複排除マーカー（24h）
 */

/**
 * update をキューに投入する
 */
function enqueueInternalUpdate(update) {
  const props = PropertiesService.getScriptProperties();
  const ts = new Date().getTime();
  const key = STORAGE_KEYS.QUEUE_PREFIX + ts + '_' + update.update_id;
  props.setProperty(key, JSON.stringify({
    update: update,
    enqueuedAt: ts
  }));
}

/**
 * pollInternalBot の最後に呼ぶ（2026-12-19）。
 *   これまで: 別の毎分トリガー processInternalQueue が、用が無くても1日1440回動いていた（実測 約63分/日）
 *   これから: メッセージが届いた回は同じ実行の中ですぐ処理する（返事も最大1分早くなる）。
 *             届いていない回は、5分に1回だけ「前に失敗して残った分」を見る。
 * 古い毎分トリガーは、ここで1回だけ自動で外す（処理する場所を1つにして、二重処理を防ぐ）。
 * 古い版のコードへ戻す時は、戻したあとに setupInternalBotTriggers を実行してトリガーを作り直すこと。
 */
const QUEUE_RETRY_EVERY_MIN_ = 5;
const QUEUE_TRIGGER_GONE_CACHE_ = 'queue_trigger_gone_v1';

function pollQueueTick_(hasNew) {
  try { retireQueueTrigger_(); } catch (e) { Logger.log('⚠️ retireQueueTrigger_: ' + e); }
  // 呼び出し元（pollInternalBot）がロックを持っているので、ここではロックを取らない
  if (hasNew || new Date().getMinutes() % QUEUE_RETRY_EVERY_MIN_ === 0) processQueueLocked_();
}

/**
 * 見回りと処理を1本ずつにするためのロック（2026-12-19）。
 * 実行が1分を超えて次の回と重なった時や、古い毎分トリガーが残っている時に、同じメッセージを2回処理しないため。
 * スクリプトロックは使わない（打刻などの処理が自分で getScriptLock を取るので、ここで持つと中で待ちになる）。
 * 取れなければ null（その回は何もしない。届いた分は Telegram 側かキューに残り、次の回で拾う）
 */
function internalQueueLock_() {
  const lock = LockService.getUserLock();
  return lock.tryLock(0) ? lock : null;
}

/** 古い毎分トリガー processInternalQueue を外す。外したら true。確認は1時間に1回（CacheService の印） */
function retireQueueTrigger_() {
  const cache = CacheService.getScriptCache();
  if (cache.get(QUEUE_TRIGGER_GONE_CACHE_)) return false;
  let removed = 0;
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'processInternalQueue') { ScriptApp.deleteTrigger(t); removed++; }
  });
  cache.put(QUEUE_TRIGGER_GONE_CACHE_, '1', 3600);
  if (removed > 0) Logger.log('🧹 古い毎分トリガー processInternalQueue を外しました: ' + removed + '本');
  return removed > 0;
}

/**
 * キューから update を取り出して処理する
 * 手で実行する時・古い毎分トリガーが残っている時の入口。ロックを取ってから処理する
 */
function processInternalQueue() {
  const lock = internalQueueLock_();
  if (!lock) { Logger.log('⏭️ processInternalQueue: ほかの実行が処理中なので今回は見送り'); return; }
  try { processQueueLocked_(); } finally { lock.releaseLock(); }
}

/**
 * キューの処理の本体（ロックを持っている側から呼ぶ）。pollInternalBot → pollQueueTick_ から呼ばれる、1回の実行で最大 20件
 */
function processQueueLocked_() {
  const props = PropertiesService.getScriptProperties();
  const all = props.getProperties();

  const queueKeys = Object.keys(all)
    .filter(function(k) { return k.indexOf(STORAGE_KEYS.QUEUE_PREFIX) === 0; })
    .sort();

  if (queueKeys.length === 0) return;

  const MAX_PER_RUN = 20;
  const targets = queueKeys.slice(0, MAX_PER_RUN);

  let success = 0;
  let failed = 0;

  targets.forEach(function(key) {
    try {
      const payload = JSON.parse(all[key]);
      const update = payload.update;
      const updateId = update.update_id;

      // 重複排除マーカーチェック
      const processedKey = STORAGE_KEYS.PROCESSED_PREFIX + updateId;
      if (props.getProperty(processedKey)) {
        props.deleteProperty(key);
        return;
      }

      // ハンドラへディスパッチ
      if (typeof handleInternalBotUpdate === 'function') {
        handleInternalBotUpdate(update);
      } else {
        Logger.log('⏭️ handleInternalBotUpdate 未実装（Phase 1b 以降） update_id=' + updateId);
      }

      props.setProperty(processedKey, String(new Date().getTime()));
      props.deleteProperty(key);
      success++;

    } catch (err) {
      Logger.log('❌ processInternalQueue error key=' + key + ' err=' + err);
      failed++;
      // 失敗キューは残す（次回再試行）
    }
  });

  if (success > 0 || failed > 0) {
    Logger.log('📬 internal queue processed: success=' + success + ' failed=' + failed);
  }
}

/**
 * 24時間経過した processed_* マーカー削除（1時間トリガー）
 */
function cleanupOldProcessedIds() {
  const props = PropertiesService.getScriptProperties();
  const all = props.getProperties();
  const now = new Date().getTime();
  const cutoff = TTL.PROCESSED_ID * 1000;

  let deleted = 0;
  Object.keys(all).forEach(function(key) {
    if (key.indexOf(STORAGE_KEYS.PROCESSED_PREFIX) !== 0) return;
    const ts = parseInt(all[key], 10);
    if (isNaN(ts) || (now - ts > cutoff)) {
      props.deleteProperty(key);
      deleted++;
    }
  });

  if (deleted > 0) Logger.log('🧹 cleanupOldProcessedIds: ' + deleted + '件削除');
}

/**
 * キュー状況確認（デバッグ用）
 */
function showQueueStatus() {
  const props = PropertiesService.getScriptProperties();
  const all = props.getProperties();

  let queueCount = 0;
  let processedCount = 0;
  Object.keys(all).forEach(function(k) {
    if (k.indexOf(STORAGE_KEYS.QUEUE_PREFIX) === 0) queueCount++;
    else if (k.indexOf(STORAGE_KEYS.PROCESSED_PREFIX) === 0) processedCount++;
  });

  Logger.log('━━━━━━━━━━━━━━━━━━━━');
  Logger.log('📬 v7-ops キュー状況');
  Logger.log('━━━━━━━━━━━━━━━━━━━━');
  Logger.log('処理待ち: ' + queueCount + '件');
  Logger.log('処理済みマーカー: ' + processedCount + '件');
  Logger.log('━━━━━━━━━━━━━━━━━━━━');
}
