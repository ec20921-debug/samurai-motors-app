/**
 * Router.gs — doGet/doPost ルーティング
 *
 * 【責務】
 *   ミニアプリ（home-internal.html / attendance.html 等）からの fetch リクエストを受け、
 *   各 Manager にディスパッチする。
 *
 * 【設計方針】
 *   - Webhook は使わず doPost は最小限（ミニアプリ API 用）
 *   - JSONP 対応は現状不要（Telegram ミニアプリ内 fetch で十分）
 *   - CORS は GAS 側で Access-Control-Allow-Origin 設定不可のため、
 *     ミニアプリ側で `contentType: 'text/plain'` を使って回避する想定
 */

/**
 * GET リクエスト（ヘルスチェック・静的データ取得）
 */
function doGet(e) {
  enableConfigMemo_();
  const action = (e.parameter && e.parameter.action) || 'ping';

  // なりすまし対策 Phase 1: 署名検証の結果を記録するだけ（ブロックしない。TelegramAuth.gs）
  try {
    if (e.parameter) {
      auditTelegramAuth_(action, e.parameter.chatId || '', extractInitData_(e.parameter));
      delete e.parameter._tg;
    }
  } catch (auditErr) { Logger.log('⚠️ auth audit skipped: ' + auditErr); }

  try {
    switch (action) {
      case 'ping':
        return jsonOut({ ok: true, service: 'v7-operations', time: new Date().toISOString() });

      case 'auth_audit':
        return jsonOut(apiAuthAudit_(e.parameter));

      // staff_list（全スタッフの月給・Chat ID・備考をそのまま返していた）は 2026-10-20 に削除。
      // 呼んでいる画面は無かった。担当者の選択肢は POST staff_list_for_tasks を使う

      case 'whoami': {
        const chatId = String(e.parameter.chatId || '');
        const s = chatId ? findStaffByChatId(chatId) : null;
        // POST の whoami と同じく画面に要る項目だけ（2026-10-20: GET 側も給与などを返していた）
        return jsonOut({ ok: true, staff: whoamiStaff_(s) });
      }

      case 'attendance_today': {
        const chatId = String(e.parameter.chatId || '');
        if (!chatId) return jsonOut({ ok: false, error: 'MISSING_CHAT_ID' });
        return jsonOut(getTodayAttendance(chatId));
      }

      default:
        return jsonOut({ ok: false, error: 'UNKNOWN_ACTION', action: action });
    }
  } catch (err) {
    Logger.log('❌ doGet error action=' + action + ' err=' + err);
    return jsonOut({ ok: false, error: String(err) });
  }
}

/**
 * POST リクエスト（ミニアプリからの書き込み系）
 */
