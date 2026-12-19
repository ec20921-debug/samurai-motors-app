/**
 * Router.gs — ミニアプリ API のルーティング（GET + POST）
 *
 * 【責務】
 *   - doGet:  ミニアプリ（booking.html / job-manager.html）からの GET API
 *   - doPost: ミニアプリからの POST API（booking_create 等）
 *
 * 【重要】
 *   Telegram が直接この doPost を呼ぶことはない（/exec の 302 を Telegram が追えないため）。
 *   受け取り方は Bot ごとに2つ: 1分ごとの Polling（BotPoller.gs）か、Supabase の受付（TgRelay.gs・2026-11-09〜）。
 *   受付は Telegram の update を tg_relay / tg_drain（合言葉つき）でここへ渡す。
 *   （Telegram Webhook が誤ってここに設定されても、action無しなら UNKNOWN_ACTION を返すだけ）
 *
 * 【action 一覧】
 *   GET:
 *     - ping                        : ヘルスチェック
 *     - auth_audit                  : 署名検証の記録（件数のみ・TelegramAuth.gs）
 *     - booking_init                : 予約画面初期データ（顧客情報+プラン+出張料。顧客情報は署名で確かめた本人にだけ返す・2026-12-19 BookingAuth.gs）
 *     - booking_slots               : 指定日・プラン・車種の空き枠
 *     - booking_slots_range         : 12日分の空き枠（件数のみ）
 *     - menu_prices                 : メニュー価格（業務ミニアプリ用）
 *     - booking_today               : 本日＋明日の予約一覧（業務ミニアプリ用）★スタッフ専用
 *     - field_partner_shops         : 現場アプリの提携店の選択肢 ★スタッフ専用
 *     - field_pay_qr                : 支払い画面に出す ABA QR の画像（FieldPayQr.gs）★スタッフ専用
 *     - field_plates                : 現場アプリの「ナンバーの候補」（車と顧客タブ・PlateCustomer.gs）★スタッフ専用
 *     - manual_campaign_list        : 有効＆期間内の手動特価キャンペーン一覧 ★スタッフ専用
 *   POST:
 *     - booking_register_customer   : 新規顧客登録（署名で確かめた本人だけ・BookingAuth.gs）
 *     - booking_create              : 予約確定（署名で確かめた本人だけ・BookingAuth.gs）
 *     - job_start                   : 作業開始通知
 *     - job_end                     : 作業終了通知
 *     - job_photo                   : 写真を1枚ずつ先に受け取る（開始・終了は file_id で届く・JobPhotoPre.gs）
 *     - job_start_notice            : 写真が送り切れていない時の、文字だけの作業開始の知らせ（JobPhotoPre.gs）
 *     - job_pause                   : 作業の中断・再開を理由つきで管理グループへ（JobPause.gs）
 *     - job_cancel                  : 作業の取り消し（アプリのテスト・押し間違い。予約なしの作業だけ・JobCancel.gs）
 *     - job                         : 最終データ送信（写真付き）
 *     - chat_history                : 顧客チャット履歴取得
 *     - chat_send                   : ミニアプリからメッセージ送信
 *     - manual_campaign_create      : 手動特価予約の作成（店舗/出張）
 *     - manual_campaign_settle      : 手動特価予約の清算（決済状態→清算済み）
 *     - manual_campaign_sale        : 手動特価の売上記録
 *     - tg_relay / tg_drain / tg_ping : Supabase の受付から（TgRelay.gs・合言葉 TG_RELAY_KEY）
 *   ★スタッフ専用（StaffGate.gs）: booking_today / field_partner_shops / field_plates / field_pay_qr / job_pay_qr / manual_campaign_list /
 *     job_start / job_start_notice / job_photo / job_pause / job_end / job_cancel / job / chat_history / chat_send / manual_campaign_create / _settle / _sale。
 *     未設定・enforce は止める（2026-12-18〜）。TG_AUTH_MODE=audit の時だけ記録だけにする。判定の記録は GAS エディタで
 *     showStaffGateAudit() を実行して見る（公開しない）
 */

/**
 * ミニアプリ GET エンドポイント
 */
