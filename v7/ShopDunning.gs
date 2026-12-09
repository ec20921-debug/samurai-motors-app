/**
 * ShopDunning.gs — 提携店（車屋）グループへの「お支払いのお知らせ」（週1回・自動）（2026-12-09）
 *
 * 【目的】お店の仕事（店の車・店の紹介のお客さん）の代金が、作業から7日たっても入っていない時、
 *   そのお店の Telegram グループへ「いつの分が・残りいくらか」を予約Botから自動で知らせる。
 *   Daisuke「いつの分がまだ残金いくらなので、お手数ですが、お時間あるときにお支払いをお願いいたします、
 *   というのを1週間あいたら自動でながれるようにしようか。クメール語で。行き違いで間違いがあれば、
 *   スタッフまでお問い合わせください、みたいな」「管理画面には、さいそくしたという履歴はのこしておけるようにしたい」
 *
 * 【対象の行（予約タブ）】進行状態=作業完了・決済状態が「QR送信済み」（＝お店からの入金待ち。「要確認」＝スクショ確認待ちは入れない）・
 *   金額 > 0・管理者メモに「｜店払い:<店名>」か「｜紹介:<店名>」（ManualSales.gs が書く）。
 *   店名から Bot連携（連携済）の店を引き、グループが分かる店だけ送る。同じ店名の連携済が2つ以上ある時は送らない（取り違え防止）。
 * 【いつ送るか】毎日1回（朝10時 プノンペン）見て、お店ごとに
 *   ① いちばん古い未入金の作業が 7日以上前 かつ ② そのお店へ最後に知らせてから 7日以上 の時だけ送る。
 *   一覧には、そのお店の未入金をすべて載せる（＝残金の合計）。
 *   同じお店へは 4回まで。それを超えたら送らずに、管理グループへ「手で連絡を」と週1回だけ出す。
 *   「最後に送った日時・回数」はお店ごとに状態タブ（KvStore: shop_dunning_state:<shop_id>）に持つ
 *   （予約の行に持つと、記録に失敗した時に毎日送り直す・先に払われた行と一緒に回数が消える＝レビュー指摘）。
 *   前回知らせた分がすべて払われてから出た未入金は、回数を 0 から数え直す。
 *   送れなかった時（グループ未連携・Telegram の失敗）は 3日あけてからやり直す（管理グループへ毎日出さない）。
 * 【送らないお店】流入元（レジデンス等）・個人提携・飲食店（お客様は当社に払う）。判定できない時も送らない。
 *   状態タブ（KvStore）に shop_dunning_off:<shop_id> = 1 を入れたお店も送らない（まとめ払いの約束がある店など）。
 * 【履歴】送ったら（または送れなかったら）
 *   ・予約タブの各行: 最終催促日時（送れた時だけ・見る用。催促回数の列はお客様向けの24時間催促の回数なので触らない）
 *   ・「店への催促の記録」タブに1行（日時・お店・台数・金額・予約ID・回目・結果）← 管理画面で見る場所
 *   ・管理グループへ日本語で1通
 * 【文言】クメール語は Panha 校閲（2026-12-09）。共通の言い回し（ask・screenshot・auto・thanks）は ShopInvoice.gs と同じ。
 *   言語の順は店マスター「グループへの通知の言語」（日本語は出さない・請求と同じ）。QR は付けない（請求で1回送っている）。
 */

var SHOP_DUNNING_DAYS_ = 7;                      // 作業から何日・前回から何日あけるか
var SHOP_DUNNING_MAX_ = 4;                       // 同じお店へ自動で送る回数の上限
var SHOP_DUNNING_HOUR_ = 10;                     // 毎日見る時刻（プノンペン）
var SHOP_DUNNING_TZ_ = 'Asia/Phnom_Penh';
var SHOP_DUNNING_MAX_LINES_ = 20;                // 明細を何行まで出すか（残りは「ほかに N 件」）
var SHOP_DUNNING_LOG_SHEET_ = '店への催促の記録';
var SHOP_DUNNING_LOG_HEADERS_ = ['日時', 'お店', 'shop_id', '台数', '金額(USD)', 'いちばん古い作業', '予約ID', '回目', '結果'];
var SHOP_DUNNING_PENDING_ = ['QR送信済み'];
var SHOP_DUNNING_OFF_KEY_ = 'shop_dunning_off:';
var SHOP_DUNNING_STATE_KEY_ = 'shop_dunning_state:';   // {last: 送れた日時(ms), count: 回数, since: 数え始めた日, tried: 最後に試した日時(ms), capNote: 上限の連絡日時(ms)}
var SHOP_DUNNING_RETRY_DAYS_ = 3;                 // 送れなかった時、何日あけてやり直すか
var SHOP_DUNNING_GAP_MS_ = (SHOP_DUNNING_DAYS_ * 24 - 2) * 3600000;   // 毎日ほぼ同じ時刻に見るので2時間の幅