function doPost(e) {
  enableConfigMemo_();
  // v7 booking.html と同一方式:
  //   ミニアプリ側は Content-Type: 'text/plain;charset=utf-8' + body: JSON.stringify(...)
  //   GAS 側は e.postData.contents を JSON.parse
  let body = {};
  try {
    if (e.postData && e.postData.contents) {
      body = JSON.parse(e.postData.contents);
    } else if (e.parameter && e.parameter.payload) {
      body = JSON.parse(e.parameter.payload);
    }
  } catch (err) {
    return jsonOut({ ok: false, error: 'INVALID_JSON', raw: String(err) });
  }

  const action = body.action || (e.parameter && e.parameter.action) || '';   // 2026-11-30: 教育アプリは ?action=training_log で送る

  // なりすまし対策 Phase 1: 署名検証の結果を記録するだけ（ブロックしない。TelegramAuth.gs）
  let initDataRaw = '';
  try {
    initDataRaw = extractInitData_(body);
    auditTelegramAuth_(action, body.chatId || '', initDataRaw);
    delete body._tgInitData;
  } catch (auditErr) { Logger.log('⚠️ auth audit skipped: ' + auditErr); }

  try {
    switch (action) {
      case 'ping':
        return jsonOut({ ok: true, echo: body });

      // iOS Safari / Telegram WebView 対策で GET ではなく POST(text/plain) 経由でも受け付ける
      case 'whoami': {
        const chatId = String(body.chatId || '');
        const s = chatId ? findStaffByChatId(chatId) : null;
        const res = { ok: true, staff: whoamiStaff_(s) };
        // 2026-10-08: 現場アプリ v2 のスタッフ専用リンク（?u=&k=）の鍵が正しいか（FieldLink.gs）
        if (body.k !== undefined) res.keyOk = !!(chatId && fieldLinkKeyOk_(chatId, String(body.k || '')));
        return jsonOut(res);
      }

      // 2026-10-08: スタッフ専用リンクの発行（Telegram 署名で確認した管理者のみ・FieldLink.gs）
      case 'field_link_issue':
        return jsonOut(fieldLinkIssue_(initDataRaw, body));

      case 'field_link_staff': {
        const v = verifyTelegramInitData_(initDataRaw);
        const me = (v && v.ok) ? findStaffByChatId(v.userId) : null;
        if (!me || me.role !== 'admin') return jsonOut({ ok: false, error: 'AUTH_FORBIDDEN' });
        return jsonOut({ ok: true, staff: fieldLinkStaffList_() });
      }

      case 'attendance_today': {
        const chatId = String(body.chatId || '');
        if (!chatId) return jsonOut({ ok: false, error: 'MISSING_CHAT_ID' });
        return jsonOut(getTodayAttendance(chatId));
      }

      // 2026-10-08: 現場アプリ v2 は「押した時刻」(at) と送り直し判定用の client_id を送る
      case 'punch_in': {
        const chatId = String(body.chatId || '');
        if (!chatId) return jsonOut(withClientId_({ ok: false, error: 'MISSING_CHAT_ID' }, body));
        return jsonOut(withClientId_(punchIn(chatId, body.gps || null, { at: body.at, clientId: body.client_id }), body));
      }

      case 'punch_out': {
        const chatId = String(body.chatId || '');
        if (!chatId) return jsonOut(withClientId_({ ok: false, error: 'MISSING_CHAT_ID' }, body));
        return jsonOut(withClientId_(punchOut(chatId, body.gps || null, { at: body.at, clientId: body.client_id }), body));
      }

      // ── タスク管理ミニアプリ ──
      case 'tasks_today': {
        const chatId = String(body.chatId || '');
        if (!chatId) return jsonOut({ ok: false, error: 'MISSING_CHAT_ID' });
        const staff = findStaffByChatId(chatId);
        if (!staff) return jsonOut({ ok: false, error: 'STAFF_NOT_FOUND' });
        // ミニアプリでは 1週間先までのタスクを表示（朝通知は 0日=本日のみのまま）
        const DAYS_AHEAD = 7;
        const tasks = getPendingTasksForStaff_(staff, DAYS_AHEAD);
        const resp = {
          ok: true,
          tasks: tasks,
          daysAhead: DAYS_AHEAD,
          staff: { nameJp: staff.nameJp, nameEn: staff.nameEn, role: staff.role }
        };
        // admin の場合は全管理者のタスクを担当者別に返す（朝通知と同じ形式）
        if (staff.role === 'admin') {
          resp.adminGrouped = getAdminGroupedTasks_(DAYS_AHEAD);
        }
        return jsonOut(resp);
      }

      case 'task_done': {
        const chatId = String(body.chatId || '');
        const taskId = String(body.taskId || '');
        if (!chatId || !taskId) return jsonOut({ ok: false, error: 'MISSING_PARAMS' });
        const staff = findStaffByChatId(chatId);
        if (!staff) return jsonOut({ ok: false, error: 'STAFF_NOT_FOUND' });
        markTaskDone(taskId, { first_name: staff.nameJp, username: staff.username || '' });
        return jsonOut({ ok: true });
      }

      case 'task_notdone': {
        const chatId = String(body.chatId || '');
        const taskId = String(body.taskId || '');
        const reason = String(body.reason || '');
        if (!chatId || !taskId) return jsonOut({ ok: false, error: 'MISSING_PARAMS' });
        const staff = findStaffByChatId(chatId);
        if (!staff) return jsonOut({ ok: false, error: 'STAFF_NOT_FOUND' });
        markTaskNotDone(taskId, { first_name: staff.nameJp, username: staff.username || '' }, reason);
        return jsonOut({ ok: true });
      }

      case 'task_create': {
        const chatId = String(body.chatId || '');
        if (!chatId) return jsonOut({ ok: false, error: 'MISSING_CHAT_ID' });
        const creator = findStaffByChatId(chatId);
        if (!creator) return jsonOut({ ok: false, error: 'STAFF_NOT_FOUND' });
        return jsonOut(createTaskFromUi({
          assigneeName: String(body.assigneeName || ''),
          targetDate:   String(body.targetDate   || ''),
          description:  String(body.description  || ''),
          recurrence:   String(body.recurrence   || 'なし')
        }, chatId));
      }

      case 'staff_list_for_tasks': {
        // タスク作成UIの担当者ドロップダウン用（最小限の情報）
        const all = getActiveStaff().map(function(s) {
          return { nameJp: s.nameJp, nameEn: s.nameEn, role: s.role };
        });
        return jsonOut({ ok: true, staff: all, recurrences: RECURRENCE_OPTIONS });
      }

      // ── 日報提出ミニアプリ ──
      case 'report_today': {
        const chatId = String(body.chatId || '');
        if (!chatId) return jsonOut({ ok: false, error: 'MISSING_CHAT_ID' });
        return jsonOut(getTodayReport(chatId));
      }

      case 'report_submit': {
        const chatId = String(body.chatId || '');
        if (!chatId) return jsonOut(withClientId_({ ok: false, error: 'MISSING_CHAT_ID' }, body));
        return jsonOut(withClientId_(submitDailyReport(chatId, {
          work:       String(body.work       || ''),
          notes:      String(body.notes      || ''),
          tomorrow:   String(body.tomorrow   || ''),
          targetDate: String(body.targetDate || '')
        }), body));
      }

      // ── 経費入力ミニアプリ ──
      case 'expense_meta': {
        // 勘定科目・通貨・立替区分・精算先の選択肢
        return jsonOut({
          ok: true,
          categories:          EXPENSE_CATEGORIES_,
          currencies:          EXPENSE_CURRENCIES_,
          paymentTypes:        EXPENSE_PAYMENT_TYPES_,
          reimburseCandidates: getExpenseReimburseCandidates_(),
          reimburseDueDefaultDays: REIMBURSE_DUE_DEFAULT_DAYS_
        });
      }

      case 'expense_submit': {
        const chatId = String(body.chatId || '');
        if (!chatId) return jsonOut(withClientId_({ ok: false, error: 'MISSING_CHAT_ID' }, body));
        // 2026-10-08: 現場アプリ v2（client_id 付き）は送り直しでも1件だけ登録する（FieldExpense.gs）
        const run = body.client_id
          ? function (p) { return withClientId_(submitExpenseV2_(chatId, p, String(body.client_id)), body); }
          : function (p) { return submitExpense(chatId, p); };
        return jsonOut(run({
          transactionDate:  String(body.transactionDate  || ''),
          description:      String(body.description      || ''),
          amount:           Number(body.amount           || 0),
          currency:         String(body.currency         || 'USD'),
          vendor:           String(body.vendor           || ''),
          category:         String(body.category         || ''),
          memo:             String(body.memo             || ''),
          photoBase64:      String(body.photoBase64      || ''),
          photoMime:        String(body.photoMime        || ''),
          photoName:        String(body.photoName        || ''),
          // Phase A: 立替精算
          paymentType:      String(body.paymentType      || '会社直払い'),
          reimburseTo:      String(body.reimburseTo      || ''),
          reimburseDueDate: String(body.reimburseDueDate || '')
        }));
      }

      // ── 現場アプリ「在庫」タブ（棚卸し・2026-12-08・FieldInventory.gs） ──
      case 'inventory_list': {
        const chatId = String(body.chatId || '');
        if (!chatId) return jsonOut({ ok: false, error: 'MISSING_CHAT_ID' });
        return jsonOut(inventoryList_(chatId));
      }

      case 'inventory_submit': {
        const chatId = String(body.chatId || '');
        if (!chatId) return jsonOut(withClientId_({ ok: false, error: 'MISSING_CHAT_ID' }, body));
        return jsonOut(withClientId_(inventorySubmit_(chatId, { counts: body.counts, at: body.at }, String(body.client_id || '')), body));
      }

      case 'inventory_request': {
        const chatId = String(body.chatId || '');
        if (!chatId) return jsonOut(withClientId_({ ok: false, error: 'MISSING_CHAT_ID' }, body));
        return jsonOut(withClientId_(inventoryRequest_(chatId, { text: body.text, at: body.at }, String(body.client_id || '')), body));
      }

      // ── 車屋提携 営業ログミニアプリ（saleslog-internal.html） ──
      case 'saleslog_shops': {
        const chatId = String(body.chatId || '');
        if (!chatId) return jsonOut({ ok: false, error: 'MISSING_CHAT_ID' });
        return jsonOut(scoutSbAfterList_(salesLogShops(chatId)));
      }

      case 'saleslog_shop_detail': {
        const chatId = String(body.chatId || '');
        const shopId = String(body.shopId || '');
        if (!chatId || !shopId) return jsonOut({ ok: false, error: 'MISSING_PARAMS' });
        return jsonOut(scoutSbAfterDetail_(shopId, salesLogShopDetail(chatId, shopId)));
      }

      // ── SAMURAI SCOUT の読み取り用の写し（Supabase）の通行証（ScoutSupabase.gs・2026-11-07） ──
      case 'scout_token': {
        const chatId = String(body.chatId || '');
        if (!chatId) return jsonOut({ ok: false, error: 'MISSING_CHAT_ID' });
        return jsonOut(scoutSbIssueToken(chatId));
      }

      case 'saleslog_shop_update': {
        const chatId = String(body.chatId || '');
        const shopId = String(body.shopId || '');
        if (!chatId || !shopId) return jsonOut({ ok: false, error: 'MISSING_PARAMS' });
        return jsonOut(scoutSbAfterWrite_(salesLogShopUpdate(chatId, shopId, {
          shopName:  String(body.shopName  || ''),
          shopTypes: Array.isArray(body.shopTypes) ? body.shopTypes : [],
          ownerName: String(body.ownerName || ''),
          phone:     String(body.phone     || ''),
          facebook:  String(body.facebook  || ''),
          status:    String(body.status    || ''),
          memo:      String(body.memo      || '')
        }), shopId));
      }

      case 'saleslog_create': {
        const chatId = String(body.chatId || '');
        if (!chatId) return jsonOut({ ok: false, error: 'MISSING_CHAT_ID' });
        return jsonOut(scoutSbAfterWrite_(salesLogCreate(chatId, {
          shopId:    String(body.shopId    || ''),
          shopName:  String(body.shopName  || ''),
          shopTypes: Array.isArray(body.shopTypes) ? body.shopTypes : [],
          ownerName: String(body.ownerName || ''),
          phone:     String(body.phone     || ''),
          facebook:  String(body.facebook  || ''),
          reaction:  String(body.reaction  || ''),
          memo:      String(body.memo      || ''),
          gps:       body.gps || null,
          nextAction: String(body.nextAction || ''),
          nextDue:   String(body.nextDue    || ''),
          notes:     Array.isArray(body.notes) ? body.notes : [],
          clientId:  String(body.clientId || '')
        }), ''));
      }

      case 'saleslog_update': {
        const chatId  = String(body.chatId  || '');
        const visitId = String(body.visitId || '');
        // visitClientId: 電波が無い時に作った訪問（まだ visit_id を知らない）を、作った時の clientId で指す
        const visitClientId = String(body.visitClientId || '');
        if (!chatId || (!visitId && !visitClientId)) return jsonOut({ ok: false, error: 'MISSING_PARAMS' });
        // 送られてきた項目だけを直す（2026-10-20 こまめ保存: 反応だけ・次にやることだけ、を1タップずつ送る）
        const upd = { visitClientId: visitClientId };
        ['shopName', 'ownerName', 'phone', 'reaction', 'memo', 'nextAction', 'nextDue'].forEach(function(k) {
          if (body.hasOwnProperty(k)) upd[k] = String(body[k] || '');
        });
        return jsonOut(scoutSbAfterWrite_(salesLogUpdate(chatId, visitId, upd), ''));
      }

      // ── 車屋提携 商談ヒアリング（その場の紹介料試算・在庫車の記録 / SalesHearingManager.gs） ──
      case 'saleslog_hearing_create': {
        const chatId = String(body.chatId || '');
        const shopId = String(body.shopId || '');
        if (!chatId || !shopId) return jsonOut({ ok: false, error: 'MISSING_PARAMS' });
        return jsonOut(scoutSbAfterWrite_(salesHearingCreate(chatId, {
          shopId: shopId,
          mode:   String(body.mode || ''),
          inputs: (body.inputs && typeof body.inputs === 'object') ? body.inputs : {},
          note:   String(body.note || ''),
          gps:    body.gps || null,
          clientId: String(body.clientId || '')
        }), shopId));
      }

      // ── 車屋提携 ヒアリングメモ（何件でも足せる・SalesHearingManager.gs） ──
      case 'saleslog_note_create': {
        const chatId = String(body.chatId || '');
        const shopId = String(body.shopId || '');
        if (!chatId || !shopId) return jsonOut({ ok: false, error: 'MISSING_PARAMS' });
        return jsonOut(scoutSbAfterWrite_(salesNoteCreate(chatId, {
          shopId:  shopId,
          texts:   Array.isArray(body.texts) ? body.texts : [String(body.text || '')],
          visitId: String(body.visitId || ''),
          gps:     body.gps || null,
          clientId: String(body.clientId || '')
        }), shopId));
      }

      // ── 車屋提携 QRシール・お店のグループ（ShopQrSticker.gs） ──
      case 'shop_qr_issue': {
        const chatId = String(body.chatId || '');
        const shopId = String(body.shopId || '');
        if (!chatId || !shopId) return jsonOut({ ok: false, error: 'MISSING_PARAMS' });
        return jsonOut(scoutSbAfterWrite_(shopQrIssue(chatId, shopId), shopId));
      }

      case 'shop_qr_sticker': {
        const chatId = String(body.chatId || '');
        const shopId = String(body.shopId || '');
        if (!chatId || !shopId) return jsonOut({ ok: false, error: 'MISSING_PARAMS' });
        return jsonOut(scoutSbAfterWrite_(shopQrStickerLog(chatId, {
          shopId:   shopId,
          count:    Number(body.count || 0),
          memo:     String(body.memo || ''),
          clientId: String(body.clientId || '')
        }), shopId));
      }

      // ── SAMURAI SCOUT お店の顔: 外観の写真・Facebook（ShopProfile.gs・2026-11-08） ──
      case 'shop_photo_add': {
        const chatId = String(body.chatId || '');
        const shopId = String(body.shopId || '');
        if (!chatId || !shopId) return jsonOut({ ok: false, error: 'MISSING_PARAMS' });
        return jsonOut(scoutSbAfterWrite_(shopPhotoAdd(chatId, {
          shopId:   shopId,
          image:    String(body.image || ''),
          clientId: String(body.clientId || '')
        }), shopId));
      }

      case 'shop_facebook_set': {
        const chatId = String(body.chatId || '');
        const shopId = String(body.shopId || '');
        if (!chatId || !shopId) return jsonOut({ ok: false, error: 'MISSING_PARAMS' });
        return jsonOut(scoutSbAfterWrite_(shopFacebookSet(chatId, shopId, String(body.facebook || '')), shopId));
      }

      // ── 車屋提携 コミッション台帳（Phase 4・saleslog-internal.html） ──
      case 'commission_list': {
        const chatId = String(body.chatId || '');
        const shopId = String(body.shopId || '');
        if (!chatId || !shopId) return jsonOut({ ok: false, error: 'MISSING_PARAMS' });
        return jsonOut(commissionList(chatId, shopId));
      }

      case 'commission_create': {
        const chatId = String(body.chatId || '');
        if (!chatId) return jsonOut({ ok: false, error: 'MISSING_CHAT_ID' });
        return jsonOut(commissionCreate(chatId, {
          shopId:      String(body.shopId      || ''),
          serviceDate: String(body.serviceDate || ''),
          serviceDesc: String(body.serviceDesc || ''),
          revenue:     body.revenue,
          rate:        body.rate,
          collector:   String(body.collector   || ''),
          payStatus:   String(body.payStatus   || ''),
          payDate:     String(body.payDate     || ''),
          payMethod:   String(body.payMethod   || ''),
          memo:        String(body.memo        || '')
        }));
      }

      case 'commission_update': {
        const chatId = String(body.chatId || '');
        const commissionId = String(body.commissionId || '');
        if (!chatId || !commissionId) return jsonOut({ ok: false, error: 'MISSING_PARAMS' });
        return jsonOut(commissionUpdate(chatId, commissionId, {
          serviceDate: String(body.serviceDate || ''),
          serviceDesc: String(body.serviceDesc || ''),
          revenue:     body.revenue,
          rate:        body.rate,
          collector:   String(body.collector   || ''),
          payStatus:   String(body.payStatus   || ''),
          payDate:     String(body.payDate     || ''),
          payMethod:   String(body.payMethod   || ''),
          memo:        String(body.memo        || '')
        }));
      }

      // ── パートナープログラム ──
      // partner_lookup_by_code（紹介コードの照合。試行回数の制限なし・承認前のコードにはステータスも返していた）と
      // partner_record_referral（「紹介履歴」に売上・コミッション率・顧客 Chat ID の行を誰でも足せた）は
      // 2026-10-20 に削除。どちらも呼んでいる画面・GAS は無かった（予約時のコード入力は未実装）。
      // 作り直す時はスタッフ確認か、呼び出し元との署名を必ず入れる（PartnerManager.gs の関数は残してある）

      // ── 経営コックピット（exec-dashboard.html） ──
      case 'exec_dashboard': {
        // 認可は admin chatId または共有キー（getExecDashboard 内で判定）
        const chatId = String(body.chatId || '');
        const shareKey = String(body.shareKey || '');
        if (!chatId && !shareKey) return jsonOut({ ok: false, error: 'MISSING_AUTH' });
        return jsonOut(getExecDashboard(chatId, String(body.ym || ''), shareKey));
      }

      case 'exec_share_url': {
        // 共有閲覧キーの発行・取得（admin限定）
        const chatId = String(body.chatId || '');
        if (!chatId) return jsonOut({ ok: false, error: 'MISSING_CHAT_ID' });
        return jsonOut(getExecShareKey(chatId));
      }

      case 'exec_chat': {
        // 経営AIチャット（売上・経費・残金・予約への自然文Q&A、admin限定）
        const chatId = String(body.chatId || '');
        if (!chatId) return jsonOut({ ok: false, error: 'MISSING_CHAT_ID' });
        return jsonOut(handleExecChat(chatId, String(body.question || ''), body.history));
      }

      // ── 日本側の入口の「今日」（PortalToday.gs・2026-11-22）── 名鑑のログイン（Supabase）の通行証で役割を確かめる
      case 'portal_today':
        return jsonOut(portalToday_(body));

      // ── 名鑑の「在庫」画面（PortalToday.gs・2026-12-09）── 洗車用品の在庫。日本側の全員（全部・経営・メンバー）
      case 'portal_inventory':
        return jsonOut(portalInventory_(body));

      // ── 日本側の入口の「タイルの数字」（PortalTiles.gs・2026-12-09）── 入金待ち・売上・予約など。役割に合う分だけ
      case 'portal_tiles':
        return jsonOut(portalTiles_(body));

      // ── 日本側の入口の「みんなの場所」（PortalLocations.gs・2026-12-07）── 最後に打刻した位置。全部・経営だけ
      case 'portal_locations':
        return jsonOut(portalLocations_(body));

      // ── 名鑑の「訪問・提携先」の一覧（PartnerList.gs・2026-12-17）── 全部・経営だけ
      case 'portal_partners':
        return jsonOut(portalPartners_(body));

      // ── スタッフ名鑑の「学習」（TrainingFeedback.gs・2026-12-01）── 教育アプリの進み具合。名鑑のログインで役割を確かめる（全部・経営だけ）
      case 'training_progress':
        return jsonOut(trainingProgress_(body));

      // ── おそうじアプリの写真（OsoujiRelay.gs・2026-11-21）──
      // ログインなしの公開ページから届く。認めたスマホ（「おそうじ端末」タブで名前を書いた行）の分だけ通す
      case 'training_log':
        return jsonOut(trainingLog_(body));
      // 教育アプリの本体（TrainingLog.gs・2026-11-30）：鍵が合った人にだけ、非公開の Drive のファイルを返す
      case 'training_app':
        return jsonOut(trainingApp_(body));
      // 日本語アプリの「今日はここまで」（StudyDone.gs・2026-12-09）：受け取るのはスタッフID だけ。中身は記録のシートから読んで「学習」トピックへ
      case 'study_done':
        return jsonOut(studyDone_(body));

      case 'osouji_photo':
        return jsonOut(osoujiPhoto_(body));
      // ── おそうじ当番（OsoujiDuty.gs・2026-12-09）── 今日の当番を返す／1か所ぶんの完了（前と後の写真）を受け取る
      case 'osouji_duty':
        return jsonOut(osoujiDuty_(body));
      case 'osouji_done':
        return jsonOut(osoujiDone_(body));

      // ── 撥水モニター施策 ──
      // water_repellent_lookup（モニターID だけで撥水モニターの行を丸ごと返していた: 会社名・経営者/ドライバーの
      // 氏名と連絡先・ナンバー・備考・アンケート。ID は WRM-YYMMDD-NNN なので総当たりで列挙できる）と
      // water_repellent_stats（件数の集計）は 2026-10-20 に削除。どちらも呼んでいる画面は無かった
      case 'water_repellent_complete': {
        // 現場スタッフが施工完了マークを入れる用（home-internal.html 拡張時に使用）
        const chatId = String(body.chatId || '');
        const monitorId = String(body.monitorId || '');
        if (!chatId || !monitorId) return jsonOut({ ok: false, error: 'MISSING_PARAMS' });
        const staff = findStaffByChatId(chatId);
        if (!staff) return jsonOut({ ok: false, error: 'STAFF_NOT_FOUND' });
        if (typeof markMonitorServiceCompleted !== 'function') {
          return jsonOut({ ok: false, error: 'NOT_IMPLEMENTED' });
        }
        return jsonOut(markMonitorServiceCompleted(monitorId, {
          first_name: staff.nameJp,
          username: staff.username || ''
        }));
      }

      default:
        return jsonOut({ ok: false, error: 'UNKNOWN_ACTION', action: action });
    }
  } catch (err) {
    Logger.log('❌ doPost error action=' + action + ' err=' + err);
    return jsonOut({ ok: false, error: String(err) });
  }
}

