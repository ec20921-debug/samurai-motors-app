/**
 * v7-operations: SAMURAI SCOUT の写しの「10分ごと」を軽くする（ScoutSupabase.gs・2026-12-19）
 *
 * 実行: node --test "tests/*.test.js"
 *
 *   - 印が無く、1時間以内に読んで確かめてあれば、シートを読まない・Supabase も呼ばない
 *   - SCOUT から書いた・GAS で一覧を作った印があれば、次の回は必ず読んで丸ごと送る（今までと同じ中身）
 *   - 1時間たったら印が無くても読む。中身が同じなら一覧は送らず、写した時刻だけ新しくする。違えば丸ごと送る
 *   - 指紋が消えたら（6時間）同じでも丸ごと送る
 *   - 送れなかった・読めなかった時は、次の回にもう一度
 *   - CacheService が使えない時は、毎回読んで送る（前と同じ動き）
 *   - 店が減った時も、送るのは一覧まるごと＝写しは今のシートと同じになる
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'v7-operations', 'ScoutSupabase.gs'), 'utf8');
const ON = { SUPABASE_URL: 'https://abcd.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x', SUPABASE_SECRET_KEY: 'sb_secret_y' };

function makeCtx(opts) {
  opts = Object.assign({ cacheDown: false }, opts || {});
  const st = { shops: [{ shopId: 'S1', shopName: 'Test Shop A' }, { shopId: 'S2', shopName: 'Test Shop B' }],
               reads: 0, readThrows: false, status: 201, fetches: [], cache: {}, ttl: {},
               patchRows: [{ key: 'shops' }], patchStatus: 200, patchThrows: false, onRead: null };
  const ctx = {
    console,
    Logger: { log: () => {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in ON ? ON[k] : null) }) },
    UrlFetchApp: {
      fetch: (url, o) => {
        st.fetches.push({ url, method: o.method, headers: o.headers, body: o.payload ? JSON.parse(o.payload) : undefined });
        if (o.method === 'patch') {
          if (st.patchThrows) throw new Error('network down');
          return { getResponseCode: () => st.patchStatus, getContentText: () => JSON.stringify(st.patchRows) };
        }
        return { getResponseCode: () => st.status, getContentText: () => '[]' };
      }
    },
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      computeDigest: (alg, s) => Array.from(crypto.createHash('sha256').update(s, 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b)),
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      Charset: { UTF_8: 'UTF_8' }
    },
    salesLogShopsData_: () => { st.reads++; if (st.onRead) st.onRead(); if (st.readThrows) throw new Error('sheet down'); return JSON.parse(JSON.stringify(st.shops)); },
    findStaffByChatId: (id) => ({ chatId: id }),
    CacheService: {
      getScriptCache: () => {
        if (opts.cacheDown) throw new Error('cache down');
        return {
          get: (k) => st.cache[k] || null,
          put: (k, v, ttl) => { st.cache[k] = String(v); st.ttl[k] = ttl; },
          remove: (k) => { delete st.cache[k]; },
          getAll: (ks) => { const o = {}; ks.forEach((k) => { if (st.cache[k]) o[k] = st.cache[k]; }); return o; }
        };
      }
    },
    runAtMostEvery_: () => {}   // 通行証の片付けはここでは見ない
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  const cfg = ctx.scoutSbConfig_();
  return { ctx, st, cfg, run: () => ctx.scoutSbSyncShops_(cfg) };
}
const shopsPosts = (st) => st.fetches.filter((f) => f.method === 'post' && f.body && f.body[0] && f.body[0].key === 'shops');

test('はじめての回は読んで丸ごと送る。次の回は読まない・呼ばない', () => {
  const { st, run } = makeCtx();
  assert.equal(run(), 'sent');
  assert.equal(st.reads, 1);
  assert.deepEqual(shopsPosts(st)[0].body[0].data, st.shops);
  assert.equal(st.ttl.scout_sb_shops_read, 3600);
  assert.equal(st.ttl.scout_sb_shops_fp, 21600);
  assert.equal(run(), 'skip');
  assert.equal(run(), 'skip');
  assert.equal(st.reads, 1);
  assert.equal(st.fetches.length, 1);
});

test('SCOUT から書いたら、次の回は必ず読んで丸ごと送る（中身が同じでも）', () => {
  const { ctx, st, run } = makeCtx();
  run();
  const res = { ok: true, shopId: 'S1' };
  assert.equal(ctx.scoutSbAfterWrite_(res, 'S1'), res);
  assert.match(st.cache.scout_sb_shops_dirty, /^\d+$/);
  assert.equal(st.cache.scout_sb_shops_fp, undefined);   // 印を立てると指紋も消える
  st.fetches.length = 0;
  assert.equal(run(), 'sent');
  assert.equal(st.reads, 2);
  assert.equal(shopsPosts(st).length, 1);
  assert.equal(st.cache.scout_sb_shops_dirty, undefined);
  assert.equal(run(), 'skip');
});

test('店の番号が分からない書き込みでも印は立つ。失敗した書き込みでは立たない', () => {
  const { ctx, st } = makeCtx();
  ctx.scoutSbAfterWrite_({ ok: false, error: 'X' }, 'S1');
  assert.equal(st.cache.scout_sb_shops_dirty, undefined);
  ctx.scoutSbAfterWrite_({ ok: true }, '');
  assert.ok(st.cache.scout_sb_shops_dirty);
  assert.equal(st.fetches.length, 0);
});

test('GAS で一覧を作った時: 今までどおりその場で写し、次の回にもシートの今の中身で上書きする', () => {
  const { ctx, st, run } = makeCtx();
  run();
  st.fetches.length = 0;
  const res = { ok: true, shops: [{ shopId: 'S1', shopName: 'Old Name' }] };   // 少し前に読んだ古い一覧
  assert.equal(ctx.scoutSbAfterList_(res), res);
  assert.deepEqual(shopsPosts(st)[0].body[0].data, res.shops);
  assert.equal(run(), 'sent');
  assert.deepEqual(shopsPosts(st)[1].body[0].data, st.shops);   // 最後に残るのはシートの今の中身
});

test('1時間たって中身が同じなら、一覧は送らず時刻だけ新しくする', () => {
  const { st, run } = makeCtx();
  run();
  st.fetches.length = 0;
  delete st.cache.scout_sb_shops_read;   // 1時間たった
  assert.equal(run(), 'same');
  assert.equal(st.reads, 2);
  assert.equal(st.fetches.length, 1);
  assert.equal(st.fetches[0].method, 'patch');
  assert.equal(st.fetches[0].url, 'https://abcd.supabase.co/rest/v1/scout_cache?key=eq.shops&select=key');
  assert.equal(st.fetches[0].headers.Prefer, 'return=representation');
  assert.deepEqual(Object.keys(st.fetches[0].body), ['updated_at']);
  assert.equal(st.cache.scout_sb_shops_read, '1');
  assert.equal(run(), 'skip');
});

test('1時間たってシートが手で直されていたら、丸ごと送る（店が減った時も一覧まるごと）', () => {
  const { st, run } = makeCtx();
  run();
  st.fetches.length = 0;
  st.shops = [{ shopId: 'S2', shopName: 'Test Shop B (edited)' }];   // S1 の行を消し、S2 を直した
  assert.equal(run(), 'skip');                                         // 1時間たつまでは届かない（引き換え）
  delete st.cache.scout_sb_shops_read;
  assert.equal(run(), 'sent');
  assert.deepEqual(shopsPosts(st)[0].body[0].data, st.shops);
  delete st.cache.scout_sb_shops_read;
  assert.equal(run(), 'same');                                         // 次からは新しい中身が基準
});

test('指紋が消えたら（6時間）、同じ中身でも丸ごと送る', () => {
  const { st, run } = makeCtx();
  run();
  st.fetches.length = 0;
  delete st.cache.scout_sb_shops_fp;
  assert.equal(run(), 'sent');
  assert.equal(shopsPosts(st).length, 1);
});

test('送れなかった時は覚えない → 次の回にまた読んで送る。印も残す', () => {
  const { ctx, st, run } = makeCtx();
  st.status = 500;
  assert.equal(run(), 'failed');
  assert.equal(st.cache.scout_sb_shops_fp, undefined);
  assert.equal(st.cache.scout_sb_shops_read, undefined);
  st.status = 201;
  assert.equal(run(), 'sent');
  ctx.scoutSbAfterWrite_({ ok: true, shopId: 'S1' }, 'S1');
  st.status = 500;
  assert.equal(run(), 'failed');
  assert.ok(st.cache.scout_sb_shops_dirty);
  st.status = 201;
  assert.equal(run(), 'sent');
});

test('シートが読めなかった時は例外を出さず、印を残して次の回へ', () => {
  const { ctx, st, run } = makeCtx();
  run();
  ctx.scoutSbAfterWrite_({ ok: true, shopId: 'S1' }, 'S1');
  st.readThrows = true;
  assert.equal(run(), 'failed');
  assert.ok(st.cache.scout_sb_shops_dirty);
  st.readThrows = false;
  assert.equal(run(), 'sent');
});

test('時刻だけの更新が 0行（写しの行が消されていた）なら、その場で丸ごと送る', () => {
  const { st, run } = makeCtx();
  run();
  st.fetches.length = 0;
  delete st.cache.scout_sb_shops_read;
  st.patchRows = [];   // PATCH は成功を返すが、当たった行が無い
  assert.equal(run(), 'sent');
  assert.deepEqual(st.fetches.map((f) => f.method), ['patch', 'post']);
  assert.deepEqual(shopsPosts(st)[0].body[0].data, st.shops);
  assert.equal(st.cache.scout_sb_shops_read, '1');
});

test('時刻だけの更新が失敗・例外でも、その場で丸ごと送る（送れなければ failed で次の回へ）', () => {
  const { st, run } = makeCtx();
  run();
  delete st.cache.scout_sb_shops_read;
  st.fetches.length = 0;
  st.patchStatus = 500;
  assert.equal(run(), 'sent');
  assert.equal(shopsPosts(st).length, 1);
  delete st.cache.scout_sb_shops_read;
  st.patchStatus = 200; st.patchThrows = true;
  assert.equal(run(), 'sent');
  assert.equal(shopsPosts(st).length, 2);
  delete st.cache.scout_sb_shops_read;
  st.status = 500;     // 丸ごと送るのも失敗
  assert.equal(run(), 'failed');
  assert.equal(st.cache.scout_sb_shops_read, undefined);
  assert.equal(st.cache.scout_sb_shops_fp, undefined);
});

test('読んでいる間に立った印は残る → 次の回にもう一度読んで送る', () => {
  const { ctx, st, run } = makeCtx();
  run();
  ctx.scoutSbAfterWrite_({ ok: true, shopId: 'S1' }, 'S1');
  const first = st.cache.scout_sb_shops_dirty;
  st.onRead = () => { st.cache.scout_sb_shops_dirty = String(Number(first) + 5); };   // 読んでいる最中に別の書き込み
  assert.equal(run(), 'sent');
  st.onRead = null;
  assert.equal(st.cache.scout_sb_shops_dirty, String(Number(first) + 5));   // 消さない
  assert.equal(run(), 'sent');                                                // 次の回も読んで送る
  assert.equal(st.cache.scout_sb_shops_dirty, undefined);
  assert.equal(run(), 'skip');
});

test('印だけが Cache から早く追い出されても、指紋が無いので次に読む回は丸ごと送る', () => {
  const { ctx, st, run } = makeCtx();
  run();
  ctx.scoutSbAfterList_({ ok: true, shops: [{ shopId: 'S1', shopName: 'Old Name' }] });
  delete st.cache.scout_sb_shops_dirty;   // 印が追い出された
  st.fetches.length = 0;
  assert.equal(run(), 'sent');
  assert.deepEqual(shopsPosts(st)[0].body[0].data, st.shops);
});

test('CacheService が使えない時は、毎回読んで送る（前と同じ動き）', () => {
  const { ctx, st, run } = makeCtx({ cacheDown: true });
  assert.equal(run(), 'sent');
  assert.equal(run(), 'sent');
  assert.equal(st.reads, 2);
  assert.equal(shopsPosts(st).length, 2);
  assert.doesNotThrow(() => ctx.scoutSbAfterWrite_({ ok: true, shopId: 'S1' }, 'S1'));
});

test('エディタの確認（scoutSbStatus が使う scoutSbPushShops_）は必ず送り、指紋も残す', () => {
  const { ctx, st, cfg, run } = makeCtx();
  assert.equal(ctx.scoutSbPushShops_(cfg), true);
  assert.equal(ctx.scoutSbPushShops_(cfg), true);
  assert.equal(shopsPosts(st).length, 2);
  assert.equal(run(), 'skip');
});

test('scoutSbSync: 設定があれば一覧の処理を呼ぶ（読まない回は Supabase を呼ばない）', () => {
  const { ctx, st } = makeCtx();
  ctx.scoutSbSync();
  ctx.scoutSbSync();
  assert.equal(st.reads, 1);
  assert.equal(st.fetches.length, 1);
});