// Panha 校閲 2026-12-09（43/50・native_check_required: Run Kosal 確認待ち＝ហាក់ដូចជា・សូមអភ័យទោស の重さ・二人称 លោកអ្នក）。
// 「行き違い」は定着した言い方が無いので「このメッセージを受け取る前に払い済み」で表す（Panha）
var SHOP_DUNNING_KM_ = {
  title:   'ការរំលឹកអំពីការទូទាត់ប្រាក់',
  intro:   'ការងារខាងក្រោម ហាក់ដូចជាមិនទាន់បានទូទាត់ប្រាក់នៅឡើយ។',
  total:   'ទឹកប្រាក់នៅសល់សរុប',
  request: 'សូមអភ័យទោសចំពោះការរំខាន។ សូមទូទាត់ប្រាក់ នៅពេលលោកអ្នកមានពេល។',
  how:     'លោកអ្នកអាចបង់ប្រាក់ឱ្យ Samurai Motors តាម QR ដដែល ដែលមាននៅក្នុងសារស្នើសុំទូទាត់ប្រាក់មុននេះ។',
  crossed: 'បើលោកអ្នកបានបង់ប្រាក់រួចហើយមុនពេលទទួលសារនេះ ឬមានចំណុចណាមួយមិនត្រឹមត្រូវ សូមទាក់ទងមកបុគ្គលិករបស់យើង។',
  more:    '…និងការងារចំនួន {n} ទៀត'
};
var SHOP_DUNNING_EN_ = {
  title:   'Payment reminder',
  intro:   'The following work appears not to have been paid yet.',
  total:   'Remaining balance',
  request: 'Sorry for the trouble, but please make the payment when you have time.',
  how:     'You can pay with the same QR as in our earlier payment request (to Samurai Motors).',
  crossed: 'If you have already paid and our messages crossed, or if anything is wrong, please contact our staff.',
  more:    '…and {n} more'
};

// ====== 判定（シートに触らない・テストできる部分） ======

/** 管理者メモから「店払い/紹介」の店名を取り出す。無ければ ''。例 '｜店払い:Shop A（お店と決めた金額）｜No.…' → 'Shop A' */
function shopDunningShopName_(memo) {
  var m = String(memo || '').match(/｜(?:店払い|紹介):([^｜（(\n]+)/);
  return m ? m[1].trim() : '';
}

/** 予約日（Date か 'yyyy/MM/dd' などの文字列）→ 'yyyy-MM-dd'（プノンペンの日付）。読めなければ '' */
function shopDunningDay_(v, tz) {
  if (shopDunningIsDate_(v)) {
    return Utilities.formatDate(v, tz || SHOP_DUNNING_TZ_, 'yyyy-MM-dd');
  }
  var m = String(v || '').match(/(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})/);
  if (!m) return '';
  return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
}

/** 日付の値か（シートの日付セルは Date。別の実行環境の Date でも判定できるよう toString で見る） */
function shopDunningIsDate_(v) {
  return Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime());
}

/** 'yyyy-MM-dd' 同士の日数の差（b − a） */
function shopDunningDaysBetween_(a, b) {
  var t = function(s) { var p = s.split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); };
  return Math.round((t(b) - t(a)) / 86400000);
}

/**
 * 予約タブの行（{列名: 値} の配列・row は行番号）から、お店ごとの未入金をまとめる
 * @return {Object} { 店名: { name, items: [{row, id, day, car, plate, amount}], total, oldest } }
 */