function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || '';
    let result;

    // 2026-10-30: staff-only actions (StaffGate.gs). audit = record only / enforce = block
    if (e && e.parameter && isStaffOnlyAction_(action)) {
      var gateG = staffGate_(action, extractInitData_(e.parameter), e.parameter._fu || '', e.parameter._fk || '', '');
      if (!gateG.allowed && staffGateEnforced_(action)) return jsonResponse(staffGateDenied_('', gateG.reason));
    }
    if (e && e.parameter) {
      delete e.parameter._fu; delete e.parameter._fk;   // field link credentials stop here
      // なりすまし対策 Phase 1: 署名検証の結果を記録するだけ（ブロックしない。TelegramAuth.gs）
      auditTelegramAuth_(action, e.parameter.chatId || '', extractInitData_(e.parameter));
      // 2026-10-27: 紹介者ご本人の割引は、署名で確かめた本人だけ（ReferralAttribution.gs selfPartnerDiscount_）。
      //   画面やURLが送った _authUserId は使わない（必ずここで入れ直す）
      e.parameter._authUserId = '';
      e.parameter._bookAuth = '';   // 2026-12-19: 本人確認が通った印（BookingAuth.gs）。画面やURLが送った値は使わない
      if (action === 'booking_init' || action === 'booking_slots') {
        try {
          const vg = verifyTelegramInitData_(extractInitData_(e.parameter));
          e.parameter._authUserId = (vg && vg.ok) ? String(vg.userId || '') : '';
          e.parameter._authAgeSec = (vg && vg.ok) ? String(vg.ageSec) : '';
          e.parameter._bookAuth = bookingAuthCheck_(vg, e.parameter.chatId).ok ? '1' : '';
        } catch (eg) { e.parameter._authUserId = ''; e.parameter._authAgeSec = ''; e.parameter._bookAuth = ''; }
      }
      delete e.parameter._tg; // 下流（ファネルログ等）に署名データを残さない
    }

    switch (action) {
      case 'auth_audit':
        result = apiAuthAudit_(e.parameter);
        break;

      case 'ping':
        // build: deploy.cmd が生成する BUILD_VERSION（本番反映の機械確認用）
        result = {
          ok: true,
          message: 'v7 router alive',
          build: (typeof BUILD_VERSION !== 'undefined' ? BUILD_VERSION : 'dev'),
          date: new Date().toISOString()
        };
        break;

      case 'booking_init':
        result = apiBookingInit(e.parameter);
        break;

      case 'booking_slots':
        result = apiBookingSlots(e.parameter);
        break;

      // 2026-10-08: 12日分の空き枠を1回で返す（表示専用・BookingSlotsRange.gs）
      case 'booking_slots_range':
        result = apiBookingSlotsRange(e.parameter);
        break;

      // Menu v4 (2026-09-22): 業務ミニアプリ(job-manager)向けメニュー価格。ファネルログには記録しない
      case 'menu_prices':
        result = apiMenuPrices();
        break;

      // ── Phase 4: 業務ミニアプリ ──
      case 'booking_today':
        result = apiBookingToday();
        break;

      // 2026-10-22: 現場アプリの「どの提携店？」の選択肢（ShopRouting.gs）
      case 'field_partner_shops':
        result = apiFieldPartnerShops();
        break;

      // 2026-12-02: 現場アプリの「ナンバーの候補」（前に来たお客さんの車・PlateCustomer.gs）
      case 'field_plates':
        result = apiFieldPlates_();
        break;

      // 2026-12-19: 支払い画面に出す当社の ABA QR（FieldPayQr.gs）
      case 'field_pay_qr':
        result = apiFieldPayQr_(e.parameter.have || '');
        break;

      // ── 手動特価キャンペーン（CampaignBooking.gs） ──
      case 'manual_campaign_list':
        result = manualCampaignList();
        break;

      default:
        result = { status: 'error', message: 'UNKNOWN_ACTION', action: action };
    }

    return jsonResponse(result);
  } catch (err) {
    Logger.log('❌ doGet error: ' + err + ' stack=' + (err.stack || ''));
    return jsonResponse({ status: 'error', message: String(err) });
  }
}

