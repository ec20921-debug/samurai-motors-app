/**
 * FieldReferrer.gs — 現場アプリで「だれの紹介か」を選ぶ（2026-12-19 Daisuke「1回でやった方が楽だし。変えようか」）
 *
 * 予約なしで来た個人の紹介のお客様は、これまで QR を2回読む必要があった（紹介者の QR と、写真を届ける QR）。
 * 現場アプリで紹介者を選べるようにして、お客様が読むのは写真の QR 1回だけにする。
 *
 * 【流れ】
 *   1. 一覧: apiFieldPartnerShops の referrers（店マスター「提携種別」＝個人提携・停止中は除く）
 *   2. 選んだ shop_id は作業開始・作業終了の v2.referrer_id で届き、v2記録(JSON) に残る
 *   3. 売上を予約タブへ書く時（ManualSales.gs）に 紹介元shop_id と 紹介料率(%) を入れる → お礼と月初の記帳は今までどおり
 * 【決まりは紹介 QR と同じ】（ReferralAttribution.gs の referralDecision_ をそのまま使う）
 *   - お客様の Telegram が分かる時: 最初の紹介者のまま／紹介なしで使ったことがある既存客には付けない／紹介者ご本人には付けない
 *   - Telegram が分からない時: 選んだ紹介者を付ける。あとで写真の QR を読んだら、その時に上の決まりを確かめ直す（fieldReferralAfterLink_）
 */

/** 現場アプリの選択肢 [{ id, name }]。店マスターが読めない時は空 */
function fieldReferrers_() {
  try {
    var map = readPartnerKinds_();
    if (!map) return [];
    return Object.keys(map).filter(function(id) {
      var p = map[id];
      return p && p.kind === 'individual' && id.indexOf('SHOP-SAMPLE') !== 0 && String(p.name || '').indexOf('【サンプル】') !== 0 &&
             !!validPartnerShopId_(id);
    }).map(function(id) { return { id: id, name: String(map[id].name || id) }; })
      .sort(function(a, b) { return a.name.localeCompare(b.name); });
  } catch (err) {
    Logger.log('⚠️ fieldReferrers_: ' + err);
    return [];
  }
}

/** アプリから来た紹介者の id を確かめる。選べる個人提携でなければ '' */
function validFieldReferrerId_(id) {
  id = String(id || '').trim();
  if (!id) return '';
  var info = individualPartnerInfo_(id);
  return (info && info.kind === 'individual' && validPartnerShopId_(id)) ? id : '';
}

/**
 * v2記録（{ start, end }）から、選ばれた紹介者（確かめた shop_id）。
 * 終了の値があればそちら（支払いの画面で直せる。空＝「紹介ではない」に直した）。お店の仕事・レジデンス等は対象外
 */
function fieldReferrerFromV2_(v2) {
  var s = (v2 && v2.start) || {}, e = (v2 && v2.end) || {};
  if (s.mode === 'shop' || e.mode === 'shop' || s.shop_id || e.shop_id || s.residence_id || e.residence_id) return '';
  return validFieldReferrerId_(e.referrer_id !== undefined ? e.referrer_id : s.referrer_id);
}

/**
 * 売上行に入れる紹介元を決める。新しく付ける時は、お客様にも紹介元を付ける（次に来た時も同じ紹介者）
 * @param {string} chatId - お客様の chat_id（分からない時は ''）
 * @param {string} referrerId - アプリで選ばれた紹介者（fieldReferrerFromV2_ で確かめた値・無い時は ''）
 * @return {{ref: string, note: string}} note = 選んだのに付けなかった理由（管理グループの知らせ用）
 */
function fieldReferralForSale_(chatId, referrerId) {
  var current = chatId ? individualReferralFor_(chatId) : '';
  if (!referrerId) return { ref: current, note: '' };
  if (!chatId) return { ref: referrerId, note: '' };
  if (current) return { ref: current, note: current === referrerId ? '' : '最初の紹介者のままにしました' };
  if (selfPartnerDiscount_(chatId, chatId)) return { ref: '', note: '紹介者ご本人のため、紹介料は付けていません' };
  var d = referralDecision_(chatId, referrerId);
  if (d.action === 'tag') { setReferralTag_(chatId, referrerId); return { ref: referrerId, note: '' }; }
  return { ref: '', note: d.action === 'keep' ? '先に別の提携先の紹介で来たお客様のため、紹介料は付けていません'
                                               : '前から使っているお客様のため、紹介料は付けていません' };
}

/**
 * 作業が終わったあとに写真の QR が読まれて、お客様が分かった時（ManualCustomerLink.gs）。
 *   - 売上に紹介元がある: 決まりを確かめ直す。新しいお客様ならお客様にも紹介元を付ける。既存客・別の紹介者が先・ご本人なら売上の紹介元を直す
 *     （お礼をもう送った売上は直さず、管理グループに知らせるだけ）
 *   - 売上が無い（無料の作業）: 作業記録で選んだ紹介者をお客様に付ける（次に来た時のため）
 * @param {Object|null} saleBk - 売上行 { rowIndex, data }（data はチャットIDを埋める前の値）
 * @param {Array} jobRows - 作業記録の行
 */
function fieldReferralAfterLink_(saleBk, jobRows, chatId) {
  try {
    if (!chatId) return;
    var sale = (saleBk && saleBk.data) || null;
    if (sale) {
      var ref = String(sale['チャットID'] || '') ? '' : validFieldReferrerId_(sale['紹介元shop_id']);
      if (!ref) return;
      var d = fieldReferralForSale_(chatId, ref);
      if (d.ref === ref) return;
      var thanked = String(sale['紹介お礼送信日時'] || '').trim() !== '';
      if (!thanked) {
        var info = d.ref ? individualPartnerInfo_(d.ref) : null, u = { '紹介元shop_id': d.ref };
        u[BOOKING_REFERRAL_RATE_COL] = info ? info.rate : '';
        updateRow(SHEET_NAMES.BOOKINGS, saleBk.rowIndex, u);
      }
      sendMessage(BOT_TYPE.BOOKING, getConfig().adminGroupId, '🤝 紹介元の確認: ' + String(sale['予約ID'] || '') + '\n' + d.note +
        (thanked ? '\n⚠️ 紹介者へのお礼はもう送っています。予約タブの紹介元は変えていません。確認してください' : '\n予約タブの紹介元を直しました'));
      return;
    }
    // 終わった作業だけ見る（途中だと、支払いの画面で選び直す前の人で決まってしまう）
    (jobRows || []).forEach(function(r) {
      if (String(r.data['作業状態'] || '') !== '完了' || String(r.data['予約ID'] || '').trim()) return;
      var picked = syncReferrerOf_(r.data['v2記録(JSON)']);
      if (picked) fieldReferralForSale_(chatId, picked);
    });
  } catch (err) {
    Logger.log('⚠️ fieldReferralAfterLink_: ' + err);
  }
}
