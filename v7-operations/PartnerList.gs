/**
 * PartnerList.gs — 訪問・提携先の一覧（名鑑の画面）と、毎週月曜の「営業フォロー」の知らせ（2026-12-17）
 *
 * Daisuke（2026-12-17）:
 *   「スタッフ名鑑の営業のところに、最新の見やすいリストを生成できるように」（見本＝訪問・提携先一覧（社外用）の PDF）
 *   「提携の可能性がありそうで、時間が経過している会社への再度コンタクト候補として、週一回、
 *     テレグラムの管理グループにカンボジア時間月曜日の朝9時に通知」
 *
 * 【一覧】名鑑がログイン中の人の通行証を付けて action=portal_partners を呼ぶ → 役割を確かめる → 全部・経営だけに返す
 *   元は v7 Database（店マスター・営業ログ・ヒアリングメモ・Bot連携）。読むだけ。電話・チャットID・連携コードは返さない
 *   状態: 提携中＝Bot連携が「連携済」／提携準備中＝「待機中」か、店マスターが「提携済」なのに連携がまだの店／訪問済み＝それ以外で訪問あり
 *   出さない: サンプル・個人提携・まだ訪問していない見込み。同じ店の二重登録（店名と電話が同じ）は1つにまとめる
 *
 * 【知らせ】毎週月曜 9:00〜9:29（プノンペン）に「提携先」トピックへ1通（無い・送れない時は日報のトピック）
 *   候補: 車屋だけ・提携中でない・「断り」でない・「見送り」でない・最後の訪問から FOLLOWUP_MIN_DAYS_ 日以上
 *   車屋だけ＝2026-12-21 Daisuke「レストランや商業施設、レジデンスは優先順位を下げて、車屋さんとの提携を優先」。見分け方は営業ボードと同じ（scoutLinksCategory_）。
 *     また出したくなったら、partnersIsFollow_ と partnersAdvice_ の lowPri の条件を外す
 *   選び方: ①提携の準備中（古い順）を最大3軒 ②先頭の1軒＝位置が分かる店のうち、話の記録がある店を先に、古い順 ③残りは②に近い店（まとめて回れるように）
 *   一度知らせた店は FOLLOWUP_REST_DAYS_ 日は出さない（訪問すれば最後の訪問日が変わるので、自然に外れる）
 *   文面だけ見る＝followUpPreview（送らない）／止める＝Script Property「FOLLOWUP_ON」を '0'
 */

const PARTNERS_TTL_ = 180;            // 一覧のキャッシュ（秒）
const FOLLOWUP_MIN_DAYS_ = 30;        // これだけ訪問があいたら候補
const FOLLOWUP_REST_DAYS_ = 27;       // 一度知らせた店を休ませる日数（4週間後の月曜にまた出てよい）
const FOLLOWUP_MAX_ = 8;              // 1週間に知らせる軒数
const FOLLOWUP_MAX_ONBOARD_ = 3;
const FOLLOWUP_ON_PROP_ = 'FOLLOWUP_ON';
const FOLLOWUP_LAST_PROP_ = 'FOLLOWUP_LAST';       // 最後に送った月曜の日付（失敗した回数つき: 日付|回数）
const FOLLOWUP_SENT_PROP_ = 'FOLLOWUP_SENT';       // { shop_id: 知らせた日 }
// 社外用の紙に名前を出す前に、先方の承認が要る相手（Picasso 憲法 第3条・承認台帳に記録が無い）。承認が取れたら外す
const PARTNERS_EXT_HOLD_ = ['SHOP-20260928-075455-d5ac9359'];

// クメール語は Panha 校閲済み（2026-12-17・title と lead は 2026-12-21）
const FOLLOWUP_KM_ = { title: 'ហាងដែលអាចចុះជួបតាមដានសប្តាហ៍នេះ', lead: 'ពេលគ្មានការកក់ ឬគ្មានកន្លែងផ្សេងត្រូវចុះជួបទេ សូមពិចារណាចុះជួបតាមដានហាងខាងក្រោមម្តងទៀត។', days: 'ចុះជួបចុងក្រោយ {n} ថ្ងៃមុន', onboard: 'កំពុងរៀបចំជាដៃគូ', demo: 'បានសាកល្បងឥតគិតថ្លៃ' };