/**
 * ミニアプリ POST エンドポイント
 * booking.html は Content-Type: text/plain で JSON 文字列を送ってくる
 */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ status: 'error', message: 'NO_BODY' });
    }

    const body = JSON.parse(e.postData.contents);
    const action = body.action || '';
    let result;

    // 2026-11-09: Supabase の受付（TgRelay.gs）からの呼び出し。合言葉で確かめ、署名の記録やスタッフ確認は通さない
    //   tg_relay = キューに積むだけ（すぐ返す）／ tg_drain = キューをその場で処理（最大数十秒・呼ぶのは受付だけで、
    //   受付は結果を待たないので「doPost は1秒以内」の例外にしている）／ tg_ping = 受付の health から（合言葉の確認だけ）
    if (action === 'tg_relay') return jsonResponse(apiTgRelay_(body));
    if (action === 'tg_drain') return jsonResponse(apiTgDrain_(body));
    if (action === 'tg_ping') return jsonResponse(apiTgPing_(body));

    // 2026-10-30: staff-only actions (StaffGate.gs). audit = record only / enforce = block
    // 2026-10-31: StaffGate が「スタッフ」と確かめた送り主（署名＝24時間以内＋スタッフマスター照合／専用リンク）を
    //   body._staffUserId に残す（作業記録の スタッフID・スタッフ名 用・StaffLookup.gs）。_authUserId（署名だけ）とは別の変数にして意味を混ぜない
    var staffUserId = '';
    if (isStaffOnlyAction_(action)) {
      var gateP = staffGate_(action, extractInitData_(body), body._fu || '', body._fk || '', body.client_id ? 'cid' : '');
      if (!gateP.allowed && staffGateEnforced_(action)) return jsonResponse(staffGateDenied_(body.client_id || '', gateP.reason));
      if (gateP.allowed) staffUserId = String(gateP.userId || '');
    }
    delete body._fu; delete body._fk;   // field link credentials stop here

    // なりすまし対策 Phase 1: 署名検証の結果を記録するだけ（ブロックしない。TelegramAuth.gs）
    auditTelegramAuth_(action, body.chatId || '', extractInitData_(body));
    // 2026-10-08: 現場アプリ v2（client_id 付き）は送り主を署名から確定して記録する
    // 2026-10-27: 予約作成も（紹介者ご本人の割引は署名で確かめた本人だけ）。画面が送った _authUserId / _staffUserId は使わない
    // 2026-10-31: スタッフ専用の操作（旧 job-manager.html 含む）も署名を見る
    body._authUserId = '';
    body._staffUserId = staffUserId;
    var bookAuth = null;   // 2026-12-19: 予約の受け口の本人確認（BookingAuth.gs）
    if (body.client_id || isBookingAuthAction_(action) || isStaffOnlyAction_(action)) {
      try {
        var vAuth = verifyTelegramInitData_(extractInitData_(body));
        body._authUserId = (vAuth && vAuth.ok) ? String(vAuth.userId || '') : '';
        if (isBookingAuthAction_(action)) bookAuth = bookingAuthCheck_(vAuth, body.chatId);
      } catch (eAuth) { body._authUserId = ''; if (isBookingAuthAction_(action)) bookAuth = { ok: false, reason: 'verify_error' }; }
    }
    delete body._tgInitData;
    // 署名が無い・別の人の署名・古すぎる署名では、登録も予約もしない（'audit' の時は今までどおり通す）
    if (isBookingAuthAction_(action) && !(bookAuth && bookAuth.ok) && bookingAuthEnforced_()) {
      return jsonResponse(bookingAuthDenied_(bookAuth ? bookAuth.reason : 'missing'));
    }

    switch (action) {
      case 'booking_register_customer':
        result = apiBookingRegisterCustomer(body);
        break;

      case 'booking_create':
        result = apiBookingCreate(body);
        break;

      // ── Phase 4: 業務ミニアプリ ──
      // 2026-10-08: client_id 付き（現場アプリ v2）は二重処理対策つきの入口へ（JobIdempotency.gs）
      case 'job_start':
        result = body.client_id ? apiJobStartV2(body) : apiJobStart(body);
        break;

      case 'job_end':
        result = body.client_id ? apiJobEndV2(body) : apiJobEnd(body);
        break;

      // 2026-11-13: 写真を撮ったそばから先に受け取る／写真が送り切れていない時の文字だけの知らせ（JobPhotoPre.gs）
      case 'job_photo':
        result = apiJobPhotoV2(body);
        break;

      case 'job_start_notice':
        result = apiJobStartNoticeV2(body);
        break;

      // 2026-11-05: 現場アプリの「この作業を取り消す（アプリのテスト・押し間違い）」（JobCancel.gs）
      case 'job_cancel':
        result = apiJobCancelV2(body);
        break;

      // 2026-12-18: 作業の中断・再開を理由つきで管理グループへ（JobPause.gs）
      case 'job_pause':
        result = apiJobPauseV2(body);
        break;

      // 2026-12-19: 現場が ABA QR を見せた時、同じ QR と金額をお客様の Telegram へ（FieldPayQr.gs）
      case 'job_pay_qr':
        result = apiJobPayQrV2(body);
        break;

      case 'job':
        result = apiJobFinal(body);
        break;

      case 'chat_history':
        result = apiChatHistory(body);
        break;

      case 'chat_send':
        result = apiChatSend(body);
        break;

      // ── 手動特価キャンペーン（CampaignBooking.gs） ──
      case 'manual_campaign_create':
        result = createManualBooking(body);
        break;

      case 'manual_campaign_settle':
        result = settleManualBooking(body.bookingId || '');
        break;

      case 'manual_campaign_sale':
        result = recordCampaignSale(body);
        break;

      default:
        result = { status: 'error', message: 'UNKNOWN_ACTION', action: action };
    }

    return jsonResponse(result);
  } catch (err) {
    Logger.log('❌ doPost error: ' + err + ' stack=' + (err.stack || ''));
    // 2026-10-08: 送信待ち箱が判定できるよう client_id をエコー（再送で回復しうるエラー）
    var errRes = { status: 'error', message: String(err), retryable: true };
    try {
      var b = JSON.parse((e && e.postData && e.postData.contents) || '{}');
      if (b.client_id) { errRes.client_id = String(b.client_id); errRes.request_id = String(b.request_id || b.client_id); }
    } catch (ignore) {}
    return jsonResponse(errRes);
  }
}