function shopDunningGroups_(rows, tz) {
  var out = {};
  (rows || []).forEach(function(r) {
    if (String(r['進行状態'] || '').trim() !== '作業完了') return;
    if (SHOP_DUNNING_PENDING_.indexOf(String(r['決済状態'] || '').trim()) < 0) return;
    var amount = Number(r['請求額(USD)']) > 0 ? Number(r['請求額(USD)']) : Number(r['料金(USD)']) || 0;
    if (!(amount > 0)) return;
    var name = shopDunningShopName_(r['管理者メモ']);
    if (!name) return;
    var day = shopDunningDay_(r['予約日'], tz);
    if (!day) return;
    var memo = String(r['管理者メモ'] || '');
    var plate = (memo.match(/｜No\.([^｜\n]+)/) || [])[1] || '';
    var g = out[name] || (out[name] = { name: name, items: [], total: 0, oldest: '' });
    g.items.push({
      row: r.row, id: String(r['予約ID'] || ''), day: day, car: String(r['車種名'] || '').trim(),
      plate: plate.trim(), amount: amount
    });
    g.total = Math.round((g.total + amount) * 100) / 100;
    if (!g.oldest || day < g.oldest) g.oldest = day;
  });
  Object.keys(out).forEach(function(k) {
    out[k].items.sort(function(a, b) { return a.day < b.day ? -1 : a.day > b.day ? 1 : 0; });
  });
  return out;
}

/**
 * このお店に今日送るか。
 * @param {Object} g - shopDunningGroups_ の1店分
 * @param {Object} st - お店ごとの状態（shopDunningState_）。無ければ {}
 * @return {string} 'send' / 'too_new'（いちばん古い作業が7日たっていない）/ 'recent'（前回から7日たっていない）/
 *   'retry_wait'（前回送れなかった・3日待つ）/ 'cap'（上限）
 */
function shopDunningDecide_(g, today, now, st) {
  st = shopDunningFresh_(st, g);
  if (!g || !g.items.length) return 'too_new';
  if (shopDunningDaysBetween_(g.oldest, today) < SHOP_DUNNING_DAYS_) return 'too_new';
  if (st.last && now.getTime() - st.last < SHOP_DUNNING_GAP_MS_) return 'recent';
  if (st.tried && st.tried > (st.last || 0) && now.getTime() - st.tried < (SHOP_DUNNING_RETRY_DAYS_ * 24 - 2) * 3600000) return 'retry_wait';
  if ((st.count || 0) >= SHOP_DUNNING_MAX_) return 'cap';
  return 'send';
}

/**
 * 状態の数え直し: 前回知らせた日（since）より後の作業しか残っていない＝前回までの分はすべて払われた → 回数を 0 に。
 * 送った日時（last）は残す（払われた翌日に新しい分をすぐ知らせない）
 */
function shopDunningFresh_(st, g) {
  st = st || {};
  var out = { last: Number(st.last) || 0, count: Number(st.count) || 0, since: String(st.since || ''), tried: Number(st.tried) || 0, capNote: Number(st.capNote) || 0 };
  if (out.since && g && g.oldest && g.oldest > out.since) { out.count = 0; out.capNote = 0; out.since = ''; }
  return out;
}

/** 'yyyy-MM-dd' → 'dd/MM'（カンボジアの書き方） */
function shopDunningDdMm_(day) {
  var p = String(day).split('-');
  return p.length === 3 ? p[2] + '/' + p[1] : String(day);
}

/**
 * お店のグループへ送る本文
 * @param {Object} g - shopDunningGroups_ の1店分
 * @param {Array} langs - 店マスターの言語の順（日本語は除く・shopInvoiceLangs_）
 */