/**
 * whoami の返し方（GET / POST 共通）
 * 匿名で呼べるため、画面に要る項目だけ返す（給与・Chat ID・備考などは返さない。2026-10-09 レビュー）
 */
// 現場アプリで経費を入力できる人（2026-12-09 Daisuke「現時点ではロン君だけがお金を触る。他の人は入力はできない形に」）。
//   管理者（admin）と、ここに書いたスタッフID。変える時はここに足して push → deploy
var EXPENSE_INPUT_STAFF_ = ['STAFF-001'];
function whoamiStaff_(s) {
  return s ? { staffId: s.staffId, nameJp: s.nameJp, nameEn: s.nameEn, role: s.role, expense: s.role === 'admin' || EXPENSE_INPUT_STAFF_.indexOf(String(s.staffId)) >= 0 } : null;
}

/**
 * JSON レスポンス生成ヘルパー
 */
/** 現場アプリ v2 の送信待ち箱が「送信済み」を判定できるよう client_id をエコー（2026-10-08） */
function withClientId_(res, body) {
  if (body && body.client_id) {
    res = res || {};
    res.client_id = String(body.client_id);
    // 決定的な失敗（スタッフ未登録・出勤前の退勤・必須項目なし）は送り直しても無駄
    if (res.ok === false) res.retryable = !/^(STAFF_NOT_FOUND|NOT_PUNCHED_IN|MISSING_|WORK_REQUIRED|INVALID_|DESC_REQUIRED|AMOUNT_INVALID|CURRENCY_INVALID|REIMBURSE_TO_REQUIRED)/.test(String(res.error || ''));
  }
  return res;
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