// ====== API 実装 ======

/**
 * GET booking_init
 * Query: chatId, name, username
 * Response: { status:'ok', customer, plans, options, dispatchFee }
 *
 * Menu v2 (2026-05-06): options を追加(GLASS add-on をミニアプリに渡す)
 */
function apiBookingInit(params) {
  const chatId = String(params.chatId || '');
  if (!chatId) return { status: 'error', message: 'chatId required' };

  // 2026-12-19: 本人確認（BookingAuth.gs）。通っていない時は、メニューと料金だけを返す。
  //   お客様の情報・その人に付いた紹介や流入元は引かない（他人のチャットID を名乗って中を見られないように）。
  //   画面の ?src=（専用QR）は今までどおり効く
  const unauth = (typeof bookingAuthEnforced_ === 'function') && bookingAuthEnforced_() && !params._bookAuth;
  const lookupId = unauth ? '' : chatId;

  // ファネル計測: ミニアプリ起動を記録(失敗しても無視)
  // 2026-10-26: 予約画面が流入元を確かめ直す取り直し（recheck=1）は起動ではないので数えない
  if (typeof logFunnelEvent === 'function' && !params.recheck && !unauth) {
    logFunnelEvent(chatId, 'miniapp_opened', 'booking.html', '', { params: params });
  }

  let customer = null;
  // 2026-10-08: 起動専用の軽い検索（シート1回読み。BookingFast.gs）
  const row = unauth ? null : findCustomerForInit_(chatId);
  if (row) {
    customer = {
      customerId: row.data['顧客ID'],
      chatId: String(row.data['チャットID']),
      name: row.data['氏名'] || row.data['ユーザー名'] || '',
      // 2026-10-30: the phone number only goes back to the customer themself (signature verified in doGet,
      //   at most 24h old). booking.html does not use it; anyone else asking with someone's chatId gets ''.
      phone: (params._authUserId && String(params._authUserId) === chatId &&
              Number(params._authAgeSec) >= -300 && Number(params._authAgeSec) <= 86400) ? (row.data['電話番号'] || '') : '',
      username: row.data['ユーザー名'] || ''
    };
  }

  const plans = getActivePlans();
  const options = (typeof getActiveOptions === 'function') ? getActiveOptions() : [];
  let dispatchFee = getDispatchFee();
  // Menu v2 (2026-05-06): キャンペーン情報をミニアプリに返す
  let campaign = null;
  try {
    const cfg = getBookingConfig();
    if (cfg.campaign && cfg.campaign.active && cfg.campaign.percent > 0) {
      campaign = {
        active: true,
        percent: cfg.campaign.percent,
        nameEn: cfg.campaign.nameEn || '',
        nameKm: cfg.campaign.nameKm || ''
      };
    }
  } catch (e) {
    // キャンペーン取得失敗でも予約フローを止めない
    Logger.log('⚠️ apiBookingInit: campaign 取得エラー(無視可): ' + e);
  }

  // 2026-10-26: 提携店QR経由のお客様は定価・全体キャンペーン対象外（2026-08-10 裁可⑩）。
  //   これまでは歓迎文でバナーを隠すだけで、予約画面と予約作成には全体キャンペーンが効いていた（createBooking と同じ判定）
  //   個人提携（IndividualPartner.gs）のお客様も紹介料が付くので同じく対象外（getReferralPartnerRef_ は個人提携を含む）
  //   2026-10-27: 個人提携に紹介割引（配分の設定）があれば、全体キャンペーンの代わりに同じ形で返す
  //   （予約画面はキャンペーンと同じ表示・createBooking と同じ判定・ReferralAttribution.gs）。紹介者名は渡さない
  //   2026-10-27: 紹介者ご本人（店マスター「本人chat_id」）は本人割引を同じ形で返す（createBooking と同じ判定）
  let shop = false;
  try {
    const selfPartner = (typeof selfPartnerDiscount_ === 'function') ? selfPartnerDiscount_(lookupId, params._authUserId) : null;
    const partnerRef = (typeof getReferralPartnerRef_ === 'function') ? getReferralPartnerRef_(lookupId) : '';
    if (selfPartner && typeof selfPartnerCampaign_ === 'function') {
      shop = true;
      const sc = selfPartnerCampaign_(selfPartner);
      campaign = { active: true, percent: sc.percent, nameEn: sc.nameEn, nameKm: sc.nameKm };
    } else if (partnerRef) {
      shop = true;
      campaign = null;
      const pct = (typeof referralDiscountForShop_ === 'function') ? referralDiscountForShop_(partnerRef) : 0;
      const rc = (pct > 0 && typeof referralCampaign_ === 'function') ? referralCampaign_(pct, '') : null;
      if (rc) campaign = { active: true, percent: rc.percent, nameEn: rc.nameEn, nameKm: rc.nameKm };
    }
  } catch (e) {
    Logger.log('⚠️ apiBookingInit: 提携店の判定エラー(無視可): ' + e);
  }

  // 2026-10-15: 専用QR（流入元）の情報。顧客の紐付けを優先し、なければ画面の ?src= を使う（SourceCampaign.gs）
  let source = null;
  try {
    if (typeof resolveBookingSource_ === 'function') {
      const srcCfg = resolveBookingSource_(lookupId, params.src);
      source = sourceInitPayload_(srcCfg);
      // 2026-10-26: 「出張料なし」の流入元（Picasso 住民）は予約画面の出張料も 0（createBooking と同じ判定）
      if (typeof sourceDispatchFeeTable_ === 'function') dispatchFee = sourceDispatchFeeTable_(srcCfg);
    }
  } catch (e) {
    Logger.log('⚠️ apiBookingInit: source 取得エラー(無視可): ' + e);
  }

  return {
    status: 'ok',
    customer: customer,
    plans: plans,
    options: options,
    dispatchFee: dispatchFee,
    campaign: campaign,
    source: source,
    shop: shop,       // 提携店QR経由（予約画面が取り直しを止める目印。店名などは渡さない）
    authRequired: unauth   // 2026-12-19: 本人確認が通っていない（このままでは登録・予約はできない）
  };
}