function buildShopDunningText_(g, langs) {
  langs = (typeof shopInvoiceLangs_ === 'function') ? shopInvoiceLangs_(langs) : ['km', 'en'];
  var L = (typeof SHOP_INVOICE_LINE_ !== 'undefined') ? SHOP_INVOICE_LINE_ : '━━━━━━━━━━━';
  var pick = function(key) {
    var km = SHOP_DUNNING_KM_[key] !== undefined ? SHOP_DUNNING_KM_[key] : SHOP_INVOICE_KM_[key];
    var en = SHOP_DUNNING_EN_[key] !== undefined ? SHOP_DUNNING_EN_[key] : SHOP_INVOICE_EN_[key];
    return { km: km, en: en };
  };
  var block = function(emoji, key) {
    return langLines_(langs, pick(key)).map(function(x, i) { return i === 0 ? emoji + ' ' + x : x; });
  };
  var usd = (typeof shopInvoiceUsd_ === 'function') ? shopInvoiceUsd_ : function(n) { return n + '$'; };
  var lines = block('🔔', 'title').concat([L]);
  lines = lines.concat(langLines_(langs, pick('intro')), ['']);
  var shown = g.items.slice(0, SHOP_DUNNING_MAX_LINES_);
  shown.forEach(function(it) {
    lines.push('📅 ' + [shopDunningDdMm_(it.day), it.car, it.plate].filter(String).join(' · ') + ' · ' + usd(it.amount));
  });
  var rest = g.items.length - shown.length;
  if (rest > 0) {
    var more = pick('more');
    lines.push('➕ ' + langJoin_(langs, { km: more.km.replace('{n}', rest), en: more.en.replace('{n}', rest) }));
  }
  lines.push(L);
  lines.push('💰 ' + langJoin_(langs, pick('total')));
  lines.push('👉 ' + usd(g.total) + ' (' + g.items.length + ')');
  lines.push(L);
  lines = lines.concat(block('🙏', 'request'), [''], block('📱', 'how'), [''], block('📸', 'screenshot'), ['']);
  lines = lines.concat(block('🔄', 'crossed'), ['']);
  lines.push('🤖 ' + langJoin_(langs, pick('auto')), '');
  lines.push('🙏 ' + langJoin_(langs, pick('thanks')));
  return lines.join('\n');
}

// ====== 実行（シート・Telegram に触る部分） ======

/** 毎日1回（トリガー）。お店ごとに判定して送る。例外は外へ出さない。
 *  スクリプトのロックは使わない（全店の送信のあいだ握ると、現場からの売上の記録がロックを取れずに落ちる＝ManualSales.gs）。
 *  二重送信は、送る前にお店の状態（tried）を書くことで防ぐ */
function checkShopPaymentReminders() {
  try {
    return checkShopPaymentRemindersRun_(new Date());
  } catch (err) {
    Logger.log('⚠️ checkShopPaymentReminders: ' + err);
    shopDunningAdmin_('⚠️ お支払いのお知らせ（毎朝の確認）が止まりました: ' + String(err).slice(0, 200));
  }
}

/** 予約タブを {列名: 値, row} の配列で読む */
function shopDunningReadRows_() {
  var sheet = getSheet(SHEET_NAMES.BOOKINGS);
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var values = sheet.getRange(1, 1, lastRow, sheet.getLastColumn()).getValues();
  var head = values.shift().map(String);
  return values.map(function(v, i) {
    var o = { row: i + 2 };
    head.forEach(function(h, j) { if (h) o[h] = v[j]; });
    return o;
  });
}

function checkShopPaymentRemindersRun_(now) {
  var today = Utilities.formatDate(now, SHOP_DUNNING_TZ_, 'yyyy-MM-dd');
  var groups = shopDunningGroups_(shopDunningReadRows_(), SHOP_DUNNING_TZ_);
  var summary = {}, skipped = [];
  Object.keys(groups).forEach(function(name) {
    var g = groups[name], result;
    try {
      result = shopDunningForShop_(g, today, now);
    } catch (err) {
      Logger.log('⚠️ shopDunningForShop_ ' + name + ': ' + err);
      result = 'error';
    }
    summary[name] = result;
    if (['unknown_shop', 'ambiguous_shop', 'source_unknown', 'partner_kind_unknown', 'error'].indexOf(result) >= 0) {
      skipped.push(name + '（' + result + '・' + g.items.length + '台・$' + g.total + '）');
    }
  });
  // 送れないお店（店名が Bot連携に無い・同じ名前が2つ等）は週1回（月曜）だけまとめて管理グループへ
  if (skipped.length && Utilities.formatDate(now, SHOP_DUNNING_TZ_, 'u') === '1') {
    shopDunningAdmin_('ℹ️ お支払いのお知らせを自動で送れないお店があります（7日以上の入金待ちのみ・手で確認してください）:\n' +
      skipped.slice(0, 20).join('\n'));
  }
  Logger.log('🔔 checkShopPaymentReminders: ' + JSON.stringify(summary));
  return summary;
}