// 次の一手（2026-12-17 Daisuke「日本側からでも、こうした方がいいっていうのは分かるように」）
// 記録の中身で決める。上から順に見て、最初に当てはまったもの。AI は使わない（いつも同じ答えになるように）
const PARTNERS_ADVICE_ = {
  setup:    { ja: 'その場でいっしょに、グループの登録まで終わらせる', km: 'ភ្ជាប់ក្រុម Telegram ឱ្យរួចជាមួយគ្នានៅនឹងកន្លែងតែម្តង។' },
  overflow: { ja: '忙しくて手が足りない日だけ頼めます、と伝える', km: 'ប្រាប់ថា ថ្ងៃណារវល់ ខ្វះដៃ អាចឱ្យយើងជួយបាន។' },
  boss:     { ja: '決める人に会える日と時間を聞いて、その日に行く', km: 'សួរថា អ្នកសម្រេចចិត្តជួបបានថ្ងៃណា ម៉ោងប៉ុន្មាន ហើយទៅថ្ងៃនោះ។' },
  wait:     { ja: '連絡を待たずに、こちらから行く。試す車を1台と、日にちを決める', km: 'មិនបាច់រង់ចាំគេទាក់ទងមកទេ ទៅរកគេមុន។ ជ្រើសរថយន្តសាកល្បងចំនួន 1 គ្រឿង និងកំណត់ថ្ងៃ។' },
  nonote:   { ja: '決める人・困っていること・車の台数を聞いて、メモに残す', km: 'សួរថា អ្នកណាជាអ្នកសម្រេចចិត្ត មានបញ្ហាអ្វី និងមានរថយន្តប៉ុន្មាន ហើយកត់ទុកក្នុងកំណត់ចំណាំ។' },
  demo:     { ja: '無料デモの感想を聞いて、次は有料の1台を決める', km: 'សួរមតិក្រោយការសាកល្បងឥតគិតថ្លៃ ហើយកំណត់រថយន្តចំនួន 1 គ្រឿងបន្ទាប់ ជាសេវាបង់ប្រាក់។' },
  other:    { ja: '前回の話の続きをする。試す車を1台と、日にちを決める', km: 'និយាយបន្តពីរឿងលើកមុន។ ជ្រើសរថយន្តសាកល្បងចំនួន 1 គ្រឿង និងកំណត់ថ្ងៃ។' }
};
function partnersAdvice_(s) {
  if (s.state === 'partner' || s.closed || s.lowPri || s.reaction === 'D') return '';
  if (s.state === 'onboarding') return 'setup';
  if (s.demos && s.demos.length) return 'demo';
  if (!s.memo) return 'nonote';
  if (/専属|専門技術者|整備士が|スタッフが十分|間に合わない/.test(s.memo)) return 'overflow';
  if (/上司|社長|オーナー|店長|ថៅកែ|ម្ចាស់/.test(s.memo)) return 'boss';
  if (/連絡|ទាក់ទង/.test(s.memo)) return 'wait';
  return 'other';
}

/** 店名の見た目をそろえる（連続する空白・かっこの前の空白）。中身の文字は変えない */
function partnersName_(s) {
  return String(s || '').replace(/\s+/g, ' ').replace(/(\S)\(/g, '$1 (').trim();
}

/** 日付の差（日）。'yyyy-MM-dd' どうし */
function partnersDays_(from, to) {
  return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);
}

// 施工の中身（作業記録「サービス」のコード → 画面に出す名前）
const PARTNERS_SERVICE_ = { WASH: '洗車', GLASS_3: 'ガラスコーティング（3面＋ドアミラー）', GLASS_ALL: 'ガラスコーティング（全面＋ドアミラー）',
  HEADLIGHT: 'ヘッドライト磨き（スタンダード）', HEADLIGHT_MAGIC: 'ヘッドライト磨き（SAMURAI MAGIC）', BODY: 'ボディ磨き' };
function partnersServices_(csv) {
  return String(csv || '').split(',').map(function (c) { return c.trim(); }).filter(function (c) { return c; })
    .map(function (c) { return PARTNERS_SERVICE_[c] || c; });
}