/**
 * GET menu_prices
 * Response: { status:'ok', plans, options, dispatchFee }
 * job-manager.html の価格ラベル・参考合計用(メニューシート連動。実行内でメニューを1回だけ読む)
 */
function apiMenuPrices() {
  return {
    status: 'ok',
    plans: getActivePlans(),
    options: (typeof getActiveOptions === 'function') ? getActiveOptions() : [],
    dispatchFee: getDispatchFee()
  };
}

/**
 * GET booking_slots
 * Query: date, plan(=letter), vehicleType
 */
function apiBookingSlots(params) {
  // Menu v2.1: plan が optional 化、glassOption も受ける
  // Menu v4 (2026-09-22): options(カンマ区切り: GLASS_3,HEADLIGHT 等)を正とし、glassOption は互換
  const date = params.date;
  const planLetter = String(params.plan || '');
  const vehicleType = params.vehicleType;
  const glassOption = String(params.glassOption || '');
  const optionsCsv = [String(params.options || ''), glassOption]
    .join(',').split(',').map(function(s) { return s.trim(); })
    .filter(function(s, i, arr) { return s && arr.indexOf(s) === i; })
    .join(',');

  if (!date || !vehicleType) {
    return { status: 'error', message: 'date/vehicleType required' };
  }
  if (!planLetter && !optionsCsv) {
    return { status: 'error', message: 'plan or options required' };
  }

  // 2026-10-15: 専用QRの流入元で「期間中の日曜営業」なら定休日も枠を出す
  // 2026-12-19: 本人と確かめられない時は、その人に付いた流入元を引かない（他人のチャットID で流入元の有無を探れないように）。?src= は効く
  const slotsChatId = ((typeof bookingAuthEnforced_ === 'function') && bookingAuthEnforced_() && !params._bookAuth) ? '' : params.chatId;
  const srcCfg = (typeof resolveBookingSource_ === 'function') ? resolveBookingSource_(slotsChatId, params.src) : null;
  const res = findAvailableSlots(date, planLetter, vehicleType, optionsCsv,
    { openClosedDay: !!(srcCfg && sourceOpensClosedDay_(srcCfg, date)) });
  if (!res.ok) {
    return { status: 'error', message: res.error };
  }
  return {
    status: 'ok',
    slots: res.slots,
    durationMin: res.durationMin,
    debug: res.debug || ''
  };
}