/** 店名 → Bot連携の連携済の行。{link} / {ambiguous: true}（同じ店名の連携済が2つ以上）/ null */
function shopDunningLinkByName_(name) {
  var links = readShopLinks_(), hits = [];
  for (var i = 0; i < links.length; i++) {
    if (String(links[i].obj['店名'] || '').trim() !== name) continue;
    if (String(links[i].obj['状態']) === '連携済') hits.push(links[i]);
  }
  if (hits.length > 1) {
    var ids = hits.map(function(h) { return String(h.obj['shop_id']); }).filter(function(v, k, a) { return a.indexOf(v) === k; });
    if (ids.length > 1) return { ambiguous: true };
  }
  return hits.length ? { link: hits[0] } : null;
}

function shopDunningState_(shopId) {
  try { return JSON.parse(kvGet_(SHOP_DUNNING_STATE_KEY_ + shopId) || '{}') || {}; } catch (err) { return {}; }
}
function shopDunningSaveState_(shopId, st) {
  kvSet_(SHOP_DUNNING_STATE_KEY_ + shopId, JSON.stringify(st));
}

/** 1店分: 判定 → 送る（または上限の連絡）→ 履歴。結果コードを返す */
function shopDunningForShop_(g, today, now) {
  if (shopDunningDaysBetween_(g.oldest, today) < SHOP_DUNNING_DAYS_) return 'too_new';   // 店を引く前に（読み取りを減らす）
  var hit = shopDunningLinkByName_(g.name);
  if (hit && hit.ambiguous) return 'ambiguous_shop';
  var link = hit && hit.link;
  var shopId = link ? String(link.obj['shop_id'] || '') : '';
  if (!shopId) return 'unknown_shop';
  if (kvGet_(SHOP_DUNNING_OFF_KEY_ + shopId)) return 'off';
  var src = (typeof sourcePartnerState_ === 'function') ? sourcePartnerState_(shopId) : false;
  if (src !== false) return src === true ? 'source_partner' : 'source_unknown';
  var indiv = (typeof individualPartnerState_ === 'function') ? individualPartnerState_(shopId) : false;
  if (indiv !== false) return indiv === true ? 'individual_partner' : 'partner_kind_unknown';

  var st = shopDunningFresh_(shopDunningState_(shopId), g);
  var decision = shopDunningDecide_(g, today, now, st);
  if (decision === 'cap') {
    if (st.capNote && now.getTime() - st.capNote < SHOP_DUNNING_GAP_MS_) return 'cap';
    st.capNote = now.getTime();
    shopDunningSaveState_(shopId, st);
    shopDunningAdmin_('⚠️ お支払いのお知らせは ' + g.name + ' へもう' + SHOP_DUNNING_MAX_ + '回送りました（自動はここまで）。' +
      '未入金 ' + g.items.length + '台・$' + g.total + '（いちばん古い作業 ' + g.oldest + '）。お店へ手で連絡してください');
    shopDunningLog_(now, g, shopId, st.count, '上限のため送らず（管理グループへ連絡）');
    return 'cap';
  }
  if (decision !== 'send') return decision;

  var round = st.count + 1;
  st.tried = now.getTime();
  shopDunningSaveState_(shopId, st);   // 送る前に書く（このあと止まっても、同じ日にもう一度送らない）
  var groupChatId = String(link.obj['グループchat_id'] || '');
  if (!groupChatId) {
    shopDunningLog_(now, g, shopId, round, '送れず: グループの chat_id が無い（' + SHOP_DUNNING_RETRY_DAYS_ + '日後にやり直す）');
    shopDunningAdmin_('⚠️ お支払いのお知らせを送れません: ' + g.name + ' のグループが分かりません。未入金 ' + g.items.length + '台・$' + g.total);
    return 'not_linked';
  }
  var res = sendMessage(BOT_TYPE.BOOKING, groupChatId, buildShopDunningText_(g, shopGroupLangs_(shopId)));
  var ok = !!(res && res.ok);
  if (ok) {
    st.last = now.getTime();
    st.count = round;
    st.since = today;
    shopDunningSaveState_(shopId, st);
    g.items.forEach(function(it) {   // 予約タブで見る用（判定には使わない）
      try { updateRow(SHEET_NAMES.BOOKINGS, it.row, { '最終催促日時': now }); } catch (err) { Logger.log('⚠️ shopDunning updateRow ' + it.id + ': ' + err); }
    });
  }
  var why = res ? String(res.description || res.error || 'エラー') : 'エラー';
  shopDunningLog_(now, g, shopId, round, ok ? '送信済' : '送れず: Telegram ' + why.slice(0, 80) + '（' + SHOP_DUNNING_RETRY_DAYS_ + '日後にやり直す）');
  var list = g.items.slice(0, SHOP_DUNNING_MAX_LINES_).map(function(it) { return shopDunningDdMm_(it.day) + ' ' + it.car + ' $' + it.amount; }).join('、') +
    (g.items.length > SHOP_DUNNING_MAX_LINES_ ? ' ほか' + (g.items.length - SHOP_DUNNING_MAX_LINES_) + '台' : '');
  shopDunningAdmin_(ok
    ? '🔔 ' + g.name + ' のグループへお支払いのお知らせを送りました（' + round + '回目）: 未入金 ' + g.items.length + '台・$' + g.total +
      '（' + list + '）。記録は「' + SHOP_DUNNING_LOG_SHEET_ + '」タブ'
    : '⚠️ ' + g.name + ' のグループへのお支払いのお知らせが送れませんでした（' + why.slice(0, 80) + '）。未入金 ' + g.items.length + '台・$' + g.total +
      '。' + SHOP_DUNNING_RETRY_DAYS_ + '日後に自動でやり直します');
  return ok ? 'sent' : 'send_failed';
}