/**
 * 店ごとの施工（2026-12-17 Daisuke「デモで無料で施工したかどうか、何をしたのかも分かると嬉しい」）
 * 現場アプリで「お店」を選んで完了した作業だけ。無料＝支払区分 free。車のナンバー・車台番号・金額は返さない
 */
function partnersJobs_(rows) {
  const out = {};
  rows.forEach(function (r) {
    const id = String(r['提携店ID'] || '').trim();
    if (!id || String(r['作業状態'] || '') !== '完了') return;
    const car = String(r['車種'] || '').split('/')[0].replace(/[(（].*$/, '').trim().substring(0, 40);
    if (car === 'テスト') return;
    const date = formatSalesLogDateCell_(r['開始時刻']).replace(/\//g, '-').substring(0, 10);
    const job = { date: date, car: car, what: partnersServices_(r['サービス']) };
    const o = out[id] = out[id] || { demos: [], paid: [] };
    (String(r['支払区分'] || '') === 'free' ? o.demos : o.paid).push(job);
  });
  return out;
}

/** 有料の施工は、件数と中身のまとめだけにする */
function partnersPaid_(jobs) {
  if (!jobs.length) return null;
  const n = {};
  let last = '';
  jobs.forEach(function (j) { if (j.date > last) last = j.date; j.what.forEach(function (w) { n[w] = (n[w] || 0) + 1; }); });
  return { count: jobs.length, last: last, what: Object.keys(n).sort(function (a, b) { return n[b] - n[a]; }).map(function (w) { return { name: w, n: n[w] }; }) };
}

/** 作業記録のうち使う列だけ読む（v2記録(JSON) が大きいので全部は読まない） */
function partnersJobRows_(ss) {
  const sh = ss.getSheetByName('作業記録');
  if (!sh || sh.getLastRow() < 2) return [];
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String), n = sh.getLastRow() - 1;
  const rows = [];
  for (let i = 0; i < n; i++) rows.push({});
  ['作業状態', '開始時刻', '車種', 'サービス', '支払区分', '提携店ID'].forEach(function (name) {
    const c = head.indexOf(name);
    if (c >= 0) sh.getRange(2, c + 1, n, 1).getValues().forEach(function (v, i) { rows[i][name] = v[0]; });
  });
  return rows;
}

/**
 * 店の一覧を作る（シートに触らない・テストしやすい形）
 * @param {Array} shops  店マスターの行（見出しの名前で引ける形）
 * @param {Array} visits 営業ログ [{shopId, datetime, memo, nextAction, nextDue, reaction}]
 * @param {Array} notes  ヒアリングメモ [{shopId, datetime, text}]
 * @param {Array} links  Bot連携の行（状態だけ使う）
 * @param {string} today 'yyyy-MM-dd'（プノンペン）
 * @param {Array} jobRows 作業記録の行（無くてもよい）
 * @param {Object} groups partnersGroups_ の結果（無くてもよい）
 */
function partnersBuild_(shops, visits, notes, links, today, jobRows, groups) {
  const jobs = partnersJobs_(jobRows || []);
  const linkState = {};   // 同じ店に2行あれば「連携済」を優先
  links.forEach(function (r) {
    const id = String(r['shop_id'] || ''), st = String(r['状態'] || '');
    if (id && linkState[id] !== '連携済') linkState[id] = st;
  });
  const lastVisit = {}, lastNote = {};
  visits.forEach(function (v) { if (v.shopId && (!lastVisit[v.shopId] || v.datetime >= lastVisit[v.shopId].datetime)) lastVisit[v.shopId] = v; });
  notes.forEach(function (n) { if (n.shopId && n.text && (!lastNote[n.shopId] || n.datetime >= lastNote[n.shopId].datetime)) lastNote[n.shopId] = n; });

  const out = [], byName = {};
  shops.forEach(function (r) {
    const id = String(r['shop_id'] || ''), status = String(r['ステータス'] || '');
    if (!id || /^SHOP-SAMPLE-/.test(id) || status === 'サンプル') return;
    const kind = String(r['提携種別'] || '').trim();
    if (kind === '個人提携') return;
    const link = linkState[id] || '';
    const state = link === '連携済' ? 'partner' : (link === '待機中' || status === '提携済') ? 'onboarding' : 'visited';
    const v = lastVisit[id], n = lastNote[id];
    const last = formatSalesLogDateCell_(r['最終訪問日']).substring(0, 10) || (v ? v.datetime.substring(0, 10) : '');
    if (state === 'visited' && !last) return;   // まだ訪問していない見込み
    // メモ: その日以後のヒアリングメモ → 最後の訪問のメモ → 店マスターのメモ（今の SCOUT の「お店のメモ」）→ 前のヒアリングメモ
    const own = String(r['メモ'] || '').trim();
    const memo = (n && n.datetime.substring(0, 10) >= last ? n.text : '') || (v && v.memo) ||
      (state === 'partner' || /^【見込みリスト/.test(own) ? '' : own) || (n ? n.text : '');
    const types = kind === '飲食店' ? ['飲食店'] : String(r['業種'] || '').split(',').map(function (s) { return s.trim(); }).filter(function (s) { return s; });
    const num = function (x) { const k = Number(x); return isFinite(k) && k !== 0 ? Math.round(k * 1e5) / 1e5 : null; };
    const shop = {
      id: id, name: partnersName_(r['店名']), types: types, state: state, lastVisit: last,
      days: last ? partnersDays_(last, today) : null, visits: Number(r['訪問回数']) || 0,
      reaction: String(r['最新反応'] || ''), memo: partnersMemo_(memo),
      next: v ? String(v.nextAction || '') : '', due: v ? String(v.nextDue || '') : '',
      lat: num(r['緯度']), lng: num(r['経度']), extHold: PARTNERS_EXT_HOLD_.indexOf(id) >= 0,
      demos: (jobs[id] || { demos: [] }).demos.slice(), paidJobs: (jobs[id] || { paid: [] }).paid.slice(), closed: status === '見送り',
      lowPri: scoutLinksCategory_(kind === '飲食店' ? 'restaurant' : 'shop', r) !== '車屋',   // 今は営業に行かない相手（飲食店・商業施設・レジデンス）
      group: (groups || {})[id] || null
    };
    // 同じ店の二重登録は1つに（提携に近いほう → 新しく訪問したほう を残す）
    const key = shop.name.toLowerCase().replace(/[\s()]/g, '') + '|' + String(r['電話'] || '').replace(/\D/g, '');
    const rank = { partner: 0, onboarding: 1, visited: 2 };
    const prev = byName[key];
    if (prev === undefined) { byName[key] = out.length; out.push(shop); return; }
    const p = out[prev];
    p.demos = shop.demos = p.demos.concat(shop.demos);
    p.paidJobs = shop.paidJobs = p.paidJobs.concat(shop.paidJobs);
    p.group = shop.group = p.group || shop.group;
    p.extHold = shop.extHold = p.extHold || shop.extHold;   // 片方でも「社外に出さない」なら、残すほうにも引き継ぐ
    if (rank[shop.state] < rank[p.state] || (shop.state === p.state && shop.lastVisit > p.lastVisit)) out[prev] = shop;
  });
  out.forEach(function (s) {
    s.demos.sort(function (a, b) { return b.date.localeCompare(a.date); });
    s.paid = partnersPaid_(s.paidJobs); delete s.paidJobs;
  });
  out.forEach(function (s) { s.follow = partnersIsFollow_(s); s.advice = partnersAdvice_(s); });
  return out;
}

/** メモは日本語の部分があればそこだけにして、1行・長すぎない形に（クメール語と日本語を並べて書いてあることが多い） */
function partnersMemo_(text) {
  let s = String(text || '');
  // 1つの訪問に「クメール語＋日本語」の組が何件か並んだり、見出しの無いふつうのメモが混ざったりする。
  // 「日本語」の見出しがある時は、クメール語の部分だけを抜いて、残りを全部つなぐ
  const keep = [];
  let part = '', hasJa = false;
  s.split(/\r?\n/).forEach(function (line) {
    if (/^\s*(?:🇯🇵\s*)?日本語(?:（[^）]*）)?\s*$/.test(line)) { part = 'ja'; hasJa = true; return; }
    if (/^\s*(?:🇰🇭\s*)?(?:ភាសា[\u1780-\u17ff]*\s*(?:（[^）]*）)?|クメール語)\s*$/.test(line)) { part = 'km'; return; }
    if (part === 'km' || (!part && /[\u1780-\u17ff]/.test(line) && !/[ぁ-んァ-ヶ一-龠]/.test(line))) return;
    keep.push(line);
  });
  if (hasJa && keep.join('').trim()) s = keep.join(' ');
  return s.replace(/\s+/g, ' ').trim().substring(0, 400);
}

/** もう一度訪問する候補か（提携の見込みがあって、時間がたっている） */
function partnersIsFollow_(s) {
  return s.state !== 'partner' && !s.closed && !s.lowPri && s.reaction !== 'D' && s.days !== null && s.days >= FOLLOWUP_MIN_DAYS_;
}

/** 2点の距離（m）。位置が無ければ Infinity */
function partnersDist_(a, b) {
  if (a.lat === null || a.lng === null || b.lat === null || b.lng === null) return Infinity;
  const rad = Math.PI / 180, x = (b.lng - a.lng) * rad * Math.cos((a.lat + b.lat) / 2 * rad), y = (b.lat - a.lat) * rad;
  return Math.sqrt(x * x + y * y) * 6371000;
}

/** 今週知らせる店を選ぶ。sent = { shop_id: 知らせた日 } */
function followUpPick_(list, sent, today) {
  const pool = list.filter(function (s) { return s.follow && !(sent[s.id] && partnersDays_(sent[s.id], today) < FOLLOWUP_REST_DAYS_); });
  const old = function (a, b) { return a.lastVisit.localeCompare(b.lastVisit) || a.name.localeCompare(b.name); };
  const onboard = pool.filter(function (s) { return s.state === 'onboarding'; }).sort(old).slice(0, FOLLOWUP_MAX_ONBOARD_);
  const rest = pool.filter(function (s) { return s.state !== 'onboarding'; })
    .sort(function (a, b) { return (b.lat !== null ? 1 : 0) - (a.lat !== null ? 1 : 0) || (b.memo ? 1 : 0) - (a.memo ? 1 : 0) || old(a, b); });
  const room = FOLLOWUP_MAX_ - onboard.length;
  if (!rest.length) return onboard;
  const lead = rest[0];
  const near = rest.slice(1).map(function (s, i) { return { s: s, d: partnersDist_(lead, s), i: i }; })
    .sort(function (a, b) { return a.d === b.d ? a.i - b.i : a.d - b.d; }).map(function (x) { return x.s; });
  return onboard.concat([lead], near.slice(0, room - 1));
}

/**
 * 提携店の Telegram グループの様子（v7 Database「グループの状況」・2026-12-17 Daisuke「その内容も訪問・提携先に入れて」）
 * 会話を読んだ Claude が1店1行で書く。ここは読むだけ。行が無い店は付けない
 */
function partnersGroups_(rows) {
  const out = {};
  rows.forEach(function (r) {
    const id = String(r['shop_id'] || '').trim(), txt = function (k) { return String(r[k] || '').replace(/\s+/g, ' ').trim().substring(0, 300); };
    const day = function (k) { return formatSalesLogDateCell_(r[k]).replace(/\//g, '-').substring(0, 10); };
    if (id && txt('今の状況')) out[id] = { now: txt('今の状況'), next: txt('次にやること'), pay: txt('入金'), last: day('最後の会話'), checked: day('確かめた日') };
  });
  return out;
}

/** v7 Database を読んで一覧を作る */
function partnersRead_(today) {
  const ss = getSalesLogSs_();
  const rows = function (name) { const sh = ss.getSheetByName(name); return sh ? readSheetObjects_(sh).map(function (r) { return r.obj; }) : []; };
  const shops = rows(SALESLOG_SHOP_SHEET_NAME);
  if (!shops.length) throw new Error('店マスターを読めません');
  let jobRows = [];
  try { jobRows = partnersJobRows_(ss); } catch (e) { Logger.log('⚠️ 作業記録を読めないので、施工の中身なしで作る: ' + e); }
  let groups = {};
  try { groups = partnersGroups_(rows('グループの状況')); } catch (e) { Logger.log('⚠️ グループの状況を読めないので、なしで作る: ' + e); }
  const visits = rows(SALESLOG_SHEET_NAME).map(visitRowToApi_);
  const notes = rows(NOTES_SHEET_NAME).map(function (o) {
    return { shopId: String(o['shop_id'] || ''), datetime: formatSalesLogDateCell_(o['日時']), text: String(o['内容'] || '').trim() };
  });
  return partnersBuild_(shops, visits, notes, rows('Bot連携'), today, jobRows, groups);
}

/**
 * 名鑑の「訪問・提携先」の一覧
 * @param {Object} body - { token, apikey }（portalToday_ と同じ）
 */
function portalPartners_(body) {
  try {
    const role = portalRoleOf_(String((body && body.token) || ''), String((body && body.apikey) || ''));
    if (role !== 'admin' && role !== 'exec') return { ok: false, error: 'FORBIDDEN' };
    const today = Utilities.formatDate(new Date(), OPS_TZ, 'yyyy-MM-dd');
    const cache = CacheService.getScriptCache(), key = 'ptl_partners_' + today;
    const hit = cache.get(key);
    if (hit) { try { return JSON.parse(hit); } catch (e) { /* 作り直す */ } }
    const shops = partnersRead_(today).map(function (s) { const o = Object.assign({}, s); delete o.closed; delete o.lowPri; return o; });
    const out = { ok: true, date: today, at: Utilities.formatDate(new Date(), OPS_TZ, 'M/d H:mm'), followDays: FOLLOWUP_MIN_DAYS_, shops: shops, advice: {} };
    Object.keys(PARTNERS_ADVICE_).forEach(function (k) { out.advice[k] = PARTNERS_ADVICE_[k].ja; });
    try { cache.put(key, JSON.stringify(out), PARTNERS_TTL_); } catch (e) { /* 大きすぎる時（100KB）はキャッシュしない */ }
    return out;
  } catch (err) {
    Logger.log('❌ 訪問・提携先の一覧: ' + String(err).substring(0, 200));
    return { ok: false, error: 'SERVER' };
  }
}

function followUpMd_(d) { return Number(d.substring(5, 7)) + '/' + Number(d.substring(8, 10)); }
function followUpEsc_(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

/** 知らせの文（Telegram HTML） */
function followUpText_(picks, total) {
  const L = ['🧭 <b>今週の営業フォロー案（' + picks.length + '軒）</b>', '<b>' + FOLLOWUP_KM_.title + '</b>', '',
    '予約が入っていない時や、ほかに営業に行く所がない時は、下のお店へのフォローアップ（再訪問）を検討してください。', FOLLOWUP_KM_.lead];
  picks.forEach(function (s, i) {
    L.push('');
    L.push((i + 1) + '. <b>' + followUpEsc_(s.name.substring(0, 60)) + '</b>' + (s.state === 'onboarding' ? '　🟡 提携の準備中 / ' + FOLLOWUP_KM_.onboard : ''));
    L.push('　🕒 前回から ' + s.days + '日（' + Number(s.lastVisit.substring(5, 7)) + '/' + Number(s.lastVisit.substring(8, 10)) + '） / ' + FOLLOWUP_KM_.days.replace('{n}', s.days));
    if (s.demos && s.demos.length) L.push('　🎁 無料デモ済み ' + followUpMd_(s.demos[0].date) + '（' + followUpEsc_(s.demos[0].what.join('・')) + '） / ' + FOLLOWUP_KM_.demo + ' ' + followUpMd_(s.demos[0].date).split('/').reverse().join('/'));   // クメール語は 日/月 の順
    if (s.next) L.push('　➡️ ' + followUpEsc_(s.next.substring(0, 80)) + (s.due ? '（' + followUpEsc_(s.due) + '）' : ''));
    if (s.memo) L.push('　📝 ' + followUpEsc_(s.memo.substring(0, 90)) + (s.memo.length > 90 ? '…' : ''));
    const adv = PARTNERS_ADVICE_[s.advice];
    if (adv) L.push('　💡 ' + adv.ja + '\n　　 ' + adv.km);
    if (s.lat !== null && s.lng !== null) L.push('　📍 <a href="https://www.google.com/maps?q=' + s.lat + ',' + s.lng + '">地図 / Map</a>');
  });
  L.push('', '訪問したら SAMURAI SCOUT に記録してください（次の週から出なくなります）。候補は全部で ' + total + '軒。');
  return L.join('\n');
}

function followUpSent_(props) {
  try { const o = JSON.parse(props.getProperty(FOLLOWUP_SENT_PROP_) || '{}'); return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; }
}

/** 1分トリガー（pollInternalBot）から毎分呼ばれる。時刻窓の外は即 return */
function maybeSendFollowUp_() {
  const now = new Date();
  if (Utilities.formatDate(now, OPS_TZ, 'u') !== '1') return;   // 1 = 月曜
  const hm = Utilities.formatDate(now, OPS_TZ, 'HH:mm');
  if (hm < '09:00' || hm > '09:29') return;
  const props = PropertiesService.getScriptProperties();
  if (String(props.getProperty(FOLLOWUP_ON_PROP_) || '') === '0') return;
  const today = Utilities.formatDate(now, OPS_TZ, 'yyyy-MM-dd');
  const mark = String(props.getProperty(FOLLOWUP_LAST_PROP_) || '').split('|');   // 日付|失敗した回数（回数が無ければ送信済み）
  const fails = mark[0] === today ? (mark[1] === undefined ? 99 : Number(mark[1]) || 0) : 0;
  if (fails >= 3) return;
  // 先に印を付けてから送る（1分トリガーが重なっても2通にならない）。送れなかったら回数を残して次の1分でやり直す
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    if (String(props.getProperty(FOLLOWUP_LAST_PROP_) || '') !== mark.join('|')) return;
    props.setProperty(FOLLOWUP_LAST_PROP_, today);
  } finally { lock.releaseLock(); }
  let ok = false;
  try { ok = followUpSend_(today, props); } catch (e) { Logger.log('❌ 営業フォロー: ' + e); }
  if (!ok) props.setProperty(FOLLOWUP_LAST_PROP_, today + '|' + (fails + 1));
}

/** 選んで送る。候補が無い週は何も送らず true */
function followUpSend_(today, props) {
  const cfg = getConfig();
  if (!cfg.adminGroupId) return true;
  const list = partnersRead_(today), sent = followUpSent_(props);
  const picks = followUpPick_(list, sent, today);
  if (!picks.length) { Logger.log('— 営業フォロー: 今週の候補なし'); return true; }
  const html = followUpText_(picks, list.filter(function (s) { return s.follow; }).length);
  const threads = [cfg.adminPartnerThreadId, cfg.adminDailyReportThreadId].filter(function (t, i, a) { return t && a.indexOf(t) === i; });
  const done = threads.some(function (t) {
    const res = sendMessage(BOT_TYPE.INTERNAL, cfg.adminGroupId, html, { parse_mode: 'HTML', disable_web_page_preview: true, message_thread_id: Number(t) });
    return !!(res && res.ok);
  });
  if (!done) return false;
  const keep = {};   // 休みが明けた店の記録は消していく
  Object.keys(sent).forEach(function (id) { if (partnersDays_(sent[id], today) < FOLLOWUP_REST_DAYS_) keep[id] = sent[id]; });
  picks.forEach(function (s) { keep[s.id] = today; });
  // もう送れているので、ここで失敗しても送り直さない（2通になるより、次の週に同じ店が出るほうがよい）
  try { props.setProperty(FOLLOWUP_SENT_PROP_, JSON.stringify(keep)); } catch (e) { Logger.log('⚠️ 営業フォローの記録: ' + e); }
  return true;
}

/** 手で確かめる用: 今週の文面をログに出すだけ（送らない・記録も変えない） */
function followUpPreview() {
  const today = Utilities.formatDate(new Date(), OPS_TZ, 'yyyy-MM-dd');
  const list = partnersRead_(today);
  const picks = followUpPick_(list, followUpSent_(PropertiesService.getScriptProperties()), today);
  Logger.log(picks.length ? followUpText_(picks, list.filter(function (s) { return s.follow; }).length) : '今週の候補なし');
}