/**
 * POST booking_register_customer
 * Body: { chatId, name, username }
 */
function apiBookingRegisterCustomer(body) {
  const chatId = String(body.chatId || '');
  if (!chatId) return { status: 'error', message: 'chatId required' };

  // 既存チェック
  const existing = findCustomerRow(chatId);
  if (existing) {
    return {
      status: 'ok',
      customer: {
        customerId: existing.data['顧客ID'],
        chatId: String(existing.data['チャットID']),
        name: existing.data['氏名'] || '',
        username: existing.data['ユーザー名'] || ''
      }
    };
  }

  // 新規登録（ミニアプリ経由なのでトピックはまだ作らない＝/start または最初のDMで作られる）
  const customerId = generateDateSeqId('CUST', SHEET_NAMES.CUSTOMERS, '顧客ID');
  // name / username は画面から届く値（署名の確認なし）。appendRow が数式にならないよう無害化する（SheetHelpers.gs）
  appendRow(SHEET_NAMES.CUSTOMERS, {
    '顧客ID':       customerId,
    'チャットID':   chatId,
    'ユーザー名':   body.username || '',
    '氏名':         body.name || '',
    '電話番号':     '',
    // 専用QR（英語メインの流入元）から来た新規は英語（2026-10-15）
    '言語':         (typeof getSourceConfig_ === 'function' && getSourceConfig_(body.src) &&
                     getSourceConfig_(body.src).lang === 'en-ja') ? '英語' : 'クメール語',
    'トピックID':   '',
    '登録日時':     new Date(),
    '最終連絡日時': new Date(),
    '配信対象':     true   // 新規は配信対象ON（翌日以降のキャンペーンに自動で入る）。
                          // ただし「当日登録」はスケジュール配信から除外され即時配信は飛ばない。
  });
  // 追加した行の配信対象セルをチェックボックス化（TRUE 文字表示を防ぐ）
  if (typeof applyBroadcastCheckboxToRow_ === 'function') {
    applyBroadcastCheckboxToRow_(getSheet(SHEET_NAMES.CUSTOMERS).getLastRow());
  }

  return {
    status: 'ok',
    customer: {
      customerId: customerId,
      chatId: chatId,
      name: body.name || '',
      username: body.username || ''
    }
  };
}

/**
 * POST booking_create
 * BookingLogic.createBooking にそのまま委譲
 */
function apiBookingCreate(body) {
  return createBooking(body);
}

// ====== ヘルパー ======

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