/** 「店への催促の記録」タブに1行（無ければタブを作る）。失敗しても止めない */
function shopDunningLog_(now, g, shopId, round, result) {
  try {
    var ss = getSpreadsheet();
    var sh = ss.getSheetByName(SHOP_DUNNING_LOG_SHEET_);
    if (!sh) {
      sh = ss.insertSheet(SHOP_DUNNING_LOG_SHEET_);
      sh.getRange(1, 1, 1, SHOP_DUNNING_LOG_HEADERS_.length).setValues([SHOP_DUNNING_LOG_HEADERS_]);
      sh.setFrozenRows(1);
    }
    sh.appendRow([
      Utilities.formatDate(now, SHOP_DUNNING_TZ_, 'yyyy-MM-dd HH:mm'),
      sheetSafeText_(g.name), sheetSafeText_(shopId), g.items.length, g.total, g.oldest,
      g.items.map(function(it) { return it.id; }).join(', '), round, sheetSafeText_(result)
    ]);
  } catch (err) {
    Logger.log('⚠️ shopDunningLog_: ' + err);
  }
}

/** 管理グループへ（日本語）。失敗しても止めない */
function shopDunningAdmin_(msg) {
  try {
    var cfg = getConfig();
    sendMessage(BOT_TYPE.BOOKING, cfg.adminGroupId, msg);
  } catch (err) {
    Logger.log('⚠️ shopDunningAdmin_: ' + err);
  }
}

/** トリガーを登録（毎日 10 時 プノンペン）。同名のトリガーは消してから作る。デプロイ後に1回だけ手で実行 */
function shopDunningInstallTrigger() {
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'checkShopPaymentReminders') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('checkShopPaymentReminders').timeBased()
    .atHour(SHOP_DUNNING_HOUR_).nearMinute(5).everyDays(1).inTimezone(SHOP_DUNNING_TZ_).create();
  Logger.log('🔔 checkShopPaymentReminders: 毎日 ' + SHOP_DUNNING_HOUR_ + ' 時（プノンペン）で登録');
}

/** 送らずに、今日送るならどの店へ何を送るかをログに出す（試し・状態は書かない） */
function shopDunningDryRun() {
  var now = new Date(), today = Utilities.formatDate(now, SHOP_DUNNING_TZ_, 'yyyy-MM-dd');
  var groups = shopDunningGroups_(shopDunningReadRows_(), SHOP_DUNNING_TZ_);
  Object.keys(groups).forEach(function(name) {
    var g = groups[name], hit = shopDunningLinkByName_(name);
    var shopId = hit && hit.link ? String(hit.link.obj['shop_id']) : '';
    var d = hit && hit.ambiguous ? 'ambiguous_shop' : !shopId ? 'unknown_shop' : shopDunningDecide_(g, today, now, shopDunningState_(shopId));
    Logger.log('━━ ' + name + ' → ' + d + '（' + g.items.length + '台・$' + g.total + '・最古 ' + g.oldest + '）');
    if (d === 'send') Logger.log(buildShopDunningText_(g, shopGroupLangs_(shopId)));
  });
}
