/* ==========================================================================
   오늘의과일 — 프론트엔드
   정적 페이지 하나로 상품 목록 · 상세(리뷰 포함) · 장바구니 · 회원 인증 ·
   주문서 · 토스페이먼츠 결제 · 주문 완료를 처리합니다.

   모드
     - 회원 모드: config.js 의 supabaseUrl/supabaseAnonKey 가 있으면 켜집니다.
     - 결제 모드: 회원 모드 + tossClientKey + apiBaseUrl 이 모두 있으면 켜집니다.
     - 미리보기 모드: Supabase 키가 없으면 로그인 없이 주문서를 이 기기에만 저장합니다.
   ========================================================================== */
(function () {
  "use strict";

  var CONFIG = Object.assign(
    {
      supabaseUrl: "",
      supabaseAnonKey: "",
      tossClientKey: "",
      apiBaseUrl: "",
      siteUrl: "",
      webhookUrl: "",
      sellerEmail: "agmatokki24@gmail.com",
      sellerPhone: "070-8098-2442",
      bank: { name: "토스뱅크", account: "1002-7302-2311", holder: "악마토끼" },
      cutoffTime: "09:00",
      biz: {}
    },
    window.TODAY_FRUIT_CONFIG || {}
  );

  var BIZ = Object.assign(
    {
      name: "악마토끼",
      owner: "이규찬",
      number: "560-02-03968",
      ecomNumber: "2026-용인수지-2976",
      address: "경기도 용인시 수지구 용구대로2790번길 7, 302동 S417호",
      email: "agmatokki24@gmail.com",
      phone: "070-8098-2442",
      hours: "고객센터 운영: 평일 10:00~18:00 (점심 12:00~13:00 · 주말·공휴일 휴무) · AI 고객센터 24시간 접수"
    },
    CONFIG.biz || {}
  );

  var MEMBER_MODE = !!(CONFIG.supabaseUrl && CONFIG.supabaseAnonKey);
  var PAY_MODE = !!(MEMBER_MODE && CONFIG.tossClientKey && CONFIG.apiBaseUrl);

  var CART_KEY = "today-fruit.cart.v1";
  var ORDER_KEY = "today-fruit.orders.v1";
  var ISSUED_KEY = "today-fruit.issued.v1";
  var PENDING_KEY = "today-fruit.pending.v1";
  var GUEST_KEY = "today-fruit.guestKey.v1";
  var REVIEWED_KEY = "today-fruit.reviewed.v1";
  var NOTICE_HIDE_PREFIX = "today_fruit_notice_hide_";
  var NOTICE_HIDE_MS = 24 * 60 * 60 * 1000;

  // 비밀번호 재설정 메일의 복귀 주소 · 관리자 2차 인증 세션 저장 키
  var PASSWORD_RESET_REDIRECT = "https://todayfruit.co.kr/?reset=1";
  var ADMIN_2FA_TOKEN_KEY = "admin_2fa_token";
  var ADMIN_2FA_EXPIRES_KEY = "admin_2fa_expires_at";

  // 쿠폰 정책 — migration_coupons.sql · 주문 서버(main.py)와 같은 값
  var COUPON_DISCOUNT = 1000;
  var COUPON_MIN_ORDER = 15000;
  // 출고 지연 보상 쿠폰(영업일 기준 3일 이상 미출고 시 주문당 1장 자동 발급) — 할인액별 최소 주문 금액
  var DELAY_COUPON_MIN_ORDER = { 1000: 15000, 2000: 25000, 3000: 35000 };
  // 리뷰 쿠폰(포토 리뷰 2,000원·일반 리뷰 1,000원, 상품당 1회) — migration_review_event.sql · 주문 서버(main.py)와 같은 값
  var REVIEW_COUPON_MIN_ORDER = { 1000: 15000, 2000: 25000 };
  var REVIEW_COUPON_PHOTO_DISCOUNT = 2000;
  var REVIEW_COUPON_TEXT_DISCOUNT = 1000;
  var REVIEW_MAX_PHOTOS = 4;
  var REVIEW_MAX_PHOTO_BYTES = 5 * 1024 * 1024;
  var REVIEW_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic"];
  var REVIEW_PHOTO_BUCKET = "review-photos";
  // 리뷰 작성·쿠폰 발급 자격 상태 — 실제 결제 완료·배송완료(paid · vendor_ordered · delivered)된 본인 주문
  var REVIEW_ELIGIBLE_STATUSES = ["paid", "vendor_ordered", "delivered"];

  // 고객 화면에 보이는 주문 상태 표기. DB status 코드(pending_payment·paid·vendor_ordered·
  // ordered·shipped·delivered·cancelled·refunded·failed)는 서버·송장 동기화 호환을 위해 그대로 둔다.
  var STATUS_LABELS = {
    pending_payment: "결제대기",
    paid: "결제완료",
    vendor_ordered: "결제완료",
    ordered: "결제완료",
    shipped: "배송중",
    delivered: "배송완료",
    cancelled: "주문취소",
    refunded: "환불완료",
    failed: "결제실패"
  };

  // 고객센터 운영시간 — 푸터·고객센터 모달·약관·AI 답변에서 같은 문구를 쓴다.
  var CS_HOURS_TEXT = "고객센터 운영: 평일 10:00~18:00 (점심 12:00~13:00 · 주말·공휴일 휴무) · AI 고객센터 24시간 접수";

  /* 고객문의(1:1 CS) — 문의 유형·상태·사진 3종 슬롯 */
  var CS_CATEGORY_LABELS = {
    product_issue: "상품 문제 (교환·환불)",
    cancel_request: "주문 취소 요청",
    delivery: "배송·송장 문의",
    other: "기타 문의"
  };

  var CS_STATUS_LABELS = {
    received: "접수됨",
    in_progress: "처리 중",
    resolved: "답변 완료",
    closed: "종료"
  };

  // 슬롯 순서 = 공급처 CS 규정의 사진 3종(운송장 → 전체 → 문제)
  var CS_PHOTO_SLOTS = [
    { key: "waybill", input: "csPhotoWaybill", preview: "csPhotoWaybillPreview", label: "운송장 사진" },
    { key: "all", input: "csPhotoAll", preview: "csPhotoAllPreview", label: "전체 사진" },
    { key: "issue", input: "csPhotoIssue", preview: "csPhotoIssuePreview", label: "문제 사진" }
  ];

  var CS_MAX_PHOTO_BYTES = 5 * 1024 * 1024; // 버킷 file_size_limit(5MB)와 같은 값
  var CS_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic"];

  /* 문의 유형별 안내 — 공급처 CS 규정
       (24시간 접수 / 사진 3장 / 부분 환불·자체 폐기·임의 반송 금지 /
        영업일 오전 10시 취소 마감 / 송장 미입력≠미출고) */
  var CS_RULES = {
    product_issue: {
      title: "상품 문제(교환·환불) 접수 기준",
      items: [
        "<strong>배송 완료 후 24시간 이내</strong> 접수된 문의만 처리할 수 있습니다.",
        "사진 3장(운송장·전체·문제)이 모두 있어야 접수됩니다. 운송장을 버리셨다면 택배 도착 문자 캡처로 대신해 주세요.",
        "품질 문제는 전체 과수 대비 문제 과수 비율에 따라 <strong>부분 환불</strong>이 원칙이고, 중량 미달은 미달된 부분만큼 환불됩니다.",
        "상품은 <strong>고객 자체 폐기</strong>가 원칙입니다. 협의 없이 임의로 반송하면 왕복 배송비가 발생하고 환불되지 않습니다.",
        "맛·냄새 등 주관적 평가, 가정용 상품의 경결점, 포장 방법 변경, 상위 옵션 대체 출고, 제주·도서산간 배송 지연은 CS 대상이 아닙니다."
      ]
    },
    cancel_request: {
      title: "주문 취소 요청 기준",
      items: [
        "<strong>영업일 오전 10시까지</strong> 접수된 취소 요청을 우선 처리합니다.",
        "오전 10시 이후에도 미출고로 확인되면 취소를 도와드리지만, 출고 포장·송장 작업이 시작된 주문은 취소할 수 없습니다.",
        "송장 번호가 아직 입력되지 않았더라도 출고 작업 중일 수 있으니, 송장 미입력만으로 미출고라 판단하지 마세요.",
        "모든 취소는 저희 확인 이후에 처리되며, 확인 전에 임의로 처리하신 건에 대해서는 책임지지 않습니다."
      ]
    },
    delivery: {
      title: "배송·송장 문의 기준",
      items: [
        "주문번호와 함께 문의해 주시면 송장·배송 상태를 확인해 드립니다.",
        "'문 앞', '경비실' 등 직접 수령하지 않는 요청으로 생긴 분실은 택배사 사고 처리가 되지 않습니다.",
        "제주·도서산간은 배송이 1일 이상 늦어질 수 있고, 그로 인한 품질 문제는 CS 처리가 어렵습니다.",
        "주소·연락처 오류로 배송되지 못한 상품은 반품 비용이 발생할 수 있습니다."
      ]
    },
    other: {
      title: "기타 문의",
      items: [
        "주문과 상관없는 문의는 '주문 선택 안 함'으로 두고 접수해 주세요.",
        "고객센터 운영: 평일 10:00~18:00 (점심 12:00~13:00 · 주말·공휴일 휴무) · AI 고객센터 24시간 접수. 답변은 운영시간 내 접수 순서대로 드립니다.",
        "결제·회원 정보·개인정보 관련 문의도 이곳으로 접수하면 확인 후 안내드립니다."
      ]
    }
  };

  var PAY_OPTIONS_PG = [
    { key: "card", label: "신용·체크카드", desc: "모든 카드사", icon: "card", method: "카드", toss: "CARD" },
    { key: "tosspay", label: "토스페이", desc: "간편결제", icon: "bolt", method: "간편결제", toss: "EASY_PAY", provider: "TOSSPAY" },
    { key: "kakaopay", label: "카카오페이", desc: "간편결제", icon: "chat", method: "간편결제", toss: "EASY_PAY", provider: "KAKAOPAY" },
    { key: "naverpay", label: "네이버페이", desc: "간편결제", icon: "naverpay", method: "간편결제", toss: "EASY_PAY", provider: "NAVERPAY" },
    { key: "vaccount", label: "가상계좌", desc: "입금 확인 후 출고 준비", icon: "bank", method: "가상계좌", toss: "VIRTUAL_ACCOUNT" }
  ];
  var PAY_OPTIONS_DEPOSIT = [
    { key: "deposit", label: "무통장입금", desc: "입금 확인 후 출고", icon: "bank", method: "무통장입금", toss: "" }
  ];

  var state = {
    products: [],
    categories: [],
    category: "all",
    query: "",
    cart: [],
    activeProductId: null,
    activeOptionId: null,
    qty: 1,
    galleryIndex: 0,
    lastOrder: null,
    // 회원
    user: null,
    profile: null,
    addresses: [],
    checkoutAddressChoice: "manual",
    coupons: [],
    checkoutCouponChoice: "",
    orders: [],
    ordersLoaded: false,
    orderDetailNo: "",
    authMode: "login",
    afterAuth: "",
    // 상세 이미지 원본 비율(가로/세로) — data/image-sizes.json 에서 불러와 로딩 전 자리를 잡는다(CLS 방지)
    imageSizes: {},
    // 공지 띠배너 · 상세 모달
    visibleNoticeIds: [],
    dueNotices: [],
    // 고객문의(1:1 CS)
    csOrderId: "",
    csCategory: "product_issue",
    csPhotos: { waybill: null, all: null, issue: null },
    csBusy: false,
    csInquiries: [],
    csTab: "form",
    csAiMessages: [],
    // 관리자 CS (profile.role === 'admin')
    adminCsFilter: "received",
    adminCsInquiries: [],
    adminCsSaving: "",
    // 관리자 전체 주문 조회 (profile.role === 'admin' · 회원 + 비회원)
    adminOrders: [],
    adminOrderStatus: "paid,vendor_ordered",
    adminOrderQuery: "",
    // 관리자 대시보드 (로그인·세션 복원 시 자동 표시) — 전체 주문 · 문의(CS) · 유입·체류
    adminDashTab: "orders",
    adminTraffic: null,
    adminTrafficLoaded: false,
    adminTrafficLoading: false,
    adminTrafficErrorText: "",
    adminReceivedCount: null,
    adminSummaryOrders: null,
    adminAutoEntryDone: false,
    // 관리자 2차 인증(6자리 인증번호 → 8시간 토큰)
    admin2faSending: false,
    admin2faVerifying: false,
    admin2faResume: "",
    admin2faPromptPending: false,
    orderCancelling: "",
    // 리뷰
    reviews: [],
    reviewStatsByProduct: {},
    reviewRating: 0,
    reviewBusy: false,
    reviewOrderNo: "",
    reviewPreferredOrderNo: "",
    reviewPhotos: [],
    // 결제
    paymentKey: (PAY_MODE ? PAY_OPTIONS_PG[0].key : PAY_OPTIONS_DEPOSIT[0].key),
    paymentBusy: false,
    // 비회원 주문(게스트 체크아웃) · 비회원 주문조회
    checkoutGuest: false,
    guestLookupBusy: false,
    guestCancelling: false,
    guestLookupOrder: null,
    guestLookupCreds: null,
    // 주문서 · 가입 폼 재확인 상태(예시 우편번호 12345 · 주문자 정보와 동일)
    sameAsGuest: false,
    postalExampleAcknowledged: false,
    authPostalExampleAcknowledged: false,
    addressPostalExampleAcknowledged: false,
    // 이메일 인증 / OAuth 복귀 처리
    emailReturnVerified: false,
    emailReturnEmail: "",
    signupVerifyEmail: "",
    pendingOAuthWelcome: false
  };

  var sb = null;
  var els = {};
  var modalStack = [];
  var modalFocusStack = [];
  var lastFocused = null;
  var toastTimer = null;
  var searchRenderTimer = null;
  var POSTAL_EXAMPLE = "12345";

  /* ------------------------------------------------------------------ */
  /* 유틸                                                                */
  /* ------------------------------------------------------------------ */

  function $(id) { return document.getElementById(id); }

  function won(n) { return Number(n || 0).toLocaleString("ko-KR") + "원"; }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /* ------------------------------------------------------------------ */
  /* 단색 선형 SVG 아이콘 — OS 기본 이모지 대신 사용                      */
  /* ------------------------------------------------------------------ */

  var ICON_ATTRS = 'viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"';
  var FRUIT_PATHS = '<circle cx="12" cy="14.2" r="6.3"/><path d="M12 7.9c.1-2.3 1.6-3.9 4.3-4.4.4 2.3-1 4.1-4.3 4.4Z"/><path d="M12 7.9c-1-1.4-2.3-2-3.7-2"/>';
  var BASKET_PATHS = '<path d="M5 10h14l-1.6 8.2a1.8 1.8 0 0 1-1.8 1.5H8.4a1.8 1.8 0 0 1-1.8-1.5L5 10Z"/><path d="M8.5 10 10 5"/><path d="M15.5 10 14 5"/><path d="M9.5 13.4v3.3"/><path d="M14.5 13.4v3.3"/>';
  var ICON_PATHS = {
    all: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>',
    fruit: FRUIT_PATHS,
    citrus: FRUIT_PATHS,
    "apple-pear": '<path d="M12 8.2c-1.2-1.4-3.4-1.9-5-.5C5 9.4 5.2 13.2 7.8 16.2c1.3 1.5 2.5 2.6 4.2 2.6s2.9-1.1 4.2-2.6c2.6-3 2.8-6.8.8-8.5-1.6-1.4-3.8-.9-5 .5Z"/><path d="M12 8.2c0-1.8.9-3.2 2.8-4"/>',
    berry: '<path d="M12 20.5c-3.8-1.6-6.5-5-6.5-8.6A4.4 4.4 0 0 1 12 9a4.4 4.4 0 0 1 6.5 2.9c0 3.6-2.7 7-6.5 8.6Z"/><path d="M9 6.5c1-1 2-1.4 3-1.4s2 .4 3 1.4"/><path d="M10 13.2h.01"/><path d="M14 13.2h.01"/><path d="M12 16.2h.01"/>',
    "grape-cherry": '<circle cx="9" cy="10" r="2.2"/><circle cx="15" cy="10" r="2.2"/><circle cx="12" cy="15" r="2.2"/><path d="M12 5.8c1-1.5 2.5-2 4-2"/>',
    tropical: '<circle cx="12" cy="12.5" r="7.5"/><circle cx="12" cy="12.5" r="2.8"/><path d="M12 5v4.7"/><path d="M12 15.3V20"/><path d="M5 12.5h4.7"/><path d="M14.3 12.5H19"/>',
    seasonal: '<path d="M12 4.5 16.5 9c2.5 2.4 2.2 6.7-1 8.7-2.2 1.4-4.8 1.4-7 0-3.2-2-3.5-6.3-1-8.7L12 4.5Z"/><path d="M9 10.2c1.8 1 4.2 1 6 0"/>',
    other: BASKET_PATHS,
    truck: '<path d="M3 6.5h10.5v9.5H3z"/><path d="M13.5 9.5h3.5l3 3.1V16h-6.5"/><circle cx="7.2" cy="17.6" r="1.6"/><circle cx="16.8" cy="17.6" r="1.6"/>',
    card: '<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M3 9.5h18"/><path d="M7 14.5h4"/>',
    bolt: '<path d="M13 3 5.5 13.5H11L10 21l7.5-10.5H12L13 3Z"/>',
    chat: '<path d="M5 5.5h14A1.5 1.5 0 0 1 20.5 7v8a1.5 1.5 0 0 1-1.5 1.5h-6.5L8 20v-3.5H5A1.5 1.5 0 0 1 3.5 15V7A1.5 1.5 0 0 1 5 5.5Z"/><path d="M8 10h8"/><path d="M8 13h5"/>',
    naverpay: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 16V8l6 8V8"/>',
    bank: '<path d="M3.5 9.5 12 4.5l8.5 5"/><path d="M5.5 10.5v7"/><path d="M9.7 10.5v7"/><path d="M14.3 10.5v7"/><path d="M18.5 10.5v7"/><path d="M3.5 19.5h17"/>',
    camera: '<path d="M4 8.5h3l1.4-2h7.2L17 8.5h3a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 18v-8A1.5 1.5 0 0 1 4 8.5Z"/><circle cx="12" cy="13.5" r="3.2"/>',
    image: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="8.5" cy="9.5" r="1.3"/><path d="M4.5 17 9 12.5l3.5 3.5 2.5-2.5 4.5 4"/>',
    basket: BASKET_PATHS
  };

  function iconSvg(name, extraClass) {
    var paths = ICON_PATHS[name] || ICON_PATHS.fruit;
    return '<svg class="icon-svg' + (extraClass ? ' ' + extraClass : '') + '" ' + ICON_ATTRS + '>' + paths + "</svg>";
  }

  function pad2(n) { return String(n).padStart(2, "0"); }

  /* 리뷰에 보여 줄 닉네임 마스킹 — 가운데를 * 로 가린다.
       1자 → 회* / 2자 → 회* / 3자 이상 → 첫 글자 + *(길이-2) + 마지막 글자
       예) 과일조아 → 과**아, 홍길동 → 홍*동, apple → a***e
     이미 마스킹된 값(과**아, a***e)을 다시 통과시켜도 별표 개수가 같아 결과가 바뀌지 않는다. */
  function maskNickname(raw) {
    var s = String(raw == null ? "" : raw).trim();
    if (!s) return "회원*";
    if (s.length === 1) return s + "*";
    if (s.length === 2) return s.charAt(0) + "*";
    return s.charAt(0) + "*".repeat(s.length - 2) + s.charAt(s.length - 1);
  }

  function nicknameLength(text) {
    return String(text == null ? "" : text).trim().length;
  }

  function safeRead(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch (err) {
      return fallback;
    }
  }

  function safeWrite(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (err) { /* 저장 불가 환경 무시 */ }
  }

  function safeRemove(key) {
    try { localStorage.removeItem(key); } catch (err) { /* 저장 불가 환경 무시 */ }
  }

  // sessionStorage — 관리자 2차 인증 토큰(탭을 닫으면 사라짐)
  function sessionGet(key) {
    try { return window.sessionStorage ? window.sessionStorage.getItem(key) : null; } catch (err) { return null; }
  }

  function sessionSet(key, value) {
    try { if (window.sessionStorage) window.sessionStorage.setItem(key, value); } catch (err) { /* 저장 불가 환경 무시 */ }
  }

  function sessionRemove(key) {
    try { if (window.sessionStorage) window.sessionStorage.removeItem(key); } catch (err) { /* 저장 불가 환경 무시 */ }
  }

  function toast(message) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.hidden = true; }, 2600);
  }

  function copyText(text, okMessage) {
    var done = function () { toast(okMessage || "복사했습니다."); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(function () { fallbackCopy(text, done); });
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, done) {
    var area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try { ok = document.execCommand("copy"); } catch (err) { ok = false; }
    document.body.removeChild(area);
    if (ok) done();
    else toast("복사가 차단되었습니다. 내용을 길게 눌러 직접 복사해 주세요.");
  }

  /* ------------------------------------------------------------------ */
  /* 3rd-party SDK 지연 로더 (다음 우편번호 · 토스페이먼츠)                */
  /*   <head> 에서 즉시 불러오지 않고 필요할 때만 한 번 불러와 캐시한다.     */
  /* ------------------------------------------------------------------ */

  var SDK_URLS = {
    postcode: "https://t1.daumcdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js",
    toss: "https://js.tosspayments.com/v2/standard"
  };
  var sdkLoaders = {};

  function settleSdk(key, ok) {
    var loader = sdkLoaders[key];
    if (!loader || loader.status === "loaded" || loader.status === "failed") return;
    loader.status = ok ? "loaded" : "failed";
    var waiters = loader.waiters;
    loader.waiters = [];
    waiters.forEach(function (waiter) {
      try {
        if (ok) { if (waiter.ok) waiter.ok(true); }
        else if (waiter.err) waiter.err(new Error("SDK load failed: " + key));
        else if (waiter.ok) waiter.ok(false);
      } catch (err) { /* 콜백 오류는 무시 */ }
    });
  }

  function startSdkLoad(key, url, isReady) {
    var loader = sdkLoaders[key];
    if (!loader) return;
    loader.status = "loading";
    if (isReady && isReady()) { settleSdk(key, true); return; }
    var script = null;
    try { script = document.createElement("script"); } catch (err) { script = null; }
    if (!script) { settleSdk(key, false); return; }
    script.src = url;
    script.async = true;
    if (script.setAttribute) script.setAttribute("data-sdk", key);
    var settled = false;
    script.onload = function () {
      if (settled) return;
      settled = true;
      settleSdk(key, isReady ? !!isReady() : true);
    };
    script.onerror = function () {
      if (settled) return;
      settled = true;
      settleSdk(key, false);
    };
    var parent = document.head || (document.getElementsByTagName ? document.getElementsByTagName("head")[0] : null) || document.body;
    if (!parent || !parent.appendChild) { settleSdk(key, false); return; }
    try { parent.appendChild(script); } catch (err) { settleSdk(key, false); }
  }

  function loadSdkOnce(key, url, isReady) {
    if (!sdkLoaders[key]) sdkLoaders[key] = { status: "idle", waiters: [] };
    var loader = sdkLoaders[key];
    if (loader.status === "idle") {
      if (isReady && isReady()) loader.status = "loaded";
      else startSdkLoad(key, url, isReady);
    }
    var thenable = {
      then: function (onOk, onErr) {
        if (loader.status === "loaded") {
          if (onOk) { try { onOk(true); } catch (err) { if (onErr) onErr(err); } }
        } else if (loader.status === "failed") {
          if (onErr) onErr(new Error("SDK load failed: " + key));
          else if (onOk) onOk(false);
        } else {
          loader.waiters.push({ ok: onOk, err: onErr });
        }
        return thenable;
      },
      catch: function (onErr) { return thenable.then(null, onErr); }
    };
    return thenable;
  }

  function loadPostcodeSdk() {
    return loadSdkOnce("postcode", SDK_URLS.postcode, function () {
      return !!(window.daum && window.daum.Postcode);
    });
  }

  function loadTossSdk() {
    return loadSdkOnce("toss", SDK_URLS.toss, function () {
      return typeof window.TossPayments === "function";
    });
  }

  /* 모바일 터치 화면인지 판별 — 주문서를 열 때 자동 포커스로 소프트 키보드가  */
  /* 화면을 가리지 않도록 소프트 키보드가 있는 기기에서는 자동 포커스를 생략한다. */
  function isMobileTouchDevice() {
    if (typeof navigator !== "undefined" && Number(navigator.maxTouchPoints || 0) > 0) return true;
    if (typeof window !== "undefined" && "ontouchstart" in window) return true;
    try {
      if (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) return true;
    } catch (err) { /* 무시 */ }
    return false;
  }

  function updatePostalExampleHint(inputEl, hintEl) {
    if (!inputEl || !hintEl) return;
    var value = String(inputEl.value || "").replace(/[^0-9]/g, "");
    hintEl.hidden = value !== POSTAL_EXAMPLE;
  }

  // 사진 지연 로딩 — 첫 화면에 바로 보이는 카드 2개만 eager 로 불러오고
  // 나머지는 loading="lazy"·decoding="async" 로 초기 LCP·대역폭을 줄인다.
  function thumbMarkup(url, iconName, alt, eager, highPriority) {
    var loading = eager ? ' loading="eager"' : ' loading="lazy"';
    var priority = highPriority ? ' fetchpriority="high"' : "";
    return (
      '<img src="' + escapeHtml(url) + '" alt="' + escapeHtml(alt || "") + '"' + loading + ' decoding="async"' + priority + ">" +
      '<span class="img-fallback" aria-hidden="true">' + iconSvg(iconName) + "</span>"
    );
  }

  function queryParam(name) {
    var search = String((window.location && window.location.search) || "");
    if (search.charAt(0) === "?") search = search.slice(1);
    if (!search) return "";
    var parts = search.split("&");
    for (var i = 0; i < parts.length; i++) {
      var pair = parts[i].split("=");
      if (decodeURIComponent(pair[0] || "") === name) {
        return decodeURIComponent((pair[1] || "").replace(/\+/g, " "));
      }
    }
    return "";
  }

  /* 개별 상품 직링크(?product=<id>) — 상세 모달을 열 때 URL에 반영하고 닫을 때 제거한다. */
  function productPageUrl(search) {
    var path = String((window.location && window.location.pathname) || "/");
    var hash = String((window.location && window.location.hash) || "");
    return path + (search ? "?" + search : "") + hash;
  }

  function setProductQueryParam(productId) {
    try {
      if (!window.history || typeof window.history.replaceState !== "function") return;
      var search = String((window.location && window.location.search) || "");
      if (search.charAt(0) === "?") search = search.slice(1);
      var parts = search ? search.split("&") : [];
      var kept = [];
      for (var i = 0; i < parts.length; i++) {
        if (!parts[i]) continue;
        var rawKey = parts[i].split("=")[0] || "";
        var key = rawKey;
        try { key = decodeURIComponent(rawKey); } catch (err) { key = rawKey; }
        if (key === "product") continue;
        kept.push(parts[i]);
      }
      if (productId) kept.unshift("product=" + encodeURIComponent(productId));
      window.history.replaceState(null, "", productPageUrl(kept.join("&")));
    } catch (err) { /* URL 갱신 실패는 무시 */ }
  }

  function siteOrigin() {
    if (CONFIG.siteUrl) return String(CONFIG.siteUrl).replace(/\/+$/, "");
    if (window.location && window.location.origin) {
      return String(window.location.origin) + String(window.location.pathname || "");
    }
    return "";
  }

  function apiUrl(path) {
    var base = String(CONFIG.apiBaseUrl || "").replace(/\/+$/, "");
    return base + path;
  }

  /* ------------------------------------------------------------------ */
  /* 익명 방문 행동 추적 — 체류 시간·상품 클릭·장바구니·결제 시도          */
  /*   * sessionStorage 의 익명 세션 ID(랜덤 UUID) 하나만 쓴다. 탭을 닫으면 */
  /*     사라지고, IP·이메일·이름 같은 개인정보는 보내지 않는다.             */
  /*   * 추적 실패가 사이트 동작·결제 흐름에 영향을 주지 않도록 모든 경로를   */
  /*     try/catch 로 감싼다.                                            */
  /* ------------------------------------------------------------------ */
  var TRACK_SESSION_KEY = "today-fruit.trackSession.v1";
  var TRACK_PATH = "/api/public/track";
  var TRACK_MAX_DURATION = 3600;
  var trackState = { sessionId: "", enteredAt: 0, leaveSent: false, device: "", token: "" };

  function trackEnabled() { return !!CONFIG.apiBaseUrl; }

  function trackUuid() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
    } catch (err) { /* ignore */ }
    var hex = "";
    try {
      if (window.crypto && window.crypto.getRandomValues && typeof Uint8Array === "function") {
        var bytes = new Uint8Array(16);
        window.crypto.getRandomValues(bytes);
        for (var i = 0; i < 16; i++) {
          var b = Number(bytes[i]);
          if (!(b >= 0 && b <= 255)) throw new Error("bad random");
          hex += (b < 16 ? "0" : "") + b.toString(16);
        }
      }
    } catch (err) { hex = ""; }
    if (hex.length !== 32) {
      hex = "";
      for (var j = 0; j < 32; j++) hex += Math.floor(Math.random() * 16).toString(16);
    }
    return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20, 32);
  }

  function trackSessionId() {
    if (trackState.sessionId) return trackState.sessionId;
    var sid = sessionGet(TRACK_SESSION_KEY) || "";
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(sid)) {
      sid = trackUuid();
      sessionSet(TRACK_SESSION_KEY, sid);
    }
    trackState.sessionId = sid;
    return sid;
  }

  function trackDeviceType() {
    if (trackState.device) return trackState.device;
    var ua = "";
    try { ua = String((navigator && navigator.userAgent) || ""); } catch (err) { ua = ""; }
    var type = "desktop";
    if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) type = "tablet";
    else if (/Mobi|iPhone|iPod|Android|Windows Phone|IEMobile|Opera Mini/i.test(ua)) type = "mobile";
    trackState.device = type;
    return type;
  }

  function trackReferrerHost() {
    try {
      var ref = String((document && document.referrer) || "");
      if (!ref) return null;
      var m = /^[a-z][a-z0-9+.-]*:\/\/([^\/?#]+)/i.exec(ref);
      if (!m) return null;
      var host = m[1].toLowerCase().replace(/^[^@]*@/, "").replace(/:\d+$/, "");
      if (!/^[a-z0-9][a-z0-9.-]{0,98}[a-z0-9]$/.test(host)) return null;
      if (/(^|\.)todayfruit\.co\.kr$/.test(host)) return null;
      return host.slice(0, 100);
    } catch (err) { return null; }
  }

  function trackPayload(eventType, extra) {
    var payload = {
      session_id: trackSessionId(),
      event_type: eventType,
      referrer_host: trackReferrerHost(),
      device_type: trackDeviceType()
    };
    if (extra) {
      if (extra.product_id) payload.product_id = String(extra.product_id);
      if (extra.product_name) payload.product_name = String(extra.product_name);
      if (extra.duration_sec != null) payload.duration_sec = extra.duration_sec;
    }
    return payload;
  }

  // 방문 이벤트 전송 — 로그인 세션의 Access Token 이 있으면 Authorization: Bearer 로 함께 보내
  // 서버가 profiles.role === 'admin' 인지 직접 확인해 is_admin 을 정한다(본문에는 넣지 않는다).
  // 페이지를 떠나는 sendBeacon 은 헤더를 못 붙이므로, 토큰을 알고 있으면 keepalive fetch 로 보낸다.
  function trackPost(url, body, token) {
    var headers = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = "Bearer " + token;
    fetch(url, {
      method: "POST",
      headers: headers,
      body: body,
      keepalive: true,
      credentials: "omit"
    }).catch(function () { /* 추적 실패는 무시 */ });
  }

  function trackSend(eventType, extra, useBeacon) {
    try {
      if (!trackEnabled()) return;
      var body = JSON.stringify(trackPayload(eventType, extra));
      var url = apiUrl(TRACK_PATH);
      var cached = trackState.token || "";
      // 떠나는 순간(pagehide)에는 비동기 getSession 을 기대할 수 없으니 이미 아는 토큰을 바로 쓴다.
      if (useBeacon) {
        if (cached) { trackPost(url, body, cached); return; }
        if (navigator && typeof navigator.sendBeacon === "function") {
          try {
            var blob = new Blob([body], { type: "text/plain;charset=UTF-8" });
            if (navigator.sendBeacon(url, blob)) return;
          } catch (err) { /* Blob 불가·전송 거부 시 fetch 로 넘어간다 */ }
        }
        trackPost(url, body, "");
        return;
      }
      if (MEMBER_MODE && sb && sb.auth && typeof sb.auth.getSession === "function") {
        try {
          sb.auth.getSession().then(function (res) {
            var session = res && res.data ? res.data.session : null;
            var token = session && session.access_token ? String(session.access_token) : "";
            if (token) trackState.token = token;
            trackPost(url, body, token || cached);
          }, function () { trackPost(url, body, cached); });
          return;
        } catch (err) { /* 아래 직접 전송으로 넘어간다 */ }
      }
      trackPost(url, body, cached);
    } catch (err) { /* 추적 실패는 무시 */ }
  }

  function trackPageView() {
    try {
      if (!trackEnabled()) return;
      trackState.enteredAt = Date.now();
      trackState.leaveSent = false;
      trackSessionId();
      trackSend("page_view", null, false);
    } catch (err) { /* ignore */ }
  }

  // 페이지를 떠날 때 한 번만(page load 당 1회) 체류 초를 보낸다 — 중복 폭주 방지.
  function trackPageLeave() {
    try {
      if (!trackEnabled() || !trackState.enteredAt || trackState.leaveSent) return;
      var elapsed = Math.round((Date.now() - trackState.enteredAt) / 1000);
      if (!(elapsed >= 0)) elapsed = 0;
      if (elapsed > TRACK_MAX_DURATION) elapsed = TRACK_MAX_DURATION;
      trackState.leaveSent = true;
      trackSend("page_leave", { duration_sec: elapsed }, true);
    } catch (err) { /* ignore */ }
  }

  function setupPageTracking() {
    try {
      if (!trackEnabled()) return;
      trackPageView();
      document.addEventListener("visibilitychange", function () {
        try {
          if (document.visibilityState === "hidden") trackPageLeave();
        } catch (err) { /* ignore */ }
      });
      window.addEventListener("pagehide", function () { trackPageLeave(); });
    } catch (err) { /* ignore */ }
  }

  function digitsOnly(text) { return String(text || "").replace(/[^0-9]/g, ""); }

  // 비회원 주문(게스트 체크아웃) — 회원가입·로그인 없이 주문(쿠폰 적용 불가)
  function guestCheckoutAvailable() { return !!(MEMBER_MODE && PAY_MODE); }

  // 비회원(로그인 전) + 결제 서버가 켜져 있을 때만 비회원 바로구매 안내를 노출한다.
  function isGuestBuyer() {
    return guestCheckoutAvailable() && !(state.user && state.user.id);
  }

  function syncGuestBuyHint() {
    if (els.guestBuyHint) els.guestBuyHint.hidden = !isGuestBuyer();
  }

  function guestCustomerKey() {
    var key = safeRead(GUEST_KEY, "");
    if (!key) {
      key = "guest-" + randomCode() + randomCode();
      safeWrite(GUEST_KEY, key);
    }
    return String(key);
  }

  function normalizeReferralCode(raw) {
    return String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  }

  function formatDate(value) {
    if (!value) return "";
    var d = new Date(value);
    if (isNaN(d.getTime())) return String(value).slice(0, 10);
    return d.getFullYear() + "." + pad2(d.getMonth() + 1) + "." + pad2(d.getDate());
  }

  function formatDateTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) +
      " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }

  /* ------------------------------------------------------------------ */
  /* 상품 데이터                                                          */
  /* ------------------------------------------------------------------ */

  function findProduct(id) {
    for (var i = 0; i < state.products.length; i++) {
      if (state.products[i].id === id) return state.products[i];
    }
    return null;
  }

  function findOption(product, optionId) {
    var opts = (product && product.options) || [];
    for (var i = 0; i < opts.length; i++) {
      if (opts[i].id === optionId) return opts[i];
    }
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* 배송 권역 판별 (제주 · 도서산간) — server/main.py 의 classify_shipping_region 과 같은 값 */
  /*   제주: 우편번호 63000~63644 / 도서산간: 공개 택배사 표준 도서산간 우편번호표 */
  /*   + 우편번호가 맞지 않거나 빠져도 주소의 섬 지역 명칭으로 보완 판별한다.             */
  /* ------------------------------------------------------------------ */
  var JEJU_POSTAL_RANGES = [[63000, 63644]];
  var REMOTE_POSTAL_RANGES = [
    [15654, 15654],
    [22386, 22388],
    [23004, 23010],
    [23100, 23116],
    [23124, 23136],
    [31708, 31708],
    [32133, 32133],
    [33411, 33411],
    [40200, 40240],
    [46768, 46771],
    [52570, 52571],
    [53031, 53033],
    [53088, 53104],
    [54000, 54000],
    [56347, 56349],
    [57068, 57069],
    [58760, 58762],
    [58800, 58810],
    [58816, 58818],
    [58826, 58826],
    [58828, 58866],
    [58953, 58958],
    [59102, 59103],
    [59106, 59106],
    [59127, 59127],
    [59129, 59129],
    [59137, 59170],
    [59421, 59421],
    [59531, 59531],
    [59551, 59551],
    [59563, 59563],
    [59568, 59568],
    [59650, 59650],
    [59766, 59766],
    [59781, 59790]
  ];
  var REMOTE_ADDRESS_KEYWORDS = [
    "울릉군", "옹진군", "신안군",
    "강화군 삼산면", "강화군 서도면",
    "진도군 조도면",
    "완도군 군외면", "완도군 금당면", "완도군 금일읍", "완도군 생일면",
    "완도군 청산면", "완도군 소안면", "완도군 노화읍", "완도군 보길면",
    "통영시 한산면", "통영시 욕지면", "통영시 사량면", "통영시 산양읍", "통영시 용남면",
    "여수시 삼산면", "여수시 남면", "여수시 화정면", "여수시 경호동",
    "고흥군 도양읍", "고흥군 도화면", "고흥군 봉래면", "보성군 벌교읍",
    "부안군 위도면", "영광군 낙월면", "목포시 율도동", "목포시 달동",
    "군산시 옥도면", "사천시 마도동", "사천시 신수동",
    "태안군 근흥면", "보령시 오천면", "안산시 단원구 풍도동",
    "중구 무의동", "강서구 가덕도동"
  ];

  function inPostalRanges(code, ranges) {
    for (var i = 0; i < ranges.length; i++) {
      if (code >= ranges[i][0] && code <= ranges[i][1]) return true;
    }
    return false;
  }

  function classifyShippingRegion(postalCode, address) {
    var digits = digitsOnly(postalCode);
    var text = String(address || "").replace(/\s+/g, " ").trim();
    if (digits.length >= 5) {
      var code = parseInt(digits.slice(0, 5), 10);
      if (inPostalRanges(code, JEJU_POSTAL_RANGES)) return "jeju";
      if (inPostalRanges(code, REMOTE_POSTAL_RANGES)) return "remote";
    }
    if (text.indexOf("제주특별자치도") >= 0 || text.indexOf("제주도") >= 0) return "jeju";
    for (var i = 0; i < REMOTE_ADDRESS_KEYWORDS.length; i++) {
      if (text.indexOf(REMOTE_ADDRESS_KEYWORDS[i]) >= 0) return "remote";
    }
    return "mainland";
  }

  /*
   * 장바구니 항목(lines)을 배송 권역으로 보낼 때의 추가배송비·배송 불가 상품을 계산한다.
   * 공급처 OPEN API 의 제주·도서산간 추가배송비는 상품(product) 단위 필드이므로
   * 같은 상품의 여러 옵션·수량을 담아도 상품 1개당 1회만 부과한다.
   */
  function computeShippingForLines(lines, region) {
    var result = { region: region || "mainland", extra: 0, blocked: [] };
    if (result.region !== "jeju" && result.region !== "remote") return result;
    var seen = {};
    (lines || []).forEach(function (line) {
      var pid = line.productId;
      if (!pid || seen[pid]) return;
      seen[pid] = true;
      var product = findProduct(pid);
      if (!product) return;
      if (result.region === "jeju") {
        if (product.jejuShippable === false) { result.blocked.push(product.name); return; }
        result.extra += Number(product.jejuExtraShippingFee) || 0;
      } else {
        if (product.remoteShippable === false) { result.blocked.push(product.name); return; }
        result.extra += Number(product.remoteExtraShippingFee) || 0;
      }
    });
    return result;
  }

  function checkoutShippingInfo(lines) {
    var postal = els.customerPostalCode ? String(els.customerPostalCode.value || "") : "";
    var address = [
      els.customerAddress ? String(els.customerAddress.value || "") : "",
      els.customerAddressDetail ? String(els.customerAddressDetail.value || "") : ""
    ].join(" ");
    var region = classifyShippingRegion(postal, address);
    return computeShippingForLines(lines, region);
  }

  function iconFor(product) {
    if (!product || !product.category) return "fruit";
    return ICON_PATHS[product.category] ? product.category : "fruit";
  }

  function cleanPrefix(prefix) {
    var cleaned = String(prefix || "")
      .replace(/^[^0-9A-Za-z\uAC00-\uD7A3]+/, "")
      .replace(/[^0-9A-Za-z\uAC00-\uD7A3]+$/, "")
      .replace(/\s+/g, " ")
      .trim();
    return cleaned.length > 20 ? cleaned.slice(0, 20) : cleaned;
  }

  function loadProducts() {
    els.loadingState.hidden = false;
    els.loadError.hidden = true;
    // 상품을 불러오는 동안 스켈레톤 카드로 그리드 자리를 잡아 두어 레이아웃 밀림(CLS)을 줄인다.
    els.productGrid.innerHTML = renderGridSkeleton();

    fetch("data/products.json", { cache: "no-cache" })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (data) {
        state.products = (data.products || []).filter(function (p) {
          return p && p.options && p.options.length;
        });
        state.categories = data.categories || [];
        els.loadingState.hidden = true;
        restoreCart();
        renderCategories();
        renderGrid();
        renderFeatured();
        updateCartUi();
        if (!state.products.length) {
          els.emptyState.hidden = false;
        }
        // 개별 상품 직링크(?product=<id>) — 존재하는 상품이면 상세 모달을 자동으로 연다.
        var deepLinkId = queryParam("product");
        if (deepLinkId) {
          var deepLinkedProduct = findProduct(deepLinkId);
          if (deepLinkedProduct) openProduct(deepLinkedProduct.id);
        }
      })
      .catch(function (err) {
        els.loadingState.hidden = true;
        els.productGrid.innerHTML = "";
        if (els.featuredSection) els.featuredSection.hidden = true;
        els.loadError.hidden = false;
        els.catalogSub.textContent = "상품 정보를 불러오지 못했습니다.";
        if (window.location && window.location.protocol === "file:") {
          els.loadErrorHint.textContent = "파일을 직접 열면 상품 목록을 불러올 수 없습니다. 배포된 주소로 접속하거나, 폴더에서 python3 -m http.server 를 실행한 뒤 http://localhost:8000 으로 열어 주세요.";
        }
        if (window.console) console.warn("[오늘의과일] 상품 로드 실패:", err);
      });
  }

  /* ------------------------------------------------------------------ */
  /* 중요 공지 팝업 (data/notices.json)                                  */
  /* ------------------------------------------------------------------ */

  /* 결제·이메일 인증 복귀("payment", "code", "type", 해시 토큰 등)면
     공지 팝업을 겹쳐 띄우지 않는다. handlePaymentReturn 이 주소를 정리하기
     전에 init 에서 한 번만 판별한다. */
  function isRedirectReturnContext() {
    var search = String((window.location && window.location.search) || "");
    var hash = String((window.location && window.location.hash) || "");
    if (queryParam("payment")) return true;
    if (queryParam("reset")) return true;
    if (/(^|[?&])(code|type|error|error_code|error_description|access_token|refresh_token)=/i.test(search)) return true;
    if (/(^|[#&])(access_token|refresh_token|provider_token|provider_refresh_token|error|error_code|error_description|type)=/i.test(hash)) return true;
    return false;
  }

  function isNoticeHidden(id, now) {
    var key = NOTICE_HIDE_PREFIX + id;
    var raw = null;
    try { raw = localStorage.getItem(key); } catch (err) { return false; }
    if (raw === null || raw === "") return false;
    var until = Number(raw);
    if (!isFinite(until)) {
      try { until = Number(JSON.parse(raw)); } catch (parseErr) { until = NaN; }
    }
    if (!isFinite(until)) return false;
    if (until > now) return true;
    try { localStorage.removeItem(key); } catch (err2) { /* 삭제 불가 환경 무시 */ }
    return false;
  }

  /* notices.json 항목 1건이 지금 표시 가능한지 판단한다.
     active 가 불리언 true 이고, 현재 시각이 startAt ~ endAt 사이(양 끝 포함)일 때만 true. */
  function isNoticeDue(notice, now) {
    if (!notice || notice.active !== true) return false;
    var id = typeof notice.id === "string" ? notice.id.trim() : "";
    if (!id) return false;
    var start = Date.parse(notice.startAt);
    var end = Date.parse(notice.endAt);
    if (!isFinite(start) || !isFinite(end) || end < start) return false;
    if (now < start || now > end) return false;
    if (String(notice.title || "").trim() === "" && String(notice.body || "").trim() === "") return false;
    if (isNoticeHidden(id, now)) return false;
    return true;
  }

  function dueNotices(data, now) {
    var list = data && Array.isArray(data.notices) ? data.notices : [];
    return list.filter(function (notice) { return isNoticeDue(notice, now); });
  }

  function renderNoticeList(list) {
    if (!els.noticeList) return;
    els.noticeList.innerHTML = list.map(function (notice) {
      var badge = String(notice.badge || "").trim()
        ? '<span class="notice-badge">' + escapeHtml(notice.badge) + "</span>"
        : "";
      var title = String(notice.title || "").trim()
        ? '<h3 class="notice-item-title">' + escapeHtml(notice.title) + "</h3>"
        : "";
      var body = String(notice.body || "").trim()
        ? '<p class="notice-body">' + escapeHtml(notice.body).replace(/\r\n|\r|\n/g, "<br>") + "</p>"
        : "";
      return '<article class="notice-item">' + badge + title + body + "</article>";
    }).join("");
  }

  function noticeSummaryText(due) {
    var lead = due && due[0] ? due[0] : null;
    if (!lead) return "";
    var summary = String(lead.title || "").trim();
    if (due.length > 1) summary += " 외 " + (due.length - 1) + "건";
    return summary;
  }

  /* 활성 공지 띠배너 — 페이지를 막는 팝업 대신 상단 띠에 요약만 보여 준다.
     띠를 누르면 openNoticeDetail() 이 #noticeModal 로 상세를 연다. */
  function renderNoticeBanner(due) {
    if (!els.noticeBanner) return;
    if (!due || !due.length) {
      els.noticeBanner.hidden = true;
      if (els.noticeBannerBadge) els.noticeBannerBadge.textContent = "공지";
      if (els.noticeBannerText) els.noticeBannerText.textContent = "";
      if (els.noticeBannerBtn) els.noticeBannerBtn.setAttribute("aria-label", "공지 자세히 보기");
      return;
    }
    var lead = due[0];
    var summary = noticeSummaryText(due);
    if (els.noticeBannerBadge) els.noticeBannerBadge.textContent = String(lead.badge || "공지").trim() || "공지";
    if (els.noticeBannerText) els.noticeBannerText.textContent = summary;
    if (els.noticeBannerBtn) els.noticeBannerBtn.setAttribute("aria-label", "공지 자세히 보기: " + summary);
    els.noticeBanner.hidden = false;
  }

  function showDueNotices(data) {
    var now = Date.now();
    var due = dueNotices(data, now);
    state.dueNotices = due;
    if (!due.length) {
      state.visibleNoticeIds = [];
      if (els.noticeModal && !els.noticeModal.hidden) closeModal(els.noticeModal);
    }
    renderNoticeBanner(due);
  }

  /* 띠배너 클릭 → 공지 상세 모달. 다른 모달(상세·주문서 등)이 이미 열려 있으면 겹쳐 띄우지 않는다. */
  function openNoticeDetail() {
    if (!els.noticeModal) return;
    var due = state.dueNotices || [];
    if (!due.length || modalStack.length) return;
    renderNoticeList(due);
    state.visibleNoticeIds = due.map(function (notice) { return String(notice.id).trim(); });
    openModal(els.noticeModal);
  }

  function loadNotices(redirectContext) {
    if (redirectContext || !els.noticeBanner) return;
    fetch("data/notices.json?t=" + Date.now(), { cache: "no-store" })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (data) {
        showDueNotices(data);
      })
      .catch(function (err) {
        if (window.console) console.warn("[오늘의과일] 공지 로드 실패:", err);
      });
  }

  /* 모달의 '오늘 하루 보지 않기' — 지금 표시 중인 공지 ID 를 24시간 동안 숨기고 띠배너도 내린다. */
  function hideNoticesToday() {
    var until = Date.now() + NOTICE_HIDE_MS;
    (state.visibleNoticeIds || []).forEach(function (id) {
      try { localStorage.setItem(NOTICE_HIDE_PREFIX + id, String(until)); } catch (err) { /* 저장 불가 환경 무시 */ }
    });
    state.visibleNoticeIds = [];
    state.dueNotices = [];
    renderNoticeBanner([]);
    closeModal(els.noticeModal);
  }

  /* ------------------------------------------------------------------ */
  /* 목록 렌더                                                           */
  /* ------------------------------------------------------------------ */

  /* ------------------------------------------------------------------ */
  /* 영상 속 오늘의 과일 — 최근 릴스·스레드에서 소개한 상품을 맨 위에     */
  /* ------------------------------------------------------------------ */

  // 최근 숏폼(릴스·스레드)에서 소개한 상품 ID. products.json에 없는 상품(품절 등)은 자동으로 건너뛴다.
  var FEATURED_PRODUCT_IDS = [
    "01M9T1N23P4Z793G87S11PR2VH", // GAP인증 한라봉
    "01M88SVZE2K6VP0B44HRACTTG1", // 특등급 부사 사과
    "01M9CJ3X08REFKQ705DCRNY6SZ", // 무농약인증 금실 딸기
    "01MA0QNWMFX79PNQGN385B9MTD", // 윈터프린스
    "01MA48YWQV4MWQ6EJSW5TETQ8D"  // 착한 과일 선물세트
  ];
  var GRID_EAGER_COUNT = 2;      // 카탈로그 카드: 첫 화면 위쪽 2개만 eager + fetchpriority=high, 나머지 lazy
  var FEATURED_EAGER_COUNT = 2;  // 영상 속 오늘의 과일: 첫 2개만 eager + fetchpriority=high
  var GRID_SKELETON_COUNT = 8;   // 상품 불러오는 동안 자리 잡기용 스켈레톤 카드

  function featuredProducts() {
    var out = [];
    FEATURED_PRODUCT_IDS.forEach(function (id) {
      var product = findProduct(id);
      if (product) out.push(product);
    });
    return out;
  }

  function syncFeaturedVisibility(hasFeatured) {
    if (!els.featuredSection) return;
    var unfiltered = state.category === "all" && !String(state.query || "").trim();
    els.featuredSection.hidden = !(hasFeatured && unfiltered);
  }

  function renderFeatured() {
    if (!els.featuredSection || !els.featuredGrid) return;
    var list = featuredProducts();
    els.featuredGrid.innerHTML = list.map(function (p, index) {
      return (
        '<button type="button" class="product-card featured-card" role="listitem" data-product-id="' + escapeHtml(p.id) + '">' +
          '<span class="card-thumb">' +
            '<span class="featured-tag">릴스 소개</span>' +
            thumbMarkup(p.thumbnailUrl, iconFor(p), p.name, index < FEATURED_EAGER_COUNT, index < FEATURED_EAGER_COUNT) +
          "</span>" +
          '<span class="card-body">' +
            '<span class="card-title">' +
              '<span class="card-origin">' + escapeHtml(p.origin || "국내산") + '</span>' +
              '<span class="card-sep" aria-hidden="true"> · </span>' +
              '<span class="card-name" title="' + escapeHtml(p.name) + '">' + escapeHtml(p.name) + "</span>" +
            "</span>" +
            cardWeightMarkup(p) +
            cardRatingMarkup(p.id) +
            '<span class="card-price"><strong>' + won(p.minPrice) + "</strong><span>부터</span></span>" +
          "</span>" +
        "</button>"
      );
    }).join("");
    syncFeaturedVisibility(list.length > 0);
  }

  function renderGridSkeleton() {
    var html = "";
    for (var i = 0; i < GRID_SKELETON_COUNT; i += 1) {
      html +=
        '<div class="product-card skeleton-card" aria-hidden="true">' +
          '<span class="card-thumb skeleton-thumb"></span>' +
          '<span class="card-body">' +
            '<span class="skeleton-line skeleton-title"></span>' +
            '<span class="skeleton-line skeleton-sub"></span>' +
            '<span class="skeleton-line skeleton-price"></span>' +
          "</span>" +
        "</div>";
    }
    return html;
  }

  function renderCategories() {
    var total = state.products.length;
    var html = '<button type="button" class="cat-tab is-active" data-category="all"><span class="cat-icon" aria-hidden="true">' + iconSvg("all") + '</span>전체 <span class="cat-count">' + total + "</span></button>";
    state.categories.forEach(function (cat) {
      html +=
        '<button type="button" class="cat-tab" data-category="' + escapeHtml(cat.key) + '">' +
        '<span class="cat-icon" aria-hidden="true">' + iconSvg(cat.key) + '</span>' + escapeHtml(cat.label) +
        ' <span class="cat-count">' + Number(cat.count || 0) + "</span></button>";
    });
    els.categoryScroll.innerHTML = html;
  }

  function filteredProducts() {
    var query = state.query.trim().toLowerCase();
    return state.products.filter(function (p) {
      if (state.category !== "all" && p.category !== state.category) return false;
      if (!query) return true;
      var haystack = [p.name, p.prefixName, p.origin, p.categoryLabel]
        .concat((p.options || []).map(function (o) { return o.name + " " + (o.prefixName || ""); }))
        .join(" ")
        .toLowerCase();
      return haystack.indexOf(query) !== -1;
    });
  }

  function renderGrid() {
    var list = filteredProducts();
    var html = "";

    list.forEach(function (p, index) {
      var eager = index < GRID_EAGER_COUNT;
      html +=
        '<button type="button" class="product-card" data-product-id="' + escapeHtml(p.id) + '">' +
          '<span class="card-thumb">' +
            thumbMarkup(p.thumbnailUrl, iconFor(p), p.name, eager, eager) +
          "</span>" +
          '<span class="card-body">' +
            '<span class="card-title">' +
              '<span class="card-origin">' + escapeHtml(p.origin || "국내산") + '</span>' +
              '<span class="card-sep" aria-hidden="true"> · </span>' +
              '<span class="card-name" title="' + escapeHtml(p.name) + '">' + escapeHtml(p.name) + "</span>" +
            "</span>" +
            cardWeightMarkup(p) +
            cardRatingMarkup(p.id) +
            '<span class="card-price"><strong>' + won(p.minPrice) + "</strong><span>부터</span></span>" +
          "</span>" +
        "</button>";
    });

    els.productGrid.innerHTML = html;
    els.emptyState.hidden = list.length > 0;
    els.resultCount.innerHTML = "<strong>" + list.length + "</strong>개 상품";
    syncFeaturedVisibility(featuredProducts().length > 0);
  }

  function setCategory(key) {
    state.category = key;
    Array.prototype.forEach.call(els.categoryScroll.querySelectorAll(".cat-tab"), function (tab) {
      tab.classList.toggle("is-active", tab.getAttribute("data-category") === key);
    });
    renderGrid();
  }

  function resetFilters() {
    state.query = "";
    els.searchInput.value = "";
    els.searchClear.hidden = true;
    setCategory("all");
  }

  /* ------------------------------------------------------------------ */
  /* 상품 상세                                                            */
  /* ------------------------------------------------------------------ */

  function galleryImages(product) {
    if (product.thumbnailUrl) return [product.thumbnailUrl];
    if (product.detailImageUrls && product.detailImageUrls[0]) return [product.detailImageUrls[0]];
    return [];
  }

  function openProduct(productId) {
    var product = findProduct(productId);
    if (!product) return;
    setProductQueryParam(product.id);

    try {
      trackSend("product_click", { product_id: product.id, product_name: product.name }, false);
    } catch (err) { /* 추적 실패는 무시 */ }

    state.activeProductId = productId;
    state.galleryIndex = 0;
    state.qty = 1;
    state.activeOptionId = product.options[0] ? product.options[0].id : null;

    els.productModalTitle.textContent = product.name;
    els.productOrigin.textContent = "원산지 · " + (product.origin || "국내산");

    var badges =
      '<span class="badge badge-free">무료배송</span>' +
      (product.orderCutoffTime ? '<span class="badge badge-cutoff">당일 ' + escapeHtml(product.orderCutoffTime) + " 마감</span>" : "") +
      (product.allowsDesiredShippingDate ? '<span class="badge badge-cutoff">배송일 지정 가능</span>' : "") +
      (cleanPrefix(product.prefixName) ? '<span class="badge badge-tag">' + escapeHtml(cleanPrefix(product.prefixName)) + "</span>" : "");
    els.productBadges.innerHTML = badges;

    // 배송 안내
    var notice = [];
    notice.push("<strong>전 상품 기본 무료배송</strong><span>결제 금액에 배송비가 포함되어 있습니다. 제주·도서산간은 일부 상품은 배송이 불가하고, 나머지도 추가배송비가 발생합니다.</span>");
    if (product.orderCutoffTime) {
      notice.push("<span>평일 " + escapeHtml(product.orderCutoffTime) + " 이전 결제 시 당일 산지 출고(원칙) · 상품·산지 사정에 따라 달라질 수 있습니다</span>");
    }
    if (product.jejuShippable) {
      notice.push("<span>제주 지역 배송 가능 · 추가배송비 " + won(product.jejuExtraShippingFee) + " 발생</span>");
    } else {
      notice.push('<span class="warn">제주 지역은 배송하지 않습니다</span>');
    }
    if (product.remoteShippable) {
      notice.push("<span>도서산간 배송 가능 · 추가배송비 " + won(product.remoteExtraShippingFee) + " 발생</span>");
    } else {
      notice.push('<span class="warn">도서산간 지역은 배송하지 않습니다</span>');
    }
    els.shipNotice.innerHTML = notice.join("");

    // 동적 출고 예정 안내 · 선물세트/선물가방 옵션 강조
    renderShipEta(product);
    renderGiftChip(product);

    // 옵션 (4개 이상이면 선택 피로를 줄이기 위한 추천 옵션 1개에 배지를 붙인다)
    var recommendedId = recommendedOptionId(product);
    els.optionCountLabel.textContent = "총 " + product.options.length + "개";
    els.optionList.classList.toggle("is-scroll", product.options.length > 8);
    els.optionList.innerHTML = product.options
      .map(function (opt) {
        var isGiftBagOpt = optionHasGiftBag(opt.name);
        return (
          '<div class="option-item' + (isGiftBagOpt ? " option-item--giftbag" : "") + '">' +
            '<input type="radio" name="productOption" id="opt-' + escapeHtml(opt.id) + '" value="' + escapeHtml(opt.id) + '">' +
            '<label for="opt-' + escapeHtml(opt.id) + '">' +
              '<span class="option-name">' + escapeHtml(opt.name || "기본 옵션") +
                (opt.id === recommendedId ? '<span class="option-badge">추천</span>' : "") +
                (opt.prefixName ? '<span class="option-sub">' + escapeHtml(opt.prefixName) + "</span>" : "") +
              "</span>" +
              '<span class="option-price">' + won(opt.price) + "</span>" +
            "</label>" +
          "</div>"
        );
      })
      .join("");

    var firstRadio = els.optionList.querySelector("input[type=radio]");
    if (firstRadio) firstRadio.checked = true;

    // 갤러리 & 상세 이미지
    renderGallery(product);
    renderDetailImages(product);
    updateProductTotals();

    // 리뷰
    resetReviewUi();
    loadReviews(product.id);
    syncGuestBuyHint();
    // 하단 고정 구매 바 — 이 상품의 선택 옵션 금액·정책 기반 안심 문구
    syncStickyTrustLine();
    if (els.productStickyBar) els.productStickyBar.hidden = false;

    openModal(els.productModal);
    var panel = els.productModal.querySelector(".modal-panel");
    if (panel) panel.scrollTop = 0;
    var closeBtn = els.productModal.querySelector(".modal-close");
    if (closeBtn) closeBtn.focus({ preventScroll: true });
  }

  function renderDetailImages(product) {
    if (!els.productDetailSection || !els.productDetailImages) return;
    var urls = (product.detailImageUrls || []).filter(Boolean);
    if (!urls.length) {
      els.productDetailImages.innerHTML = "";
      els.productDetailSection.hidden = true;
      return;
    }
    // 원본 해상도가 달라도 같은 폭으로 정렬되도록 컨테이너 폭을 100%으로 두고
    // 이미지는 width:100%; height:auto 로만 흘려보낸다(CSS .detail-image-stack).
    // 로딩 전 레이아웃 밀림(CLS)을 막기 위해 원본 비율(a)을 프레임에 미리 잡는다.
    els.productDetailImages.innerHTML = urls
      .map(function (url, i) {
        var dims = state.imageSizes && state.imageSizes[url];
        var hasRatio = dims && dims.length === 2 && Number(dims[0]) > 0 && Number(dims[1]) > 0;
        var frameOpen = hasRatio
          ? '<div class="detail-image-frame has-ratio" style="aspect-ratio: ' + Number(dims[0]) + " / " + Number(dims[1]) + '">'
          : '<div class="detail-image-frame">';
        return frameOpen +
          '<img src="' + escapeHtml(url) + '" alt="' + escapeHtml(product.name + " 상세 이미지 " + (i + 1)) + '" loading="lazy" decoding="async" onerror="this.remove()">' +
          "</div>";
      })
      .join("");
    els.productDetailSection.hidden = false;
  }

  function loadImageSizes() {
    fetch("data/image-sizes.json")
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (data) {
        state.imageSizes = (data && data.images) || {};
        // 이미 상세를 열어 둔 상태라면 비율을 반영해 다시 그린다.
        if (state.activeProductId) {
          var product = findProduct(state.activeProductId);
          if (product) renderDetailImages(product);
        }
      })
      .catch(function (err) {
        if (window.console) console.warn("[오늘의과일] 이미지 비율 정보 로드 실패:", err);
      });
  }

  function renderGallery(product) {
    var images = galleryImages(product);
    var iconName = iconFor(product);
    var index = Math.min(state.galleryIndex, Math.max(images.length - 1, 0));

    els.galleryMain.classList.remove("is-broken");
    els.galleryFallback.innerHTML = iconSvg(iconName);

    if (!images.length) {
      els.galleryImage.removeAttribute("src");
      els.galleryImage.alt = "";
      els.galleryMain.classList.add("is-broken");
    } else {
      els.galleryImage.src = images[index];
      els.galleryImage.alt = product.name + " 사진 " + (index + 1);
    }

    els.galleryCounter.textContent = (images.length ? index + 1 : 0) + " / " + images.length;
    els.galleryCounter.hidden = images.length < 2;
    els.galleryPrev.hidden = images.length < 2;
    els.galleryNext.hidden = images.length < 2;

    if (images.length > 1) {
      els.galleryThumbs.innerHTML = images
        .map(function (url, i) {
          return (
            '<button type="button" class="gallery-thumb' + (i === index ? " is-active" : "") + '" data-index="' + i + '" aria-label="' + (i + 1) + '번째 사진 보기">' +
              thumbMarkup(url, iconName, product.name + " 사진 " + (i + 1)) +
            "</button>"
          );
        })
        .join("");
      els.galleryThumbs.hidden = false;
    } else {
      els.galleryThumbs.innerHTML = "";
      els.galleryThumbs.hidden = true;
    }
  }

  function moveGallery(delta) {
    var product = findProduct(state.activeProductId);
    if (!product) return;
    var images = galleryImages(product);
    if (images.length < 2) return;
    state.galleryIndex = (state.galleryIndex + delta + images.length) % images.length;
    renderGallery(product);
  }

  function updateProductTotals() {
    var product = findProduct(state.activeProductId);
    if (!product) return;
    var option = findOption(product, state.activeOptionId) || product.options[0];
    var unit = option ? option.price : 0;
    var total = unit * state.qty;

    els.productPrice.textContent = option ? won(unit) : "-";
    els.qtyValue.textContent = String(state.qty);
    els.productTotal.textContent = won(total);
    els.qtyMinus.disabled = state.qty <= 1;
    els.qtyPlus.disabled = state.qty >= 99;

    // 하단 고정 구매 바에도 선택 옵션·금액을 그대로 반영한다.
    if (els.stickyTotal) els.stickyTotal.textContent = won(total);
    if (els.stickyOptionName) {
      els.stickyOptionName.textContent = option
        ? String(option.name || "기본 옵션") + (state.qty > 1 ? " · " + state.qty + "개" : "")
        : "옵션을 선택해 주세요";
    }
  }

  /* --- 하단 고정 구매 바 (모바일·데스크톱) ------------------------------- */

  // 실제 정책 기준 한 줄: 비회원 바로구매(가능할 때만) · 결제수단 · 파손·품질 책임 보상
  function stickyTrustText() {
    var parts = [];
    if (guestCheckoutAvailable()) parts.push("비회원 바로구매");
    parts.push(PAY_MODE ? "토스페이먼츠 안전결제" : "무통장입금 주문");
    parts.push("파손·품질 문제 시 책임 보상");
    return parts.join(" · ");
  }

  function syncStickyTrustLine() {
    if (els.stickyTrustLine) els.stickyTrustLine.textContent = stickyTrustText();
  }

  function stickyAddToCart() {
    if (!state.activeProductId || !state.activeOptionId) return;
    if (addToCart(state.activeProductId, state.activeOptionId, state.qty)) {
      toast("장바구니에 담았습니다.");
    }
  }

  function stickyBuyNow() {
    if (!state.activeProductId || !state.activeOptionId) return;
    if (addToCart(state.activeProductId, state.activeOptionId, state.qty)) {
      openCheckout();
    }
  }

  /* --- 상세 상단 동적 출고 예정 안내 ------------------------------------ */

  var KST_OFFSET_MS = 9 * 3600000;
  var WEEKDAY_KO = ["일", "월", "화", "수", "목", "금", "토"];

  function kstDateInfo(now) {
    var d = now instanceof Date ? now : new Date();
    var kst = new Date(d.getTime() + KST_OFFSET_MS);
    return {
      key: kst.getUTCFullYear() * 10000 + (kst.getUTCMonth() + 1) * 100 + kst.getUTCDate(),
      y: kst.getUTCFullYear(), m: kst.getUTCMonth() + 1, d: kst.getUTCDate(),
      dow: kst.getUTCDay(), hh: kst.getUTCHours(), mm: kst.getUTCMinutes()
    };
  }

  function kstDateLabel(y, m, d) {
    var dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    return m + "/" + d + "(" + WEEKDAY_KO[dow] + ")";
  }

  function kstNowLabel(p) {
    return kstDateLabel(p.y, p.m, p.d) + " " + pad2(p.hh) + ":" + pad2(p.mm);
  }

  /* 공지된 사실 기준 출고 예정 안내(2026-12-30 연말연시 공지).
     · 12/31(목) · 1/3(일): 일부 상품만 출고(제주·도서산간 제외)
     · 1/1(금)~1/2(토): 산지·택배 휴무 → 1/4(월)부터 순차 출고
     · 평일 09:00 이전 결제 시 당일 산지 출고(원칙), 상품·산지 사정에 따라 달라질 수 있음 */
  function shipEtaInfo(product, now) {
    var cutoff = String((product && product.orderCutoffTime) || CONFIG.cutoffTime || "09:00");
    var cm = /^(\d{1,2}):(\d{2})$/.exec(cutoff);
    var cutoffMin = cm ? Number(cm[1]) * 60 + Number(cm[2]) : 540;
    var p = kstDateInfo(now);
    var nowLabel = kstNowLabel(p);
    var afterCutoff = p.hh * 60 + p.mm >= cutoffMin;
    var key = p.key;
    var caution = "상품·산지 사정에 따라 달라질 수 있습니다";
    var out = { headline: "", detail: "" };

    if (key === 20261230) {
      if (!afterCutoff) {
        out.headline = "오늘 " + kstDateLabel(2026, 12, 30) + " " + cutoff + " 이전 결제 시 당일 산지 출고(원칙)";
        out.detail = "지금 " + nowLabel + " 기준 · 오늘 " + cutoff + " 주문 마감 · 이후 결제 시 12/31(목) 일부 상품만 출고(제주·도서산간 제외), 그 외는 1/1(금)~1/2(토) 휴무 후 1/4(월)부터 순차 출고 · " + caution;
      } else {
        out.headline = "12/31(목) 일부 상품만 출고 · 그 외 1/4(월)부터 순차 출고";
        out.detail = "지금 " + nowLabel + " 기준 · 12/30(수) " + cutoff + " 주문 마감 지남 · 12/31(목) 일부 상품만 출고(제주·도서산간 제외) · 1/1(금)~1/2(토) 산지·택배 휴무 · 1/4(월)부터 순차 출고 · " + caution;
      }
    } else if (key === 20261231) {
      if (!afterCutoff) {
        out.headline = "오늘 12/31(목) 일부 상품만 출고(제주·도서산간 제외)";
        out.detail = "지금 " + nowLabel + " 기준 · 12/31(목) 일부 상품만 출고 · 그 외는 1/1(금)~1/2(토) 산지·택배 휴무 후 1/4(월)부터 순차 출고 · " + caution;
      } else {
        out.headline = "1/1(금)~1/2(토) 휴무 후 1/3(일) 일부 출고 · 그 외 1/4(월)부터 순차 출고";
        out.detail = "지금 " + nowLabel + " 기준 · 12/31(목) " + cutoff + " 주문 마감 지남 · 1/1(금)~1/2(토) 산지·택배 휴무 · 1/3(일) 일부 상품만 출고(제주·도서산간 제외) · 1/4(월)부터 순차 출고 · " + caution;
      }
    } else if (key === 20270101 || key === 20270102) {
      out.headline = "1/4(월)부터 순차 출고 예정";
      out.detail = "지금 " + nowLabel + " 기준 · 1/1(금)~1/2(토) 산지·택배 휴무 · 1/3(일) 일부 상품만 출고(제주·도서산간 제외) · 1/4(월)부터 순차 출고 · " + caution;
    } else if (key === 20270103) {
      out.headline = "오늘 1/3(일) 일부 상품만 출고 · 그 외 1/4(월)부터 순차 출고";
      out.detail = "지금 " + nowLabel + " 기준 · 1/3(일) 일부 상품만 출고(제주·도서산간 제외) · 1/4(월)부터 순차 출고 · " + caution;
    } else if (key === 20270104) {
      out.headline = "오늘 1/4(월)부터 순차 출고 재개";
      out.detail = "지금 " + nowLabel + " 기준 · 연말연시 휴무 후 1/4(월)부터 순차 출고 · 평일 " + cutoff + " 이전 결제 시 당일 산지 출고(원칙), 이후 결제 시 다음 출고일 순차 출고 · " + caution;
    } else if (key >= 20261224 && key < 20261230) {
      out.headline = "연말연시 배송 일정 적용 중";
      out.detail = "지금 " + nowLabel + " 기준 · 평일 " + cutoff + " 이전 결제 시 당일 산지 출고(원칙) · 12/24(목)·12/27(일) 일부 상품만 출고, 12/25(금)~12/26(토) 휴무 후 순차 출고 · " + caution;
    } else if (p.dow === 0 || p.dow === 6) {
      out.headline = "다음 출고일부터 순차 출고 예정";
      out.detail = "지금 " + nowLabel + " 기준 · 주말 주문은 다음 출고일부터 순차 출고 · 평일 " + cutoff + " 이전 결제 시 당일 산지 출고(원칙) · " + caution;
    } else if (!afterCutoff) {
      out.headline = "오늘 결제 시 당일 산지 출고(원칙)";
      out.detail = "지금 " + nowLabel + " 기준 · 평일 " + cutoff + " 이전 결제 시 당일 산지 출고(원칙) · " + caution;
    } else {
      out.headline = "다음 출고일부터 순차 출고 예정";
      out.detail = "지금 " + nowLabel + " 기준 · 평일 " + cutoff + " 주문 마감 지남 · 다음 출고일부터 순차 출고 · " + caution;
    }
    return out;
  }

  function renderShipEta(product) {
    if (!els.shipEta) return;
    var info = shipEtaInfo(product, new Date());
    if (!info || !info.headline) {
      els.shipEta.hidden = true;
      els.shipEta.innerHTML = "";
      return;
    }
    els.shipEta.innerHTML =
      '<span class="ship-eta-icon" aria-hidden="true"><svg class="ship-eta-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6.5h10.5v9.5H3z"/><path d="M13.5 9.5h3.5l3 3.1V16h-6.5"/><circle cx="7.2" cy="17.6" r="1.6"/><circle cx="16.8" cy="17.6" r="1.6"/></svg></span>' +
      '<p class="ship-eta-text"><strong class="ship-eta-head">' + escapeHtml(info.headline) + "</strong>" +
      '<span class="ship-eta-detail">' + escapeHtml(info.detail) + "</span></p>";
    els.shipEta.hidden = false;
  }

  /* --- 선물세트 · 선물가방 옵션 강조 ------------------------------------ */

  function optionHasGiftBag(name) {
    return String(name || "").indexOf("선물가방") >= 0;
  }

  /* 이름에 '선물세트'가 있거나 선물가방 옵션이 있는 상품만 강조한다.
     선물가방 옵션이 실제로 없는 상품에는 '선물가방 포함' 문구를 쓰지 않는다(허위 안내 금지). */
  function renderGiftChip(product) {
    if (!els.giftChip) return;
    var options = (product && product.options) || [];
    var hasGiftBag = options.some(function (opt) { return optionHasGiftBag(opt.name); });
    var isGiftSet = String((product && product.name) || "").indexOf("선물세트") >= 0 || hasGiftBag;
    if (!isGiftSet) {
      els.giftChip.hidden = true;
      els.giftChip.innerHTML = "";
      return;
    }
    if (hasGiftBag) {
      els.giftChip.innerHTML =
        '<span class="gift-chip-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="8" width="17" height="12" rx="2"/><path d="M3.5 12h17"/><path d="M12 8v12"/><path d="M12 8c-1.2-3-5.5-3-5.5 0S12 8 12 8Zm0 0c1.2-3 5.5-3 5.5 0S12 8 12 8Z"/></svg></span>' +
        '<span class="gift-chip-text"><strong>선물가방 포함 옵션 선택 가능</strong> — 옵션명에 <em>선물가방</em>이 표시된 구성을 선택하시면 선물가방과 함께 보내드립니다.</span>';
    } else {
      els.giftChip.innerHTML =
        '<span class="gift-chip-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="8" width="17" height="12" rx="2"/><path d="M3.5 12h17"/><path d="M12 8v12"/><path d="M12 8c-1.2-3-5.5-3-5.5 0S12 8 12 8Zm0 0c1.2-3 5.5-3 5.5 0S12 8 12 8Z"/></svg></span>' +
        '<span class="gift-chip-text"><strong>선물세트 상품</strong> — 아래 옵션에서 구성(과일 조합·중량)을 확인해 선택하세요.</span>';
    }
    els.giftChip.hidden = false;
  }

  /* ------------------------------------------------------------------ */
  /* 회원 리뷰                                                            */
  /* ------------------------------------------------------------------ */

  function starsMarkup(rating) {
    var full = Math.round(Number(rating) || 0);
    var html = "";
    for (var i = 1; i <= 5; i++) {
      html += i <= full ? "★" : '<span class="off">★</span>';
    }
    return html;
  }

  /* 상품별 리뷰 요약(reviews → { [productId]: { count, sum, avg } }) — 목록 카드 별점·리뷰 수에 쓴다.
     reviews 는 비회원도 읽을 수 있는 공개 테이블이라 product_id·rating 만 한 번에 받아 합산한다. */
  function aggregateReviewStats(rows) {
    var map = {};
    (rows || []).forEach(function (r) {
      if (!r || r.product_id == null) return;
      var id = String(r.product_id);
      var rating = Number(r.rating);
      if (!isFinite(rating) || rating <= 0) return;
      if (!map[id]) map[id] = { count: 0, sum: 0, avg: 0 };
      map[id].count += 1;
      map[id].sum += rating;
    });
    Object.keys(map).forEach(function (id) {
      map[id].avg = Math.round((map[id].sum / map[id].count) * 10) / 10;
    });
    return map;
  }

  function loadReviewStats() {
    if (!MEMBER_MODE || !sb) return;
    sb.from("reviews")
      .select("product_id, rating")
      .then(function (res) {
        if (res && res.error) {
          if (window.console) console.warn("[오늘의과일] 리뷰 요약 조회 실패:", res.error);
          return;
        }
        state.reviewStatsByProduct = aggregateReviewStats((res && res.data) || []);
        renderGrid();
        renderFeatured();
      });
  }

  // 리뷰가 1개 이상인 상품 카드에만 별점·리뷰 수를 표시한다(0개면 빈 문자열 → 기존과 같은 카드).
  function cardRatingMarkup(productId) {
    var stat = state.reviewStatsByProduct[String(productId)];
    if (!stat || !stat.count) return "";
    var avg = (Math.round((stat.sum / stat.count) * 10) / 10).toFixed(1);
    return (
      '<span class="card-rating" aria-label="별점 ' + avg + "점 리뷰 " + stat.count + '개">' +
        '<span class="card-rating-star" aria-hidden="true">★</span>' +
        '<span class="card-rating-score">' + avg + "</span>" +
        '<span class="card-rating-count">리뷰 ' + stat.count + "개</span>" +
      "</span>"
    );
  }

  /* --- 옵션 중량 표시 · 추천 옵션 배지 --------------------------------- */

  var GRAM_PER_KG = 1000;

  // 옵션명에서 중량(g)을 뽑는다. "700g*2팩"·"480g 상 2팩"처럼 팩 수가 있으면 총 중량으로 환산.
  function parseOptionWeightGrams(name) {
    var text = String(name || "");
    var match = /(\d+(?:\.\d+)?)\s*(kg|g)/i.exec(text);
    if (!match) return 0;
    var value = parseFloat(match[1]);
    if (!isFinite(value) || value <= 0) return 0;
    var grams = match[2].toLowerCase() === "kg" ? value * GRAM_PER_KG : value;
    var rest = text.slice(match.index + match[0].length);
    var pack = /(\d+)\s*팩/.exec(rest);
    if (pack) {
      var packs = parseInt(pack[1], 10);
      if (packs > 1 && packs <= 50) grams *= packs;
    }
    return Math.round(grams);
  }

  function formatWeightGrams(grams) {
    if (!grams || grams <= 0) return "";
    if (grams >= GRAM_PER_KG) {
      var kg = Math.round(grams / 100) / 10;
      return String(kg).replace(/\.0$/, "") + "kg";
    }
    return Math.round(grams) + "g";
  }

  function productWeightInfo(product) {
    var options = (product && product.options) || [];
    var weights = [];
    for (var i = 0; i < options.length; i++) {
      var grams = parseOptionWeightGrams(options[i].name);
      if (grams > 0) weights.push(grams);
    }
    if (!weights.length) return { min: 0, max: 0, text: "" };
    var min = Math.min.apply(null, weights);
    var max = Math.max.apply(null, weights);
    var text = min === max ? formatWeightGrams(min) : formatWeightGrams(min) + "~" + formatWeightGrams(max);
    return { min: min, max: max, text: text };
  }

  function cardWeightMarkup(product) {
    var info = productWeightInfo(product);
    if (!info.text) return "";
    return '<span class="card-weight" aria-label="옵션 중량 ' + escapeHtml(info.text) + '">' + escapeHtml(info.text) + "</span>";
  }

  // 같은 중량 안에서 고르기 무난한 등급 우선순위(중대 → 중 → 상 → 특 → 로얄 → 중소 → 대 → 특대).
  function optionGradeRank(name) {
    var s = String(name || "");
    if (s.indexOf("중대") >= 0) return 1;
    if (s.indexOf("중소") >= 0) return 6;
    if (s.indexOf("중") >= 0) return 2;
    if (s.indexOf("상") >= 0) return 3;
    if (s.indexOf("특대") >= 0) return 8;
    if (s.indexOf("특") >= 0) return 4;
    if (s.indexOf("로얄") >= 0) return 5;
    if (s.indexOf("혼합") >= 0) return 7;
    if (s.indexOf("대") >= 0) return 7;
    return 9;
  }

  // 옵션이 4개 이상이면 "추천" 옵션 1개를 고른다. 3kg 옵션이 있으면 3kg,
  // 없으면 중량 목록의 중위값(짝수면 아래쪽)을 쓴다. 선물가방 포함 구성은 기본 구성 다음.
  function recommendedOptionId(product) {
    var options = (product && product.options) || [];
    if (options.length < 4) return "";
    var byWeight = {};
    var weights = [];
    for (var i = 0; i < options.length; i++) {
      var grams = parseOptionWeightGrams(options[i].name);
      if (grams <= 0) continue;
      if (!byWeight[grams]) { byWeight[grams] = []; weights.push(grams); }
      byWeight[grams].push(options[i]);
    }
    if (!weights.length) return "";
    weights.sort(function (a, b) { return a - b; });
    var target = 0;
    for (var j = 0; j < weights.length; j++) {
      if (weights[j] === 3 * GRAM_PER_KG) { target = weights[j]; break; }
    }
    if (!target) target = weights[Math.floor((weights.length - 1) / 2)];
    var candidates = byWeight[target] || [];
    var plain = candidates.filter(function (opt) { return String(opt.name || "").indexOf("선물가방") < 0; });
    var pool = (plain.length ? plain : candidates).slice().sort(function (a, b) {
      var diff = optionGradeRank(a.name) - optionGradeRank(b.name);
      if (diff !== 0) return diff;
      return Number(a.price || 0) - Number(b.price || 0);
    });
    return pool[0] ? pool[0].id : "";
  }

  function clearReviewStars() {
    var radios = document.querySelectorAll('input[name="reviewRating"]');
    Array.prototype.forEach.call(radios, function (el) { el.checked = false; });
  }

  /* --- 리뷰 사진 (포토 리뷰) ------------------------------------------ */

  // 공개 버킷 review-photos 의 객체 경로 → 공개 URL. 이미 http(s) 주소면 그대로 쓴다.
  function reviewPhotoUrl(path) {
    var p = String(path || "").trim();
    if (!p) return "";
    if (/^https?:\/\//i.test(p)) return p;
    var base = String(CONFIG.supabaseUrl || "").replace(/\/+$/, "");
    if (!base) return "";
    return base + "/storage/v1/object/public/" + REVIEW_PHOTO_BUCKET + "/" +
      p.replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/");
  }

  function reviewPhotoPaths(review) {
    var list = review && review.photo_urls;
    if (!Array.isArray(list)) return [];
    return list.map(function (p) { return String(p || "").trim(); }).filter(Boolean);
  }

  function reviewPhotoTypeOk(file) {
    var type = String((file && file.type) || "").toLowerCase();
    if (REVIEW_PHOTO_TYPES.indexOf(type) >= 0) return true;
    if (type) return false;
    // 일부 모바일 브라우저는 HEIC 의 type 을 비워 보낸다 — 확장자로 판단한다.
    return /\.(jpe?g|png|webp|heic)$/i.test(String((file && file.name) || ""));
  }

  function resetReviewPhotos() {
    state.reviewPhotos = [];
    if (els.reviewPhotosInput) els.reviewPhotosInput.value = "";
    renderReviewPhotoPreview();
  }

  function renderReviewPhotoPreview() {
    var files = state.reviewPhotos || [];
    if (els.reviewPhotoCount) els.reviewPhotoCount.textContent = files.length + " / " + REVIEW_MAX_PHOTOS + "장";
    if (!els.reviewPhotosPreview) return;
    els.reviewPhotosPreview.innerHTML = files.map(function (file, index) {
      var preview = csPreviewUrl(file);
      var name = String((file && file.name) || ("사진 " + (index + 1)));
      return (
        '<li class="review-photo-item">' +
          (preview
            ? '<img class="review-photo-thumb-img" src="' + escapeHtml(preview) + '" alt="' + escapeHtml(name) + ' 미리보기">'
            : '<span class="review-photo-thumb-empty">' + escapeHtml(name) + "</span>") +
          '<button type="button" class="review-photo-remove" data-review-photo-remove="' + index + '"' +
            ' aria-label="' + escapeHtml(name) + ' 삭제">×</button>' +
        "</li>"
      );
    }).join("");
  }

  function onReviewPhotosChange(event) {
    var input = event && event.target;
    if (!input || !input.files) return;
    var picked = Array.prototype.slice.call(input.files);
    if (!picked.length) return;
    setFieldError("reviewError", "");
    var current = (state.reviewPhotos || []).slice();
    var error = "";
    for (var i = 0; i < picked.length; i++) {
      var file = picked[i];
      if (!reviewPhotoTypeOk(file)) {
        error = "사진은 JPG·PNG·WEBP·HEIC 형식만 올릴 수 있습니다.";
        break;
      }
      if (Number((file && file.size) || 0) > REVIEW_MAX_PHOTO_BYTES) {
        error = "사진 한 장은 5MB까지 올릴 수 있습니다.";
        break;
      }
      if (current.length >= REVIEW_MAX_PHOTOS) {
        error = "사진은 최대 " + REVIEW_MAX_PHOTOS + "장까지 첨부할 수 있습니다.";
        break;
      }
      current.push(file);
    }
    state.reviewPhotos = current;
    if (input) input.value = "";
    renderReviewPhotoPreview();
    if (error) showReviewError(error);
  }

  function onReviewPhotoRemoveClick(event) {
    var btn = event && event.target && typeof event.target.closest === "function"
      ? event.target.closest("[data-review-photo-remove]") : null;
    if (!btn) return;
    var index = parseInt(btn.getAttribute("data-review-photo-remove"), 10);
    if (isNaN(index) || index < 0) return;
    state.reviewPhotos.splice(index, 1);
    renderReviewPhotoPreview();
  }

  function uploadReviewPhoto(file) {
    var ext = csPhotoExt(file && file.name);
    var path = state.user.id + "/" + Date.now().toString(36) + "-" + randomCode().toLowerCase() + "." + ext;
    var bucket = csStorage().from(REVIEW_PHOTO_BUCKET);
    return bucket.upload(path, file, {
      cacheControl: "3600",
      upsert: false,
      contentType: String((file && file.type) || "image/jpeg")
    }).then(function (res) {
      if (res && res.error) throw res.error;
      // 공개 버킷 — 화면에는 공개 URL 로 표시한다.
      return path;
    });
  }

  function openReviewPhoto(url) {
    var src = String(url || "").trim();
    if (!src) return;
    if (els.reviewPhotoModalImg) {
      els.reviewPhotoModalImg.src = src;
      els.reviewPhotoModalImg.alt = "리뷰 사진 확대 보기";
    }
    if (els.reviewPhotoModal) openModal(els.reviewPhotoModal);
  }

  /* --- 리뷰 구매 자격 (실구매자 검증) ---------------------------------
     실제 결제 완료·배송완료(paid · vendor_ordered · delivered)된 본인 주문 중
     이 상품(product_id)을 포함한 주문이 있을 때만 리뷰 작성·쿠폰 발급 대상입니다.
     DB 의 트리거(validate_review_row)도 같은 조건을 다시 검증한다. */
  function reviewOrderHasProduct(order, productId) {
    var target = String(productId || "");
    if (!target) return false;
    var items = order && Array.isArray(order.items) ? order.items : [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i] || {};
      if (String(it.productId || it.product_id || "") === target) return true;
    }
    return false;
  }

  function eligibleReviewOrders(productId) {
    return (state.orders || []).filter(function (order) {
      return order
        && REVIEW_ELIGIBLE_STATUSES.indexOf(String(order.status || "")) >= 0
        && reviewOrderHasProduct(order, productId);
    });
  }

  function pickReviewOrder(productId, preferredNo) {
    var list = eligibleReviewOrders(productId);
    if (!list.length) return null;
    if (preferredNo) {
      for (var i = 0; i < list.length; i++) {
        if (String(list[i].user_order_number || "") === String(preferredNo)) return list[i];
      }
    }
    return list[0];
  }

  // 주문 내역이 새로 불러와지면 열려 있는 상품의 리뷰 폼 표시를 다시 맞춘다.
  function refreshReviewFormState() {
    if (!state.activeProductId) return;
    setReviewFormState();
  }

  function resetReviewUi() {
    state.reviews = [];
    state.reviewRating = 0;
    clearReviewStars();
    resetReviewPhotos();
    if (els.reviewList) els.reviewList.innerHTML = "";
    if (els.reviewEmpty) {
      els.reviewEmpty.hidden = true;
      els.reviewEmpty.textContent = "";
    }
    if (els.reviewScore) els.reviewScore.hidden = true;
    if (els.reviewAverage) els.reviewAverage.textContent = "";
    if (els.reviewCount) els.reviewCount.textContent = "";
    if (els.reviewStars) els.reviewStars.innerHTML = "";
    if (els.reviewError) els.reviewError.textContent = "";
    if (els.reviewContent) els.reviewContent.value = "";
    if (els.reviewCountNote) els.reviewCountNote.textContent = "0 / 500";
    setReviewFormState();
  }

  function setReviewFormState() {
    var signedIn = !!(state.user && state.user.id);
    var eligible = signedIn ? pickReviewOrder(state.activeProductId, state.reviewPreferredOrderNo) : null;
    state.reviewOrderNo = eligible ? String(eligible.user_order_number || "") : "";
    var canWrite = MEMBER_MODE && signedIn && !!eligible;
    if (els.reviewForm) els.reviewForm.hidden = !canWrite;
    if (els.reviewPrompt) els.reviewPrompt.hidden = canWrite;

    if (!MEMBER_MODE) {
      if (els.reviewPromptText) els.reviewPromptText.textContent = "리뷰는 회원 로그인 후 작성할 수 있습니다. (지금은 미리보기 모드예요)";
      if (els.reviewLoginBtn) { els.reviewLoginBtn.textContent = "회원 기능 안내"; els.reviewLoginBtn.hidden = false; }
    } else if (!signedIn) {
      if (els.reviewPromptText) els.reviewPromptText.textContent = "로그인 후 리뷰를 남길 수 있어요.";
      if (els.reviewLoginBtn) { els.reviewLoginBtn.textContent = "로그인"; els.reviewLoginBtn.hidden = false; }
    } else {
      if (els.reviewLoginBtn) els.reviewLoginBtn.hidden = true;
      if (!eligible && els.reviewPromptText) {
        els.reviewPromptText.textContent = state.ordersLoaded
          ? "결제 완료·배송완료된 본인 주문 상품만 리뷰를 작성할 수 있어요. 리뷰를 작성하면 포토 리뷰 2,000원 · 일반 리뷰 1,000원 할인 쿠폰이 지급될 수 있습니다."
          : "주문 내역을 확인하고 있어요. 잠시만 기다려 주세요.";
      }
    }
    updateReviewNicknameHint();
  }

  // 리뷰에 쓰일 닉네임(없으면 이름, 그것도 없으면 이메일 앞부분)
  function currentNickname() {
    if (!state.user) return "";
    return (
      (state.profile && state.profile.nickname) ||
      (state.user.user_metadata && state.user.user_metadata.nickname) ||
      (state.profile && state.profile.name) ||
      String(state.user.email || "").split("@")[0]
    );
  }

  function updateReviewNicknameHint() {
    if (!els.reviewNicknameHint) return;
    if (!MEMBER_MODE || !state.user) { els.reviewNicknameHint.textContent = ""; return; }
    els.reviewNicknameHint.textContent =
      "작성자 표시: " + maskNickname(currentNickname()) + " — 닉네임은 가운데가 가려집니다.";
  }

  function loadReviews(productId) {
    if (!MEMBER_MODE || !sb) {
      renderReviews();
      return;
    }
    sb.from("reviews")
      .select("id, product_id, user_id, author_name, rating, content, photo_urls, created_at")
      .eq("product_id", productId)
      .order("created_at", { ascending: false })
      .limit(30)
      .then(function (res) {
        if (state.activeProductId !== productId) return;   // 다른 상품으로 넘어갔으면 무시
        if (res && res.error) {
          if (window.console) console.warn("[오늘의과일] 리뷰 조회 실패:", res.error);
          state.reviews = [];
        } else {
          state.reviews = ((res && res.data) || []).slice();
        }
        renderReviews();
      });
  }

  function renderReviews() {
    var list = state.reviews || [];
    var count = list.length;

    // 리뷰가 0건이면 빈 상태 문구와 0.0 · 리뷰 0개 표시를 노출하지 않는다(가짜 리뷰 없음).
    if (els.reviewEmpty) {
      els.reviewEmpty.hidden = true;
      els.reviewEmpty.textContent = "";
    }
    if (!count) {
      if (els.reviewScore) els.reviewScore.hidden = true;
      if (els.reviewList) els.reviewList.innerHTML = "";
      if (els.reviewAverage) els.reviewAverage.textContent = "";
      if (els.reviewStars) els.reviewStars.innerHTML = "";
      if (els.reviewCount) els.reviewCount.textContent = "";
      return;
    }
    if (els.reviewScore) els.reviewScore.hidden = false;

    var sum = 0;
    list.forEach(function (r) { sum += Number(r.rating) || 0; });
    var average = Math.round((sum / count) * 10) / 10;

    if (els.reviewAverage) els.reviewAverage.textContent = average.toFixed(1);
    if (els.reviewStars) els.reviewStars.innerHTML = starsMarkup(Math.round(average));
    if (els.reviewCount) els.reviewCount.textContent = "리뷰 " + count + "개";

    if (els.reviewList) {
      els.reviewList.innerHTML = list
        .map(function (r) {
          var mine = !!(state.user && r.user_id === state.user.id);
          var photos = reviewPhotoPaths(r);
          var badges = photos.length ? '<span class="review-photo-badge">' + iconSvg("camera") + " 포토 리뷰</span>" : "";
          var photoHtml = photos.length
            ? '<div class="review-item-photos">' + photos.map(function (path, index) {
                var url = reviewPhotoUrl(path);
                if (!url) return "";
                return '<button type="button" class="review-photo-thumb" data-review-photo="' + escapeHtml(url) + '"' +
                  ' aria-label="' + escapeHtml((r.author_name || "회원") + " 리뷰 사진 " + (index + 1) + " 확대 보기") + '">' +
                  '<img src="' + escapeHtml(url) + '" alt="' + escapeHtml("리뷰 사진 " + (index + 1)) + '" loading="lazy" decoding="async">' +
                "</button>";
              }).join("") + "</div>"
            : "";
          return (
            '<li class="review-item">' +
              '<div class="review-item-head">' +
                '<span class="review-stars" aria-label="별점 ' + Number(r.rating) + '점">' + starsMarkup(r.rating) + "</span>" +
                '<span class="review-item-author">' + escapeHtml(maskNickname(r.author_name)) + (mine ? " (내 리뷰)" : "") + "</span>" +
                badges +
                '<span class="review-item-date">' + escapeHtml(formatDate(r.created_at)) + "</span>" +
              "</div>" +
              '<p class="review-item-content">' + escapeHtml(r.content || "") + "</p>" +
              photoHtml +
            "</li>"
          );
        })
        .join("");
    }
  }

  function submitReview(event) {
    if (event) event.preventDefault();
    if (state.reviewBusy) return;

    setFieldError("reviewError", "");
    var rating = Number(state.reviewRating || 0);
    var content = (els.reviewContent && els.reviewContent.value || "").trim();

    if (!state.user) { openAuth("login"); return; }
    if (rating < 1 || rating > 5) { showReviewError("별점을 선택해 주세요."); return; }
    if (content.length < 5) { showReviewError("리뷰 내용을 5자 이상 적어 주세요."); return; }

    // 실구매자 검증 — 결제 완료·배송완료된 본인 주문 중 이 상품을 포함한 주문이 있어야 한다.
    var orderNo = state.reviewOrderNo || "";
    if (!orderNo) {
      var eligible = pickReviewOrder(state.activeProductId, state.reviewPreferredOrderNo);
      orderNo = eligible ? String(eligible.user_order_number || "") : "";
    }
    if (!orderNo) {
      setReviewFormState();
      showReviewError("결제 완료·배송완료된 본인 주문 상품만 리뷰를 작성할 수 있습니다.");
      return;
    }

    var photos = (state.reviewPhotos || []).slice();
    if (photos.length > REVIEW_MAX_PHOTOS) {
      showReviewError("사진은 최대 " + REVIEW_MAX_PHOTOS + "장까지 첨부할 수 있습니다.");
      return;
    }

    state.reviewBusy = true;
    if (els.reviewSubmitBtn) { els.reviewSubmitBtn.disabled = true; els.reviewSubmitBtn.textContent = "등록 중…"; }

    // 리뷰에는 닉네임을 가운데만 가려서 남긴다(공개 select 로 원문이 새지 않도록).
    var authorName = maskNickname(currentNickname());

    var resetSubmitButton = function () {
      state.reviewBusy = false;
      if (els.reviewSubmitBtn) { els.reviewSubmitBtn.disabled = false; els.reviewSubmitBtn.textContent = "리뷰 등록"; }
    };

    var save = function (photoPaths) {
      var payload = {
        product_id: state.activeProductId,
        user_id: state.user.id,
        author_name: authorName,
        rating: rating,
        content: content,
        order_id: orderNo,
        photo_urls: photoPaths
      };

      sb.from("reviews").insert(payload).select().then(function (res) {
        resetSubmitButton();
        if (res && res.error) {
          var msg = String(res.error.message || "");
          if (/REVIEW_PURCHASE_REQUIRED/.test(msg)) {
            showReviewError("결제 완료·배송완료된 본인 주문 상품만 리뷰를 작성할 수 있습니다.");
          } else if (/REVIEW_PHOTO_LIMIT|REVIEW_PHOTO_PATH/.test(msg)) {
            showReviewError("사진 첨부 정보가 올바르지 않습니다. 사진을 다시 첨부해 주세요.");
          } else if (/duplicate|unique/i.test(msg)) {
            showReviewError("이미 이 상품에 리뷰를 남기셨어요. 한 상품에 리뷰는 1개까지 쓸 수 있습니다.");
          } else if (res.error.code === "42501" || /row-level security|permission/i.test(msg)) {
            showReviewError("로그인 정보가 만료되었습니다. 다시 로그인해 주세요.");
          } else {
            showReviewError("리뷰를 등록하지 못했습니다. 잠시 후 다시 시도해 주세요.");
          }
          return;
        }
        state.reviewRating = 0;
        clearReviewStars();
        if (els.reviewContent) els.reviewContent.value = "";
        if (els.reviewCountNote) els.reviewCountNote.textContent = "0 / 500";
        if (els.reviewError) els.reviewError.textContent = "";
        resetReviewPhotos();
        toast("리뷰를 등록했습니다. 감사합니다!");
        loadReviews(state.activeProductId);
        loadReviewStats();   // 목록 카드의 별점·리뷰 수도 새로고침 없이 갱신
        loadCoupons();       // 리뷰 쿠폰 발급 결과를 쿠폰함에 바로 반영
      });
    };

    var failUpload = function (err) {
      resetSubmitButton();
      showReviewError("사진을 올리지 못했습니다. " + ((err && err.message) || "잠시 후 다시 시도해 주세요."));
    };

    var paths = [];
    var next = function (index) {
      if (index >= photos.length) { save(paths); return; }
      if (!csStorage()) { failUpload({ message: "사진 저장소를 사용할 수 없습니다." }); return; }
      uploadReviewPhoto(photos[index]).then(function (path) {
        paths.push(path);
        next(index + 1);
      }, failUpload);
    };
    next(0);
  }

  function showReviewError(message) {
    if (els.reviewError) els.reviewError.textContent = message;
    toast(message);
  }

  /* ------------------------------------------------------------------ */
  /* 장바구니                                                             */
  /* ------------------------------------------------------------------ */

  function restoreCart() {
    var saved = safeRead(CART_KEY, []);
    if (!Array.isArray(saved)) saved = [];
    state.cart = saved
      .map(function (item) {
        var product = findProduct(item.p);
        if (!product) return null;
        var option = findOption(product, item.o);
        if (!option) return null;
        return { p: item.p, o: item.o, q: Math.min(Math.max(parseInt(item.q, 10) || 1, 1), 99) };
      })
      .filter(Boolean);
  }

  function persistCart() { safeWrite(CART_KEY, state.cart); }

  function cartCount() {
    return state.cart.reduce(function (sum, item) { return sum + item.q; }, 0);
  }

  function cartTotal() {
    return state.cart.reduce(function (sum, item) {
      var product = findProduct(item.p);
      var option = product && findOption(product, item.o);
      return sum + (option ? option.price * item.q : 0);
    }, 0);
  }

  function addToCart(productId, optionId, qty) {
    var product = findProduct(productId);
    if (!product) return false;
    if (!findOption(product, optionId)) return false;

    var existing = null;
    for (var i = 0; i < state.cart.length; i++) {
      if (state.cart[i].p === productId && state.cart[i].o === optionId) { existing = state.cart[i]; break; }
    }
    if (existing) {
      existing.q = Math.min(existing.q + qty, 99);
    } else {
      state.cart.push({ p: productId, o: optionId, q: Math.min(Math.max(qty, 1), 99) });
    }
    persistCart();
    updateCartUi();
    try {
      trackSend("add_to_cart", { product_id: product.id, product_name: product.name }, false);
    } catch (err) { /* 추적 실패는 무시 */ }
    return true;
  }

  function changeQty(index, delta) {
    var item = state.cart[index];
    if (!item) return;
    item.q = Math.min(Math.max(item.q + delta, 1), 99);
    persistCart();
    renderCart();
    updateCartUi();
  }

  function removeItem(index) {
    state.cart.splice(index, 1);
    persistCart();
    renderCart();
    updateCartUi();
  }

  function updateCartUi() {
    var count = cartCount();
    var total = cartTotal();

    els.cartBadge.hidden = count === 0;
    els.cartBadge.textContent = String(count);

    els.cartBar.hidden = count === 0;
    els.cartBarCount.textContent = count + "개";
    els.cartBarTotal.textContent = won(total);

    if (els.checkoutBtn) els.checkoutBtn.disabled = count === 0;
    if (els.cartSubtotal) els.cartSubtotal.textContent = won(total);
    if (els.cartTotal) els.cartTotal.textContent = won(total);
  }

  function renderCart() {
    if (!state.cart.length) {
      els.cartBody.innerHTML =
        '<div class="cart-empty">' +
          '<div class="empty-emoji" aria-hidden="true">' + iconSvg("basket", "empty-icon") + "</div>" +
          "<p>장바구니가 비어 있습니다.<br>마음에 드는 과일을 담아 보세요.</p>" +
        "</div>";
      return;
    }

    els.cartBody.innerHTML = state.cart
      .map(function (item, index) {
        var product = findProduct(item.p);
        var option = findOption(product, item.o);
        if (!product || !option) return "";
        return (
          '<div class="cart-item">' +
            '<div class="cart-thumb">' + thumbMarkup(product.thumbnailUrl, iconFor(product), product.name) + "</div>" +
            '<div class="cart-info">' +
              '<span class="cart-name">' + escapeHtml(product.name) + "</span>" +
              '<span class="cart-option">' + escapeHtml(option.name) + " · " + won(option.price) + "</span>" +
              '<div class="cart-bottom">' +
                '<div class="qty-control small">' +
                  '<button type="button" class="qty-btn" data-cart-action="dec" data-index="' + index + '" aria-label="수량 줄이기">−</button>' +
                  '<span class="qty-value">' + item.q + "</span>" +
                  '<button type="button" class="qty-btn" data-cart-action="inc" data-index="' + index + '" aria-label="수량 늘리기">+</button>' +
                "</div>" +
                '<span class="cart-price">' + won(option.price * item.q) + "</span>" +
              "</div>" +
              '<button type="button" class="cart-remove" data-cart-action="remove" data-index="' + index + '">삭제</button>' +
            "</div>" +
          "</div>"
        );
      })
      .join("");
  }

  /* ------------------------------------------------------------------ */
  /* 회원 인증 (Supabase)                                                 */
  /* ------------------------------------------------------------------ */

  function initSupabase() {
    if (!MEMBER_MODE) return null;
    if (!window.supabase || typeof window.supabase.createClient !== "function") {
      if (window.console) console.warn("[오늘의과일] Supabase SDK를 불러오지 못했습니다.");
      return null;
    }
    try {
      return window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseAnonKey, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
      });
    } catch (err) {
      if (window.console) console.warn("[오늘의과일] Supabase 초기화 실패:", err);
      return null;
    }
  }

  var AUTH_VERIFY_SENT_MSG = "가입 확인 메일을 보냈어요. 메일함(스팸함 포함)의 인증 링크를 누른 뒤 로그인해 주세요.";
  var AUTH_UNCONFIRMED_MSG = "이메일 인증이 아직 완료되지 않았어요. 메일함(스팸함 포함)의 인증 링크를 먼저 눌러주세요.";

  function authErrorMessage(error) {
    var msg = String((error && (error.message || error.error_description)) || "");
    var code = String((error && error.code) || "");
    if (/invalid login credentials/i.test(msg)) return "이메일 또는 비밀번호가 올바르지 않습니다.";
    if (/email not confirmed/i.test(msg) || code === "email_not_confirmed") return AUTH_UNCONFIRMED_MSG;
    if (/user already registered/i.test(msg)) return "이미 가입된 이메일입니다. 로그인해 주세요.";
    if (/password should be at least/i.test(msg)) return "비밀번호는 6자 이상이어야 합니다.";
    if (/email address .* is invalid|invalid email/i.test(msg)) return "이메일 형식을 확인해 주세요.";
    if (/rate limit|too many/i.test(msg)) return "시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.";
    if (code === "weak_password") return "비밀번호가 너무 간단합니다. 더 복잡한 비밀번호를 써 주세요.";
    return msg || "처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";
  }

  function updatePasswordMatchError(force) {
    if (!els.authPasswordMatchError) return true;
    if (state.authMode !== "signup") {
      els.authPasswordMatchError.textContent = "";
      els.authPasswordMatchError.hidden = true;
      return true;
    }
    var pw = String(els.authPassword && els.authPassword.value || "");
    var pwc = String(els.authPasswordConfirm && els.authPasswordConfirm.value || "");
    if (!pwc && !force) {
      els.authPasswordMatchError.textContent = "";
      els.authPasswordMatchError.hidden = true;
      return true;
    }
    if (pw !== pwc || (force && !pwc)) {
      els.authPasswordMatchError.textContent = "비밀번호가 일치하지 않습니다.";
      els.authPasswordMatchError.hidden = false;
      return false;
    }
    els.authPasswordMatchError.textContent = "";
    els.authPasswordMatchError.hidden = true;
    return true;
  }

  function setAuthMode(mode) {
    state.authMode = mode === "signup" ? "signup" : "login";
    var isSignup = state.authMode === "signup";
    if (els.authForgotPanel) els.authForgotPanel.hidden = true;
    if (els.authTabs) els.authTabs.hidden = false;
    if (els.authForgotBtn) els.authForgotBtn.hidden = isSignup;
    if (els.authTitle) els.authTitle.textContent = isSignup ? "회원가입" : "로그인";
    if (els.authSubmitBtn) els.authSubmitBtn.textContent = isSignup ? "가입하기" : "로그인";
    if (els.authTabLogin) {
      els.authTabLogin.classList.toggle("is-active", !isSignup);
      els.authTabLogin.setAttribute("aria-selected", String(!isSignup));
    }
    if (els.authTabSignup) {
      els.authTabSignup.classList.toggle("is-active", isSignup);
      els.authTabSignup.setAttribute("aria-selected", String(isSignup));
    }
    if (els.authPasswordConfirmField) els.authPasswordConfirmField.hidden = !isSignup;
    if (els.authPasswordConfirm) {
      els.authPasswordConfirm.value = "";
      els.authPasswordConfirm.required = isSignup;
    }
    if (els.authPasswordMatchError) { els.authPasswordMatchError.textContent = ""; els.authPasswordMatchError.hidden = true; }
    if (els.authNameField) els.authNameField.hidden = !isSignup;
    if (els.authNicknameField) els.authNicknameField.hidden = !isSignup;
    if (els.authReferralField) els.authReferralField.hidden = !isSignup;
    if (els.authReferralCode && !isSignup) els.authReferralCode.value = "";
    if (els.authPhoneField) els.authPhoneField.hidden = !isSignup;
    if (els.authPhone) els.authPhone.required = isSignup;
    if (els.authAddressFields) els.authAddressFields.hidden = !isSignup;
    if (els.authAgreeFields) els.authAgreeFields.hidden = !isSignup;
    if (els.authPostcodeNote) els.authPostcodeNote.hidden = true;
    if (els.authPassword) els.authPassword.setAttribute("autocomplete", isSignup ? "new-password" : "current-password");
    hideAuthVerifyBox();
    if (els.authError) els.authError.textContent = "";
    if (isSignup) loadPostcodeSdk();
  }

  function openAuth(mode, afterAuth) {
    state.afterAuth = afterAuth || "";
    setAuthMode(mode || "login");

    if (els.authNotice) els.authNotice.hidden = MODE_HAS_AUTH();
    if (els.authForm) els.authForm.hidden = !MODE_HAS_AUTH();
    if (els.authGuestLookupBtn) els.authGuestLookupBtn.hidden = !(MEMBER_MODE && PAY_MODE);
    if (els.authOAuthBox) els.authOAuthBox.hidden = !MODE_HAS_AUTH();
    openModal(els.authModal);
    if (MEMBER_MODE && els.authEmail) els.authEmail.focus({ preventScroll: true });
  }

  function startGoogleLogin() {
    if (!MODE_HAS_AUTH()) { toast("회원 기능이 아직 설정되지 않았습니다."); return; }
    var origin = String((window.location && window.location.origin) || "");
    var redirectTo = origin + "/";
    try {
      sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: redirectTo } }).then(function (res) {
        if (res && res.error) setAuthError(authErrorMessage(res.error));
      });
    } catch (err) {
      setAuthError(authErrorMessage(err));
    }
  }

  function MODE_HAS_AUTH() { return MEMBER_MODE && !!sb; }

  /* ------------------------------------------------------------------ */
  /* 회원 탈퇴 후 30일 재가입 제한 — 가입·Google 신규 로그인 전에 서버 확인    */
  /*   * 서버(POST /api/auth/check-rejoin)가 이메일을 SHA-256 해시로 바꿔      */
  /*     탈퇴 후 30일 차단 기록(withdrawn_blocks)을 조회한다.                  */
  /*   * 이메일 원문은 응답·저장에 쓰지 않으며, 확인 실패(네트워크·서버 오류)는   */
  /*     정상 가입을 막지 않도록 통과(fail-open)로 처리한다.                    */
  /* ------------------------------------------------------------------ */
  var REJOIN_BLOCK_DAYS = 30;
  var REJOIN_CHECK_PATH = "/api/auth/check-rejoin";
  var OAUTH_NEW_ACCOUNT_MAX_AGE_MS = 10 * 60 * 1000;

  function rejoinImmediate(value) {
    return {
      then: function (onOk) { return onOk ? onOk(value) : rejoinImmediate(value); },
      catch: function () { return rejoinImmediate(value); }
    };
  }

  function rejoinBlockedMessage(retryAfterDate) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(retryAfterDate || ""));
    var when = m ? " (" + Number(m[1]) + "년 " + Number(m[2]) + "월 " + Number(m[3]) + "일 이후 가능)" : "";
    return "회원 탈퇴 후 " + REJOIN_BLOCK_DAYS + "일 이내에는 동일 이메일로 재가입할 수 없습니다." + when;
  }

  function checkRejoinBlocked(email) {
    var addr = String(email || "").trim();
    if (!addr || !CONFIG.apiBaseUrl) return rejoinImmediate({ blocked: false });
    try {
      return fetch(apiUrl(REJOIN_CHECK_PATH), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: addr }),
        credentials: "omit"
      }).then(function (res) {
        if (!res || !res.ok) return { blocked: false };
        return res.json();
      }).then(function (data) {
        if (!data || data.blocked !== true) return { blocked: false };
        return { blocked: true, blockedUntil: String(data.blockedUntil || ""), retryAfterDate: String(data.retryAfterDate || "") };
      }).catch(function () { return { blocked: false }; });
    } catch (err) {
      return rejoinImmediate({ blocked: false });
    }
  }

  function isFreshOAuthAccount(user) {
    if (!user || !user.created_at) return false;
    var created = Date.parse(String(user.created_at));
    if (isNaN(created)) return false;
    var age = Date.now() - created;
    return age >= -60000 && age <= OAUTH_NEW_ACCOUNT_MAX_AGE_MS;
  }

  function openRejoinBlockedModal(message) {
    if (!els.rejoinBlockedModal) return;
    if (els.rejoinBlockedMessage) els.rejoinBlockedMessage.textContent = message;
    openModal(els.rejoinBlockedModal);
  }

  // Google OAuth 로 방금 만들어진 계정이 탈퇴 후 30일 차단 이메일과 같으면
  // 안내 모달을 띄우고, 방금 생성된 계정·첫 가입 쿠폰을 정리한 뒤 로그아웃한다.
  // (차단 기록은 유지 — delete_my_account upsert 도 greatest 로 만료 시각을 늘리지 않는다.)
  function handleBlockedOAuthRejoin(info) {
    var message = rejoinBlockedMessage(info && info.retryAfterDate);
    openRejoinBlockedModal(message);
    toast(message);
    var finish = function () {
      state.pendingOAuthWelcome = false;
      state.user = null;
      state.profile = null;
      syncAuthUi();
      setReviewFormState();
    };
    var signOutNow = function () {
      if (sb && sb.auth && typeof sb.auth.signOut === "function") {
        try { sb.auth.signOut().then(finish, finish); } catch (err) { finish(); }
      } else {
        finish();
      }
    };
    try {
      sb.rpc("delete_my_account").then(signOutNow, signOutNow);
    } catch (err) {
      signOutNow();
    }
  }

  function submitAuth(event) {
    if (event) event.preventDefault();
    if (els.authError) els.authError.textContent = "";
    if (!MODE_HAS_AUTH()) { toast("회원 기능이 아직 설정되지 않았습니다."); return; }

    var email = String(els.authEmail && els.authEmail.value || "").trim();
    var password = String(els.authPassword && els.authPassword.value || "");
    var isSignup = state.authMode === "signup";
    var name = String(els.authName && els.authName.value || "").trim();
    var nickname = String(els.authNickname && els.authNickname.value || "").trim();
    var phone = String(els.authPhone && els.authPhone.value || "").trim();
    var postal = digitsOnly(els.authPostalCode && els.authPostalCode.value || "").slice(0, 5);
    var address = String(els.authAddress && els.authAddress.value || "").trim();
    var addressDetail = String(els.authAddressDetail && els.authAddressDetail.value || "").trim();
    var marketingAgreed = !!(els.authAgreeMarketing && els.authAgreeMarketing.checked);
    var referralCode = normalizeReferralCode(els.authReferralCode && els.authReferralCode.value || "");

    if (!email) {
      setAuthError("이메일을 입력해 주세요.");
      if (els.authEmail) els.authEmail.focus({ preventScroll: true });
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setAuthError("이메일 형식을 확인해 주세요.");
      if (els.authEmail) els.authEmail.focus({ preventScroll: true });
      return;
    }
    if (!password) {
      setAuthError("비밀번호를 입력해 주세요.");
      if (els.authPassword) els.authPassword.focus({ preventScroll: true });
      return;
    }
    if (password.length < 6) {
      setAuthError("비밀번호는 6자 이상이어야 합니다.");
      if (els.authPassword) els.authPassword.focus({ preventScroll: true });
      return;
    }
    if (isSignup) {
      var passwordConfirm = String(els.authPasswordConfirm && els.authPasswordConfirm.value || "");
      if (!passwordConfirm || password !== passwordConfirm) {
        updatePasswordMatchError(true);
        setAuthError("비밀번호가 일치하지 않습니다.");
        if (els.authPasswordConfirm) els.authPasswordConfirm.focus({ preventScroll: true });
        return;
      }
      if (name.length < 2) { setAuthError("이름을 2자 이상 입력해 주세요."); return; }
      if (!nickname) { setAuthError("닉네임을 입력해 주세요. 리뷰에 일부가 가려져 표시됩니다."); return; }
      if (nicknameLength(nickname) < 2 || nicknameLength(nickname) > 20) {
        setAuthError("닉네임은 2~20자로 입력해 주세요."); return;
      }
      if (referralCode && !/^[A-Z0-9]{8}$/.test(referralCode)) {
        setAuthError("추천인 코드는 영문 대문자와 숫자 8자리입니다. (예: K7M2QX9A)"); return;
      }
      var phoneCompact = phone.replace(/[\s-]/g, "");
      if (!phone || !/^01[016789]\d{7,8}$/.test(phoneCompact) || !/^[0-9\s-]+$/.test(phone)) {
        setAuthError("휴대폰 번호를 정확히 입력해 주세요. (예: 010-1234-5678)");
        if (els.authPhone) els.authPhone.focus({ preventScroll: true });
        return;
      }
      if (!/^\d{5}$/.test(postal)) { setAuthError("우편번호 5자리를 입력해 주세요."); return; }
      if (postal === POSTAL_EXAMPLE) {
        if (!state.authPostalExampleAcknowledged) {
          state.authPostalExampleAcknowledged = true;
          setAuthError("우편번호가 예시값(12345)으로 입력되어 있어요. 실제 우편번호가 맞으면 한 번 더 가입하기를 눌러 주세요.");
          return;
        }
      } else {
        state.authPostalExampleAcknowledged = false;
      }
      if (address.length < 5) { setAuthError("주소를 입력해 주세요."); return; }
      if (!els.authAgreeTerms || !els.authAgreeTerms.checked) { setAuthError("만 14세 이상 및 이용약관에 동의해 주세요."); return; }
      if (!els.authAgreePrivacy || !els.authAgreePrivacy.checked) { setAuthError("개인정보 수집·이용에 동의해 주세요."); return; }
    }

    if (els.authSubmitBtn) { els.authSubmitBtn.disabled = true; els.authSubmitBtn.textContent = isSignup ? "가입 중…" : "로그인 중…"; }

    var finishSubmit = function (res) {
      if (els.authSubmitBtn) {
        els.authSubmitBtn.disabled = false;
        els.authSubmitBtn.textContent = isSignup ? "가입하기" : "로그인";
      }
      if (res && res.error) {
        // 미인증 이메일로 로그인 → 안내 문구 + 인증 메일 재발송 버튼
        if (!isSignup && isEmailNotConfirmedError(res.error)) {
          setAuthError(AUTH_UNCONFIRMED_MSG);
          showAuthVerifyBox("메일이 보이지 않으면 아래 버튼으로 인증 메일을 다시 보내 드릴게요.");
          return;
        }
        // 이미 가입된 이메일로 회원가입 → 로그인 폼으로 전환(입력한 이메일 유지)
        if (isSignup && /user already registered/i.test(String(res.error.message || ""))) {
          setAuthMode("login");
          setAuthError("이미 가입된 이메일입니다. 로그인해 주세요.");
          showAuthVerifyBox("메일함(스팸함 포함)의 인증 링크를 누른 뒤 로그인해 주세요. 인증 메일이 오지 않았다면 다시 보내 드릴게요.");
          return;
        }
        setAuthError(authErrorMessage(res.error));
        return;
      }

      var session = res && res.data ? res.data.session : null;
      var user = res && res.data ? res.data.user : null;

      if (isSignup && !session) {
        // 이메일 인증(Confirm email)이 켜져 있으면 가입 직후에는 세션이 없다.
        // 이미 가입된 이메일이면 Supabase 가 identities 가 빈 사용자를 돌려준다(계정 열거 방지).
        var alreadyRegistered = !!(user && user.identities && user.identities.length === 0);
        setAuthMode("login");
        if (els.authEmail && !els.authEmail.value) els.authEmail.value = email;
        if (els.authPassword) els.authPassword.value = "";
        if (alreadyRegistered) {
          setAuthError("이미 가입된 이메일입니다. 로그인해 주세요.");
          showAuthVerifyBox("메일함(스팸함 포함)의 인증 링크를 누른 뒤 로그인해 주세요. 인증 메일이 오지 않았다면 다시 보내 드릴게요.");
        } else {
          if (els.authError) els.authError.textContent = "";
          showAuthVerifyBox(AUTH_VERIFY_SENT_MSG);
          toast(AUTH_VERIFY_SENT_MSG);
          // 가입 확인 메일을 보낸 직후에는 토스트로 끝내지 않고, 사용자가 확인/닫기를 누를 때까지
          // 닫히지 않는 전용 팝업으로 이메일 인증을 안내한다.
          openSignupVerifyModal(email);
        }
        if (els.authPassword) els.authPassword.focus({ preventScroll: true });
        return;
      }

      if (user && !isSignup) {
        state.admin2faPromptPending = true;
        state.adminAutoEntryDone = false;
      }
      if (user) applyUser(user);
      closeModal(els.authModal, true);
      toast(isSignup ? "가입이 완료되었습니다. 환영합니다!" : "로그인했습니다.");
      afterAuthSuccess();
    };

    var sendAuthRequest = function () {
      var metaData = {
        name: name,
        nickname: nickname,
        phone: phone,
        postal_code: postal,
        address: address,
        address_detail: addressDetail,
        marketing_agreed: marketingAgreed
      };
      if (referralCode) metaData.referral_code = referralCode;
      if (!isSignup) {
        sb.auth.signInWithPassword({ email: email, password: password }).then(finishSubmit);
        return;
      }
      var startSignUp = function () {
        sb.auth.signUp({ email: email, password: password, options: { data: metaData } }).then(finishSubmit);
      };
      // 회원가입(signUp) 호출 직전 — 탈퇴 후 30일 동일 이메일 재가입 제한을 확인한다.
      checkRejoinBlocked(email).then(function (info) {
        if (info && info.blocked) {
          if (els.authSubmitBtn) {
            els.authSubmitBtn.disabled = false;
            els.authSubmitBtn.textContent = "가입하기";
          }
          setAuthError(rejoinBlockedMessage(info.retryAfterDate));
          return;
        }
        startSignUp();
      });
    };

    if (isSignup && referralCode) {
      // 추천인 코드가 실제 회원 코드인지 먼저 확인한다(가입 전이라 anon 도 실행 가능한 RPC).
      // RPC 자체를 부를 수 없으면 가입은 그대로 진행하고, 서버(handle_new_user)가 최종 판정한다.
      sb.rpc("check_referral_code", { p_code: referralCode }).then(function (chk) {
        if (chk && chk.error) { sendAuthRequest(); return; }
        if (!chk || chk.data !== true) {
          if (els.authSubmitBtn) {
            els.authSubmitBtn.disabled = false;
            els.authSubmitBtn.textContent = "가입하기";
          }
          setAuthError("추천인 코드를 찾을 수 없습니다. 코드를 확인하시거나 비워 두고 가입해 주세요.");
          return;
        }
        sendAuthRequest();
      });
      return;
    }
    sendAuthRequest();
  }

  function setAuthError(message) {
    if (els.authError) els.authError.textContent = message || "";
    if (message) toast(message);
  }

  function hideAuthVerifyBox() {
    if (els.authVerifyBox) els.authVerifyBox.hidden = true;
    if (els.authVerifyText) els.authVerifyText.textContent = "";
    if (els.authResendBtn) {
      els.authResendBtn.disabled = false;
      els.authResendBtn.textContent = "인증 메일 다시 보내기";
    }
  }

  function showAuthVerifyBox(message) {
    if (els.authVerifyBox) els.authVerifyBox.hidden = false;
    if (els.authVerifyText) els.authVerifyText.textContent = message || "";
    if (els.authResendBtn) {
      els.authResendBtn.disabled = false;
      els.authResendBtn.textContent = "인증 메일 다시 보내기";
    }
  }

  function isEmailNotConfirmedError(error) {
    var msg = String((error && (error.message || error.error_description)) || "");
    var code = String((error && error.code) || "");
    return /email not confirmed/i.test(msg) || code === "email_not_confirmed";
  }

  function resendAuthEmail() {
    if (!MODE_HAS_AUTH()) { toast("회원 기능이 아직 설정되지 않았습니다."); return; }
    var email = String(els.authEmail && els.authEmail.value || "").trim();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setAuthError("이메일을 입력해 주세요.");
      if (els.authEmail) els.authEmail.focus({ preventScroll: true });
      return;
    }
    if (els.authResendBtn) { els.authResendBtn.disabled = true; els.authResendBtn.textContent = "보내는 중…"; }
    sb.auth.resend({ type: "signup", email: email }).then(function (res) {
      if (els.authResendBtn) { els.authResendBtn.disabled = false; els.authResendBtn.textContent = "인증 메일 다시 보내기"; }
      if (res && res.error) { setAuthError(authErrorMessage(res.error)); return; }
      var okMsg = "인증 메일을 다시 보냈어요. 메일함(스팸함 포함)을 확인해 주세요.";
      if (els.authError) els.authError.textContent = "";
      showAuthVerifyBox(okMsg);
      toast(okMsg);
    });
  }

  /* ------------------------------------------------------------------ */
  /* 비밀번호 찾기(재설정 메일) · 새 비밀번호 설정 · 마이페이지 변경          */
  /* ------------------------------------------------------------------ */

  function openForgotPassword() {
    if (!MODE_HAS_AUTH()) { toast("회원 기능이 아직 설정되지 않았습니다."); return; }
    var email = String(els.authEmail && els.authEmail.value || "").trim();
    if (els.forgotEmail) els.forgotEmail.value = email;
    if (els.forgotError) els.forgotError.textContent = "";
    if (els.forgotStatus) els.forgotStatus.textContent = "";
    if (els.forgotSubmitBtn) { els.forgotSubmitBtn.disabled = false; els.forgotSubmitBtn.textContent = "재설정 메일 받기"; }
    if (els.authForm) els.authForm.hidden = true;
    if (els.authTabs) els.authTabs.hidden = true;
    if (els.authOAuthBox) els.authOAuthBox.hidden = true;
    if (els.authNotice) els.authNotice.hidden = true;
    if (els.authForgotPanel) els.authForgotPanel.hidden = false;
    if (els.forgotEmail) els.forgotEmail.focus({ preventScroll: true });
  }

  function closeForgotPassword() {
    if (els.authForgotPanel) els.authForgotPanel.hidden = true;
    if (els.authTabs) els.authTabs.hidden = false;
    if (els.authOAuthBox) els.authOAuthBox.hidden = !MODE_HAS_AUTH();
    if (els.forgotError) els.forgotError.textContent = "";
    if (els.forgotStatus) els.forgotStatus.textContent = "";
    if (!els.authForm) return;
    els.authForm.hidden = !MODE_HAS_AUTH();
    if (els.authNotice) els.authNotice.hidden = MODE_HAS_AUTH();
  }

  function submitForgotPassword(event) {
    if (event) event.preventDefault();
    if (!MODE_HAS_AUTH()) { toast("회원 기능이 아직 설정되지 않았습니다."); return; }
    var email = String(els.forgotEmail && els.forgotEmail.value || "").trim();
    if (els.forgotError) els.forgotError.textContent = "";
    if (els.forgotStatus) els.forgotStatus.textContent = "";
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      if (els.forgotError) els.forgotError.textContent = "이메일을 정확히 입력해 주세요.";
      if (els.forgotEmail) els.forgotEmail.focus({ preventScroll: true });
      return;
    }
    if (els.forgotSubmitBtn) { els.forgotSubmitBtn.disabled = true; els.forgotSubmitBtn.textContent = "보내는 중…"; }
    sb.auth.resetPasswordForEmail(email, { redirectTo: PASSWORD_RESET_REDIRECT }).then(function (res) {
      if (els.forgotSubmitBtn) { els.forgotSubmitBtn.disabled = false; els.forgotSubmitBtn.textContent = "재설정 메일 받기"; }
      if (res && res.error) {
        var message = authErrorMessage(res.error);
        if (els.forgotError) els.forgotError.textContent = message;
        toast(message);
        return;
      }
      var okMsg = "재설정 메일을 보냈어요. 메일함의 링크를 눌러 새 비밀번호를 설정해 주세요.";
      if (els.forgotStatus) els.forgotStatus.textContent = okMsg;
      toast(okMsg);
    });
  }

  function setPasswordStatus(elementId, message, kind) {
    var el = els[elementId] || $(elementId);
    if (!el) return;
    el.textContent = message || "";
    el.classList.remove("is-error", "is-success");
    if (message && kind) el.classList.add(kind === "success" ? "is-success" : "is-error");
  }

  // 마이페이지 > 회원 정보 안 ‘비밀번호 변경’ — 새 비밀번호(6자 이상) + 확인 → updateUser({password})
  function submitPasswordChange(event) {
    if (event) event.preventDefault();
    if (!MODE_HAS_AUTH() || !state.user) { openAuth("login", "mypage"); return; }
    var pw = String(els.newPassword && els.newPassword.value || "");
    var pwc = String(els.newPasswordConfirm && els.newPasswordConfirm.value || "");
    setPasswordStatus("passwordChangeStatus", "", "");
    if (!pw) {
      setPasswordStatus("passwordChangeStatus", "새 비밀번호를 입력해 주세요.", "error");
      toast("새 비밀번호를 입력해 주세요.");
      if (els.newPassword) els.newPassword.focus({ preventScroll: true });
      return;
    }
    if (pw.length < 6) {
      setPasswordStatus("passwordChangeStatus", "비밀번호는 6자 이상이어야 합니다.", "error");
      toast("비밀번호는 6자 이상이어야 합니다.");
      if (els.newPassword) els.newPassword.focus({ preventScroll: true });
      return;
    }
    if (pw !== pwc) {
      setPasswordStatus("passwordChangeStatus", "비밀번호가 일치하지 않습니다.", "error");
      toast("비밀번호가 일치하지 않습니다.");
      if (els.newPasswordConfirm) els.newPasswordConfirm.focus({ preventScroll: true });
      return;
    }
    if (els.passwordChangeBtn) { els.passwordChangeBtn.disabled = true; els.passwordChangeBtn.textContent = "변경 중…"; }
    sb.auth.updateUser({ password: pw }).then(function (res) {
      if (els.passwordChangeBtn) { els.passwordChangeBtn.disabled = false; els.passwordChangeBtn.textContent = "비밀번호 변경"; }
      if (res && res.error) {
        var message = authErrorMessage(res.error);
        setPasswordStatus("passwordChangeStatus", message, "error");
        toast(message);
        return;
      }
      if (els.newPassword) els.newPassword.value = "";
      if (els.newPasswordConfirm) els.newPasswordConfirm.value = "";
      setPasswordStatus("passwordChangeStatus", "비밀번호를 변경했습니다. 다음 로그인부터 새 비밀번호를 사용해 주세요.", "success");
      toast("비밀번호를 변경했습니다.");
    });
  }

  function openResetPasswordModal() {
    if (els.resetNewPassword) els.resetNewPassword.value = "";
    if (els.resetNewPasswordConfirm) els.resetNewPasswordConfirm.value = "";
    if (els.resetPasswordError) els.resetPasswordError.textContent = "";
    if (els.resetPasswordStatus) els.resetPasswordStatus.textContent = "";
    if (els.resetPasswordSubmitBtn) { els.resetPasswordSubmitBtn.disabled = false; els.resetPasswordSubmitBtn.textContent = "비밀번호 변경"; }
    openModal(els.resetPasswordModal);
  }

  // 메일 복귀 링크로 들어온 세션에서 새 비밀번호 설정 → updateUser({password})
  function submitResetPassword(event) {
    if (event) event.preventDefault();
    if (!MODE_HAS_AUTH()) { toast("회원 기능이 아직 설정되지 않았습니다."); return; }
    var pw = String(els.resetNewPassword && els.resetNewPassword.value || "");
    var pwc = String(els.resetNewPasswordConfirm && els.resetNewPasswordConfirm.value || "");
    if (els.resetPasswordError) els.resetPasswordError.textContent = "";
    if (els.resetPasswordStatus) els.resetPasswordStatus.textContent = "";
    if (!pw) {
      if (els.resetPasswordError) els.resetPasswordError.textContent = "새 비밀번호를 입력해 주세요.";
      toast("새 비밀번호를 입력해 주세요.");
      if (els.resetNewPassword) els.resetNewPassword.focus({ preventScroll: true });
      return;
    }
    if (pw.length < 6) {
      if (els.resetPasswordError) els.resetPasswordError.textContent = "비밀번호는 6자 이상이어야 합니다.";
      toast("비밀번호는 6자 이상이어야 합니다.");
      if (els.resetNewPassword) els.resetNewPassword.focus({ preventScroll: true });
      return;
    }
    if (pw !== pwc) {
      if (els.resetPasswordError) els.resetPasswordError.textContent = "비밀번호가 일치하지 않습니다.";
      toast("비밀번호가 일치하지 않습니다.");
      if (els.resetNewPasswordConfirm) els.resetNewPasswordConfirm.focus({ preventScroll: true });
      return;
    }
    if (els.resetPasswordSubmitBtn) { els.resetPasswordSubmitBtn.disabled = true; els.resetPasswordSubmitBtn.textContent = "변경 중…"; }
    sb.auth.updateUser({ password: pw }).then(function (res) {
      if (els.resetPasswordSubmitBtn) { els.resetPasswordSubmitBtn.disabled = false; els.resetPasswordSubmitBtn.textContent = "비밀번호 변경"; }
      if (res && res.error) {
        var message = authErrorMessage(res.error);
        if (els.resetPasswordError) els.resetPasswordError.textContent = message;
        toast(message);
        return;
      }
      if (els.resetNewPassword) els.resetNewPassword.value = "";
      if (els.resetNewPasswordConfirm) els.resetNewPasswordConfirm.value = "";
      if (els.resetPasswordStatus) els.resetPasswordStatus.textContent = "비밀번호를 변경했습니다. 새 비밀번호로 로그인해 주세요.";
      toast("비밀번호를 변경했습니다. 새 비밀번호로 로그인해 주세요.");
    });
  }

  function parseHashParams() {
    var hash = String((window.location && window.location.hash) || "");
    if (hash.charAt(0) === "#") hash = hash.slice(1);
    var out = {};
    if (!hash) return out;
    hash.split("&").forEach(function (pair) {
      if (!pair) return;
      var idx = pair.indexOf("=");
      var key = idx >= 0 ? pair.slice(0, idx) : pair;
      var val = idx >= 0 ? pair.slice(idx + 1) : "";
      try { out[decodeURIComponent(key)] = decodeURIComponent(val.replace(/\+/g, " ")); }
      catch (err) { out[key] = val; }
    });
    return out;
  }

  function cleanAuthReturnUrl() {
    if (!window.history || typeof window.history.replaceState !== "function") return;
    try {
      window.history.replaceState({}, document.title || "", siteOrigin());
    } catch (err) { /* 무시 */ }
  }

  /* 비밀번호 재설정 메일 복귀 — detectSessionInUrl:false 이므로 URL 해시/쿼리에서 직접 토큰을 읽는다.
       · #access_token=...&refresh_token=...&type=recovery  → setSession
       · ?reset=1&code=... (또는 type=recovery)             → exchangeCodeForSession
       · type=recovery&token_hash=...                        → verifyOtp
     세션을 만든 뒤 #resetPasswordModal 로 새 비밀번호를 받는다. */
  function handlePasswordRecoveryReturn() {
    if (!MODE_HAS_AUTH()) return;
    var hashParams = parseHashParams();
    var hashType = String(hashParams.type || "").toLowerCase();
    var queryType = String(queryParam("type") || "").toLowerCase();
    var type = hashType || queryType;
    var hashAccessToken = String(hashParams.access_token || "");
    var code = queryParam("code");
    var tokenHash = String(hashParams.token_hash || queryParam("token_hash") || "");
    var resetParam = queryParam("reset");
    var isHashRecovery = type === "recovery" && !!hashAccessToken;
    var isCodeRecovery = !!code && (resetParam === "1" || type === "recovery");
    var isOtpRecovery = type === "recovery" && !!tokenHash;
    if (!isHashRecovery && !isCodeRecovery && !isOtpRecovery) {
      if (resetParam === "1" && (queryParam("error") || hashParams.error || hashParams.error_description)) {
        cleanAuthReturnUrl();
        toast("비밀번호 재설정 링크가 만료되었거나 올바르지 않습니다. 다시 요청해 주세요.");
      }
      return;
    }
    var fail = function () {
      cleanAuthReturnUrl();
      toast("비밀번호 재설정 링크가 만료되었거나 올바르지 않습니다. 다시 요청해 주세요.");
      if (els.authModal && els.authModal.hidden) openAuth("login");
    };
    var succeed = function (session) {
      cleanAuthReturnUrl();
      if (session && session.user) applyUser(session.user);
      openResetPasswordModal();
    };
    var sessionFrom = function (res) {
      if (res && res.error) { fail(); return; }
      var data = res && res.data ? res.data : null;
      var session = data && data.session ? data.session : (data && data.user ? data : null);
      succeed(session);
    };
    try {
      if (isHashRecovery) {
        sb.auth.setSession({
          access_token: hashAccessToken,
          refresh_token: String(hashParams.refresh_token || "")
        }).then(sessionFrom);
      } else if (isCodeRecovery) {
        if (typeof sb.auth.exchangeCodeForSession !== "function") { fail(); return; }
        sb.auth.exchangeCodeForSession(code).then(sessionFrom);
      } else if (isOtpRecovery) {
        if (typeof sb.auth.verifyOtp !== "function") { fail(); return; }
        sb.auth.verifyOtp({ token_hash: tokenHash, type: "recovery" }).then(sessionFrom);
      }
    } catch (err) {
      fail();
    }
  }

  /* ------------------------------------------------------------------ */
  /* 이메일 인증 링크 복귀(type=signup) · 링크 만료/오류(otp_expired 등)      */
  /* · Google OAuth 로그인 콜백(#access_token=...&refresh_token=...)        */
  /*   detectSessionInUrl:false 유지 — URL 해시/쿼리를 여기서 직접 해석한다. */
  /* ------------------------------------------------------------------ */

  var EMAIL_VERIFIED_MSG = "이메일 인증이 완료됐어요! 첫 가입 1,000원 쿠폰이 준비돼 있어요.";
  var EMAIL_EXPIRED_MSG = "인증 링크가 만료되었거나 이미 사용됐어요. 아래에서 인증 메일을 다시 받아 주세요.";
  var EMAIL_VERIFIED_COUNTDOWN_SECONDS = 3;
  var emailVerifiedCountdownToken = 0;
  var emailVerifiedCountdownTimer = null;
  var emailVerifiedCountdownRemaining = 0;

  /* 회원가입 직후 이메일 인증 안내 팝업 — [확인]·[×] 로만 닫힌다(배경 클릭·ESC·자동 닫힘 없음). */
  var SIGNUP_VERIFY_TITLE = "이메일 인증해 주세요";
  var SIGNUP_VERIFY_MSG = "입력하신 이메일로 인증 메일을 보냈어요. 메일함(스팸함 포함)에서 인증 링크를 눌러 주세요.";

  function openSignupVerifyModal(email) {
    if (!els.signupVerifyModal) return;
    var addr = String(email || "").trim();
    state.signupVerifyEmail = addr;
    if (els.signupVerifyTitle) els.signupVerifyTitle.textContent = SIGNUP_VERIFY_TITLE;
    if (els.signupVerifyMessage) els.signupVerifyMessage.textContent = SIGNUP_VERIFY_MSG;
    if (els.signupVerifyEmail) els.signupVerifyEmail.textContent = addr;
    if (els.signupVerifyError) els.signupVerifyError.textContent = "";
    if (els.signupVerifyStatus) els.signupVerifyStatus.textContent = "";
    if (els.signupVerifyResendBtn) {
      els.signupVerifyResendBtn.disabled = false;
      els.signupVerifyResendBtn.textContent = "인증 메일 다시 받기";
    }
    openModal(els.signupVerifyModal);
  }

  function closeSignupVerifyModal() {
    if (!els.signupVerifyModal) return;
    closeModal(els.signupVerifyModal);
  }

  function resendSignupVerifyEmail() {
    if (els.signupVerifyResendBtn && els.signupVerifyResendBtn.disabled) return;
    if (els.signupVerifyError) els.signupVerifyError.textContent = "";
    if (els.signupVerifyStatus) els.signupVerifyStatus.textContent = "";
    if (!MODE_HAS_AUTH()) {
      if (els.signupVerifyError) els.signupVerifyError.textContent = "지금은 인증 메일을 다시 보낼 수 없습니다. 잠시 후 다시 시도해 주세요.";
      return;
    }
    var email = String(state.signupVerifyEmail || "").trim();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      if (els.signupVerifyError) els.signupVerifyError.textContent = "가입한 이메일 주소를 찾을 수 없어요. 잠시 후 다시 시도해 주세요.";
      return;
    }
    if (els.signupVerifyResendBtn) { els.signupVerifyResendBtn.disabled = true; els.signupVerifyResendBtn.textContent = "보내는 중…"; }
    sb.auth.resend({ type: "signup", email: email }).then(function (res) {
      if (els.signupVerifyResendBtn) { els.signupVerifyResendBtn.disabled = false; els.signupVerifyResendBtn.textContent = "인증 메일 다시 받기"; }
      if (res && res.error) {
        if (els.signupVerifyError) els.signupVerifyError.textContent = authErrorMessage(res.error);
        return;
      }
      var okMsg = "인증 메일을 다시 보냈어요. 메일함(스팸함 포함)을 확인해 주세요.";
      if (els.signupVerifyStatus) els.signupVerifyStatus.textContent = okMsg;
      toast(okMsg);
    });
  }

  /* 이메일 인증 완료 모달 — 3초 카운트다운 뒤 자동으로 홈(모달 닫힘)으로 돌아간다. */
  function updateEmailVerifiedCountdownText() {
    if (els.emailReturnCountdown) {
      els.emailReturnCountdown.textContent = emailVerifiedCountdownRemaining + "초 후 홈으로 이동합니다...";
    }
  }

  function stopEmailVerifiedCountdown() {
    emailVerifiedCountdownToken += 1;
    if (emailVerifiedCountdownTimer) {
      clearTimeout(emailVerifiedCountdownTimer);
      emailVerifiedCountdownTimer = null;
    }
    emailVerifiedCountdownRemaining = 0;
  }

  function finishEmailVerifiedGoHome() {
    stopEmailVerifiedCountdown();
    if (els.emailReturnModal && !els.emailReturnModal.hidden) closeModal(els.emailReturnModal, true);
    cleanAuthReturnUrl();
    try { if (typeof window.scrollTo === "function") window.scrollTo(0, 0); } catch (err) { /* 무시 */ }
  }

  function tickEmailVerifiedCountdown(token) {
    if (token !== emailVerifiedCountdownToken) return;
    emailVerifiedCountdownRemaining -= 1;
    if (emailVerifiedCountdownRemaining < 0) emailVerifiedCountdownRemaining = 0;
    updateEmailVerifiedCountdownText();
    if (emailVerifiedCountdownRemaining <= 0) {
      finishEmailVerifiedGoHome();
      return;
    }
    emailVerifiedCountdownTimer = setTimeout(function () { tickEmailVerifiedCountdown(token); }, 1000);
  }

  function startEmailVerifiedCountdown() {
    stopEmailVerifiedCountdown();
    var token = emailVerifiedCountdownToken;
    emailVerifiedCountdownRemaining = EMAIL_VERIFIED_COUNTDOWN_SECONDS;
    updateEmailVerifiedCountdownText();
    emailVerifiedCountdownTimer = setTimeout(function () { tickEmailVerifiedCountdown(token); }, 1000);
  }

  function openEmailReturnModal(kind, options) {
    if (!els.emailReturnModal) return;
    var opts = options || {};
    var verified = kind === "verified";
    state.emailReturnVerified = verified;
    if (opts.email) state.emailReturnEmail = String(opts.email);
    if (els.emailReturnMark) {
      els.emailReturnMark.textContent = verified ? "✓" : "!";
      if (els.emailReturnMark.classList) els.emailReturnMark.classList.toggle("is-error", !verified);
    }
    if (els.emailReturnTitle) els.emailReturnTitle.textContent = verified ? "이메일 인증이 완료됐어요!" : "인증 링크가 만료됐어요";
    if (els.emailReturnMessage) els.emailReturnMessage.textContent = verified ? EMAIL_VERIFIED_MSG : EMAIL_EXPIRED_MSG;
    if (els.emailVerifiedActions) els.emailVerifiedActions.hidden = !verified;
    if (els.emailResendForm) els.emailResendForm.hidden = verified;
    if (els.emailResendError) els.emailResendError.textContent = "";
    if (els.emailResendStatus) els.emailResendStatus.textContent = "";
    if (els.emailResendBtn) { els.emailResendBtn.disabled = false; els.emailResendBtn.textContent = "인증 메일 다시 받기"; }
    if (els.emailResendInput && opts.email) els.emailResendInput.value = String(opts.email);
    stopEmailVerifiedCountdown();
    if (els.emailReturnCountdown) els.emailReturnCountdown.textContent = "";
    openModal(els.emailReturnModal);
    if (verified) startEmailVerifiedCountdown();
  }

  function handleEmailVerifiedHomeClick() {
    finishEmailVerifiedGoHome();
  }

  function handleEmailVerifiedLoginClick() {
    stopEmailVerifiedCountdown();
    closeModal(els.emailReturnModal);
    if (state.user) {
      // setSession 으로 이미 로그인된 상태 — 쿠폰·계정을 바로 확인할 수 있게 마이페이지를 연다.
      openMyPage();
      return;
    }
    openAuth("login");
    if (state.emailReturnEmail && els.authEmail && !els.authEmail.value) els.authEmail.value = state.emailReturnEmail;
  }

  function submitEmailResend(event) {
    if (event) event.preventDefault();
    if (els.emailResendError) els.emailResendError.textContent = "";
    if (els.emailResendStatus) els.emailResendStatus.textContent = "";
    if (!MODE_HAS_AUTH()) {
      if (els.emailResendError) els.emailResendError.textContent = "지금은 인증 메일을 다시 보낼 수 없습니다. 잠시 후 다시 시도해 주세요.";
      return;
    }
    var email = String(els.emailResendInput && els.emailResendInput.value || "").trim();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      if (els.emailResendError) els.emailResendError.textContent = "이메일을 정확히 입력해 주세요.";
      if (els.emailResendInput) els.emailResendInput.focus({ preventScroll: true });
      return;
    }
    if (els.emailResendBtn) { els.emailResendBtn.disabled = true; els.emailResendBtn.textContent = "보내는 중…"; }
    sb.auth.resend({ type: "signup", email: email }).then(function (res) {
      if (els.emailResendBtn) { els.emailResendBtn.disabled = false; els.emailResendBtn.textContent = "인증 메일 다시 받기"; }
      if (res && res.error) {
        if (els.emailResendError) els.emailResendError.textContent = authErrorMessage(res.error);
        return;
      }
      var okMsg = "인증 메일을 다시 보냈어요. 메일함(스팸함 포함)을 확인해 주세요.";
      if (els.emailResendStatus) els.emailResendStatus.textContent = okMsg;
      toast(okMsg);
    });
  }

  function handleAuthTokenReturn(accessToken, refreshToken, isEmailSignup) {
    var fail = function () {
      cleanAuthReturnUrl();
      openEmailReturnModal("expired", {});
    };
    var succeed = function (session, user) {
      cleanAuthReturnUrl();
      var signedInUser = user || (session && session.user) || null;
      if (!signedInUser) {
        if (isEmailSignup) openEmailReturnModal("verified", {});
        else openEmailReturnModal("expired", {});
        return;
      }
      if (isEmailSignup) {
        applyUser(signedInUser);
        openEmailReturnModal("verified", { email: signedInUser.email || "" });
        return;
      }
      // Google OAuth 콜백: 방금 생성된 신규 계정이면 탈퇴 후 30일 재가입 제한을 먼저 확인한다.
      if (isFreshOAuthAccount(signedInUser) && signedInUser.email) {
        checkRejoinBlocked(signedInUser.email).then(function (info) {
          if (info && info.blocked) { handleBlockedOAuthRejoin(info); return; }
          state.pendingOAuthWelcome = true;
          applyUser(signedInUser);
        });
        return;
      }
      // Google OAuth 콜백: 프로필을 불러와 관리자면 대시보드 자동 진입, 신규면 누락 정보 안내
      state.pendingOAuthWelcome = true;
      applyUser(signedInUser);
    };
    try {
      sb.auth.setSession({ access_token: accessToken, refresh_token: refreshToken || "" }).then(function (res) {
        if (res && res.error) { fail(); return; }
        var data = res && res.data ? res.data : null;
        succeed(data && data.session, data && data.user);
      });
    } catch (err) {
      fail();
    }
  }

  function profileNeedsCompletion(profile) {
    var p = profile || {};
    var missing = [];
    if (!String(p.nickname || "").trim()) missing.push("닉네임");
    if (!String(p.phone || "").trim()) missing.push("휴대폰");
    if (!String(p.postal_code || "").trim() || !String(p.address || "").trim()) missing.push("주소");
    return missing;
  }

  function syncProfileCompletenessNotice() {
    if (!els.myProfileCompleteNotice) return;
    var missing = state.user ? profileNeedsCompletion(state.profile) : [];
    if (missing.length) {
      els.myProfileCompleteNotice.textContent = "회원 정보에 " + missing.join("·") + " 정보가 아직 없어요. 아래에서 입력하면 리뷰 작성과 주문이 더 편해져요.";
      els.myProfileCompleteNotice.hidden = false;
    } else {
      els.myProfileCompleteNotice.textContent = "";
      els.myProfileCompleteNotice.hidden = true;
    }
  }

  function maybeHandleOAuthWelcome() {
    if (!state.pendingOAuthWelcome) return;
    if (!state.user) { state.pendingOAuthWelcome = false; return; }
    state.pendingOAuthWelcome = false;
    if (isAdminUser()) {
      maybeEnterAdminDashboard();
      return;
    }
    var missing = profileNeedsCompletion(state.profile);
    if (missing.length) {
      openMyPage();
      syncProfileCompletenessNotice();
      toast("Google 계정으로 로그인했어요. " + missing.join("·") + " 정보를 확인해 주세요.");
    } else {
      toast("Google 계정으로 로그인했습니다.");
    }
  }

  function handleAuthReturn() {
    var hashParams = parseHashParams();
    var hashType = String(hashParams.type || "").toLowerCase();
    var queryType = String(queryParam("type") || "").toLowerCase();
    var type = hashType || queryType;
    var resetParam = queryParam("reset");
    var hashAccessToken = String(hashParams.access_token || "");
    var hashRefreshToken = String(hashParams.refresh_token || "");
    var code = queryParam("code");
    var tokenHash = String(hashParams.token_hash || queryParam("token_hash") || "");
    var hasProviderToken = !!(hashParams.provider_token || hashParams.provider_refresh_token);
    var hasError = !!(hashParams.error || hashParams.error_code || hashParams.error_description ||
      queryParam("error") || queryParam("error_code") || queryParam("error_description"));

    // 비밀번호 재설정 링크는 기존 흐름(새 비밀번호 모달)이 전담한다.
    if (resetParam === "1" || type === "recovery") {
      handlePasswordRecoveryReturn();
      return;
    }

    // 이메일 가입 확인 또는 Google OAuth 콜백 — 해시의 access_token 으로 세션을 복원한다.
    if (hashAccessToken && (type === "signup" || !type || hasProviderToken)) {
      var isEmailSignup = type === "signup" && !hasProviderToken;
      handleAuthTokenReturn(hashAccessToken, hashRefreshToken, isEmailSignup);
      return;
    }
    if (type === "signup" && (code || tokenHash)) {
      var finish = function (res) {
        if (res && res.error) { cleanAuthReturnUrl(); openEmailReturnModal("expired", {}); return; }
        var data = res && res.data ? res.data : null;
        var session = data && data.session ? data.session : (data && data.user ? data : null);
        cleanAuthReturnUrl();
        if (session && session.user) applyUser(session.user);
        openEmailReturnModal("verified", { email: (session && session.user && session.user.email) || "" });
      };
      try {
        if (code && typeof sb.auth.exchangeCodeForSession === "function") sb.auth.exchangeCodeForSession(code).then(finish);
        else if (tokenHash && typeof sb.auth.verifyOtp === "function") sb.auth.verifyOtp({ token_hash: tokenHash, type: "signup" }).then(finish);
        else finish(null);
      } catch (err) {
        cleanAuthReturnUrl();
        openEmailReturnModal("expired", {});
      }
      return;
    }

    // 인증 링크 만료·이미 사용·접근 거부 등 오류 복귀 — 쉬운 안내 + 인증 메일 다시 받기
    if (hasError) {
      cleanAuthReturnUrl();
      openEmailReturnModal("expired", {});
      return;
    }
    if (type === "signup" || hashParams.error_code === "otp_expired") {
      cleanAuthReturnUrl();
      openEmailReturnModal("expired", {});
    }
  }

  function applyUser(user) {
    var prevId = state.user && state.user.id ? String(state.user.id) : "";
    var nextId = user && user.id ? String(user.id) : "";
    if (prevId !== nextId) {
      state.adminAutoEntryDone = false;
      state.admin2faPromptPending = false;
      // 다른 계정으로 바뀌면 이전 계정의 주문서·장바구니 잔여 값을 남기지 않는다.
      if (prevId && nextId) clearPersonalOrderFormState();
    }
    state.user = user || null;
    if (!state.user) {
      state.profile = null;
      resetAdminDashboardState();
    }
    syncAuthUi();
    setReviewFormState();
    if (state.user) {
      state.orders = [];
      state.ordersLoaded = false;
      loadProfile();
      loadAddresses();
      loadOrderHistory();
    } else {
      state.addresses = [];
      renderAddressList();
    }
  }

  function afterAuthSuccess() {
    var next = state.afterAuth;
    state.afterAuth = "";
    if (next === "checkout") {
      if (!state.cart.length) { toast("장바구니가 비어 있습니다."); return; }
      openCheckout(true);
    } else if (next === "mypage") {
      openMyPage();
    } else if (next === "cs") {
      // CS 버튼으로 로그인한 경우: 누르려던 주문을 그대로 선택한 채 문의 모달을 연다.
      openCs({ resume: true });
    }
  }

  function syncAuthUi() {
    var label = "로그인";
    if (state.user) {
      var name = (state.profile && state.profile.name) || "";
      if (!name) name = String(state.user.email || "").split("@")[0];
      label = name || "마이페이지";
    }
    if (els.accountLabel) els.accountLabel.textContent = label;
    if (els.accountButton) {
      els.accountButton.classList.toggle("is-member", !!state.user);
      els.accountButton.setAttribute("aria-label", state.user ? "마이페이지 열기" : "로그인");
    }
    syncAdminUi();
    syncGuestBuyHint();
  }

  function isAdminUser() {
    return !!(state.user && state.profile && state.profile.role === "admin");
  }

  // 관리자(profile.role === 'admin')에게만 헤더의 '대시보드' 버튼과 마이페이지 관리자 섹션을 노출한다.
  function syncAdminUi() {
    var show = isAdminUser();
    if (els.adminDashboardButton) els.adminDashboardButton.hidden = !show;
    if (els.myAdminSection) els.myAdminSection.hidden = !show;
    if (!show) {
      if (els.adminDashboardView && !els.adminDashboardView.hidden) closeModal(els.adminDashboardView, true);
      if (els.admin2faModal && !els.admin2faModal.hidden) closeModal(els.admin2faModal, true);
    }
  }

  function resetAdminDashboardState() {
    state.adminDashTab = "orders";
    state.adminTraffic = null;
    state.adminTrafficLoaded = false;
    state.adminTrafficLoading = false;
    state.adminTrafficErrorText = "";
    state.adminReceivedCount = null;
    state.adminSummaryOrders = null;
    state.adminAutoEntryDone = false;
    state.admin2faResume = "";
    state.admin2faPromptPending = false;
    if (els.adminTrafficError) els.adminTrafficError.textContent = "";
    if (els.adminTrafficLoading) els.adminTrafficLoading.hidden = true;
    ["adminTrafficFunnel24h", "adminTrafficFunnel7d", "adminTrafficAdmin24h", "adminTrafficAdmin7d",
      "adminTrafficTopProducts24h", "adminTrafficTopProducts7d"].forEach(function (id) {
      if (els[id]) els[id].innerHTML = "";
    });
    if (els.adminTrafficCfValues) els.adminTrafficCfValues.textContent = "-";
    ["adminSummaryVisits", "adminSummaryClicks", "adminSummaryCarts", "adminSummaryCheckouts", "adminSummaryPaid", "adminSummaryInquiries"].forEach(function (id) {
      if (els[id]) els[id].textContent = "-";
    });
    ["adminSummaryVisitsAdmin", "adminSummaryClicksAdmin", "adminSummaryCartsAdmin", "adminSummaryCheckoutsAdmin"].forEach(function (id) {
      if (els[id]) els[id].textContent = "관리자 별도 -";
    });
    if (els.adminSummaryInquiriesSub) els.adminSummaryInquiriesSub.textContent = "접수 상태 문의";
  }

  /* 로그아웃·회원 탈퇴 시 개인정보·주문서 잔여 값 완전 초기화 —                  */
  /* DOM input.value 와 state 를 함께 비워 다른 계정으로 재로그인해도 남지 않게 한다. */
  function clearPersonalOrderFormState() {
    ["customerName", "customerPhone", "customerPostalCode", "customerAddress", "customerAddressDetail", "customerRequest",
      "guestName", "guestPhone", "guestEmail", "guestPassword", "depositorName"].forEach(function (id) {
      if (els[id]) els[id].value = "";
    });
    ["guestAgreeTerms", "guestAgreePrivacy", "agreePolicy", "saveAddressOnOrder", "sameAsGuest",
      "agreeTerms", "agreePrivacy", "authAgreeTerms", "authAgreePrivacy", "authAgreeMarketing"].forEach(function (id) {
      if (els[id]) els[id].checked = false;
    });
    ["authEmail", "authPassword", "authPasswordConfirm", "authName", "authNickname", "authReferralCode", "authPhone",
      "authPostalCode", "authAddress", "authAddressDetail", "forgotEmail", "emailResendInput"].forEach(function (id) {
      if (els[id]) els[id].value = "";
    });
    ["profileName", "myNicknameInput", "profilePhone", "newPassword", "newPasswordConfirm",
      "addressLabel", "addressRecipient", "addressPhone", "addressPostalCode", "addressLine", "addressDetail"].forEach(function (id) {
      if (els[id]) els[id].value = "";
    });
    ["customerPostalHint", "authPostalHint", "addressPostalHint", "postcodeNote", "authPostcodeNote", "addressPostcodeNote",
      "checkoutAddressPicker", "saveAddressOnOrderField", "sameAsGuestField"].forEach(function (id) {
      if (els[id]) els[id].hidden = true;
    });
    if (els.customerName) els.customerName.readOnly = false;
    if (els.customerPhone) els.customerPhone.readOnly = false;
    if (els.checkoutAddressList) els.checkoutAddressList.innerHTML = "";
    if (els.checkoutCoupon) els.checkoutCoupon.value = "";
    if (els.checkoutCouponBox) els.checkoutCouponBox.hidden = true;
    if (els.guestCheckoutError) els.guestCheckoutError.textContent = "";
    if (els.checkoutShippingNotice) els.checkoutShippingNotice.textContent = "";
    if (els.authError) els.authError.textContent = "";
    if (els.authVerifyBox) els.authVerifyBox.hidden = true;
    if (els.myAccountEmail) els.myAccountEmail.textContent = "";
    if (els.myProfileCompleteNotice) { els.myProfileCompleteNotice.textContent = ""; els.myProfileCompleteNotice.hidden = true; }
    ["customerName", "customerPhone", "customerPostalCode", "customerAddress", "customerAddressDetail",
      "depositorName", "agreePolicy", "shipping", "guestName", "guestPhone", "guestEmail", "guestPassword",
      "guestAgreeTerms", "guestAgreePrivacy"].forEach(function (name) { setFieldError(name, ""); });
    state.checkoutAddressChoice = "manual";
    state.checkoutCouponChoice = "";
    state.checkoutGuest = false;
    state.sameAsGuest = false;
    state.postalExampleAcknowledged = false;
    state.authPostalExampleAcknowledged = false;
    state.addressPostalExampleAcknowledged = false;
    state.emailReturnVerified = false;
    state.emailReturnEmail = "";
    state.signupVerifyEmail = "";
    state.pendingOAuthWelcome = false;
    setCheckoutAddressLocked(false);
    // 이 기기에 남는 장바구니·주문 임시 저장(이름·연락처·주소 포함)도 함께 비운다.
    state.cart = [];
    safeRemove(CART_KEY);
    safeRemove(ORDER_KEY);
    safeRemove(PENDING_KEY);
    safeRemove(REVIEWED_KEY);
    renderCart();
    updateCartUi();
  }

  function signOut() {
    if (!MODE_HAS_AUTH()) return;
    sb.auth.signOut().then(function () {
      state.user = null;
      state.profile = null;
      state.addresses = [];
      state.checkoutAddressChoice = "manual";
      state.coupons = [];
      state.checkoutCouponChoice = "";
      state.orders = [];
      state.ordersLoaded = false;
      clearPersonalOrderFormState();
      renderMyCoupons();
      renderMyReferralCode();
      if (els.myMarketingAgreed) els.myMarketingAgreed.checked = false;
      if (els.myMarketingAgreedAt) els.myMarketingAgreedAt.textContent = "";
      if (els.marketingStatus) els.marketingStatus.textContent = "";
      syncAuthUi();
      setReviewFormState();
      if (els.myOrdersList) els.myOrdersList.innerHTML = "";
      if (els.myOrdersEmpty) els.myOrdersEmpty.hidden = false;
      renderAddressList();
      closeAddressForm();
      clearCsState();
      resetAdminCsState();
      resetAdminOrdersState();
      resetAdminDashboardState();
      resetWithdrawUi();
      clearAdmin2faToken();
      state.admin2faResume = "";
      state.admin2faPromptPending = false;
      closeModal(els.admin2faModal, true);
      closeModal(els.adminDashboardView, true);
      closeModal(els.csModal, true);
      closeModal(els.myPageModal, true);
      closeModal(els.checkoutModal, true);
      toast("로그아웃했습니다.");
      renderReviews();
    });
  }

  /* ------------------------------------------------------------------ */
  /* 회원 탈퇴 (마이페이지 맨 아래)                                        */
  /* ------------------------------------------------------------------ */

  function resetWithdrawUi() {
    if (els.withdrawConfirmBox) els.withdrawConfirmBox.hidden = true;
    if (els.withdrawBtn) els.withdrawBtn.disabled = false;
    if (els.withdrawAgree) els.withdrawAgree.checked = false;
    if (els.withdrawError) els.withdrawError.textContent = "";
    if (els.withdrawConfirmBtn) {
      els.withdrawConfirmBtn.disabled = false;
      els.withdrawConfirmBtn.textContent = "탈퇴 확정";
    }
  }

  function openWithdrawConfirm() {
    if (!MODE_HAS_AUTH() || !state.user) { openAuth("login", "mypage"); return; }
    if (els.withdrawAgree) els.withdrawAgree.checked = false;
    if (els.withdrawError) els.withdrawError.textContent = "";
    if (els.withdrawConfirmBox) els.withdrawConfirmBox.hidden = false;
  }

  function closeWithdrawConfirm() {
    resetWithdrawUi();
  }

  function clearMemberStateAfterWithdrawal() {
    state.user = null;
    state.profile = null;
    state.addresses = [];
    state.checkoutAddressChoice = "manual";
    state.coupons = [];
    state.checkoutCouponChoice = "";
    state.orders = [];
    state.ordersLoaded = false;
    state.csInquiries = [];
    state.orderCancelling = "";
    clearPersonalOrderFormState();
    renderMyCoupons();
    renderMyReferralCode();
    if (els.myMarketingAgreed) els.myMarketingAgreed.checked = false;
    if (els.myMarketingAgreedAt) els.myMarketingAgreedAt.textContent = "";
    if (els.marketingStatus) els.marketingStatus.textContent = "";
    syncAuthUi();
    setReviewFormState();
    if (els.myOrdersList) els.myOrdersList.innerHTML = "";
    if (els.myOrdersEmpty) els.myOrdersEmpty.hidden = false;
    renderAddressList();
    closeAddressForm();
    clearCsState();
    resetAdminCsState();
    resetAdminOrdersState();
    resetAdminDashboardState();
    resetWithdrawUi();
    clearAdmin2faToken();
    state.admin2faResume = "";
    state.admin2faPromptPending = false;
    if (els.myAccountEmail) els.myAccountEmail.textContent = "";
    closeModal(els.admin2faModal, true);
    closeModal(els.adminDashboardView, true);
    closeModal(els.csModal, true);
    closeModal(els.myPageModal, true);
    closeModal(els.checkoutModal, true);
    renderReviews();
    toast("회원 탈퇴가 완료되었습니다.");
  }

  function confirmWithdraw() {
    if (!MODE_HAS_AUTH() || !state.user) { openAuth("login", "mypage"); return; }
    if (!els.withdrawAgree || !els.withdrawAgree.checked) {
      if (els.withdrawError) els.withdrawError.textContent = "탈퇴 내용을 확인하고 동의에 체크해 주세요.";
      return;
    }
    if (els.withdrawError) els.withdrawError.textContent = "";
    if (els.withdrawConfirmBtn) {
      els.withdrawConfirmBtn.disabled = true;
      els.withdrawConfirmBtn.textContent = "탈퇴 처리 중…";
    }
    // 1) 비공개 버킷 cs-photos 의 본인 폴더 사진을 Storage API 로 먼저 파기(RLS: cs_photos_delete_own)
    //    실패해도 2) 탈퇴 RPC 가 이어서 진행된다 — RPC 안에서도 storage.objects 메타데이터를 정리한다.
    purgeMyCsPhotos(function () {
      sb.rpc("delete_my_account").then(function (res) {
        if (res && res.error) {
          if (els.withdrawConfirmBtn) {
            els.withdrawConfirmBtn.disabled = false;
            els.withdrawConfirmBtn.textContent = "탈퇴 확정";
          }
          if (els.withdrawError) {
            els.withdrawError.textContent = "회원 탈퇴를 처리하지 못했습니다. " + (res.error.message || "잠시 후 다시 시도해 주세요.");
          }
          return;
        }
        var finish = function () { clearMemberStateAfterWithdrawal(); };
        if (sb && sb.auth && typeof sb.auth.signOut === "function") {
          sb.auth.signOut().then(finish, finish);
        } else {
          finish();
        }
      });
    });
  }

  function purgeMyCsPhotos(done) {
    var finished = false;
    var finish = function () { if (!finished) { finished = true; done(); } };
    if (!csStorage() || !state.user) { finish(); return; }
    var uid = String(state.user.id);
    var purgeBucket = function (bucketId, next) {
      var bucket = csStorage().from(bucketId);
      if (!bucket || typeof bucket.list !== "function" || typeof bucket.remove !== "function") { next(); return; }
      try {
        var listing = bucket.list(uid, { limit: 100 });
        if (!listing || typeof listing.then !== "function") { next(); return; }
        listing.then(function (res) {
          var files = (res && !res.error && res.data) ? res.data : [];
          var paths = files.filter(function (f) { return f && f.name; }).map(function (f) { return uid + "/" + f.name; });
          if (!paths.length) { next(); return; }
          bucket.remove(paths).then(next, next);
        }, next);
      } catch (err) { next(); }
    };
    // 비공개 CS 사진(cs-photos) → 리뷰 사진(review-photos) 본인 폴더 순서로 파기한다.
    purgeBucket("cs-photos", function () {
      purgeBucket(REVIEW_PHOTO_BUCKET, finish);
    });
  }

  function restoreSession() {
    if (!MODE_HAS_AUTH()) {
      syncAuthUi();
      return;
    }
    sb.auth.getSession().then(function (res) {
      var session = res && res.data ? res.data.session : null;
      if (session && session.user) applyUser(session.user);
      else { state.user = null; syncAuthUi(); setReviewFormState(); }
    });

    if (sb.auth.onAuthStateChange) {
      sb.auth.onAuthStateChange(function (event, session) {
        if (event === "SIGNED_OUT") {
          state.user = null; state.profile = null; state.addresses = []; state.orders = []; state.ordersLoaded = false;
          state.coupons = []; state.checkoutCouponChoice = "";
          state.checkoutAddressChoice = "manual";
          clearPersonalOrderFormState();
          resetAdminCsState();
          resetAdminOrdersState();
          resetAdminDashboardState();
          clearAdmin2faToken();
          state.admin2faResume = "";
          state.admin2faPromptPending = false;
          closeModal(els.admin2faModal, true);
          closeModal(els.adminDashboardView, true);
          closeModal(els.checkoutModal, true);
          syncAuthUi(); setReviewFormState(); renderReviews(); renderAddressList(); renderMyCoupons();
          closeAddressForm(); clearCsState(); resetWithdrawUi();
        } else if (session && session.user) {
          applyUser(session.user);
        }
      });
    }
  }

  /* ------------------------------------------------------------------ */
  /* 마이페이지                                                           */
  /* ------------------------------------------------------------------ */

  function openMyPage() {
    if (!MEMBER_MODE) { openAuth("login"); return; }
    if (!state.user) { openAuth("login", "mypage"); return; }
    if (els.myAccountEmail) els.myAccountEmail.textContent = state.user.email || "";
    if (els.marketingStatus) els.marketingStatus.textContent = "";
    syncAdminUi();
    fillProfileForm(state.profile || {});
    renderAddressList();
    renderMyReferralCode();
    renderMyCoupons();
    resetWithdrawUi();
    syncProfileCompletenessNotice();
    openModal(els.myPageModal);
    loadOrderHistory();
    loadAddresses();
    loadCoupons();
    if (!state.profile) loadProfile();
  }

  function loadProfile() {
    if (!MODE_HAS_AUTH() || !state.user) return;
    sb.from("profiles").select("*").eq("id", state.user.id).maybeSingle().then(function (res) {
      if (res && !res.error && res.data) {
        state.profile = res.data;
      } else {
        state.profile = state.profile || null;
      }
      syncAuthUi();
      fillProfileForm(state.profile || {});
      prefillCheckoutFromProfile();
      updateReviewNicknameHint();
      renderMyReferralCode();
      syncProfileCompletenessNotice();
      maybeEnterAdminDashboard();
      maybeHandleOAuthWelcome();
    });
  }

  /* 마이페이지 — 내 추천인 코드 · 보유 쿠폰 */
  function couponExpired(coupon) {
    if (!coupon || !coupon.expires_at) return false;
    var t = new Date(coupon.expires_at).getTime();
    if (isNaN(t)) return false;
    return t <= Date.now();
  }

  function renderMyReferralCode() {
    if (!els.myReferralCode) return;
    var code = (state.profile && state.profile.referral_code) || "";
    els.myReferralCode.textContent = code || "-";
  }

  function copyMyReferralCode() {
    var code = (state.profile && state.profile.referral_code) || "";
    if (!code) { toast("추천인 코드를 불러오는 중입니다. 잠시 후 다시 시도해 주세요."); return; }
    copyText(code, "추천인 코드를 복사했습니다.");
  }

  function renderMyCoupons() {
    if (!els.myCouponsList) return;
    var list = state.coupons || [];
    if (els.myCouponsLoading) els.myCouponsLoading.hidden = true;
    if (!list.length) {
      els.myCouponsList.innerHTML = "";
      if (els.myCouponsEmpty) els.myCouponsEmpty.hidden = false;
      return;
    }
    if (els.myCouponsEmpty) els.myCouponsEmpty.hidden = true;
    els.myCouponsList.innerHTML = list.map(function (coupon) {
      var expired = couponExpired(coupon);
      var available = coupon.status === "available" && !expired;
      var badge = available ? "사용 가능" : (coupon.status === "used" ? "사용 완료" : "기간 만료");
      var discount = Number(coupon.discount_amount) || COUPON_DISCOUNT;
      var minOrder = Number(coupon.min_order_amount) || COUPON_MIN_ORDER;
      var title = coupon.title || (coupon.kind === "delay_compensation" ? ("출고 지연 보상 " + won(discount) + " 할인 쿠폰") : (coupon.kind === "review_reward" ? ("리뷰 감사 " + won(discount) + " 할인 쿠폰") : "1,000원 할인 쿠폰"));
      return (
        '<li class="coupon-card' + (available ? "" : " is-inactive") + '" data-coupon-id="' + escapeHtml(coupon.id) + '">' +
          '<div class="coupon-card-head">' +
            '<strong>' + escapeHtml(title) + '</strong>' +
            '<span class="coupon-badge' + (available ? "" : " is-off") + '">' + badge + '</span>' +
          '</div>' +
          '<p class="coupon-card-desc">' + won(discount) + ' 할인 · ' + won(minOrder) + ' 이상 주문 시 사용 가능</p>' +
          '<p class="coupon-card-meta">' + (coupon.expires_at ? ("사용 기한 " + formatDate(coupon.expires_at) + "까지") : "사용 기한 없음") + '</p>' +
        '</li>'
      );
    }).join("");
  }

  function loadCoupons(callback) {
    if (!MODE_HAS_AUTH() || !state.user) {
      state.coupons = [];
      renderMyCoupons();
      if (typeof callback === "function") callback();
      return;
    }
    sb.from("coupons").select("*").eq("user_id", state.user.id).order("created_at", { ascending: false }).then(function (res) {
      if (res && !res.error && Array.isArray(res.data)) state.coupons = res.data;
      else state.coupons = [];
      renderMyCoupons();
      if (typeof callback === "function") callback();
    });
  }

  function fillProfileForm(profile) {
    if (!els.profileName) return;
    els.profileName.value = profile.name || "";
    if (els.myNicknameInput) els.myNicknameInput.value = profile.nickname || "";
    if (els.profilePhone) els.profilePhone.value = profile.phone || "";
    if (els.myMarketingAgreed) els.myMarketingAgreed.checked = !!profile.marketing_agreed;
    renderMarketingAgreedHint(profile);
  }

  /* 마이페이지 — 마케팅 활용 및 광고성 정보 수신 동의(선택) */
  function formatMarketingAgreedAt(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    function pad(n) { return n < 10 ? "0" + n : String(n); }
    return d.getFullYear() + "." + pad(d.getMonth() + 1) + "." + pad(d.getDate()) +
      " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
  }

  function marketingAgreedHintText(profile) {
    if (profile && profile.marketing_agreed) {
      var when = formatMarketingAgreedAt(profile.marketing_agreed_at);
      return when
        ? "마케팅 정보 수신에 동의했습니다. (동의 시각: " + when + ")"
        : "마케팅 정보 수신에 동의했습니다.";
    }
    return "현재 마케팅 정보 수신에 동의하지 않았습니다. 동의하지 않아도 서비스 이용에는 제한이 없습니다.";
  }

  function renderMarketingAgreedHint(profile) {
    if (els.myMarketingAgreedAt) els.myMarketingAgreedAt.textContent = marketingAgreedHintText(profile);
  }

  function prefillCheckoutFromProfile() {
    if (!state.profile || !els.customerName) return;
    if (!els.customerName.value && state.profile.name) els.customerName.value = state.profile.name;
    if (!els.customerPhone.value && state.profile.phone) els.customerPhone.value = state.profile.phone;
    if (!els.customerPostalCode.value && state.profile.postal_code) els.customerPostalCode.value = state.profile.postal_code;
    if (!els.customerAddress.value && state.profile.address) els.customerAddress.value = state.profile.address;
    if (!els.customerAddressDetail.value && state.profile.address_detail) els.customerAddressDetail.value = state.profile.address_detail;
    if (els.checkoutTotal) updateCheckoutTotals();
  }

  function setStatusMessage(id, message) {
    var el = $(id);
    if (el) el.textContent = message || "";
  }

  // 회원 정보(이름·닉네임·휴대폰)와 마케팅 정보 수신 동의를 '회원 정보 저장' 한 번으로 함께 저장한다.
  // 마케팅 동의 시각은 새로 동의할 때만 현재 시각으로 갱신하고, 같은 상태로 다시 저장하면 기존 시각을 유지한다.
  function saveProfile(event) {
    if (event) event.preventDefault();
    if (!MODE_HAS_AUTH() || !state.user) { openAuth("login"); return; }

    var name = String(els.profileName.value || "").trim();
    var nickname = String(els.myNicknameInput && els.myNicknameInput.value || "").trim();
    var phone = String(els.profilePhone.value || "").trim();

    if (name && name.length < 2) {
      setStatusMessage("profileStatus", "이름을 2자 이상 입력해 주세요.");
      return;
    }
    if (nickname && (nicknameLength(nickname) < 2 || nicknameLength(nickname) > 20)) {
      setStatusMessage("profileStatus", "닉네임은 2~20자로 입력해 주세요.");
      return;
    }
    if (phone && !/^01[016789]-?\d{3,4}-?\d{4}$/.test(phone.replace(/\s/g, ""))) {
      setStatusMessage("profileStatus", "휴대폰 번호 형식으로 입력해 주세요.");
      return;
    }

    var prevProfile = state.profile || {};
    var prevAgreed = !!prevProfile.marketing_agreed;
    var marketingAgreed = !!(els.myMarketingAgreed && els.myMarketingAgreed.checked);
    var marketingAgreedAt = marketingAgreed
      ? (prevAgreed && prevProfile.marketing_agreed_at ? prevProfile.marketing_agreed_at : new Date().toISOString())
      : null;
    var marketingChanged = marketingAgreed !== prevAgreed;

    setStatusMessage("profileStatus", "");
    if (els.marketingStatus) els.marketingStatus.textContent = "";
    if (els.profileSaveBtn) { els.profileSaveBtn.disabled = true; els.profileSaveBtn.textContent = "저장 중…"; }

    var prevNickname = prevProfile.nickname || "";

    // profiles 는 회원(authenticated)의 UPDATE/INSERT 권한이 일부 컬럼(name·nickname·phone·postal_code·address·
    // address_detail·marketing_agreed·marketing_agreed_at, INSERT 는 여기에 id 만)으로 제한돼 있다.
    // upsert 는 ON CONFLICT (id) DO UPDATE 에서 id 를 다시 쓰려 해 'permission denied for table profiles' 가 나므로
    // 먼저 본인 행을 update 하고, 행이 없는 극히 예외적인 경우에만 허용 컬럼으로 insert 한다.
    var profileFields = {
      name: name || null,
      nickname: nickname || null,
      phone: phone || null,
      marketing_agreed: marketingAgreed,
      marketing_agreed_at: marketingAgreedAt
    };

    function finishProfileSave(res) {
      if (els.profileSaveBtn) { els.profileSaveBtn.disabled = false; els.profileSaveBtn.textContent = "회원 정보 저장"; }
      if (res && res.error) {
        setStatusMessage("profileStatus", "저장하지 못했습니다. " + (res.error.message || ""));
        return;
      }
      state.profile = Object.assign({}, state.profile || {}, {
        id: state.user.id, name: name, nickname: nickname || null, phone: phone,
        marketing_agreed: marketingAgreed, marketing_agreed_at: marketingAgreedAt
      });
      renderMarketingAgreedHint(state.profile);
      if (els.marketingStatus) {
        els.marketingStatus.textContent = !marketingChanged ? ""
          : (marketingAgreed
            ? "마케팅 정보 수신에 동의했습니다."
            : "마케팅 정보 수신 동의를 철회했습니다. 서비스 이용에는 제한이 없습니다.");
      }
      syncAuthUi();
      updateReviewNicknameHint();
      if (nickname && nickname !== prevNickname) syncMyReviewNames(nickname);
      toast("회원 정보를 저장했습니다.");
    }

    sb.from("profiles")
      .update(profileFields)
      .eq("id", state.user.id)
      .select("id")
      .maybeSingle()
      .then(function (res) {
        if (res && res.error) { finishProfileSave(res); return; }
        if (res && res.data) { finishProfileSave(res); return; }
        // 프로필 행이 없는 극히 예외적인 경우에만 insert (id 는 본인 user id, 나머지는 허용된 컬럼만)
        sb.from("profiles")
          .insert({
            id: state.user.id,
            name: profileFields.name,
            nickname: profileFields.nickname,
            phone: profileFields.phone,
            marketing_agreed: profileFields.marketing_agreed,
            marketing_agreed_at: profileFields.marketing_agreed_at
          })
          .select("id")
          .maybeSingle()
          .then(finishProfileSave);
      });
  }

  // 닉네임을 바꾸면 이미 쓴 리뷰의 표시 이름도 같은 값으로 맞춘다(실패해도 회원 정보 저장은 그대로 둔다).
  function syncMyReviewNames(nickname) {
    if (!MODE_HAS_AUTH() || !state.user) return;
    sb.from("reviews")
      .update({ author_name: maskNickname(nickname) })
      .eq("user_id", state.user.id)
      .then(function (res) {
        if (res && res.error) {
          if (window.console) console.warn("[오늘의과일] 리뷰 작성자명 갱신을 건너뒀습니다:", res.error);
          return;
        }
        if (state.activeProductId) loadReviews(state.activeProductId);
      });
  }

  /* ------------------------------------------------------------------ */
  /* 배송지 관리 (다중 배송지 · 기본 배송지)                                */
  /* ------------------------------------------------------------------ */

  function normalizeAddresses(rows) {
    var list = (rows || []).filter(function (a) { return a && a.id; }).slice();
    list.sort(function (a, b) {
      if (!!b.is_default !== !!a.is_default) return b.is_default ? 1 : -1;
      return String(a.created_at || "").localeCompare(String(b.created_at || ""));
    });
    // 서버가 기본 배송지를 비워 두었더라도 화면에서는 첫 배송지를 기본으로 보여 준다.
    if (list.length && !list.some(function (a) { return a.is_default; })) list[0].is_default = true;
    return list;
  }

  function findAddress(id) {
    for (var i = 0; i < state.addresses.length; i++) {
      if (String(state.addresses[i].id) === String(id)) return state.addresses[i];
    }
    return null;
  }

  function addressLineText(addr) {
    var line = "(" + (addr.postal_code || "") + ") " + (addr.address || "");
    if (addr.address_detail) line += " " + addr.address_detail;
    return line;
  }

  function loadAddresses(callback) {
    if (!MODE_HAS_AUTH() || !state.user) {
      state.addresses = [];
      renderAddressList();
      if (typeof callback === "function") callback();
      return;
    }
    if (els.addressLoading) els.addressLoading.hidden = false;
    sb.from("addresses")
      .select("*")
      .eq("user_id", state.user.id)
      .order("is_default", { ascending: false })
      .order("created_at", { ascending: true })
      .then(function (res) {
        if (els.addressLoading) els.addressLoading.hidden = true;
        if (res && !res.error && res.data) {
          state.addresses = normalizeAddresses(res.data);
        } else if (res && res.error) {
          if (window.console) console.warn("[오늘의과일] 배송지 조회 실패:", res.error);
        }
        renderAddressList();
        if (state.checkoutAddressChoice !== "manual") {
          if (!findAddress(state.checkoutAddressChoice) && state.addresses.length) {
            state.checkoutAddressChoice = state.addresses[0].id;
          }
        }
        if (typeof callback === "function") callback();
      });
  }

  function renderAddressList() {
    if (!els.addressList) return;
    var list = state.addresses || [];
    if (els.addressEmpty) els.addressEmpty.hidden = list.length > 0;
    els.addressList.innerHTML = list.map(function (addr) {
      var isDefault = !!addr.is_default;
      return (
        '<li class="address-card' + (isDefault ? " is-default" : "") + '" data-address-id="' + escapeHtml(addr.id) + '">' +
          '<div class="address-card-head">' +
            '<strong class="address-label">' + escapeHtml(addr.label || "배송지") + "</strong>" +
            (isDefault ? '<span class="address-default-badge">기본 배송지</span>' : "") +
          "</div>" +
          '<p class="address-recipient">' + escapeHtml(addr.recipient_name || "") + " · " + escapeHtml(addr.recipient_phone || "") + "</p>" +
          '<p class="address-line">' + escapeHtml(addressLineText(addr)) + "</p>" +
          '<div class="address-actions">' +
            (isDefault ? "" : '<button type="button" class="btn btn-ghost btn-compact" data-address-action="default" data-address-id="' + escapeHtml(addr.id) + '">기본 배송지로 설정</button>') +
            '<button type="button" class="btn btn-ghost btn-compact address-delete" data-address-action="delete" data-address-id="' + escapeHtml(addr.id) + '">삭제</button>' +
          "</div>" +
        "</li>"
      );
    }).join("");
  }

  function openAddressForm() {
    if (!els.addressForm) return;
    els.addressForm.hidden = false;
    setStatusMessage("addressFormError", "");
    state.addressPostalExampleAcknowledged = false;
    if (els.addressPostalHint) els.addressPostalHint.hidden = true;
    loadPostcodeSdk();
    if (!els.addressRecipient.value && state.profile && state.profile.name) els.addressRecipient.value = state.profile.name;
    if (!els.addressPhone.value && state.profile && state.profile.phone) els.addressPhone.value = state.profile.phone;
    if (els.addressLabel) els.addressLabel.focus({ preventScroll: true });
  }

  function resetAddressForm() {
    ["addressLabel", "addressRecipient", "addressPhone", "addressPostalCode", "addressLine", "addressDetail"].forEach(function (id) {
      if (els[id]) els[id].value = "";
    });
    if (els.addressDefault) els.addressDefault.checked = false;
    if (els.addressPostcodeNote) els.addressPostcodeNote.hidden = true;
    if (els.addressPostalHint) els.addressPostalHint.hidden = true;
    state.addressPostalExampleAcknowledged = false;
    setStatusMessage("addressFormError", "");
  }

  function closeAddressForm() {
    if (els.addressForm) els.addressForm.hidden = true;
    resetAddressForm();
  }

  function submitAddress(event) {
    if (event) event.preventDefault();
    if (!MODE_HAS_AUTH() || !state.user) { openAuth("login"); return; }

    var label = String(els.addressLabel.value || "").trim() || "배송지";
    var recipient = String(els.addressRecipient.value || "").trim();
    var phone = String(els.addressPhone.value || "").trim();
    var postal = digitsOnly(els.addressPostalCode.value).slice(0, 5);
    var address = String(els.addressLine.value || "").trim();
    var detail = String(els.addressDetail.value || "").trim();
    var isDefault = !!(els.addressDefault && els.addressDefault.checked);

    if (recipient.length < 2) { setStatusMessage("addressFormError", "받는 분 이름을 2자 이상 입력해 주세요."); return; }
    if (!/^01[016789]-?\d{3,4}-?\d{4}$/.test(phone.replace(/\s/g, ""))) {
      setStatusMessage("addressFormError", "연락처를 휴대폰 번호 형식으로 입력해 주세요. (예: 010-1234-5678)"); return;
    }
    if (!/^\d{5}$/.test(postal)) { setStatusMessage("addressFormError", "우편번호 5자리를 입력해 주세요."); return; }
    if (address.length < 5) { setStatusMessage("addressFormError", "주소를 입력해 주세요."); return; }

    setStatusMessage("addressFormError", "");
    if (els.addressSaveBtn) { els.addressSaveBtn.disabled = true; els.addressSaveBtn.textContent = "저장 중…"; }

    sb.from("addresses")
      .insert({
        user_id: state.user.id,
        label: label,
        recipient_name: recipient,
        recipient_phone: phone,
        postal_code: postal,
        address: address,
        address_detail: detail,
        is_default: isDefault
      })
      .select()
      .then(function (res) {
        if (els.addressSaveBtn) { els.addressSaveBtn.disabled = false; els.addressSaveBtn.textContent = "배송지 저장"; }
        if (res && res.error) {
          setStatusMessage("addressFormError", "배송지를 저장하지 못했습니다. " + (res.error.message || ""));
          return;
        }
        closeAddressForm();
        toast("배송지를 추가했습니다.");
        loadAddresses();
      });
  }

  function setDefaultAddress(id) {
    if (!MODE_HAS_AUTH() || !state.user) return;
    sb.rpc("set_default_address", { p_address_id: id }).then(function (res) {
      if (res && res.error) {
        toast("기본 배송지를 바꾸지 못했습니다. " + (res.error.message || ""));
        return;
      }
      state.addresses.forEach(function (a) { a.is_default = String(a.id) === String(id); });
      state.addresses = normalizeAddresses(state.addresses);
      renderAddressList();
      toast("기본 배송지로 설정했습니다.");
      loadAddresses();
    });
  }

  function deleteAddress(id) {
    if (!MODE_HAS_AUTH() || !state.user) return;
    if (window.confirm && !window.confirm("이 배송지를 삭제할까요?")) return;
    sb.from("addresses")
      .delete()
      .eq("id", id)
      .eq("user_id", state.user.id)
      .then(function (res) {
        if (res && res.error) {
          toast("배송지를 삭제하지 못했습니다. " + (res.error.message || ""));
          return;
        }
        state.addresses = state.addresses.filter(function (a) { return String(a.id) !== String(id); });
        if (state.addresses.length && !state.addresses.some(function (a) { return a.is_default; })) {
          state.addresses[0].is_default = true;
        }
        if (String(state.checkoutAddressChoice) === String(id)) state.checkoutAddressChoice = "manual";
        renderAddressList();
        toast("배송지를 삭제했습니다.");
        loadAddresses();
      });
  }


  function statusBadge(status, order) {
    var key = STATUS_LABELS[status] ? status : "pending_payment";
    var label = STATUS_LABELS[key];
    if (key === "cancelled" && order && order.vendor_orders && order.vendor_orders.autoRefunded === true) {
      label = "주문취소 (산지 품절 자동 환불)";
    }
    return '<span class="status-badge s-' + key + '">' + escapeHtml(label) + "</span>";
  }

  function loadOrderHistory() {
    if (!MEMBER_MODE || !sb || !state.user) {
      if (els.myOrdersEmpty) els.myOrdersEmpty.hidden = false;
      return;
    }
    if (els.myOrdersLoading) els.myOrdersLoading.hidden = false;

    sb.from("orders")
      .select("user_order_number, status, total_amount, subtotal_amount, discount_amount, extra_shipping_fee, items, created_at, paid_at, tracking_info, payment_method, payment_info, customer_name, customer_phone, customer_postal_code, customer_address, customer_request, vendor_orders")
      .eq("user_id", state.user.id)
      .order("created_at", { ascending: false })
      .limit(20)
      .then(function (res) {
        if (els.myOrdersLoading) els.myOrdersLoading.hidden = true;
        var rows = (res && !res.error && res.data) ? res.data : [];
        state.orders = rows;
        state.ordersLoaded = true;
        renderOrderHistory(rows);
        refreshReviewFormState();   // 주문 내역이 늦게 도착해도 열린 상품의 리뷰 폼 자격을 다시 맞춘다
      });
  }

  function orderTrackingEntry(order) {
    var info = order && order.tracking_info;
    var lines = Array.isArray(info) ? info : (info && Array.isArray(info.lines) ? info.lines : []);
    for (var i = 0; i < lines.length; i++) {
      if (lines[i] && lines[i].trackingNumber) return lines[i];
    }
    return null;
  }

  function orderTrackingText(order) {
    var entry = orderTrackingEntry(order);
    if (!entry) return "";
    return (entry.courier || "택배") + " " + entry.trackingNumber;
  }

  // 네이버 검색 배송조회 링크 — 택배사와 송장번호를 URL 인코딩해 붙인다.
  function trackingSearchUrl(entry) {
    var e = entry || {};
    var courier = String(e.courier || "택배").trim() || "택배";
    var number = String(e.trackingNumber || e.tracking_number || "").trim();
    if (!number) return "";
    return "https://search.naver.com/search.naver?query=" + encodeURIComponent(courier + " " + number);
  }

  function orderItemSummary(order) {
    var items = order && Array.isArray(order.items) ? order.items : [];
    var first = items[0] || {};
    var name = String(first.productName || "상품");
    if (first.optionName) name += " · " + first.optionName;
    if (items.length > 1) name += " 외 " + (items.length - 1) + "건";
    return name;
  }

  // 주문 상품에서 리뷰를 쓸 상품 목록(같은 상품은 한 번만) — 주문 표시 순서 유지.
  function orderReviewTargets(order) {
    var items = order && Array.isArray(order.items) ? order.items : [];
    var seen = {};
    var targets = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i] || {};
      var pid = String(it.productId || it.product_id || "").trim();
      var name = String(it.productName || it.name || "상품").trim() || "상품";
      var key = pid || ("name:" + name);
      if (seen[key]) continue;
      seen[key] = true;
      targets.push({ productId: pid, productName: name });
    }
    return targets;
  }

  // 배송완료 주문의 '리뷰 쓰기' 버튼 — 품목마다 하나씩(다품목은 상품명을 함께 표기).
  function orderReviewButtonsHtml(order) {
    var targets = orderReviewTargets(order);
    if (!targets.length) return "";
    var no = String((order && order.user_order_number) || "");
    var multi = targets.length > 1;
    return targets.map(function (t) {
      var label = multi ? "리뷰 쓰기 · " + t.productName : "리뷰 쓰기";
      return '<button type="button" class="btn btn-primary btn-compact review-write-btn"' +
        ' data-review-write="' + escapeHtml(no) + '"' +
        ' data-review-product="' + escapeHtml(t.productId) + '"' +
        ' data-review-name="' + escapeHtml(t.productName) + '"' +
        ' title="' + escapeHtml(t.productName + " 리뷰 쓰기") + '">' + escapeHtml(label) + "</button>";
    }).join("");
  }

  // 주문 상태별 액션: 결제대기 → 바로 취소 / 결제완료 → 취소 요청 /
  // 배송 중·배송 완료 → 교환·반품 신청, 배송 완료는 품목별 리뷰 쓰기.
  // 모든 카드에 1:1 CS 문의를 함께 둔다.
  function orderActionButtons(order) {
    var no = escapeHtml((order && order.user_order_number) || "");
    var status = String((order && order.status) || "");
    var html = "";
    if (status === "pending_payment") {
      html += '<button type="button" class="btn btn-danger-outline btn-compact" data-order-cancel="' + no + '">주문 취소</button>';
    } else if (status === "paid" || status === "vendor_ordered" || status === "ordered") {
      html += '<button type="button" class="btn btn-outline btn-compact" data-cs-open data-cs-order="' + no + '" data-cs-category="cancel_request">취소 요청</button>';
    } else if (status === "shipped" || status === "delivered") {
      html += '<button type="button" class="btn btn-outline btn-compact" data-cs-open data-cs-order="' + no + '" data-cs-category="product_issue">교환·반품 신청</button>';
    }
    if (status === "delivered") {
      html += orderReviewButtonsHtml(order);
    }
    html += '<button type="button" class="btn btn-ghost btn-compact" data-cs-open data-cs-order="' + no + '" data-cs-category="delivery">CS 문의</button>';
    return html;
  }

  // 리뷰 쓰기 — 해당 상품 상세를 열고 리뷰 작성 영역으로 스크롤·포커스한다.
  // 제철이 지나 카탈로그에서 빠진 상품이면 안내 토스트만 띄운다.
  function focusReviewSection() {
    if (!els.reviewSection) return;
    if (els.reviewSection.classList) els.reviewSection.classList.add("is-review-target");
    if (typeof els.reviewSection.scrollIntoView === "function") {
      els.reviewSection.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    var panel = els.productModal ? els.productModal.querySelector(".modal-panel") : null;
    if (panel && typeof els.reviewSection.offsetTop === "number" && els.reviewSection.offsetTop > 0) {
      panel.scrollTop = els.reviewSection.offsetTop;
    }
    var formVisible = els.reviewForm && !els.reviewForm.hidden;
    if (formVisible && els.reviewContent && typeof els.reviewContent.focus === "function") {
      els.reviewContent.focus({ preventScroll: true });
    }
  }

  function openReviewWrite(productId, productName, orderNo) {
    var id = String(productId || "").trim();
    var product = id ? findProduct(id) : null;
    if (!product) {
      var label = String(productName || "").trim();
      toast((label ? "'" + label + "' 상품은 " : "") + "지금 판매 중이지 않아 리뷰를 바로 쓸 수 없어요. 상품이 다시 올라오면 작성할 수 있습니다.");
      return;
    }
    // 주문 카드의 '리뷰 쓰기' 로 들어오면 그 주문을 우선 사용한다(같은 상품 주문이 여러 개일 때).
    state.reviewPreferredOrderNo = String(orderNo || "").trim();
    // 주문 상세·마이페이지 모달이 열린 채로 상품 상세를 열면 같은 z-index·DOM 순서 때문에
    // 상품 상세가 뒤에 가려지므로, 열려 있는 모달을 먼저 닫고 상품 상세를 연다.
    if (els.orderDetailModal && !els.orderDetailModal.hidden) {
      closeModal(els.orderDetailModal);
      state.orderDetailNo = "";
    }
    if (els.myPageModal && !els.myPageModal.hidden) closeModal(els.myPageModal);
    openProduct(product.id);
    focusReviewSection();
    // 레이아웃 페인트·리뷰 폼 렌더링 뒤 스크롤·포커스를 한 번 더 맞춘다(모바일 Safari 대응).
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(function () { focusReviewSection(); });
    }
    setTimeout(focusReviewSection, 120);
  }

  // 결제 전(pending_payment) 주문 직접 취소 — cancel_my_order RPC
  function cancelMyOrder(orderNo) {
    if (!MODE_HAS_AUTH() || !state.user) { openAuth("login", "mypage"); return; }
    var no = String(orderNo || "").trim();
    if (!no || state.orderCancelling) return;
    if (window.confirm && !window.confirm("주문 " + no + "을(를) 취소할까요?\n결제 전 주문은 바로 취소됩니다.")) return;
    state.orderCancelling = no;
    sb.rpc("cancel_my_order", { p_order_id: no }).then(function (res) {
      state.orderCancelling = "";
      if (res && res.error) {
        toast("주문을 취소하지 못했습니다. " + (res.error.message || ""));
        return;
      }
      if (res && res.data && res.data.ok === false) {
        toast("주문을 취소하지 못했습니다.");
        return;
      }
      toast("주문을 취소했습니다.");
      loadOrderHistory();
    });
  }

  function renderOrderHistory(rows) {
    if (!els.myOrdersList) return;
    if (!rows || !rows.length) {
      els.myOrdersList.innerHTML = "";
      if (els.myOrdersEmpty) els.myOrdersEmpty.hidden = false;
      renderCsOrderOptions();
      return;
    }
    if (els.myOrdersEmpty) els.myOrdersEmpty.hidden = true;

    els.myOrdersList.innerHTML = rows.map(function (order) {
      var items = Array.isArray(order.items) ? order.items : [];
      var first = items[0] || {};
      var line = escapeHtml(first.productName || "상품") + (first.optionName ? " · " + escapeHtml(first.optionName) : "") +
        (items.length > 1 ? " 외 " + (items.length - 1) + "건" : "");
      var track = orderTrackingEntry(order);
      var tracking = "";
      if (track) {
        var trackUrl = trackingSearchUrl(track);
        var trackLabel = (track.courier || "택배") + " " + track.trackingNumber;
        tracking = '<p class="order-card-tracking">' +
          '<a class="order-card-tracking-link" href="' + escapeHtml(trackUrl) + '"' +
          ' target="_blank" rel="noopener noreferrer"' +
          ' aria-label="' + escapeHtml(trackLabel + " 배송조회 · 새 창에서 열림") + '">' +
          iconSvg("truck", "tracking-icon") + " " + escapeHtml(trackLabel) + " · 배송조회 ↗</a></p>";
      }
      return (
        '<li class="order-card">' +
          '<div class="order-card-head">' +
            '<span class="order-card-no">' + escapeHtml(order.user_order_number || "") + "</span>" +
            statusBadge(order.status, order) +
          "</div>" +
          '<p class="order-card-items">' + line + "</p>" +
          tracking +
          '<div class="order-card-foot">' +
            "<span>" + escapeHtml(formatDate(order.created_at)) + (order.payment_method ? " · " + escapeHtml(order.payment_method) : "") + "</span>" +
            "<strong>" + won(order.total_amount) + "</strong>" +
          "</div>" +
          '<div class="order-card-actions">' +
            '<button type="button" class="btn btn-outline btn-compact" data-order-detail="' + escapeHtml(order.user_order_number || "") + '">주문 상세</button>' +
            orderActionButtons(order) +
          "</div>" +
        "</li>"
      );
    }).join("");

    // 주문이 도착하면 CS 문의의 '주문 선택' 목록도 함께 맞춘다.
    renderCsOrderOptions();

    // 주문 상세 모달이 열려 있으면 최신 주문 데이터로 다시 그린다(결제대기 주문 취소 등).
    if (els.orderDetailModal && !els.orderDetailModal.hidden && state.orderDetailNo) {
      var detailOrder = findOrderByNumber(state.orderDetailNo);
      if (detailOrder) renderOrderDetail(detailOrder);
      else closeModal(els.orderDetailModal);
    }
  }

  /* ------------------------------------------------------------------ */
  /* 주문 상세 내역 (마이페이지 > 주문 상세)                                 */
  /* ------------------------------------------------------------------ */

  function findOrderByNumber(orderNo) {
    var no = String(orderNo || "").trim();
    var rows = state.orders || [];
    for (var i = 0; i < rows.length; i++) {
      if (rows[i] && String(rows[i].user_order_number || "") === no) return rows[i];
    }
    return null;
  }

  // tracking_info.lines(또는 배열)에서 송장번호가 있는 줄만 꺼낸다.
  function orderTrackingLines(order) {
    var info = order && order.tracking_info;
    var lines = Array.isArray(info) ? info : (info && Array.isArray(info.lines) ? info.lines : []);
    return lines.filter(function (line) {
      return line && (line.trackingNumber || line.tracking_number);
    });
  }

  function orderTrackingLabel(entry) {
    var e = entry || {};
    var courier = String(e.courier || e.carrier || "택배").trim() || "택배";
    var number = String(e.trackingNumber || e.tracking_number || "").trim();
    return courier + " " + number;
  }

  // 결제 요약 상태 — 토스 payment_info.status 우선, 없으면 주문 상태에서 추정한다.
  function paymentStatusLabel(order) {
    var info = (order && order.payment_info) || {};
    var s = String(info.status || "").toUpperCase();
    if (s === "DONE") return "결제완료";
    if (s === "WAITING_FOR_DEPOSIT") return "입금 대기";
    if (s === "CANCELED") return "결제취소";
    if (s === "PARTIAL_CANCELED") return "부분 취소";
    var status = String((order && order.status) || "");
    if (status === "pending_payment") return "결제대기";
    if (status === "cancelled" || status === "refunded" || status === "failed") return STATUS_LABELS[status] || "주문취소";
    return "결제완료";
  }

  function orderDetailBodyHtml(order) {
    var o = order || {};
    var items = Array.isArray(o.items) ? o.items : [];
    var total = Number(o.total_amount || 0) || 0;
    var discount = Number(o.discount_amount || 0) || 0;
    var extra = Number(o.extra_shipping_fee || 0) || 0;
    var subtotal = (o.subtotal_amount === null || o.subtotal_amount === undefined)
      ? (total - extra + discount)
      : (Number(o.subtotal_amount) || 0);
    if (subtotal < 0) subtotal = 0;
    var status = String(o.status || "");
    var paymentInfo = o.payment_info || {};
    var payMethod = String(o.payment_method || paymentInfo.method || "").trim() || "-";
    var va = paymentInfo.virtualAccount || null;

    var html = "";

    // 주문 기본 정보
    html += '<section class="order-detail-section">';
    html += '<div class="order-detail-head"><div>' +
      '<p class="order-detail-kicker">주문번호</p>' +
      '<p class="order-detail-order-no">' + escapeHtml(o.user_order_number || "-") + '</p>' +
      '</div>' + statusBadge(o.status, o) + '</div>';
    html += '<dl class="order-detail-facts">' +
      '<div><dt>주문일시</dt><dd>' + escapeHtml(formatDateTime(o.created_at) || "-") + '</dd></div>' +
      '</dl>';
    html += '</section>';

    // 주문 상품 목록
    html += '<section class="order-detail-section"><h3>주문 상품</h3>';
    if (items.length) {
      html += '<ul class="order-detail-items">' + items.map(function (item) {
        var it = item || {};
        var name = String(it.productName || "상품");
        var optionName = String(it.optionName || "").trim();
        var qty = Number(it.qty || it.quantity || 0) || 0;
        var price = Number(it.price || it.unitPrice || 0) || 0;
        var amount = Number(it.amount || 0);
        if (!amount) amount = price * qty;
        var meta = [];
        if (qty) meta.push("수량 " + qty + "개");
        if (price) meta.push("단가 " + won(price));
        return '<li class="order-detail-item">' +
          '<div class="order-detail-item-main">' +
            '<strong class="order-detail-item-name">' + escapeHtml(name) + '</strong>' +
            (optionName ? '<span class="order-detail-item-option">' + escapeHtml(optionName) + '</span>' : "") +
          '</div>' +
          '<div class="order-detail-item-meta"><span>' + escapeHtml(meta.join(" · ")) + '</span>' +
            '<strong>' + won(amount) + '</strong></div>' +
        '</li>';
      }).join("") + '</ul>';
    } else {
      html += '<p class="order-detail-note">주문 상품 정보가 없습니다.</p>';
    }
    html += '</section>';

    // 결제 내역
    html += '<section class="order-detail-section"><h3>결제 내역</h3>';
    html += '<dl class="order-detail-amounts">' +
      '<div><dt>상품 금액</dt><dd>' + won(subtotal) + '</dd></div>' +
      (extra > 0 ? '<div><dt>추가 배송비 (제주·도서산간)</dt><dd>' + won(extra) + '</dd></div>' : "") +
      (discount > 0 ? '<div class="is-discount"><dt>쿠폰 할인</dt><dd>-' + won(discount) + '</dd></div>' : "") +
      '<div class="is-total"><dt>최종 결제 금액</dt><dd>' + won(total) + '</dd></div>' +
      '</dl>';
    html += '<dl class="order-detail-facts">' +
      '<div><dt>결제수단</dt><dd>' + escapeHtml(payMethod) + '</dd></div>' +
      '<div><dt>결제상태</dt><dd>' + escapeHtml(paymentStatusLabel(o)) + '</dd></div>';
    if (va && (va.accountNumber || va.bankCode)) {
      html += '<div><dt>입금 계좌</dt><dd>' + escapeHtml(((va.bankCode || "") + " " + (va.accountNumber || "")).trim()) +
        (va.customerName ? " (예금주 " + escapeHtml(va.customerName) + ")" : "") + '</dd></div>';
      if (va.dueDate) html += '<div><dt>입금 기한</dt><dd>' + escapeHtml(formatDateTime(va.dueDate)) + '</dd></div>';
    }
    if (o.paid_at) {
      html += '<div><dt>결제일시</dt><dd>' + escapeHtml(formatDateTime(o.paid_at)) + '</dd></div>';
    }
    html += '</dl>';
    var receiptUrl = String(paymentInfo.receiptUrl || "").trim();
    if (/^https?:\/\//i.test(receiptUrl)) {
      html += '<p class="order-detail-receipt"><a href="' + escapeHtml(receiptUrl) +
        '" target="_blank" rel="noopener noreferrer">결제 영수증 보기 ↗</a></p>';
    }
    html += '</section>';

    // 배송지 정보
    var recipient = String(o.customer_name || "").trim();
    var phone = String(o.customer_phone || "").trim();
    var postal = String(o.customer_postal_code || "").trim();
    var address = String(o.customer_address || "").trim();
    var request = String(o.customer_request || "").trim();
    html += '<section class="order-detail-section"><h3>배송지 정보</h3>';
    if (recipient || phone || postal || address || request) {
      html += '<dl class="order-detail-facts">';
      if (recipient) html += '<div><dt>수령인</dt><dd>' + escapeHtml(recipient) + '</dd></div>';
      if (phone) html += '<div><dt>연락처</dt><dd>' + escapeHtml(phone) + '</dd></div>';
      if (postal || address) {
        html += '<div><dt>주소</dt><dd>' + escapeHtml((postal ? "(" + postal + ") " : "") + address) + '</dd></div>';
      }
      if (request) html += '<div><dt>배송 요청사항</dt><dd>' + escapeHtml(request) + '</dd></div>';
      html += '</dl>';
    } else {
      html += '<p class="order-detail-note">배송지 정보가 없습니다.</p>';
    }
    html += '</section>';

    // 배송 · 송장 정보
    var tracks = orderTrackingLines(o);
    html += '<section class="order-detail-section"><h3>배송 · 송장 정보</h3>';
    if (tracks.length) {
      html += '<ul class="order-detail-track-list">' + tracks.map(function (entry) {
        var label = orderTrackingLabel(entry);
        var url = trackingSearchUrl(entry);
        var link = url
          ? '<a class="order-card-tracking-link" href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer" aria-label="' +
            escapeHtml(label + " 배송조회 · 새 창에서 열림") + '">배송조회 ↗</a>'
          : "";
        return '<li><span class="order-detail-track-no">' + iconSvg("truck", "tracking-icon") + " " + escapeHtml(label) + '</span>' + link + '</li>';
      }).join("") + '</ul>';
    } else if (status === "shipped" || status === "delivered") {
      html += '<p class="order-detail-note">송장 정보를 준비 중입니다. 잠시 후 주문 내역에서 다시 확인해 주세요.</p>';
    } else if (status === "cancelled" || status === "refunded") {
      html += '<p class="order-detail-note">취소된 주문으로 배송 정보가 없습니다.</p>';
    } else {
      html += '<p class="order-detail-note">상품 준비 중입니다. 출고 시 송장 번호를 안내해 드립니다.</p>';
    }
    html += '</section>';

    return html;
  }

  function orderDetailActionsHtml(order) {
    var html = orderActionButtons(order);
    var tracks = orderTrackingLines(order);
    if (tracks.length) {
      var label = orderTrackingLabel(tracks[0]);
      var url = trackingSearchUrl(tracks[0]);
      if (url) {
        html += '<a class="btn btn-outline btn-compact" href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer" aria-label="' +
          escapeHtml(label + " 배송조회 · 새 창에서 열림") + '">배송조회 ↗</a>';
      }
    }
    html += '<button type="button" class="btn btn-ghost btn-compact" data-close="orderdetail">닫기</button>';
    return html;
  }

  function renderOrderDetail(order) {
    if (!order) return;
    state.orderDetailNo = String(order.user_order_number || "");
    if (els.orderDetailBody) els.orderDetailBody.innerHTML = orderDetailBodyHtml(order);
    if (els.orderDetailActions) els.orderDetailActions.innerHTML = orderDetailActionsHtml(order);
  }

  function openOrderDetail(orderNo) {
    var no = String(orderNo || "").trim();
    var order = findOrderByNumber(no);
    if (!order) {
      toast("주문을 찾지 못했습니다.");
      return;
    }
    renderOrderDetail(order);
    openModal(els.orderDetailModal);
  }

  /* ------------------------------------------------------------------ */
  /* 비회원 주문조회 — AI 고객센터 채팅 카드                              */
  /* (주문번호 + 연락처(휴대폰/이메일) + 주문조회 비밀번호)                 */
  /* ------------------------------------------------------------------ */

  function setGuestLookupError(message) {
    if (els.aiGuestError) els.aiGuestError.textContent = message || "";
  }

  function resetGuestLookupCancelButton() {
    if (!els.aiGuestCancelBtn) return;
    els.aiGuestCancelBtn.hidden = true;
    els.aiGuestCancelBtn.disabled = false;
    els.aiGuestCancelBtn.textContent = "결제 취소하기";
  }

  function resetGuestLookupChat() {
    state.guestLookupOrder = null;
    state.guestLookupCreds = null;
    state.guestLookupBusy = false;
    state.guestCancelling = false;
    setGuestLookupError("");
    if (els.csAiGuestForm) els.csAiGuestForm.hidden = false;
    if (els.aiGuestResult) els.aiGuestResult.hidden = true;
    if (els.aiGuestBody) els.aiGuestBody.innerHTML = "";
    resetGuestLookupCancelButton();
    if (els.aiGuestCancelNote) els.aiGuestCancelNote.hidden = true;
    if (els.csAiGuestCard) els.csAiGuestCard.hidden = true;
  }

  // AI 고객센터 채팅 안에 비회원 주문조회 입력 카드를 띄운다(비로그인 포함).
  function openGuestLookupStep(prefillOrderNo) {
    state.guestLookupOrder = null;
    state.guestLookupCreds = null;
    setGuestLookupError("");
    if (els.csAiGuestCard) els.csAiGuestCard.hidden = false;
    if (els.csAiGuestForm) els.csAiGuestForm.hidden = false;
    if (els.aiGuestResult) els.aiGuestResult.hidden = true;
    if (els.aiGuestBody) els.aiGuestBody.innerHTML = "";
    resetGuestLookupCancelButton();
    if (els.aiGuestCancelNote) els.aiGuestCancelNote.hidden = true;
    if (prefillOrderNo && els.aiGuestOrderNo) els.aiGuestOrderNo.value = String(prefillOrderNo);
    if (els.aiGuestPassword) els.aiGuestPassword.value = "";
    if (els.csAiGuestCard && typeof els.csAiGuestCard.scrollIntoView === "function") {
      try { els.csAiGuestCard.scrollIntoView({ block: "nearest" }); } catch (err) { /* 무시 */ }
    }
    var first = (els.aiGuestOrderNo && !els.aiGuestOrderNo.value) ? els.aiGuestOrderNo : els.aiGuestPassword;
    if (first && first.focus) first.focus({ preventScroll: true });
  }

  function resetGuestLookupForm() {
    if (els.csAiGuestCard) els.csAiGuestCard.hidden = false;
    if (els.csAiGuestForm) els.csAiGuestForm.hidden = false;
    if (els.aiGuestResult) els.aiGuestResult.hidden = true;
    if (els.aiGuestBody) els.aiGuestBody.innerHTML = "";
    setGuestLookupError("");
    if (els.aiGuestPassword) els.aiGuestPassword.value = "";
    resetGuestLookupCancelButton();
    if (els.aiGuestCancelNote) els.aiGuestCancelNote.hidden = true;
    if (els.aiGuestPassword && els.aiGuestPassword.focus) els.aiGuestPassword.focus({ preventScroll: true });
  }

  function renderGuestLookupOrder(order) {
    if (!order) return;
    state.guestLookupOrder = order;
    setGuestLookupError("");
    if (els.csAiGuestCard) els.csAiGuestCard.hidden = false;
    if (els.csAiGuestForm) els.csAiGuestForm.hidden = true;
    if (els.aiGuestResult) els.aiGuestResult.hidden = false;
    if (els.aiGuestBody) els.aiGuestBody.innerHTML = orderDetailBodyHtml(order);
    var canCancel = String(order.status || "") === "paid";
    if (els.aiGuestCancelBtn) {
      els.aiGuestCancelBtn.hidden = !canCancel;
      els.aiGuestCancelBtn.disabled = false;
      els.aiGuestCancelBtn.textContent = "결제 취소하기";
    }
    if (els.aiGuestCancelNote) els.aiGuestCancelNote.hidden = !canCancel;
    if (els.csAiGuestCard && typeof els.csAiGuestCard.scrollIntoView === "function") {
      try { els.csAiGuestCard.scrollIntoView({ block: "nearest" }); } catch (err) { /* 무시 */ }
    }
    var focusTarget = canCancel ? els.aiGuestCancelBtn : els.aiGuestAgainBtn;
    if (focusTarget && focusTarget.focus) focusTarget.focus({ preventScroll: true });
  }

  function submitGuestLookup(event) {
    if (event) event.preventDefault();
    if (state.guestLookupBusy) return;
    var orderNo = String(els.aiGuestOrderNo && els.aiGuestOrderNo.value || "").trim().toUpperCase();
    var phone = String(els.aiGuestPhone && els.aiGuestPhone.value || "").trim();
    var email = String(els.aiGuestEmail && els.aiGuestEmail.value || "").trim();
    var password = String(els.aiGuestPassword && els.aiGuestPassword.value || "");
    setGuestLookupError("");
    if (!orderNo) {
      setGuestLookupError("주문번호를 입력해 주세요.");
      if (els.aiGuestOrderNo) els.aiGuestOrderNo.focus();
      return;
    }
    if (!phone && !email) { setGuestLookupError("주문자 휴대폰 또는 이메일을 입력해 주세요."); return; }
    if (phone && !/^01[016789]-?\d{3,4}-?\d{4}$/.test(phone.replace(/\s/g, ""))) {
      setGuestLookupError("주문자 휴대폰 번호 형식을 확인해 주세요. (예: 010-1234-5678)");
      return;
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setGuestLookupError("주문자 이메일 형식을 확인해 주세요.");
      return;
    }
    if (!password) {
      setGuestLookupError("주문조회 비밀번호를 입력해 주세요.");
      if (els.aiGuestPassword) els.aiGuestPassword.focus();
      return;
    }
    if (!PAY_MODE) { setGuestLookupError("비회원 주문조회를 사용할 수 없습니다."); return; }

    state.guestLookupBusy = true;
    if (els.aiGuestSubmitBtn) { els.aiGuestSubmitBtn.disabled = true; els.aiGuestSubmitBtn.textContent = "조회 중…"; }
    var finish = function () {
      state.guestLookupBusy = false;
      if (els.aiGuestSubmitBtn) { els.aiGuestSubmitBtn.disabled = false; els.aiGuestSubmitBtn.textContent = "주문 조회"; }
    };
    fetch(apiUrl("/api/guest/orders/lookup"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ order_no: orderNo, guest_phone: phone, guest_email: email, guest_password: password })
    })
      .then(function (res) {
        return res.json().then(function (body) { return { ok: res.ok, status: res.status, body: body }; });
      })
      .then(function (result) {
        finish();
        var body = result.body || {};
        if (!result.ok || !body.ok || !body.order) {
          var detail = body && body.detail ? body.detail : body;
          var message = (detail && (detail.message || detail.code)) || "주문을 조회하지 못했습니다.";
          setGuestLookupError(message);
          toast(message);
          return;
        }
        state.guestLookupCreds = { order_no: orderNo, guest_phone: phone, guest_email: email, guest_password: password };
        renderGuestLookupOrder(body.order);
      })
      .catch(function () {
        finish();
        var message = "주문을 조회하지 못했습니다. 네트워크 연결을 확인하고 다시 시도해 주세요.";
        setGuestLookupError(message);
        toast(message);
      });
  }

  function cancelGuestOrder() {
    var order = state.guestLookupOrder;
    var creds = state.guestLookupCreds;
    if (!order || !creds || state.guestCancelling) return;
    var no = String(order.user_order_number || "").trim();
    if (!no || String(order.status || "") !== "paid") return;
    if (window.confirm && !window.confirm("주문 " + no + "을(를) 취소할까요?\n결제가 취소(환불)되며 되돌릴 수 없습니다.")) return;
    state.guestCancelling = true;
    if (els.aiGuestCancelBtn) { els.aiGuestCancelBtn.disabled = true; els.aiGuestCancelBtn.textContent = "취소 처리 중…"; }
    var finish = function () {
      state.guestCancelling = false;
      if (els.aiGuestCancelBtn) { els.aiGuestCancelBtn.disabled = false; els.aiGuestCancelBtn.textContent = "결제 취소하기"; }
    };
    fetch(apiUrl("/api/guest/orders/" + encodeURIComponent(no) + "/cancel"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ guest_phone: creds.guest_phone, guest_email: creds.guest_email, guest_password: creds.guest_password })
    })
      .then(function (res) {
        return res.json().then(function (body) { return { ok: res.ok, status: res.status, body: body }; });
      })
      .then(function (result) {
        finish();
        var body = result.body || {};
        if (result.ok && body.ok && body.order) {
          toast("결제를 취소했습니다. 카드사 정책에 따라 3~5영업일 안에 청구가 취소됩니다.");
          renderGuestLookupOrder(body.order);
          return;
        }
        var detail = body && body.detail ? body.detail : body;
        var message = (detail && (detail.message || detail.code)) || "주문을 취소하지 못했습니다.";
        setGuestLookupError(message);
        toast(message);
      })
      .catch(function () {
        finish();
        var message = "주문을 취소하지 못했습니다. 네트워크 연결을 확인하고 다시 시도해 주세요.";
        setGuestLookupError(message);
        toast(message);
      });
  }

  /* ------------------------------------------------------------------ */
  /* 1:1 고객문의 · 교환·환불 접수                                          */
  /* ------------------------------------------------------------------ */

  function csSlot(key) {
    for (var i = 0; i < CS_PHOTO_SLOTS.length; i++) {
      if (CS_PHOTO_SLOTS[i].key === key) return CS_PHOTO_SLOTS[i];
    }
    return null;
  }

  function currentCsCategory() {
    var value = String((els.csCategorySelect && els.csCategorySelect.value) || "");
    if (CS_CATEGORY_LABELS[value]) return value;
    return CS_CATEGORY_LABELS[state.csCategory] ? state.csCategory : "product_issue";
  }

  function currentCsOrderId() {
    var value = String((els.csOrderSelect && els.csOrderSelect.value) || "").trim();
    return value;
  }

  function setCsError(message) {
    if (els.csFormError) els.csFormError.textContent = message || "";
  }

  function csRuleNoticeHtml(category) {
    var rule = CS_RULES[category] || CS_RULES.other;
    return "<h4>" + escapeHtml(rule.title) + "</h4><ul>" +
      rule.items.map(function (item) { return "<li>" + item + "</li>"; }).join("") +
      "</ul>";
  }

  function csStatusBadge(status) {
    var key = CS_STATUS_LABELS[status] ? status : "received";
    return '<span class="cs-status s-' + key + '">' + escapeHtml(CS_STATUS_LABELS[key]) + "</span>";
  }

  function csOrderLabel(order) {
    var items = Array.isArray(order && order.items) ? order.items : [];
    var first = items[0] || {};
    var name = String(first.productName || "주문 상품");
    if (items.length > 1) name += " 외 " + (items.length - 1) + "건";
    var date = formatDate(order && order.created_at);
    var no = String((order && order.user_order_number) || "");
    return no + " · " + name + (date ? " · " + date : "");
  }

  function renderCsOrderOptions() {
    if (!els.csOrderSelect) return;
    var orders = state.orders || [];
    var pending = String(state.csOrderId || "");
    var seen = false;
    var html = '<option value="">주문 선택 안 함 (일반 문의)</option>';
    orders.forEach(function (order) {
      var no = String((order && order.user_order_number) || "");
      if (!no) return;
      if (pending && no === pending) seen = true;
      html += '<option value="' + escapeHtml(no) + '">' + escapeHtml(csOrderLabel(order)) + "</option>";
    });
    // 주문 내역을 아직 불러오지 못했더라도, 눌러서 들어온 주문은 선택지로 보여 준다.
    if (pending && !seen) {
      html += '<option value="' + escapeHtml(pending) + '">' + escapeHtml(pending) + "</option>";
    }
    els.csOrderSelect.innerHTML = html;
    els.csOrderSelect.value = pending;
  }

  function syncCsCategoryUi() {
    var category = currentCsCategory();
    state.csCategory = category;
    if (els.csCategorySelect) els.csCategorySelect.value = category;
    if (els.csRuleNotice) els.csRuleNotice.innerHTML = csRuleNoticeHtml(category);
    var needsPhotos = category === "product_issue";
    if (els.csPhotoFields) els.csPhotoFields.hidden = !needsPhotos;
    if (!needsPhotos) clearCsPhotos();
  }

  function setCsTab(tab) {
    var next = (tab === "history" || tab === "ai") ? tab : "form";
    state.csTab = next;
    if (els.csAiPane) els.csAiPane.hidden = next !== "ai";
    if (els.csFormPane) els.csFormPane.hidden = next !== "form";
    if (els.csHistoryPane) els.csHistoryPane.hidden = next !== "history";
    if (els.csTabAi) {
      els.csTabAi.classList.toggle("is-active", next === "ai");
      els.csTabAi.setAttribute("aria-selected", String(next === "ai"));
    }
    if (els.csTabForm) {
      els.csTabForm.classList.toggle("is-active", next === "form");
      els.csTabForm.setAttribute("aria-selected", String(next === "form"));
    }
    if (els.csTabHistory) {
      els.csTabHistory.classList.toggle("is-active", next === "history");
      els.csTabHistory.setAttribute("aria-selected", String(next === "history"));
    }
    if (next === "ai") ensureCsAiGreeting();
  }

  function csMemberLoggedIn() {
    return !!(MODE_HAS_AUTH() && state.user);
  }

  // data-cs-open 버튼(푸터·안내 카드·마이페이지·주문 카드·AI FAB)에서 모두 들어온다.
  function openCs(options) {
    var opts = options || {};
    // resume: 로그인 후 돌아온 경우 — 누르려던 주문·유형·탭을 그대로 유지한다.
    if (opts.orderId) state.csOrderId = String(opts.orderId);
    else if (!opts.resume) state.csOrderId = "";
    if (opts.category && CS_CATEGORY_LABELS[opts.category]) state.csCategory = opts.category;
    else if (!opts.resume) state.csCategory = "product_issue";

    var nextTab = "form";
    if (opts.tab === "ai" || opts.tab === "history" || opts.tab === "form") nextTab = opts.tab;
    else if (opts.resume && (state.csTab === "ai" || state.csTab === "history" || state.csTab === "form")) nextTab = state.csTab;
    state.csTab = nextTab;

    // AI 고객센터는 비로그인(비회원)도 바로 연다. 1:1 문의 접수·내 문의 내역은 로그인 후 이용한다.
    var loggedIn = csMemberLoggedIn();
    if (!loggedIn && nextTab !== "ai") { openAuth("login", "cs"); return; }

    if (els.csCategorySelect) els.csCategorySelect.value = state.csCategory;
    if (loggedIn) renderCsOrderOptions();
    syncCsCategoryUi();
    setCsTab(nextTab);
    setCsError("");
    openModal(els.csModal);
    if (opts.guestLookup) openGuestLookupStep(opts.prefillOrderNo || "");
    if (loggedIn) {
      if (!state.orders.length) loadOrderHistory();
      loadCsHistory();
    }
  }

  // AI 고객센터 채팅으로 바로 들어가는 진입점
  // (로그인 모달 '비회원 주문조회', 결제 완료 화면 '주문조회' 액션).
  function openCsChat(options) {
    var opts = options || {};
    openCs({
      tab: "ai",
      orderId: opts.orderId || "",
      category: opts.category || "",
      guestLookup: !!opts.guestLookup,
      prefillOrderNo: opts.prefillOrderNo || ""
    });
  }

  /* --- AI 고객센터 상담 도우미 -------------------------------------- */

  function latestOrderInfo() {
    var list = (state.orders || []).slice().sort(function (a, b) {
      return String((b && b.created_at) || "").localeCompare(String((a && a.created_at) || ""));
    });
    return list.length ? list[0] : null;
  }

  function aiOrderSummaryLine(order) {
    var statusLabel = STATUS_LABELS[order.status] || order.status || "확인 중";
    var text = "최근 주문 " + (order.user_order_number || "") + " (" + statusLabel + ")\n" +
      "· 상품: " + orderItemSummary(order) + "\n" +
      "· 금액: " + won(order.total_amount) + " · 주문일: " + formatDate(order.created_at);
    var track = orderTrackingText(order);
    if (track) text += "\n· 송장: " + track + " (마이페이지 > 주문 내역의 송장을 누르면 배송조회로 연결됩니다)";
    return text;
  }

  // 로그인 회원의 최근 주문 상태·송장·정책을 바탕으로 답한다.
  function buildCsAiReply(rawQuestion) {
    var q = String(rawQuestion || "").trim();
    var order = latestOrderInfo();
    var orderNo = order ? String(order.user_order_number || "") : "";
    var status = order ? String(order.status || "") : "";
    var loggedIn = csMemberLoggedIn();

    if (!q) {
      return { text: "궁금한 내용을 입력해 주세요. 예: \"비회원 주문조회\", \"내 주문 언제 와?\", \"교환 사진 몇 장 필요해?\"", actions: [] };
    }

    if (/^(안녕|하이|hello|hi|반가)/i.test(q)) {
      return {
        text: "안녕하세요! 오늘의과일 AI 고객센터입니다.\n주문·배송 조회, 주문 취소, 교환·반품, 제주·도서산간 배송, 결제·환불, 쿠폰·리뷰 쿠폰·출고 지연 보상을 안내해 드립니다.\n비회원 주문은 '비회원 주문조회'에서 주문번호·연락처·주문조회 비밀번호로 배송 상태·송장 확인과 결제 취소를 바로 할 수 있습니다.\n" + CS_HOURS_TEXT,
        actions: [{ label: "비회원 주문조회", action: "guest" }]
      };
    }

    if (/(탈퇴|계정\s*삭제|회원\s*삭제)/.test(q)) {
      return {
        text: "회원 탈퇴 안내\n· 마이페이지 맨 아래의 '회원 탈퇴' 버튼을 누르고, 확인 내용에 동의한 뒤 '탈퇴 확정'을 누르면 됩니다.\n· 탈퇴 즉시 회원 정보(이름·닉네임·연락처), 저장된 배송지, 고객문의 내역이 삭제되며 복구할 수 없습니다.\n· 법령상 보관이 필요한 주문·결제 기록은 개인 식별 정보와 분리해 보관됩니다.\n· 같은 이메일로 다시 가입할 수는 있지만 이전 주문·문의·배송지는 이어지지 않습니다.",
        actions: [{ label: "마이페이지 열기", action: "mypage" }]
      };
    }

    if (/(운영\s*시간|상담\s*시간|상담\s*가능|몇\s*시|점심|근무\s*시간|24\s*시간)/.test(q)) {
      return {
        text: CS_HOURS_TEXT + "\n\n· 1:1 문의는 24시간 접수되며, 담당자 답변은 평일 10:00~18:00(점심 12:00~13:00 제외)에 접수 순서대로 드립니다.\n· 급한 문의는 070-8098-2442 또는 agmatokki24@gmail.com으로 연락해 주세요.",
        actions: [{ label: "1:1 문의 남기기", action: "form", category: "other", orderId: orderNo }]
      };
    }

    if (/(1\s*:\s*1|상담원|상담사|사람.*연결|연결.*사람|문의\s*(남기|접수|하기|연결))/.test(q)) {
      return {
        text: "1:1 문의 접수 안내\n· '문의 접수' 탭에서 접수할 수 있습니다.\n· 상품 문제(교환·환불)는 사진 3장(운송장·전체·문제)이 모두 필요합니다.\n· 주문 취소 요청·배송 문의는 사진 없이 접수됩니다.\n· 담당자 답변은 평일 10:00~18:00(점심 12:00~13:00 제외)에 순서대로 드립니다.",
        actions: [
          { label: "상품 문제 접수하기", action: "form", category: "product_issue", orderId: orderNo },
          { label: "주문 취소 요청 접수하기", action: "form", category: "cancel_request", orderId: orderNo },
          { label: "일반 문의 접수하기", action: "form", category: "other", orderId: orderNo }
        ]
      };
    }

    if (/(제주|도서\s*산간|도서산간|산간|섬\s*지역|추가\s*배송비)/.test(q)) {
      return {
        text: "제주·도서산간 배송 안내\n· 전 상품 기본 무료배송이 원칙이지만, 제주·도서산간은 일부 상품은 배송이 불가하고, 나머지도 상품에 따라 추가배송비가 발생할 수 있으며 해당 상품 상세 화면에 금액을 표시합니다.\n· 배송은 일반 지역보다 1일 이상 늦어질 수 있습니다.\n· 제주·도서산간 지역의 배송 지연으로 생긴 품질 문제는 교환·환불이 어렵습니다.\n정확한 추가배송비와 배송 가능 여부는 상품 상세에서 확인해 주세요.",
        actions: [{ label: "1:1 문의로 연결", action: "form", category: "delivery", orderId: orderNo }]
      };
    }

    // 비회원 주문조회 — AI 고객센터 채팅 안의 비회원 주문조회 카드로 안내한다.
    var guestWord = /(비회원|게스트|guest)/i.test(q);
    var guestLookupWords = /(주문\s*조회|주문조회|배송\s*조회|배송조회|송장|택배|배송\s*상태|주문\s*상태|주문\s*번호|언제\s*와|도착|취소)/.test(q);
    if (guestWord && (guestLookupWords || /비회원\s*주문|게스트\s*주문|비회원\s*조회/.test(q))) {
      return {
        text: "비회원 주문조회\n· 주문번호와 주문자 휴대폰(또는 이메일), 주문조회 비밀번호로 주문 상태·상품·배송지·송장을 확인할 수 있습니다.\n· 송장이 등록된 주문은 배송조회(네이버 배송조회) 링크로 바로 이동할 수 있습니다.\n· 결제완료 상태의 주문은 조회 결과에서 '결제 취소하기'로 바로 취소할 수 있습니다.\n· 아래 비회원 주문조회 카드에 입력해 주세요.",
        actions: [],
        guestLookup: true
      };
    }

    // 비로그인 상태에서 주문·배송 조회나 주문 취소를 물으면 비회원 주문조회 카드를 띄운다.
    if (!loggedIn && guestLookupWords) {
      if (/취소/.test(q)) {
        return {
          text: "비회원 주문 취소 안내\n· 결제완료 상태(출고 전)의 주문은 조회 후 '결제 취소하기' 버튼으로 바로 결제를 취소할 수 있습니다. 카드사 정책에 따라 3~5영업일 안에 청구가 취소됩니다.\n· 이미 출고되어 배송 중이거나 배송완료된 주문은 취소할 수 없습니다. 상품 문제는 배송 완료 후 24시간 이내 1:1 문의로 접수해 주세요.\n· 가상계좌 주문은 입금 기한이 지나면 자동 취소됩니다.\n· 비회원 주문은 마이페이지 주문 내역이 없어, 아래 카드에서 주문을 조회해야 합니다.\n· 아래 비회원 주문조회 카드에 주문번호·연락처·주문조회 비밀번호를 입력해 주세요.",
          actions: [],
          guestLookup: true
        };
      }
      return {
        text: "비회원 주문·배송 조회\n· 평일 오전 9시 이전 결제 완료 건은 당일 산지 출고를 원칙으로 하며, 출고 후 보통 1~2일 안에 도착합니다.\n· 전 상품 기본 무료배송입니다. 제주·도서산간은 일부 상품은 배송이 불가하고, 나머지도 상품에 따라 추가배송비가 발생할 수 있습니다.\n· 비회원 주문은 마이페이지 주문 내역이 없어, 아래 카드에서 주문 상태·송장·배송조회 링크를 확인해 주세요.\n· 아래 비회원 주문조회 카드에 주문번호·연락처·주문조회 비밀번호를 입력해 주세요.",
        actions: [],
        guestLookup: true
      };
    }

    if (/(취소)/.test(q)) {
      var cancelText = "주문 취소 안내\n· 결제 전(결제 대기) 주문: 마이페이지 > 주문 내역의 '주문 취소' 버튼으로 바로 취소할 수 있습니다.\n· 결제 완료 후 출고 전 주문: 주문 내역의 '취소 요청'으로 접수해 주세요. 영업일 오전 10시까지 접수된 취소 요청을 우선 처리합니다.\n· 오전 10시 이후에도 미출고로 확인되면 도와드리지만, 이미 출고 포장·송장 작업이 시작된 주문은 취소할 수 없습니다. 송장 번호가 없어도 출고 작업 중일 수 있습니다.\n· 모든 취소는 저희 확인 이후에 처리되며, 가상계좌 주문은 입금 기한이 지나면 자동 취소됩니다.";
      var cancelActions = [];
      if (order) {
        cancelText += "\n\n" + aiOrderSummaryLine(order);
        if (status === "pending_payment") {
          cancelText += "\n→ 이 주문은 결제 대기 상태입니다. 마이페이지에서 '주문 취소' 버튼으로 바로 취소할 수 있습니다.";
          cancelActions.push({ label: "마이페이지 열기", action: "mypage" });
        } else if (status === "paid" || status === "vendor_ordered" || status === "ordered") {
          cancelText += "\n→ 이 주문은 '취소 요청'을 접수할 수 있습니다. 담당자가 출고 여부를 확인한 뒤 처리해 드립니다.";
          cancelActions.push({ label: "주문 취소 요청 접수하기", action: "form", category: "cancel_request", orderId: orderNo });
        } else if (status === "delivered") {
          cancelText += "\n→ 이미 배송이 완료된 주문은 취소할 수 없습니다. 상품 문제는 배송 완료 후 24시간 이내 교환·반품 신청을 접수해 주세요.";
          cancelActions.push({ label: "교환·환불 접수하기", action: "form", category: "product_issue", orderId: orderNo });
        } else if (status === "shipped") {
          cancelText += "\n→ 이미 배송 중인 주문은 취소할 수 없습니다. 상품 문제는 배송 완료 후 24시간 이내 교환·반품 신청을 접수해 주세요.";
          cancelActions.push({ label: "교환·환불 접수하기", action: "form", category: "product_issue", orderId: orderNo });
        } else if (status === "cancelled") {
          cancelText += "\n→ 이 주문은 이미 취소된 주문입니다.";
        }
      } else {
        cancelText += "\n\n로그인된 계정의 최근 주문 내역을 찾지 못했습니다.";
      }
      if (!cancelActions.length) {
        cancelActions.push({ label: "1:1 문의로 연결", action: "form", category: "cancel_request", orderId: orderNo });
      }
      return { text: cancelText, actions: cancelActions };
    }

    if (/(교환|반품|환불|파손|변질|상했|상함|물러|무름|곰팡|하자|오배송|중량|덜\s*왔|빠져|문제)/.test(q)) {
      var issueText = "교환·환불(반품) 안내\n· 신선식품 특성상 단순 변심에 의한 반품은 어렵습니다.\n· 파손·변질·오배송·중량 미달 등 문제가 있으면 배송 완료 후 24시간 이내에 1:1 문의로 접수해 주세요.\n· 사진 3장(① 운송장, ② 박스 전체 과수, ③ 문제 부위)이 모두 있어야 접수됩니다. 운송장을 버리셨다면 택배 도착 문자 캡처로 대신해 주세요.\n· 품질 문제는 전체 과수 대비 문제 과수 비율에 따라 부분 환불이 원칙이며, 상품은 고객 자체 폐기가 원칙입니다. 임의로 반송하면 왕복 배송비가 발생하고 환불되지 않습니다.\n· 맛·냄새·식감 등 주관적 평가, 가정용 상품의 경결점, 포장 방법 변경, 제주·도서산간 배송 지연은 CS 대상이 아닙니다.";
      if (order) {
        issueText += "\n\n" + aiOrderSummaryLine(order);
        if (status === "shipped" || status === "delivered") {
          issueText += "\n→ 이 주문은 '교환·반품 신청'을 접수할 수 있습니다. 배송 완료 후 24시간 이내에 접수해 주세요.";
        } else if (status === "cancelled") {
          issueText += "\n→ 이 주문은 취소된 주문입니다.";
        } else {
          issueText += "\n→ 배송 완료 후 24시간 이내에 교환·반품 신청을 접수해 주세요.";
        }
      } else if (!loggedIn) {
        issueText += "\n\n비회원 주문은 주문 상태·송장을 '비회원 주문조회'에서 확인할 수 있으며, 교환·환불 접수는 회원가입·로그인 후 1:1 문의로 남겨 주세요.";
      } else {
        issueText += "\n\n로그인된 계정의 최근 주문 내역을 찾지 못했습니다.";
      }
      var issueActions = [
        { label: "3종 사진 교환·환불 접수하기", action: "form", category: "product_issue", orderId: orderNo },
        { label: "1:1 문의로 연결", action: "form", category: "delivery", orderId: orderNo }
      ];
      if (!loggedIn) issueActions.unshift({ label: "비회원 주문조회", action: "guest" });
      return { text: issueText, actions: issueActions };
    }

    if (/(맛|냄새|식감|경결점|포장\s*방법|크기|모양|단순\s*변심)/.test(q)) {
      return {
        text: "교환·환불 기준 안내\n· 맛·냄새·식감 등 사진으로 확인할 수 없는 주관적 평가, 가정용 상품의 경결점, 크기·모양의 차이, 포장 방법 변경·합포장은 교환·환불 대상이 아닙니다.\n· 다만 식감은 사진으로 식별 가능한 문제가 있을 때만 처리하며, 파손·변질 등 실제 문제가 있으면 배송 완료 후 24시간 이내 사진 3장(운송장·전체·문제)과 함께 접수해 주세요.",
        actions: [{ label: "3종 사진 교환·환불 접수하기", action: "form", category: "product_issue", orderId: orderNo }]
      };
    }

    if (/(쿠폰|지연\s*보상|출고\s*지연|할인\s*쿠폰|보상\s*쿠폰)/.test(q)) {
      return {
        text: "할인 쿠폰 · 리뷰 쿠폰 · 출고 지연 보상 안내\n· 회원가입 시 첫 가입 1,000원 할인 쿠폰(15,000원 이상 주문 시 사용)이 자동 발급됩니다.\n· 친구가 내 추천인 코드로 가입하고 첫 결제를 마치면 추천 감사 1,000원 할인 쿠폰(15,000원 이상 주문 시 사용)이 발급됩니다.\n· 결제 완료·배송완료된 본인 주문 상품에 리뷰를 작성하면 상품당 1회 리뷰 쿠폰이 자동 지급됩니다.\n  - 포토 리뷰(사진 1~4장 첨부): 2,000원 할인 (25,000원 이상 주문 시 사용)\n  - 일반 리뷰(사진 없음): 1,000원 할인 (15,000원 이상 주문 시 사용)\n· 결제 완료 후 주말·법정공휴일을 제외한 영업일 기준 3일이 지나도 송장이 등록되지 않는 등 출고가 늦어지면 결제 금액 구간별 보상 쿠폰이 주문당 1장 자동 발급됩니다.\n  - 30,000원 미만 결제: 1,000원 할인 (15,000원 이상 주문 시 사용)\n  - 30,000원 이상 ~ 50,000원 미만 결제: 2,000원 할인 (25,000원 이상 주문 시 사용)\n  - 50,000원 이상 결제: 3,000원 할인 (35,000원 이상 주문 시 사용)\n· 모든 쿠폰은 발급일로부터 30일 유효하며 1주문당 1장만 사용할 수 있습니다.\n· 보유 쿠폰은 마이페이지 > 보유 쿠폰에서 확인하고, 주문서의 '할인 쿠폰'에서 적용할 수 있습니다.",
        actions: [
          { label: "마이페이지 열기", action: "mypage" },
          { label: "1:1 문의로 연결", action: "form", category: "other", orderId: orderNo }
        ]
      };
    }

    if (/(배송|송장|택배|도착|언제|추적|조회|출고|마감|주문)/.test(q)) {
      var trackText = "배송·주문 조회 안내\n· 평일 오전 9시 이전 결제 완료 건은 당일 산지 출고를 원칙으로 하며, 상품·산지 사정에 따라 달라질 수 있습니다. 출고 후 보통 1~2일 안에 도착합니다.\n· 전 상품 기본 무료배송입니다. 제주·도서산간은 일부 상품은 배송이 불가하고, 나머지도 상품에 따라 추가배송비가 발생할 수 있습니다.\n· 결제 완료 후 주말·공휴일을 제외한 영업일 기준 3일 이상 출고가 지연되면 결제 금액 구간별 보상 쿠폰(1,000원·2,000원·3,000원)이 주문당 1장 자동 발급됩니다.";
      if (order) {
        trackText += "\n\n" + aiOrderSummaryLine(order);
        var trackNow = orderTrackingText(order);
        if (status === "cancelled") {
          trackText += "\n→ 취소된 주문입니다.";
        } else if (status === "delivered") {
          trackText += "\n→ 배송이 완료되었습니다. 마이페이지 > 주문 내역에서 리뷰를 남기실 수 있습니다.";
          if (trackNow) {
            trackText += "\n→ 송장: " + trackNow + " (배송조회: 마이페이지 > 주문 내역의 송장을 누르면 새 창으로 열립니다)";
          }
        } else if (trackNow) {
          trackText += "\n→ " + trackNow + "로 배송 중입니다. 도착까지 보통 1~2일이 걸리며 택배사 사정에 따라 달라질 수 있습니다.";
          trackText += "\n→ 배송조회: 마이페이지 > 주문 내역에서 송장 번호(배송조회 링크)를 누르면 배송조회 페이지가 새 창으로 열립니다.";
        } else if (status === "pending_payment") {
          trackText += "\n→ 아직 결제대기 중인 주문입니다. 결제 또는 가상계좌 입금이 확인되면 결제완료로 바뀌고 출고 준비가 시작됩니다.";
        } else if (status === "shipped") {
          trackText += "\n→ 출고되어 배송 중입니다. 송장 번호를 누르면 배송조회로 바로 연결됩니다.";
        } else {
          trackText += "\n→ 아직 송장이 등록되지 않았습니다. 출고 작업이 진행 중일 수 있으니 조금만 기다려 주세요.";
        }
      } else if (!loggedIn) {
        trackText += "\n\n비회원 주문은 마이페이지 주문 내역이 없어, 아래 '비회원 주문조회'에서 주문번호·연락처·주문조회 비밀번호로 확인해 주세요.";
      } else {
        trackText += "\n\n로그인된 계정의 최근 주문 내역을 찾지 못했습니다. 마이페이지 > 주문 내역에서 확인하시거나 1:1 문의로 알려 주세요.";
      }
      var trackActions = [{ label: "1:1 배송 문의 접수", action: "form", category: "delivery", orderId: orderNo }];
      if (!loggedIn) trackActions.unshift({ label: "비회원 주문조회", action: "guest" });
      return { text: trackText, actions: trackActions };
    }

    if (/(결제|카드|가상\s*계좌|무통장|토스|입금|영수증|현금영수증|세금계산서|승인)/.test(q)) {
      return {
        text: "결제·환불 처리 안내\n· 결제는 토스페이먼츠를 통해 신용·체크카드, 간편결제(토스페이·카카오페이·네이버페이), 가상계좌로 할 수 있습니다.\n· 가상계좌는 입금이 확인되면 결제완료로 처리되며, 입금 기한이 지나면 주문이 자동 취소됩니다.\n· 카드 결제 취소: 취소 승인 후 카드사 정책에 따라 3~5영업일 안에 청구가 취소됩니다.\n· 가상계좌 환불: 입금 확인 후 환불 계좌로 이체하며 처리에 1~3영업일이 걸립니다.\n· 현금영수증·세금계산서 발행은 1:1 문의로 요청해 주세요.",
        actions: [{ label: "1:1 문의로 연결", action: "form", category: "other", orderId: orderNo }]
      };
    }

    if (/(주소|배송지|연락처|우편번호|전화번호)/.test(q)) {
      return {
        text: "배송지·주소 변경 안내\n· 주문 후 주소·연락처 변경은 출고 전이라면 1:1 문의로 최대한 빨리 알려 주세요. 이미 출고된 주문은 변경할 수 없습니다.\n· 주소·연락처 오류로 배송되지 못하거나 반송된 경우 재배송 비용은 주문자 부담이며, 1일 이상 연락이 닿지 않아 폐기된 상품은 CS 처리가 어렵습니다.\n· 자주 쓰는 배송지는 마이페이지 > 배송지 관리에서 여러 개 저장하고 기본 배송지로 설정할 수 있습니다.",
        actions: [{ label: "1:1 배송 문의 접수", action: "form", category: "delivery", orderId: orderNo }]
      };
    }

    var fallbackActions = [{ label: "1:1 문의 접수하기", action: "form", category: "other", orderId: orderNo }];
    if (!loggedIn) fallbackActions.unshift({ label: "비회원 주문조회", action: "guest" });
    return {
      text: "질문을 정확히 이해하지 못했습니다. 주문·배송 조회, 주문 취소, 교환·반품, 제주·도서산간 배송, 결제·환불, 쿠폰·리뷰 쿠폰·출고 지연 보상에 대해 물어보시거나 '1:1 문의 남기기'로 담당자에게 남겨 주세요.\n" + CS_HOURS_TEXT,
      actions: fallbackActions
    };
  }

  function csAiMessageHtml(msg) {
    var role = msg && msg.role === "user" ? "user" : "bot";
    var text = escapeHtml((msg && msg.text) || "").replace(/\n/g, "<br>");
    var html = '<div class="cs-ai-msg is-' + role + '">';
    if (role === "bot") html += '<span class="cs-ai-avatar" aria-hidden="true">' + iconSvg("fruit") + "</span>";
    html += '<div class="cs-ai-bubble"><p>' + text + "</p>";
    var actions = (msg && Array.isArray(msg.actions)) ? msg.actions : [];
    if (actions.length) {
      html += '<div class="cs-ai-actions">' + actions.map(function (a) {
        var attrs = 'type="button" class="cs-ai-action" data-ai-action="' + escapeHtml(a.action || "form") + '"';
        if (a.category) attrs += ' data-ai-category="' + escapeHtml(a.category) + '"';
        if (a.orderId) attrs += ' data-ai-order="' + escapeHtml(a.orderId) + '"';
        return "<button " + attrs + ">" + escapeHtml(a.label || "문의하기") + "</button>";
      }).join("") + "</div>";
    }
    html += "</div></div>";
    return html;
  }

  function renderCsAiMessages() {
    if (!els.csAiMessages) return;
    els.csAiMessages.innerHTML = (state.csAiMessages || []).map(csAiMessageHtml).join("");
    if (typeof els.csAiMessages.scrollHeight === "number") {
      els.csAiMessages.scrollTop = els.csAiMessages.scrollHeight;
    }
  }

  function ensureCsAiGreeting() {
    if (!state.csAiMessages || !state.csAiMessages.length) {
      state.csAiMessages = [{
        role: "bot",
        text: "안녕하세요! 오늘의과일 AI 고객센터입니다.\n주문·배송 조회, 주문 취소, 교환·반품, 제주·도서산간 배송을 24시간 안내해 드립니다.\n비회원 주문은 '비회원 주문조회'에서 주문번호·연락처·주문조회 비밀번호로 배송 상태·송장 확인과 결제 취소를 바로 할 수 있습니다.\n궁금한 점을 입력하시거나 아래 빠른 질문을 눌러 주세요.",
        actions: [{ label: "비회원 주문조회", action: "guest" }]
      }];
    }
    renderCsAiMessages();
  }

  function askCsAi(question) {
    var q = String(question || "").trim();
    if (!q) return;
    ensureCsAiGreeting();
    state.csAiMessages.push({ role: "user", text: q });
    var reply = buildCsAiReply(q);
    state.csAiMessages.push({ role: "bot", text: reply.text || "", actions: reply.actions || [] });
    renderCsAiMessages();
    // 비회원 주문조회 의도면 AI 고객센터 채팅 안에 입력 카드를 바로 띄운다.
    if (reply.guestLookup) openGuestLookupStep(reply.prefillOrderNo || "");
  }

  function submitCsAi(event) {
    if (event) event.preventDefault();
    var q = String((els.csAiInput && els.csAiInput.value) || "").trim();
    if (!q) {
      if (els.csAiInput && els.csAiInput.focus) els.csAiInput.focus();
      return;
    }
    if (els.csAiInput) els.csAiInput.value = "";
    askCsAi(q);
  }

  function aiConnectToForm(orderId, category) {
    if (orderId) state.csOrderId = String(orderId);
    if (category && CS_CATEGORY_LABELS[category]) state.csCategory = category;
    if (!csMemberLoggedIn()) {
      // 1:1 문의 접수는 로그인 후 이용 — 로그인하면 접수 탭에서 이어서 작성한다.
      state.csTab = "form";
      if (els.csCategorySelect) els.csCategorySelect.value = state.csCategory;
      openAuth("login", "cs");
      return;
    }
    if (els.csCategorySelect) els.csCategorySelect.value = state.csCategory;
    renderCsOrderOptions();
    syncCsCategoryUi();
    setCsError("");
    setCsTab("form");
    if (els.csContentInput && els.csContentInput.focus) els.csContentInput.focus();
  }

  /* --- 사진 슬롯 (업로드 전 미리보기) ------------------------------- */

  function csFileSize(bytes) {
    var n = Number(bytes || 0);
    if (n >= 1024 * 1024) return (Math.round(n / (1024 * 102.4)) / 10) + "MB";
    if (n >= 1024) return Math.round(n / 1024) + "KB";
    return n + "B";
  }

  function csPhotoExt(name) {
    var match = /\.([0-9a-z]+)$/i.exec(String(name || ""));
    var ext = match ? match[1].toLowerCase() : "jpg";
    if (ext === "jpeg") ext = "jpg";
    if (["jpg", "png", "webp", "heic"].indexOf(ext) === -1) ext = "jpg";
    return ext;
  }

  function csPreviewUrl(file) {
    if (!file || !window.URL || typeof window.URL.createObjectURL !== "function") return "";
    try { return window.URL.createObjectURL(file); } catch (err) { return ""; }
  }

  function renderCsPhotoSlot(key) {
    var slot = csSlot(key);
    if (!slot) return;
    var file = state.csPhotos[key];
    var input = $(slot.input);
    if (input && input.parentElement && input.parentElement.classList) {
      input.parentElement.classList.toggle("is-filled", !!file);
      if (file) input.parentElement.classList.remove("is-missing");
    }
    var preview = $(slot.preview);
    if (!preview) return;
    if (!file) {
      preview.hidden = true;
      preview.innerHTML = "";
      return;
    }
    var url = csPreviewUrl(file);
    preview.hidden = false;
    preview.innerHTML =
      (url ? '<img src="' + escapeHtml(url) + '" alt="' + escapeHtml(slot.label) + ' 미리보기">' : iconSvg("image")) +
      '<span class="cs-photo-preview-info">' +
        '<span class="cs-photo-preview-name">' + escapeHtml(file.name || slot.label) + "</span>" +
        '<span class="cs-photo-preview-size">' + escapeHtml(csFileSize(file.size)) + "</span>" +
      "</span>" +
      '<button type="button" class="cs-photo-remove" data-cs-photo-remove="' + escapeHtml(key) + '">삭제</button>';
  }

  function setCsPhoto(key, file) {
    state.csPhotos[key] = file || null;
    renderCsPhotoSlot(key);
  }

  function clearCsPhoto(key) {
    state.csPhotos[key] = null;
    var slot = csSlot(key);
    if (slot) {
      var input = $(slot.input);
      if (input) input.value = "";
    }
    renderCsPhotoSlot(key);
  }

  function clearCsPhotos() {
    CS_PHOTO_SLOTS.forEach(function (slot) { clearCsPhoto(slot.key); });
  }

  function onCsPhotoChange(event) {
    var input = event && event.target;
    if (!input || typeof input.getAttribute !== "function") return;
    var key = input.getAttribute("data-cs-slot") || "";
    if (!csSlot(key)) return;
    var files = input.files;
    var file = files && files.length ? files[0] : null;
    if (!file) return;

    var type = String(file.type || "");
    if (type && CS_PHOTO_TYPES.indexOf(type) === -1) {
      setCsError("사진은 JPG·PNG·WEBP·HEIC 형식만 올릴 수 있습니다.");
      clearCsPhoto(key);
      return;
    }
    if (Number(file.size || 0) > CS_MAX_PHOTO_BYTES) {
      setCsError("사진 한 장은 5MB까지 올릴 수 있습니다. (" + csFileSize(file.size) + ")");
      clearCsPhoto(key);
      return;
    }

    setCsError("");
    setCsPhoto(key, file);
  }

  /* --- 접수 (Storage 업로드 → inquiries insert) ---------------------- */

  function csStorage() {
    if (!sb || !sb.storage || typeof sb.storage.from !== "function") return null;
    return sb.storage;
  }

  /* 비공개 버킷 cs-photos(public=false) 사진 주소
       - 새 업로드: objects 테이블에 객체 경로({user_id}/{파일명})를 저장한다.
       - 과거 행: 공개 상태일 때 저장된 public URL 에서 경로를 뽑아낸다.
       - 화면 표시: createSignedUrl(path, 3600) 로 1시간 유효한 서명 URL 을 발급해 <img src> 에 쓴다. */
  var CS_PHOTO_PATH_MARKER = "/storage/v1/object/public/cs-photos/";

  function csPhotoPath(value) {
    var text = String(value || "").trim();
    if (!text) return "";
    var at = text.indexOf(CS_PHOTO_PATH_MARKER);
    if (at >= 0) {
      var extracted = text.slice(at + CS_PHOTO_PATH_MARKER.length).split("?")[0];
      try { return decodeURIComponent(extracted).replace(/^\/+/, ""); } catch (err) { return extracted.replace(/^\/+/, ""); }
    }
    if (/^https?:\/\//i.test(text)) return "";
    return text.replace(/^\/+/, "");
  }

  function signCsPhoto(path, onOk, onFail) {
    if (!path || !csStorage()) { onFail && onFail(); return; }
    try {
      var bucket = csStorage().from("cs-photos");
      if (!bucket || typeof bucket.createSignedUrl !== "function") { onFail && onFail(); return; }
      var ret = bucket.createSignedUrl(path, 3600);
      if (!ret || typeof ret.then !== "function") { onFail && onFail(); return; }
      ret.then(function (res) {
        var url = (res && !res.error && res.data) ? (res.data.signedUrl || res.data.signedURL || "") : "";
        if (url) onOk(url); else (onFail && onFail());
      }, function () { onFail && onFail(); });
    } catch (err) {
      onFail && onFail();
    }
  }

  function signCsPhotosInRows(rows, done) {
    var tasks = [];
    (rows || []).forEach(function (row) {
      if (!row) return;
      row.__signed = {};
      CS_PHOTO_FIELDS.forEach(function (meta) {
        var raw = row[meta.field];
        if (!raw) return;
        var path = csPhotoPath(raw);
        if (!path) return;
        tasks.push({ row: row, key: meta.key, path: path });
      });
    });
    if (!tasks.length) { done(); return; }
    var pending = tasks.length;
    tasks.forEach(function (task) {
      var settle = function (url) {
        task.row.__signed[task.key] = url || "";
        pending -= 1;
        if (pending === 0) done();
      };
      signCsPhoto(task.path, settle, function () { settle(""); });
    });
  }

  var CS_PHOTO_FIELDS = [
    { key: "waybill", field: "photo_waybill_url", label: "운송장" },
    { key: "all", field: "photo_all_url", label: "전체" },
    { key: "issue", field: "photo_issue_url", label: "문제" }
  ];

  function uploadCsPhoto(slotKey, file) {
    var ext = csPhotoExt(file && file.name);
    var path = state.user.id + "/" + Date.now().toString(36) + "-" + slotKey + "-" + randomCode().toLowerCase() + "." + ext;
    var bucket = csStorage().from("cs-photos");
    return bucket.upload(path, file, {
      cacheControl: "3600",
      upsert: false,
      contentType: String((file && file.type) || "image/jpeg")
    }).then(function (res) {
      if (res && res.error) throw res.error;
      // 비공개 버킷 — 공개 URL 대신 객체 경로만 돌려주고, 화면 표시 시 서명 URL 을 발급한다.
      return path;
    });
  }

  function setCsBusy(busy) {
    state.csBusy = !!busy;
    if (els.csSubmitBtn) {
      els.csSubmitBtn.disabled = !!busy;
      els.csSubmitBtn.textContent = busy ? "접수 중…" : "문의 접수";
    }
  }

  function submitCs(event) {
    if (event) event.preventDefault();
    if (state.csBusy) return;
    setCsError("");

    if (!MODE_HAS_AUTH() || !state.user) { openAuth("login", "cs"); return; }

    var category = currentCsCategory();
    var orderId = currentCsOrderId();
    var content = String((els.csContentInput && els.csContentInput.value) || "").trim();

    if (content.length < 5) {
      setCsError("문의 내용을 5자 이상 적어 주세요.");
      if (els.csContentInput && els.csContentInput.focus) els.csContentInput.focus();
      return;
    }

    var missing = [];
    if (category === "product_issue") {
      CS_PHOTO_SLOTS.forEach(function (slot) {
        if (!state.csPhotos[slot.key]) missing.push(slot.label);
      });
    }
    if (els.csAgreePrivacy && !els.csAgreePrivacy.checked) {
      setCsError("문의 처리 및 산지 교환·환불 확인을 위한 개인정보(운송장 정보 포함) 수집·이용에 동의해 주세요.");
      if (els.csAgreePrivacy.focus) els.csAgreePrivacy.focus();
      return;
    }
    if (missing.length) {
      CS_PHOTO_SLOTS.forEach(function (slot) {
        if (state.csPhotos[slot.key]) return;
        var input = $(slot.input);
        if (input && input.parentElement && input.parentElement.classList) {
          input.parentElement.classList.add("is-missing");
        }
      });
      setCsError("상품 문제(교환·환불) 문의는 사진 3장이 모두 필요합니다. 빠진 사진: " + missing.join(", "));
      return;
    }

    var photoKeys = category === "product_issue" ? CS_PHOTO_SLOTS.map(function (s) { return s.key; }) : [];
    var urls = {};
    setCsBusy(true);

    var save = function () {
      sb.from("inquiries")
        .insert({
          user_id: state.user.id,
          order_id: orderId || null,
          category: category,
          content: content,
          photo_waybill_url: urls.waybill || null,
          photo_all_url: urls.all || null,
          photo_issue_url: urls.issue || null,
          status: "received"
        })
        .select()
        .then(function (res) {
          setCsBusy(false);
          if (res && res.error) {
            setCsError("문의를 접수하지 못했습니다. " + (res.error.message || "잠시 후 다시 시도해 주세요."));
            return;
          }
          resetCsForm(orderId);
          toast("문의를 접수했습니다. 확인 후 순서대로 답변드립니다.");
          setCsTab("history");
          loadCsHistory();
        });
    };

    var fail = function (err) {
      setCsBusy(false);
      setCsError("사진을 올리지 못했습니다. " + ((err && err.message) || "잠시 후 다시 시도해 주세요."));
    };

    var next = function (index) {
      if (index >= photoKeys.length) { save(); return; }
      if (!csStorage()) { fail({ message: "사진 저장소를 사용할 수 없습니다." }); return; }
      var key = photoKeys[index];
      uploadCsPhoto(key, state.csPhotos[key]).then(function (url) {
        urls[key] = url;
        next(index + 1);
      }, fail);
    };

    next(0);
  }

  function resetCsForm(orderId) {
    if (els.csContentInput) els.csContentInput.value = "";
    if (els.csAgreePrivacy) els.csAgreePrivacy.checked = false;
    clearCsPhotos();
    state.csOrderId = orderId || "";
    state.csCategory = "product_issue";
    if (els.csCategorySelect) els.csCategorySelect.value = "product_issue";
    renderCsOrderOptions();
    syncCsCategoryUi();
    setCsError("");
  }

  /* --- 내 문의 내역 -------------------------------------------------- */

  function loadCsHistory() {
    if (!MODE_HAS_AUTH() || !state.user) return;
    if (els.csHistoryLoading) els.csHistoryLoading.hidden = false;
    sb.from("inquiries")
      .select("*")
      .eq("user_id", state.user.id)
      .order("created_at", { ascending: false })
      .limit(30)
      .then(function (res) {
        if (els.csHistoryLoading) els.csHistoryLoading.hidden = true;
        if (res && res.error && window.console) {
          console.warn("[오늘의과일] 문의 내역 조회 실패:", res.error);
        }
        var rows = (res && !res.error && res.data) ? res.data : [];
        signCsPhotosInRows(rows, function () {
          state.csInquiries = rows;
          renderCsHistory(rows);
        });
      });
  }

  function csPhotoStrip(row) {
    var signed = (row && row.__signed) || {};
    var photos = [
      { raw: row.photo_waybill_url, url: signed.waybill, label: "운송장" },
      { raw: row.photo_all_url, url: signed.all, label: "전체" },
      { raw: row.photo_issue_url, url: signed.issue, label: "문제" }
    ].filter(function (photo) { return !!photo.raw; });
    if (!photos.length) return "";
    return '<div class="cs-item-photos">' + photos.map(function (photo) {
      if (!photo.url) {
        return '<span class="cs-item-photo">' + escapeHtml(photo.label) + ' 사진 <small>(불러올 수 없음)</small></span>';
      }
      return '<span class="cs-item-photo">' +
        '<img src="' + escapeHtml(photo.url) + '" alt="' + escapeHtml(photo.label) + ' 사진" loading="lazy" decoding="async">' +
        escapeHtml(photo.label) +
        "</span>";
    }).join("") + "</div>";
  }

  function renderCsHistory(rows) {
    if (!els.csHistoryList) return;
    var list = rows || [];
    if (els.csHistoryEmpty) els.csHistoryEmpty.hidden = list.length > 0;
    els.csHistoryList.innerHTML = list.map(function (row) {
      var category = String((row && row.category) || "");
      var label = CS_CATEGORY_LABELS[category] || "문의";
      return (
        '<li class="cs-item" data-inquiry-id="' + escapeHtml(row.id || "") + '">' +
          '<div class="cs-item-head">' +
            '<span class="cs-item-category">' + escapeHtml(label) + "</span>" +
            csStatusBadge(row.status) +
            '<span class="cs-item-date">' + escapeHtml(formatDateTime(row.created_at)) + "</span>" +
          "</div>" +
          (row.order_id ? '<p class="cs-item-order">주문 ' + escapeHtml(row.order_id) + "</p>" : "") +
          '<p class="cs-item-content">' + escapeHtml(row.content || "") + "</p>" +
          csPhotoStrip(row) +
          (row.admin_reply ? '<div class="cs-reply"><strong>답변</strong><p>' + escapeHtml(row.admin_reply) + "</p></div>" : "") +
        "</li>"
      );
    }).join("");
  }

  function clearCsState() {
    state.csInquiries = [];
    state.csOrderId = "";
    state.csCategory = "product_issue";
    state.csAiMessages = [];
    if (els.csHistoryList) els.csHistoryList.innerHTML = "";
    if (els.csHistoryEmpty) els.csHistoryEmpty.hidden = false;
    if (els.csAiMessages) els.csAiMessages.innerHTML = "";
    if (els.csAiInput) els.csAiInput.value = "";
    resetGuestLookupChat();
    clearCsPhotos();
    setCsError("");
  }

  /* ------------------------------------------------------------------ */
  /* 관리자 CS — Supabase Access Token + profiles.role === 'admin'        */
  /* ------------------------------------------------------------------ */

  var ADMIN_CS_DEFAULT_FILTER = "received";
  var ADMIN_CS_FILTERS = [
    { id: "adminCsTabReceived", value: "received" },
    { id: "adminCsTabInProgress", value: "in_progress" },
    { id: "adminCsTabResolved", value: "resolved" }
  ];
  var ADMIN_CS_REPLY_STATUSES = ["received", "in_progress", "resolved"];

  var ADMIN_CS_MAX_REPLY = 2000;

  function normalizeAdminCsFilter(filter) {
    var value = String(filter || "");
    for (var i = 0; i < ADMIN_CS_FILTERS.length; i++) {
      if (ADMIN_CS_FILTERS[i].value === value) return value;
    }
    return ADMIN_CS_DEFAULT_FILTER;
  }

  function resetAdminCsState() {
    state.adminCsInquiries = [];
    state.adminCsFilter = ADMIN_CS_DEFAULT_FILTER;
    state.adminCsSaving = "";
    if (els.adminCsList) els.adminCsList.innerHTML = "";
    if (els.adminCsEmpty) els.adminCsEmpty.hidden = true;
    if (els.adminCsError) els.adminCsError.textContent = "";
    if (els.adminCsLoading) els.adminCsLoading.hidden = true;
    syncAdminCsTabs();
  }

  function syncAdminCsTabs() {
    var active = normalizeAdminCsFilter(state.adminCsFilter);
    ADMIN_CS_FILTERS.forEach(function (tab) {
      var el = els[tab.id];
      if (!el) return;
      var on = tab.value === active;
      el.classList.toggle("is-active", on);
      el.setAttribute("aria-selected", String(on));
    });
  }

  function adminCsErrorText(result) {
    var body = result && result.body;
    var detail = body && body.detail ? body.detail : body;
    if (detail && typeof detail === "object" && detail.message) return String(detail.message);
    if (result && result.status === 401) return "로그인이 필요합니다. 다시 로그인해 주세요.";
    if (result && result.status === 403) return "관리자만 사용할 수 있습니다.";
    return "요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";
  }

  // 관리자 API 호출 — 로그인 세션의 Access Token 을 Authorization: Bearer 로,
  // 2차 인증 토큰(sessionStorage 의 admin_2fa_token)을 X-Admin-2FA-Token 헤더로 보낸다.
  function adminCsApi(path, method, body) {
    return sb.auth.getSession().then(function (res) {
      var session = res && res.data ? res.data.session : null;
      var token = session && (session.access_token || "");
      if (!token) throw new Error("로그인 세션이 없습니다.");
      var headers = { "Authorization": "Bearer " + token };
      var twofa = getAdmin2faToken();
      if (twofa) headers["X-Admin-2FA-Token"] = twofa;
      var opts = { method: method || "GET", headers: headers };
      if (body !== undefined && body !== null) {
        headers["Content-Type"] = "application/json";
        opts.body = JSON.stringify(body);
      }
      return fetch(apiUrl(path), opts);
    }).then(function (res) {
      return res.json().then(function (data) {
        return { ok: res.ok, status: res.status, body: data };
      }, function () {
        return { ok: res.ok, status: res.status, body: {} };
      });
    });
  }

  /* ------------------------------------------------------------------ */
  /* 관리자 2차 인증(6자리 OTP → 8시간 admin_2fa_token)                     */
  /* ------------------------------------------------------------------ */

  function getAdmin2faToken() {
    var token = sessionGet(ADMIN_2FA_TOKEN_KEY) || "";
    if (!token) return "";
    var exp = sessionGet(ADMIN_2FA_EXPIRES_KEY) || "";
    if (exp) {
      var t = Date.parse(exp);
      if (isFinite(t) && t <= Date.now()) {
        clearAdmin2faToken();
        return "";
      }
    }
    return token;
  }

  function hasValidAdmin2faToken() {
    return !!getAdmin2faToken();
  }

  function setAdmin2faToken(token, expiresAt) {
    sessionSet(ADMIN_2FA_TOKEN_KEY, String(token || ""));
    if (expiresAt) sessionSet(ADMIN_2FA_EXPIRES_KEY, String(expiresAt));
    else sessionRemove(ADMIN_2FA_EXPIRES_KEY);
  }

  function clearAdmin2faToken() {
    sessionRemove(ADMIN_2FA_TOKEN_KEY);
    sessionRemove(ADMIN_2FA_EXPIRES_KEY);
  }

  function isAdmin2faRequired(result) {
    if (!result || result.status !== 403) return false;
    var detail = result.body && result.body.detail;
    if (detail === "admin_2fa_required") return true;
    return !!(detail && typeof detail === "object" && detail.code === "admin_2fa_required");
  }

  function syncAdmin2faButtons() {
    if (els.admin2faResendBtn) {
      els.admin2faResendBtn.disabled = !!state.admin2faSending;
      els.admin2faResendBtn.textContent = state.admin2faSending ? "보내는 중…" : "인증번호 다시 받기";
    }
    if (els.admin2faVerifyBtn) {
      els.admin2faVerifyBtn.disabled = !!state.admin2faVerifying;
      els.admin2faVerifyBtn.textContent = state.admin2faVerifying ? "확인 중…" : "인증하고 계속";
    }
  }

  function openAdmin2faGate(autoRequest) {
    if (els.admin2faCode) els.admin2faCode.value = "";
    if (els.admin2faError) els.admin2faError.textContent = "";
    if (els.admin2faStatus) els.admin2faStatus.textContent = "";
    state.admin2faSending = false;
    state.admin2faVerifying = false;
    syncAdmin2faButtons();
    openModal(els.admin2faModal);
    if (autoRequest) requestAdmin2faCode();
  }

  function requestAdmin2faCode() {
    if (state.admin2faSending) return;
    if (!MODE_HAS_AUTH() || !state.user) return;
    state.admin2faSending = true;
    syncAdmin2faButtons();
    if (els.admin2faError) els.admin2faError.textContent = "";
    if (els.admin2faStatus) els.admin2faStatus.textContent = "등록된 관리자 기기로 인증번호를 보내는 중…";
    adminCsApi("/api/admin/2fa/request", "POST", null).then(function (result) {
      state.admin2faSending = false;
      syncAdmin2faButtons();
      if (!result.ok || !result.body || result.body.ok === false) {
        var detail = result.body && result.body.detail;
        var message = (detail && (detail.message || detail.code)) || "인증번호를 보내지 못했습니다. 잠시 후 다시 시도해 주세요.";
        if (els.admin2faStatus) els.admin2faStatus.textContent = "";
        if (els.admin2faError) els.admin2faError.textContent = message;
        return;
      }
      var ttl = Math.round((Number(result.body.expires_in) || 300) / 60) || 5;
      if (els.admin2faStatus) els.admin2faStatus.textContent = "등록된 관리자 기기로 6자리 인증번호를 보냈어요. " + ttl + "분 안에 입력해 주세요.";
      toast("등록된 관리자 기기로 인증번호를 보냈습니다.");
    }).catch(function () {
      state.admin2faSending = false;
      syncAdmin2faButtons();
      if (els.admin2faStatus) els.admin2faStatus.textContent = "";
      if (els.admin2faError) els.admin2faError.textContent = "인증번호를 보내지 못했습니다. 잠시 후 다시 시도해 주세요.";
    });
  }

  function submitAdmin2fa(event) {
    if (event) event.preventDefault();
    if (state.admin2faVerifying) return;
    var raw = String(els.admin2faCode && els.admin2faCode.value || "").replace(/\D/g, "");
    if (!/^\d{6}$/.test(raw)) {
      if (els.admin2faError) els.admin2faError.textContent = "6자리 숫자 인증번호를 입력해 주세요.";
      if (els.admin2faCode) els.admin2faCode.focus({ preventScroll: true });
      return;
    }
    if (els.admin2faError) els.admin2faError.textContent = "";
    state.admin2faVerifying = true;
    syncAdmin2faButtons();
    adminCsApi("/api/admin/2fa/verify", "POST", { code: raw }).then(function (result) {
      state.admin2faVerifying = false;
      syncAdmin2faButtons();
      if (!result.ok || !result.body || result.body.ok === false) {
        var detail = result.body && result.body.detail;
        var message = (detail && (detail.message || detail.code)) || "인증번호가 올바르지 않습니다. 다시 확인해 주세요.";
        if (els.admin2faError) els.admin2faError.textContent = message;
        toast(message);
        return;
      }
      var token = String(result.body.admin_2fa_token || result.body.token || "");
      if (!token) {
        if (els.admin2faError) els.admin2faError.textContent = "인증 응답을 확인하지 못했습니다. 다시 시도해 주세요.";
        return;
      }
      setAdmin2faToken(token, result.body.expires_at || "");
      var resume = state.admin2faResume;
      state.admin2faResume = "";
      if (els.admin2faCode) els.admin2faCode.value = "";
      closeModal(els.admin2faModal);
      toast("관리자 2차 인증이 완료되었습니다.");
      if (resume === "dashboard" || resume.indexOf("dashboard-") === 0) {
        var dashTab = resume.indexOf("dashboard-") === 0 ? resume.slice("dashboard-".length) : state.adminDashTab;
        openAdminDashboard(dashTab || "orders");
      }
    }).catch(function () {
      state.admin2faVerifying = false;
      syncAdmin2faButtons();
      if (els.admin2faError) els.admin2faError.textContent = "인증에 실패했습니다. 잠시 후 다시 시도해 주세요.";
    });
  }

  // 403 admin_2fa_required → 토큰을 비우고 2차 인증 모달을 다시 띄운다.
  function handleAdmin2faRequired(resume) {
    clearAdmin2faToken();
    state.admin2faResume = resume || ("dashboard-" + (state.adminDashTab || "orders"));
    if (els.admin2faModal && els.admin2faModal.hidden) openAdmin2faGate(true);
  }

  // 로그인·세션 복원 후 프로필이 로드되면 — 관리자는 대시보드로 바로 진입한다.
  // 유효한 2FA 토큰이 있으면 곧바로 대시보드, 없으면 2차 인증 모달을 띄우고 통과 시 대시보드로 간다.
  function maybeEnterAdminDashboard() {
    if (!isAdminUser()) return;
    if (state.adminAutoEntryDone) return;
    state.adminAutoEntryDone = true;
    state.admin2faPromptPending = false;
    if (hasValidAdmin2faToken()) {
      openAdminDashboard("orders", true);
      return;
    }
    state.admin2faResume = "dashboard";
    if (!els.admin2faModal || els.admin2faModal.hidden) openAdmin2faGate(true);
  }

  var ADMIN_DASH_TABS = ["orders", "cs", "traffic"];
  var ADMIN_DASH_PANELS = {
    orders: { tab: "adminDashTabOrders", panel: "adminDashPanelOrders" },
    cs: { tab: "adminDashTabCs", panel: "adminDashPanelCs" },
    traffic: { tab: "adminDashTabTraffic", panel: "adminDashPanelTraffic" }
  };

  function normalizeAdminDashTab(tab) {
    var value = String(tab || "");
    return ADMIN_DASH_TABS.indexOf(value) >= 0 ? value : "orders";
  }

  function syncAdminDashTabs() {
    var active = normalizeAdminDashTab(state.adminDashTab);
    state.adminDashTab = active;
    ADMIN_DASH_TABS.forEach(function (key) {
      var ids = ADMIN_DASH_PANELS[key];
      var tabEl = els[ids.tab];
      var panelEl = els[ids.panel];
      var on = key === active;
      if (tabEl) {
        tabEl.classList.toggle("is-active", on);
        tabEl.setAttribute("aria-selected", String(on));
      }
      if (panelEl) panelEl.hidden = !on;
    });
  }

  function setAdminDashTab(tab) {
    state.adminDashTab = normalizeAdminDashTab(tab);
    syncAdminDashTabs();
    if (state.adminDashTab === "cs") loadAdminInquiries();
    else if (state.adminDashTab === "traffic") loadAdminTraffic(false);
    else loadAdminOrders();
  }

  function openAdminDashboard(tab, silent) {
    if (!MODE_HAS_AUTH() || !state.user) { openAuth("login", "mypage"); return; }
    if (!isAdminUser()) {
      if (!silent) toast("관리자만 사용할 수 있는 메뉴입니다.");
      return;
    }
    if (!hasValidAdmin2faToken()) {
      state.admin2faResume = "dashboard-" + normalizeAdminDashTab(tab || state.adminDashTab);
      if (els.admin2faModal && els.admin2faModal.hidden) openAdmin2faGate(true);
      return;
    }
    state.adminAutoEntryDone = true;
    state.adminDashTab = normalizeAdminDashTab(tab || state.adminDashTab);
    syncAdminDashTabs();
    syncAdminOrderTabs();
    renderAdminSummary();
    openModal(els.adminDashboardView);
    loadAdminSummary();
    if (state.adminDashTab === "cs") loadAdminInquiries();
    else if (state.adminDashTab === "traffic") loadAdminTraffic(false);
    else loadAdminOrders();
  }

  function refreshAdminDashboard() {
    if (!isAdminUser() || !hasValidAdmin2faToken()) return;
    loadAdminSummary(true);
    if (state.adminDashTab === "cs") loadAdminInquiries();
    else if (state.adminDashTab === "traffic") renderAdminTraffic();
    else loadAdminOrders();
  }

  /* 관리자 대시보드 — 상단 요약 카드(순수 고객 기준 + 관리자 별도) */
  function adminDashInt(value) {
    if (value === null || value === undefined) return "-";
    var n = Number(value);
    return isFinite(n) ? String(n) : "-";
  }

  function adminPaidRecentCount(orders) {
    var list = Array.isArray(orders) ? orders : [];
    var now = Date.now();
    var paidStatus = { paid: true, vendor_ordered: true, shipped: true, delivered: true };
    var count = 0;
    list.forEach(function (row) {
      if (!row || !paidStatus[String(row.status || "")]) return;
      var paidAt = row.paid_at ? Date.parse(row.paid_at) : NaN;
      if (!isFinite(paidAt)) return;
      if (paidAt >= now - 24 * 60 * 60 * 1000 && paidAt <= now + 10 * 60 * 1000) count += 1;
    });
    return count;
  }

  function renderAdminSummary() {
    var traffic = state.adminTraffic || {};
    var c24 = traffic.behavior_24h || null;
    var a24 = traffic.admin_behavior_24h || null;
    var pairs = [
      ["adminSummaryVisits", "adminSummaryVisitsAdmin", "sessions"],
      ["adminSummaryClicks", "adminSummaryClicksAdmin", "product_clicks"],
      ["adminSummaryCarts", "adminSummaryCartsAdmin", "add_to_cart"],
      ["adminSummaryCheckouts", "adminSummaryCheckoutsAdmin", "checkout_starts"]
    ];
    pairs.forEach(function (p) {
      if (els[p[0]]) els[p[0]].textContent = c24 ? adminDashInt(c24[p[2]]) : "-";
      if (els[p[1]]) els[p[1]].textContent = "관리자 별도 " + (a24 ? adminDashInt(a24[p[2]]) : "-");
    });
    if (els.adminSummaryPaid) {
      els.adminSummaryPaid.textContent = state.adminSummaryOrders ? String(adminPaidRecentCount(state.adminSummaryOrders)) : "-";
    }
    if (els.adminSummaryPaidSub) els.adminSummaryPaidSub.textContent = "최근 24시간 결제일시 기준";
    if (els.adminSummaryInquiries) {
      els.adminSummaryInquiries.textContent = state.adminReceivedCount === null ? "-" : String(state.adminReceivedCount);
    }
    if (els.adminSummaryInquiriesSub) els.adminSummaryInquiriesSub.textContent = "접수 상태 문의";
  }

  function loadAdminSummary(force) {
    if (!isAdminUser()) return;
    loadAdminTraffic(!!force);
    adminCsApi("/api/admin/inquiries?status=received", "GET").then(function (result) {
      if (isAdmin2faRequired(result)) { handleAdmin2faRequired("dashboard-cs"); return; }
      if (result.ok && result.body && result.body.ok !== false) {
        state.adminReceivedCount = Array.isArray(result.body.inquiries)
          ? result.body.inquiries.length
          : (Number(result.body.count) || 0);
      }
      renderAdminSummary();
    }).catch(function () { renderAdminSummary(); });
    adminCsApi("/api/admin/orders?limit=50", "GET").then(function (result) {
      if (isAdmin2faRequired(result)) { handleAdmin2faRequired("dashboard-orders"); return; }
      if (result.ok && result.body && result.body.ok !== false) {
        state.adminSummaryOrders = Array.isArray(result.body.orders) ? result.body.orders : [];
      }
      renderAdminSummary();
    }).catch(function () { renderAdminSummary(); });
  }

  /* 관리자 대시보드 — 유입·체류 탭 (순수 고객 behavior_* + 관리자 admin_behavior_*) */
  function adminAvgDurationText(stats) {
    if (!stats) return "-";
    if (stats.avg_duration_sec === null || stats.avg_duration_sec === undefined) return "-";
    return String(stats.avg_duration_sec) + "초 (" + adminDashInt(stats.duration_samples) + "건)";
  }

  function adminFunnelHtml(stats) {
    if (!stats) {
      return '<dt>방문(세션)</dt><dd>-</dd><dt>페이지뷰</dt><dd>-</dd><dt>상품클릭</dt><dd>-</dd>' +
        '<dt>장바구니</dt><dd>-</dd><dt>결제시도</dt><dd>-</dd><dt>평균 체류</dt><dd>-</dd>';
    }
    return '<dt>방문(세션)</dt><dd>' + escapeHtml(adminDashInt(stats.sessions)) + '</dd>' +
      '<dt>페이지뷰</dt><dd>' + escapeHtml(adminDashInt(stats.page_views)) + '</dd>' +
      '<dt>상품클릭</dt><dd>' + escapeHtml(adminDashInt(stats.product_clicks)) + '</dd>' +
      '<dt>장바구니</dt><dd>' + escapeHtml(adminDashInt(stats.add_to_cart)) + '</dd>' +
      '<dt>결제시도</dt><dd>' + escapeHtml(adminDashInt(stats.checkout_starts)) + '</dd>' +
      '<dt>평균 체류</dt><dd>' + escapeHtml(adminAvgDurationText(stats)) + '</dd>';
  }

  function adminTopProductsHtml(stats) {
    var list = stats && Array.isArray(stats.top_products) ? stats.top_products : [];
    if (!list.length) return '<li>상품 클릭 기록이 없습니다.</li>';
    return list.map(function (item) {
      var name = String((item && item.product_name) || (item && item.product_id) || "상품");
      var clicks = Number((item && item.clicks) || 0);
      return '<li><strong>' + escapeHtml(name) + '</strong><span>' + escapeHtml(String(clicks)) + '회</span></li>';
    }).join("");
  }

  function renderAdminTraffic() {
    var traffic = state.adminTraffic;
    var ok = !!(traffic && traffic.behavior_24h);
    if (els.adminTrafficLoading) els.adminTrafficLoading.hidden = !state.adminTrafficLoading;
    if (els.adminTrafficError) {
      els.adminTrafficError.textContent = state.adminTrafficLoading ? "" : (state.adminTrafficErrorText || "");
    }
    var b24 = ok ? traffic.behavior_24h : null;
    var b7 = ok ? traffic.behavior_7d : null;
    var a24 = ok ? traffic.admin_behavior_24h : null;
    var a7 = ok ? traffic.admin_behavior_7d : null;
    if (els.adminTrafficFunnel24h) els.adminTrafficFunnel24h.innerHTML = adminFunnelHtml(b24);
    if (els.adminTrafficFunnel7d) els.adminTrafficFunnel7d.innerHTML = adminFunnelHtml(b7);
    if (els.adminTrafficAdmin24h) els.adminTrafficAdmin24h.innerHTML = adminFunnelHtml(a24);
    if (els.adminTrafficAdmin7d) els.adminTrafficAdmin7d.innerHTML = adminFunnelHtml(a7);
    if (els.adminTrafficTopProducts24h) els.adminTrafficTopProducts24h.innerHTML = adminTopProductsHtml(b24);
    if (els.adminTrafficTopProducts7d) els.adminTrafficTopProducts7d.innerHTML = adminTopProductsHtml(b7);
    if (els.adminTrafficCfValues) {
      var cf24 = traffic && traffic.web_analytics_24h;
      var cf7 = traffic && traffic.web_analytics_7d;
      els.adminTrafficCfValues.textContent = (cf24 && cf7)
        ? ("24시간 방문 " + adminDashInt(cf24.visits) + " · 페이지뷰 " + adminDashInt(cf24.pageviews) +
           " / 7일 방문 " + adminDashInt(cf7.visits) + " · 페이지뷰 " + adminDashInt(cf7.pageviews))
        : "Cloudflare 유입 통계를 불러올 수 없습니다.";
    }
  }

  function loadAdminTraffic(force) {
    if (!isAdminUser()) return;
    if (state.adminTrafficLoading) return;
    if (state.adminTraffic && state.adminTrafficLoaded && !force) {
      renderAdminTraffic();
      renderAdminSummary();
      return;
    }
    state.adminTrafficLoading = true;
    state.adminTrafficErrorText = "";
    if (els.adminTrafficError) els.adminTrafficError.textContent = "";
    if (els.adminTrafficLoading) els.adminTrafficLoading.hidden = false;
    fetch(apiUrl("/api/public/traffic"), { method: "GET", credentials: "omit" })
      .then(function (res) {
        return res.json().then(function (data) {
          return { ok: res.ok, status: res.status, body: data };
        }, function () { return { ok: res.ok, status: res.status, body: {} }; });
      })
      .then(function (result) {
        state.adminTrafficLoading = false;
        var body = result && result.body ? result.body : null;
        if (!result.ok || !body || (body.ok === false && body.available === false && body.behavior_24h === undefined)) {
          state.adminTrafficErrorText = "유입·체류 통계를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.";
        } else if (body.behavior_24h === undefined) {
          state.adminTrafficErrorText = "유입·체류 통계를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.";
        } else if (body.behavior_24h === null) {
          state.adminTraffic = body;
          state.adminTrafficLoaded = true;
          state.adminTrafficErrorText = "방문 행동 통계 저장소를 조회하지 못했습니다. 잠시 후 다시 시도해 주세요.";
        } else {
          state.adminTraffic = body;
          state.adminTrafficLoaded = true;
          state.adminTrafficErrorText = "";
        }
        renderAdminTraffic();
        renderAdminSummary();
      })
      .catch(function () {
        state.adminTrafficLoading = false;
        state.adminTrafficErrorText = "유입·체류 통계를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.";
        renderAdminTraffic();
        renderAdminSummary();
      });
  }

  function openAdminCs() {
    openAdminDashboard("cs");
  }

  function setAdminCsFilter(filter) {
    state.adminCsFilter = normalizeAdminCsFilter(filter);
    syncAdminCsTabs();
    loadAdminInquiries();
  }

  function loadAdminInquiries() {
    if (!isAdminUser()) return;
    var filter = normalizeAdminCsFilter(state.adminCsFilter);
    state.adminCsFilter = filter;
    syncAdminCsTabs();
    if (els.adminCsLoading) els.adminCsLoading.hidden = false;
    if (els.adminCsError) els.adminCsError.textContent = "";
    adminCsApi("/api/admin/inquiries?status=" + encodeURIComponent(filter), "GET")
      .then(function (result) {
        if (els.adminCsLoading) els.adminCsLoading.hidden = true;
        if (isAdmin2faRequired(result)) {
          state.adminCsInquiries = [];
          renderAdminInquiries([]);
          handleAdmin2faRequired("dashboard-cs");
          return;
        }
        if (!result.ok || !result.body || result.body.ok === false) {
          if (els.adminCsError) els.adminCsError.textContent = adminCsErrorText(result);
          state.adminCsInquiries = [];
          renderAdminInquiries([]);
          return;
        }
        state.adminCsInquiries = Array.isArray(result.body.inquiries) ? result.body.inquiries : [];
        if (filter === "received") {
          state.adminReceivedCount = state.adminCsInquiries.length;
          renderAdminSummary();
        }
        renderAdminInquiries(state.adminCsInquiries);
      })
      .catch(function () {
        if (els.adminCsLoading) els.adminCsLoading.hidden = true;
        if (els.adminCsError) els.adminCsError.textContent = "문의 목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.";
        state.adminCsInquiries = [];
        renderAdminInquiries([]);
      });
  }

  function renderAdminInquiries(rows) {
    if (!els.adminCsList) return;
    var list = Array.isArray(rows) ? rows : [];
    els.adminCsList.innerHTML = list.map(adminInquiryCardHtml).join("");
    if (els.adminCsEmpty) els.adminCsEmpty.hidden = list.length > 0;
  }

  function adminInquiryPhotosHtml(row) {
    var urls = (row && row.photo_urls) || {};
    var defs = [
      { key: "waybill", label: "운송장" },
      { key: "all", label: "전체" },
      { key: "issue", label: "문제" }
    ];
    var parts = [];
    defs.forEach(function (def) {
      var url = urls[def.key] || "";
      if (!url) return;
      parts.push(
        '<a class="admin-cs-photo" href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer" title="' + escapeHtml(def.label) + ' 사진 크게 보기">' +
          '<img src="' + escapeHtml(url) + '" alt="' + escapeHtml(def.label) + ' 사진" loading="lazy" decoding="async">' +
          '<span class="admin-cs-photo-label" aria-hidden="true">' + escapeHtml(def.label) + '</span>' +
          '<span class="sr-only">새 창에서 크게 보기</span>' +
        '</a>'
      );
    });
    if (!parts.length) return '<p class="admin-cs-nophoto">첨부 사진 없음</p>';
    return '<div class="admin-cs-photos" role="group" aria-label="첨부 사진 3장">' + parts.join("") + '</div>';
  }

  function adminInquiryCardHtml(row) {
    var id = String((row && row.id) || "");
    var category = String((row && row.category) || "");
    var categoryLabel = CS_CATEGORY_LABELS[category] || "문의";
    var status = String((row && row.status) || "received");
    var order = row && row.order ? row.order : null;
    var customer = (row && row.customer) || {};
    var orderNo = (order && order.user_order_number) || (row && row.order_id) || "";
    var customerName = customer.name || (order && order.customer_name) || "";
    var customerPhone = customer.phone || (order && order.customer_phone) || "";
    var customerEmail = customer.email || "";

    var html = '<li class="cs-item admin-cs-card" data-inquiry-id="' + escapeHtml(id) + '">';
    html += '<div class="cs-item-head">' +
      csStatusBadge(status) +
      '<span class="cs-item-category">' + escapeHtml(categoryLabel) + '</span>' +
      '<span class="cs-item-date">접수 ' + escapeHtml(formatDateTime(row && row.created_at)) + '</span>' +
      '</div>';

    if (orderNo || order) {
      html += '<div class="admin-cs-order">';
      html += '<p class="admin-cs-order-head"><strong>주문 ' + escapeHtml(orderNo || "-") + '</strong>';
      if (order && order.status) {
        html += ' <span class="status-badge s-' + escapeHtml(String(order.status)) + '">' +
          escapeHtml(STATUS_LABELS[order.status] || order.status) + '</span>';
      }
      html += '</p>';
      if (order) {
        var items = Array.isArray(order.items) ? order.items : [];
        if (items.length) {
          html += '<p class="admin-cs-order-items">' +
            items.map(function (item) {
              var text = String((item && item.productName) || "상품");
              if (item && item.optionName) text += " · " + item.optionName;
              var qty = Number((item && (item.qty || item.quantity)) || 0);
              return escapeHtml(text) + (qty ? " x" + qty : "");
            }).join(", ") +
            '</p>';
        }
        var metaHtml = [];
        if (order.total_amount !== null && order.total_amount !== undefined) {
          metaHtml.push(escapeHtml("결제 " + won(order.total_amount)));
        }
        if (order.tracking_number) {
          var adminTrackLabel = (order.carrier_name || "택배") + " " + order.tracking_number;
          var adminTrackUrl = trackingSearchUrl({
            courier: order.carrier_name || "택배",
            trackingNumber: order.tracking_number
          });
          metaHtml.push(escapeHtml("송장 ") +
            '<a class="admin-cs-tracking-link" href="' + escapeHtml(adminTrackUrl) + '"' +
            ' target="_blank" rel="noopener noreferrer"' +
            ' aria-label="' + escapeHtml(adminTrackLabel + " 배송조회 · 새 창에서 열림") + '">' +
            escapeHtml(adminTrackLabel) + " · 배송조회 ↗</a>");
        }
        if (metaHtml.length) html += '<p class="admin-cs-order-meta">' + metaHtml.join(" · ") + '</p>';
      }
      html += '</div>';
    }

    var infoBits = [];
    if (customerName) infoBits.push("이름 " + customerName);
    if (customerEmail) infoBits.push("이메일 " + customerEmail);
    if (customerPhone) infoBits.push("연락처 " + customerPhone);
    if (infoBits.length) {
      html += '<p class="admin-cs-customer">' + escapeHtml(infoBits.join(" · ")) + '</p>';
    }

    html += '<p class="cs-item-content">' + escapeHtml((row && row.content) || "") + '</p>';
    html += adminInquiryPhotosHtml(row);

    var replyId = "adminCsReply-" + id;
    var statusId = "adminCsStatus-" + id;
    var notifyId = "adminCsNotify-" + id;
    html += '<div class="admin-cs-reply-box">';
    html += '<label class="admin-cs-field-label" for="' + escapeHtml(replyId) + '">관리자 답변</label>';
    html += '<textarea id="' + escapeHtml(replyId) + '" data-admin-reply="' + escapeHtml(id) + '" rows="4" maxlength="' + ADMIN_CS_MAX_REPLY + '" placeholder="고객에게 보낼 답변을 입력하세요. (최대 2000자)">' +
      escapeHtml((row && row.admin_reply) || "") + '</textarea>';
    html += '<div class="admin-cs-reply-foot">';
    html += '<label class="admin-cs-status-label" for="' + escapeHtml(statusId) + '">상태</label>';
    html += '<select id="' + escapeHtml(statusId) + '" data-admin-status="' + escapeHtml(id) + '">';
    if (ADMIN_CS_REPLY_STATUSES.indexOf(status) === -1) {
      html += '<option value="' + escapeHtml(status) + '" disabled selected>' + escapeHtml(CS_STATUS_LABELS[status] || status) + '</option>';
    }
    ADMIN_CS_REPLY_STATUSES.forEach(function (value) {
      html += '<option value="' + value + '"' + (value === status ? " selected" : "") + '>' +
        escapeHtml(CS_STATUS_LABELS[value] || value) + '</option>';
    });
    html += '</select>';
    html += '<label class="admin-cs-notify"><input type="checkbox" id="' + escapeHtml(notifyId) + '" data-admin-notify="' + escapeHtml(id) + '"> 답변 안내 메일 발송</label>';
    html += '<button type="button" class="btn btn-primary btn-compact admin-cs-save" id="adminCsSave-' + escapeHtml(id) + '" data-admin-save="' + escapeHtml(id) + '">답변 저장</button>';
    html += '</div>';
    if (row && row.replied_at) {
      html += '<p class="admin-cs-saved-at">마지막 답변 저장 ' + escapeHtml(formatDateTime(row.replied_at)) + '</p>';
    }
    html += '</div>';
    html += '</li>';
    return html;
  }

  function saveAdminInquiry(inquiryId, btn) {
    if (!inquiryId || state.adminCsSaving) return;
    var replyEl = document.getElementById("adminCsReply-" + inquiryId);
    var statusEl = document.getElementById("adminCsStatus-" + inquiryId);
    var notifyEl = document.getElementById("adminCsNotify-" + inquiryId);
    var reply = String((replyEl && replyEl.value) || "").trim();
    var status = String((statusEl && statusEl.value) || "");
    if (ADMIN_CS_REPLY_STATUSES.indexOf(status) === -1) {
      var current = null;
      (state.adminCsInquiries || []).forEach(function (row) {
        if (row && String(row.id) === String(inquiryId)) current = row;
      });
      status = current && ADMIN_CS_REPLY_STATUSES.indexOf(current.status) !== -1 ? current.status : "received";
    }
    if (reply.length > ADMIN_CS_MAX_REPLY) {
      if (els.adminCsError) els.adminCsError.textContent = "답변은 2000자 이하로 입력해 주세요.";
      toast("답변은 2000자 이하로 입력해 주세요.");
      return;
    }
    state.adminCsSaving = inquiryId;
    if (btn) { btn.disabled = true; btn.textContent = "저장 중…"; }
    adminCsApi("/api/admin/inquiries/" + encodeURIComponent(inquiryId), "PATCH", {
      status: status,
      admin_reply: reply,
      notify_email: !!(notifyEl && notifyEl.checked)
    }).then(function (result) {
      state.adminCsSaving = "";
      if (btn) { btn.disabled = false; btn.textContent = "답변 저장"; }
      if (isAdmin2faRequired(result)) {
        handleAdmin2faRequired("dashboard-cs");
        return;
      }
      if (!result.ok || !result.body || result.body.ok === false) {
        var message = adminCsErrorText(result);
        if (els.adminCsError) els.adminCsError.textContent = message;
        toast(message);
        return;
      }
      if (els.adminCsError) els.adminCsError.textContent = "";
      toast(result.body.emailed ? "답변을 저장하고 고객에게 안내 메일을 보냈습니다." : "답변을 저장했습니다.");
      loadAdminInquiries();
    }).catch(function () {
      state.adminCsSaving = "";
      if (btn) { btn.disabled = false; btn.textContent = "답변 저장"; }
      if (els.adminCsError) els.adminCsError.textContent = "답변을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.";
      toast("답변을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.");
    });
  }

  /* ------------------------------------------------------------------ */
  /* 관리자 전체 주문 조회 — 회원 + 비회원 (Bearer JWT + X-Admin-2FA-Token)  */
  /* ------------------------------------------------------------------ */

  var ADMIN_ORDERS_LIMIT = 50;
  // 화면의 '결제완료' = paid(결제 직후) + vendor_ordered(공급처 주문 처리 완료) 둘 다.
  // '전체' 탭은 없애고 '결제완료'를 첫 번째이자 기본 선택 탭으로 둔다.
  var ADMIN_ORDER_DEFAULT_STATUS = "paid,vendor_ordered";
  var ADMIN_ORDER_FILTERS = [
    { id: "adminOrdersTabPaid", value: "paid,vendor_ordered" },
    { id: "adminOrdersTabShipped", value: "shipped" },
    { id: "adminOrdersTabDelivered", value: "delivered" },
    { id: "adminOrdersTabPending", value: "pending_payment" },
    { id: "adminOrdersTabCancelled", value: "cancelled" }
  ];

  function normalizeAdminOrderStatus(value) {
    var raw = String(value || "");
    for (var i = 0; i < ADMIN_ORDER_FILTERS.length; i++) {
      if (ADMIN_ORDER_FILTERS[i].value === raw) return raw;
    }
    return ADMIN_ORDER_DEFAULT_STATUS;
  }

  function resetAdminOrdersState() {
    state.adminOrders = [];
    state.adminOrderStatus = ADMIN_ORDER_DEFAULT_STATUS;
    state.adminOrderQuery = "";
    if (els.adminOrdersList) els.adminOrdersList.innerHTML = "";
    if (els.adminOrdersEmpty) els.adminOrdersEmpty.hidden = true;
    if (els.adminOrdersError) els.adminOrdersError.textContent = "";
    if (els.adminOrdersLoading) els.adminOrdersLoading.hidden = true;
    if (els.adminOrdersQuery) els.adminOrdersQuery.value = "";
    syncAdminOrderTabs();
  }

  function syncAdminOrderTabs() {
    var active = normalizeAdminOrderStatus(state.adminOrderStatus);
    ADMIN_ORDER_FILTERS.forEach(function (tab) {
      var el = els[tab.id];
      if (!el) return;
      var on = tab.value === active;
      el.classList.toggle("is-active", on);
      el.setAttribute("aria-selected", String(on));
    });
  }

  function adminOrderErrorText(result) {
    var body = result && result.body;
    var detail = body && body.detail ? body.detail : body;
    if (detail && typeof detail === "object" && detail.message) return String(detail.message);
    if (result && result.status === 401) return "로그인이 필요합니다. 다시 로그인해 주세요.";
    if (result && result.status === 403) return "관리자만 사용할 수 있습니다.";
    return "전체 주문을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.";
  }

  function adminOrdersQueryString() {
    var parts = ["limit=" + ADMIN_ORDERS_LIMIT];
    var status = normalizeAdminOrderStatus(state.adminOrderStatus);
    if (status) parts.push("status=" + encodeURIComponent(status));
    var query = String(state.adminOrderQuery || "").trim();
    if (query) parts.push("q=" + encodeURIComponent(query));
    return parts.join("&");
  }

  function adminOrderPhoneText(value) {
    var raw = String(value || "").trim();
    var digits = raw.replace(/\D/g, "");
    if (digits.length === 11) return digits.replace(/(\d{3})(\d{4})(\d{4})/, "$1-$2-$3");
    if (digits.length === 10) return digits.replace(/(\d{3})(\d{3,4})(\d{4})/, "$1-$2-$3");
    return raw;
  }

  function adminOrderCardHtml(order) {
    var row = order || {};
    var status = String(row.status || "pending_payment");
    var statusLabel = STATUS_LABELS[status] || status;
    var isGuest = !!row.is_guest;
    var no = String(row.user_order_number || "");
    var items = Array.isArray(row.items) ? row.items : [];

    var html = '<li class="cs-item admin-order-card" data-order-no="' + escapeHtml(no) + '">';
    html += '<div class="cs-item-head">' +
      '<span class="admin-order-kind ' + (isGuest ? "is-guest" : "is-member") + '">' + (isGuest ? "비회원" : "회원") + '</span>' +
      '<strong class="admin-order-no">' + escapeHtml(no || "-") + '</strong>' +
      '<span class="status-badge s-' + escapeHtml(status) + '">' + escapeHtml(statusLabel) + '</span>' +
      '<span class="cs-item-date">주문 ' + escapeHtml(formatDateTime(row.created_at)) + '</span>' +
      '</div>';
    if (items.length) {
      html += '<p class="admin-order-items">' + items.map(function (item) {
        var text = String((item && item.productName) || "상품");
        if (item && item.optionName) text += " · " + item.optionName;
        var qty = Number((item && (item.qty || item.quantity)) || 0);
        return escapeHtml(text) + (qty ? " x" + qty : "");
      }).join(", ") + '</p>';
    }
    var meta = [];
    if (row.total_amount !== null && row.total_amount !== undefined) meta.push("결제 " + won(row.total_amount));
    if (row.subtotal_amount !== null && row.subtotal_amount !== undefined) meta.push("상품 " + won(row.subtotal_amount));
    if (Number(row.discount_amount) > 0) meta.push("할인 " + won(row.discount_amount));
    if (Number(row.extra_shipping_fee) > 0) meta.push("추가배송비 " + won(row.extra_shipping_fee));
    if (row.payment_method) meta.push(String(row.payment_method));
    if (meta.length) html += '<p class="admin-order-meta">' + escapeHtml(meta.join(" · ")) + '</p>';

    var ordererName = String((isGuest ? (row.guest_name || "") : "") || row.customer_name || "");
    var ordererPhone = String((isGuest ? (row.guest_phone || "") : "") || row.customer_phone || "");
    var ordererBits = [];
    if (ordererName) ordererBits.push("주문자 " + ordererName);
    if (ordererPhone) ordererBits.push("연락처 " + adminOrderPhoneText(ordererPhone));
    if (isGuest && row.guest_email) ordererBits.push("이메일 " + row.guest_email);
    if (ordererBits.length) html += '<p class="admin-order-customer">' + escapeHtml(ordererBits.join(" · ")) + '</p>';

    if (isGuest) {
      var receiverBits = [];
      if (row.customer_name && row.customer_name !== ordererName) receiverBits.push("받는 분 " + row.customer_name);
      if (row.customer_phone && String(row.customer_phone) !== String(ordererPhone)) {
        receiverBits.push("연락처 " + adminOrderPhoneText(row.customer_phone));
      }
      if (receiverBits.length) {
        html += '<p class="admin-order-customer">' + escapeHtml(receiverBits.join(" · ")) + '</p>';
      }
    }

    var addressBits = [];
    if (row.customer_postal_code) addressBits.push(String(row.customer_postal_code));
    if (row.customer_address) addressBits.push(String(row.customer_address));
    if (addressBits.length) html += '<p class="admin-order-address">주소 ' + escapeHtml(addressBits.join(" ")) + '</p>';
    if (row.customer_request) html += '<p class="admin-order-request">요청사항 ' + escapeHtml(String(row.customer_request)) + '</p>';

    var track = orderTrackingEntry(row);
    if (track && track.trackingNumber) {
      var trackLabel = (track.courier || "택배") + " " + track.trackingNumber;
      html += '<p class="admin-order-meta">송장 ' +
        '<a class="admin-cs-tracking-link" href="' + escapeHtml(trackingSearchUrl(track)) + '"' +
        ' target="_blank" rel="noopener noreferrer"' +
        ' aria-label="' + escapeHtml(trackLabel + " 배송조회 · 새 창에서 열림") + '">' +
        escapeHtml(trackLabel) + " · 배송조회 ↗</a></p>";
    }
    if (row.paid_at) html += '<p class="admin-order-meta">결제일시 ' + escapeHtml(formatDateTime(row.paid_at)) + '</p>';
    html += '</li>';
    return html;
  }

  function renderAdminOrders(rows) {
    if (!els.adminOrdersList) return;
    var list = Array.isArray(rows) ? rows : [];
    els.adminOrdersList.innerHTML = list.map(adminOrderCardHtml).join("");
    if (els.adminOrdersEmpty) els.adminOrdersEmpty.hidden = list.length > 0;
  }

  function loadAdminOrders() {
    if (!isAdminUser()) return;
    if (!hasValidAdmin2faToken()) {
      state.admin2faResume = "dashboard-orders";
      if (els.admin2faModal && els.admin2faModal.hidden) openAdmin2faGate(true);
      return;
    }
    if (els.adminOrdersLoading) els.adminOrdersLoading.hidden = false;
    if (els.adminOrdersError) els.adminOrdersError.textContent = "";
    adminCsApi("/api/admin/orders?" + adminOrdersQueryString(), "GET")
      .then(function (result) {
        if (els.adminOrdersLoading) els.adminOrdersLoading.hidden = true;
        if (isAdmin2faRequired(result)) {
          clearAdmin2faToken();
          state.adminOrders = [];
          renderAdminOrders([]);
          if (els.adminOrdersEmpty) els.adminOrdersEmpty.hidden = true;
          state.admin2faResume = "dashboard-orders";
          if (els.admin2faModal && els.admin2faModal.hidden) openAdmin2faGate(true);
          return;
        }
        if (!result.ok || !result.body || result.body.ok === false) {
          if (els.adminOrdersError) els.adminOrdersError.textContent = adminOrderErrorText(result);
          state.adminOrders = [];
          renderAdminOrders([]);
          if (els.adminOrdersEmpty) els.adminOrdersEmpty.hidden = true;
          return;
        }
        state.adminOrders = Array.isArray(result.body.orders) ? result.body.orders : [];
        renderAdminOrders(state.adminOrders);
      })
      .catch(function () {
        if (els.adminOrdersLoading) els.adminOrdersLoading.hidden = true;
        if (els.adminOrdersError) els.adminOrdersError.textContent = "전체 주문을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.";
        state.adminOrders = [];
        renderAdminOrders([]);
        if (els.adminOrdersEmpty) els.adminOrdersEmpty.hidden = true;
      });
  }

  function setAdminOrderFilter(status) {
    state.adminOrderStatus = normalizeAdminOrderStatus(status);
    syncAdminOrderTabs();
    loadAdminOrders();
  }

  function submitAdminOrderSearch(event) {
    if (event && event.preventDefault) event.preventDefault();
    state.adminOrderQuery = String((els.adminOrdersQuery && els.adminOrdersQuery.value) || "").trim();
    loadAdminOrders();
  }

  /* ------------------------------------------------------------------ */
  /* 약관 · 정책                                                          */
  /* ------------------------------------------------------------------ */

  var LEGAL_TITLES = {
    terms: "이용약관",
    privacy: "개인정보처리방침",
    policy: "교환·환불·배송 정책",
    marketing: "마케팅 정보 수신 동의 안내"
  };

  function openLegal(kind) {
    var key = LEGAL_TITLES[kind] ? kind : "terms";
    if (els.legalTitle) els.legalTitle.textContent = LEGAL_TITLES[key];
    if (els.termsContent) els.termsContent.hidden = key !== "terms";
    if (els.privacyContent) els.privacyContent.hidden = key !== "privacy";
    if (els.policyContent) els.policyContent.hidden = key !== "policy";
    if (els.marketingContent) els.marketingContent.hidden = key !== "marketing";
    openModal(els.legalModal);
    var panel = els.legalModal.querySelector(".modal-panel");
    if (panel) panel.scrollTop = 0;
  }

  /* ------------------------------------------------------------------ */
  /* 주문서                                                               */
  /* ------------------------------------------------------------------ */

  function cartLines() {
    return state.cart
      .map(function (item) {
        var product = findProduct(item.p);
        var option = product && findOption(product, item.o);
        if (!product || !option) return null;
        return {
          productId: product.id,
          productName: product.name,
          optionId: option.id,
          optionName: option.name,
          price: option.price,
          qty: item.q,
          amount: option.price * item.q
        };
      })
      .filter(Boolean);
  }

  function orderItemsMarkup(lines) {
    return lines
      .map(function (line) {
        return (
          '<li class="order-item">' +
            "<span>" +
              '<span class="oi-name">' + escapeHtml(line.productName) + "</span>" +
              '<span class="oi-option">' + escapeHtml(line.optionName) + " · " + line.qty + "개</span>" +
            "</span>" +
            '<span class="oi-amount">' + won(line.amount) + "</span>" +
          "</li>"
        );
      })
      .join("");
  }

  function payOptions() { return PAY_MODE ? PAY_OPTIONS_PG : PAY_OPTIONS_DEPOSIT; }

  /* 주문서 — 쿠폰 선택 · 할인 금액 실시간 반영 (1주문 1장 · 쿠폰별 최소 주문 금액) */
  function couponMinOrder(coupon) {
    if (!coupon) return null;
    var discount = Number(coupon.discount_amount) || 0;
    if (coupon.kind === "delay_compensation") {
      var required = DELAY_COUPON_MIN_ORDER[discount];
      if (!required) return null;
      return Math.max(Number(coupon.min_order_amount) || 0, required);
    }
    if (coupon.kind === "review_reward") {
      // 리뷰 쿠폰 — 포토 리뷰 2,000원(25,000원 이상) · 일반 리뷰 1,000원(15,000원 이상)
      var reviewRequired = REVIEW_COUPON_MIN_ORDER[discount];
      if (!reviewRequired) return null;
      return Math.max(Number(coupon.min_order_amount) || 0, reviewRequired);
    }
    if (discount !== COUPON_DISCOUNT) return null;
    return Math.max(Number(coupon.min_order_amount) || COUPON_MIN_ORDER, COUPON_MIN_ORDER);
  }

  function couponUsableForAmount(coupon, subtotal) {
    if (!coupon || coupon.status !== "available" || couponExpired(coupon)) return false;
    var minOrder = couponMinOrder(coupon);
    if (minOrder === null) return false;
    return subtotal >= minOrder;
  }

  function selectedCheckoutCoupon(subtotal) {
    if (!state.checkoutCouponChoice) return null;
    for (var i = 0; i < state.coupons.length; i++) {
      if (String(state.coupons[i].id) === String(state.checkoutCouponChoice) && couponUsableForAmount(state.coupons[i], subtotal)) {
        return state.coupons[i];
      }
    }
    return null;
  }

  function renderCheckoutCoupons() {
    var lines = cartLines();
    var subtotal = lines.reduce(function (sum, l) { return sum + l.amount; }, 0);
    if (els.checkoutCouponBox) els.checkoutCouponBox.hidden = !MEMBER_MODE || !!state.checkoutGuest;
    if (!els.checkoutCoupon) { updateCheckoutTotals(); return; }
    var usable = (state.coupons || []).filter(function (c) { return couponUsableForAmount(c, subtotal); });
    els.checkoutCoupon.innerHTML = '<option value="">쿠폰 사용 안 함</option>' + usable.map(function (c) {
      var d = Number(c.discount_amount) || COUPON_DISCOUNT;
      return '<option value="' + escapeHtml(c.id) + '">' + escapeHtml(c.title || (won(d) + " 할인 쿠폰")) + ' · ' + won(d) + ' 할인</option>';
    }).join("");
    var keep = "";
    for (var i = 0; i < usable.length; i++) {
      if (String(usable[i].id) === String(state.checkoutCouponChoice)) keep = String(usable[i].id);
    }
    state.checkoutCouponChoice = keep;
    els.checkoutCoupon.value = keep;
    els.checkoutCoupon.disabled = subtotal < COUPON_MIN_ORDER || !usable.length;
    if (els.checkoutCouponNote) {
      if (subtotal < COUPON_MIN_ORDER) {
        els.checkoutCouponNote.textContent = "쿠폰은 상품 금액 " + won(COUPON_MIN_ORDER) + " 이상 주문부터 사용할 수 있습니다. (현재 " + won(subtotal) + ")";
      } else if (usable.length) {
        els.checkoutCouponNote.textContent = "1주문당 쿠폰 1장만 사용할 수 있습니다. 쿠폰을 고르면 선택한 쿠폰의 할인 금액이 바로 차감됩니다.";
      } else if (!(state.coupons || []).length) {
        els.checkoutCouponNote.textContent = "사용 가능한 쿠폰이 없습니다. 회원가입 시 첫 가입 1,000원 쿠폰이 자동 발급되며, 출고가 영업일 기준 3일 이상 늦어지면 보상 쿠폰, 구매 후 리뷰를 쓰면 리뷰 쿠폰이 자동 지급됩니다.";
      } else {
        els.checkoutCouponNote.textContent = "지금 사용할 수 있는 쿠폰이 없습니다. 쿠폰별 최소 주문 금액을 확인해 주세요.";
      }
    }
    updateCheckoutTotals();
  }

  function updateCheckoutTotals() {
    var lines = cartLines();
    var subtotal = lines.reduce(function (sum, l) { return sum + l.amount; }, 0);
    var coupon = selectedCheckoutCoupon(subtotal);
    var discount = coupon ? Math.min(Number(coupon.discount_amount) || COUPON_DISCOUNT, subtotal) : 0;
    var shipping = checkoutShippingInfo(lines);
    var blocked = shipping.blocked || [];
    var extraShipping = blocked.length ? 0 : (Number(shipping.extra) || 0);
    var total = Math.max(0, subtotal + extraShipping - discount);
    if (els.checkoutSubtotal) els.checkoutSubtotal.textContent = won(subtotal);
    if (els.checkoutShipping) els.checkoutShipping.textContent = extraShipping ? ("+" + won(extraShipping)) : won(0);
    if (els.checkoutShippingRow) els.checkoutShippingRow.classList.toggle("is-active", extraShipping > 0);
    if (els.checkoutDiscount) els.checkoutDiscount.textContent = discount ? ("-" + won(discount)) : won(0);
    if (els.checkoutDiscountRow) els.checkoutDiscountRow.classList.toggle("is-active", !!discount);
    if (els.checkoutTotal) els.checkoutTotal.textContent = won(total);
    if (els.payAmount) els.payAmount.textContent = won(total);
    if (els.checkoutShippingNotice) {
      if (blocked.length) {
        els.checkoutShippingNotice.textContent = (shipping.region === "jeju" ? "제주" : "도서산간") +
          " 지역은 다음 상품을 배송할 수 없습니다: " + blocked.join(", ") + " — 장바구니에서 해당 상품을 빼 주세요.";
      } else if (shipping.region === "jeju" || shipping.region === "remote") {
        els.checkoutShippingNotice.textContent = (shipping.region === "jeju" ? "제주 지역" : "도서산간 지역") +
          " 배송: 상품별 추가배송비 " + won(extraShipping) + "이 결제 금액에 포함됩니다.";
      } else {
        els.checkoutShippingNotice.textContent = "";
      }
    }
    return {
      subtotal: subtotal, discount: discount, extraShipping: extraShipping, total: total,
      coupon: coupon, region: shipping.region || "mainland", blocked: blocked
    };
  }

  function currentPayOption() {
    var options = payOptions();
    for (var i = 0; i < options.length; i++) {
      if (options[i].key === state.paymentKey) return options[i];
    }
    return options[0];
  }

  function renderPaymentMethods() {
    if (!els.paymentMethods) return;
    var options = payOptions();
    els.paymentMethods.innerHTML = options.map(function (opt) {
      var checked = opt.key === state.paymentKey;
      return (
        '<label class="pay-method">' +
          '<input type="radio" name="paymentMethod" value="' + escapeHtml(opt.key) + '"' + (checked ? " checked" : "") + ">" +
          '<span class="pay-method-icon" aria-hidden="true">' + iconSvg(opt.icon) + "</span>" +
          '<span class="pay-method-text"><strong>' + escapeHtml(opt.label) + "</strong><small>" + escapeHtml(opt.desc) + "</small></span>" +
        "</label>"
      );
    }).join("");
    syncPaymentUi();
  }

  function syncPaymentUi() {
    var opt = currentPayOption();
    var isDeposit = !opt.toss;
    if (els.depositBox) els.depositBox.hidden = !isDeposit;
    if (els.depositorField) els.depositorField.hidden = !isDeposit;
    if (els.payInfoBox) els.payInfoBox.hidden = isDeposit;
    if (els.submitOrderBtn) els.submitOrderBtn.textContent = isDeposit ? "주문 완료하기" : "결제하기";
    if (els.formFootNote) {
      els.formFootNote.textContent = isDeposit
        ? "입금 확인 후 순차 출고됩니다 · 고객문의 " + CONFIG.sellerPhone
        : "결제대행: 토스페이먼츠 · 카드·간편결제·가상계좌";
    }
    if (els.paymentNote) {
      els.paymentNote.hidden = PAY_MODE;
      els.paymentNote.textContent = MEMBER_MODE
        ? "결제 연동 준비 중입니다. 지금은 무통장입금으로 주문됩니다."
        : "관리자 설정 전 미리보기 모드입니다. 주문 내역은 이 기기에만 저장됩니다.";
    }
  }

  function openCheckout(skipAuthCheck) {
    if (!state.cart.length) {
      toast("장바구니가 비어 있습니다.");
      return;
    }
    if (MEMBER_MODE && !state.user && !skipAuthCheck && !guestCheckoutAvailable()) {
      state.afterAuth = "checkout";
      closeModal(els.productModal, true);
      closeModal(els.cartDrawer, true);
      toast("로그인 후 주문할 수 있습니다.");
      openAuth("login", "checkout");
      return;
    }
    // 비로그인 + 결제 서버가 있으면 로그인을 강제하지 않고 비회원 주문서로 바로 진입한다.
    state.checkoutGuest = !!(MEMBER_MODE && !state.user && guestCheckoutAvailable());

    var lines = cartLines();

    els.checkoutItems.innerHTML = orderItemsMarkup(lines);
    state.checkoutCouponChoice = "";
    if (els.guestCheckoutError) els.guestCheckoutError.textContent = "";
    renderCheckoutCoupons();
    syncCheckoutGuestUi();

    els.checkoutStep.hidden = false;
    els.confirmStep.hidden = true;
    els.webhookStatus.hidden = true;

    renderPaymentMethods();
    if (MEMBER_MODE && state.user) {
      // 로그인 회원: 저장된 배송지를 불러와 기본 배송지(없으면 첫 배송지)를 미리 선택하고,
      // 보유 쿠폰을 불러와 주문서 쿠폰 선택지를 채운다.
      setupCheckoutAddresses();
      loadAddresses(function () { setupCheckoutAddresses(); });
      loadCoupons(function () { renderCheckoutCoupons(); });
    } else {
      setupCheckoutAddresses();
    }

    closeModal(els.productModal, true);
    closeModal(els.cartDrawer, true);
    // 3rd-party SDK 는 주문서가 열릴 때 미리 비동기로 불러 둔다(postcode·토스).
    loadPostcodeSdk();
    if (PAY_MODE) loadTossSdk();
    if (els.sameAsGuest) els.sameAsGuest.checked = false;
    setSameAsGuest(false);
    if (els.customerPostalHint) els.customerPostalHint.hidden = true;
    state.postalExampleAcknowledged = false;
    try {
      trackSend("checkout_start", null, false);
    } catch (err) { /* 추적 실패는 무시 */ }
    openModal(els.checkoutModal);
    // 모바일 터치 화면에서는 자동 포커스를 생략해 소프트 키보드가 화면을 가리지 않게 한다.
    if (!isMobileTouchDevice()) {
      var first = state.checkoutGuest ? els.guestName : els.customerName;
      if (first) first.focus({ preventScroll: true });
    }
  }

  /* 비회원 주문서 UI — 주문자 정보 입력·쿠폰 미적용 안내·회원 로그인 CTA */
  function syncCheckoutGuestUi() {
    var guest = !!state.checkoutGuest;
    if (els.guestCheckoutSection) els.guestCheckoutSection.hidden = !guest;
    if (els.checkoutGuestBar) els.checkoutGuestBar.hidden = !guest;
    if (els.checkoutCouponBox) els.checkoutCouponBox.hidden = !MEMBER_MODE || guest;
    if (els.sameAsGuestField) els.sameAsGuestField.hidden = !guest;
    if (!guest) setSameAsGuest(false);
  }

  /* 비회원 주문서: '주문자 정보와 동일' — 주문자 이름·휴대폰을 받는 분 정보에 채우고 연동한다. */
  function syncGuestToCustomer() {
    if (!els.sameAsGuest || !els.sameAsGuest.checked) return;
    if (els.customerName) {
      els.customerName.value = String(els.guestName && els.guestName.value || "");
      setFieldError("customerName", "");
    }
    if (els.customerPhone) {
      els.customerPhone.value = String(els.guestPhone && els.guestPhone.value || "");
      setFieldError("customerPhone", "");
    }
  }

  function setSameAsGuest(checked) {
    var on = !!checked;
    var wasOn = !!state.sameAsGuest;
    state.sameAsGuest = on;
    if (els.sameAsGuest) els.sameAsGuest.checked = on;
    if (on) {
      if (els.customerName) els.customerName.readOnly = true;
      if (els.customerPhone) els.customerPhone.readOnly = true;
      syncGuestToCustomer();
    } else if (wasOn) {
      if (els.customerName) els.customerName.readOnly = false;
      if (els.customerPhone) els.customerPhone.readOnly = false;
    }
  }

  function clearCheckoutAddressFields() {
    ["customerName", "customerPhone", "customerPostalCode", "customerAddress", "customerAddressDetail"].forEach(function (id) {
      if (els[id]) els[id].value = "";
      var input = $(id);
      if (input && input.classList) input.classList.remove("is-invalid");
    });
  }

  function setCheckoutAddressLocked(locked) {
    ["customerName", "customerPhone", "customerPostalCode", "customerAddress", "customerAddressDetail"].forEach(function (id) {
      if (els[id]) els[id].readOnly = !!locked;
    });
    if (els.postcodeBtn) els.postcodeBtn.disabled = !!locked;
  }

  function applySavedAddressToForm(addr) {
    if (!addr) return;
    els.customerName.value = addr.recipient_name || "";
    els.customerPhone.value = addr.recipient_phone || "";
    els.customerPostalCode.value = addr.postal_code || "";
    els.customerAddress.value = addr.address || "";
    els.customerAddressDetail.value = addr.address_detail || "";
    setCheckoutAddressLocked(true);
    if (els.saveAddressOnOrderField) els.saveAddressOnOrderField.hidden = true;
    if (els.saveAddressOnOrder) els.saveAddressOnOrder.checked = false;
    ["customerName", "customerPhone", "customerPostalCode", "customerAddress"].forEach(function (name) { setFieldError(name, ""); });
    if (els.checkoutTotal) updateCheckoutTotals();
  }

  function renderCheckoutAddressPicker() {
    if (!els.checkoutAddressList) return;
    var list = state.addresses || [];
    els.checkoutAddressList.innerHTML = list.map(function (addr) {
      var checked = String(state.checkoutAddressChoice) === String(addr.id);
      return (
        '<label class="address-option">' +
          '<input type="radio" name="checkoutAddress" value="' + escapeHtml(addr.id) + '"' + (checked ? " checked" : "") + ">" +
          '<span class="address-option-body">' +
            '<span class="address-option-head">' +
              '<strong>' + escapeHtml(addr.label || "배송지") + "</strong>" +
              (addr.is_default ? '<span class="address-default-badge">기본 배송지</span>' : "") +
            "</span>" +
            '<span class="address-option-to">' + escapeHtml(addr.recipient_name || "") + " · " + escapeHtml(addr.recipient_phone || "") + "</span>" +
            '<span class="address-option-line">' + escapeHtml(addressLineText(addr)) + "</span>" +
          "</span>" +
        "</label>"
      );
    }).join("") +
      '<label class="address-option address-option-manual">' +
        '<input type="radio" name="checkoutAddress" value="manual"' + (state.checkoutAddressChoice === "manual" ? " checked" : "") + ">" +
        '<span class="address-option-body"><strong>새 배송지 직접 입력</strong></span>' +
      "</label>";
  }

  function setupCheckoutAddresses() {
    var list = state.addresses || [];
    if (!MEMBER_MODE || !state.user || !list.length) {
      state.checkoutAddressChoice = "manual";
      if (els.checkoutAddressPicker) els.checkoutAddressPicker.hidden = true;
      if (els.checkoutAddressList) els.checkoutAddressList.innerHTML = "";
      setCheckoutAddressLocked(false);
      if (els.saveAddressOnOrderField) els.saveAddressOnOrderField.hidden = !state.user;
      if (els.saveAddressOnOrder) els.saveAddressOnOrder.checked = false;
      prefillCheckoutFromProfile();
      return;
    }

    var target = list[0];
    for (var i = 0; i < list.length; i++) {
      if (list[i].is_default) { target = list[i]; break; }
    }
    state.checkoutAddressChoice = target.id;
    if (els.checkoutAddressPicker) els.checkoutAddressPicker.hidden = false;
    renderCheckoutAddressPicker();
    applySavedAddressToForm(target);
  }

  function onCheckoutAddressChange(value) {
    if (value === "manual") {
      state.checkoutAddressChoice = "manual";
      renderCheckoutAddressPicker();
      clearCheckoutAddressFields();
      setCheckoutAddressLocked(false);
      if (els.saveAddressOnOrderField) els.saveAddressOnOrderField.hidden = !state.user;
      if (els.customerName) els.customerName.focus({ preventScroll: true });
      if (els.checkoutTotal) updateCheckoutTotals();
      return;
    }
    var addr = findAddress(value);
    if (!addr) return;
    state.checkoutAddressChoice = addr.id;
    renderCheckoutAddressPicker();
    applySavedAddressToForm(addr);
  }

  function maybeSaveCheckoutAddress(data) {
    if (!MODE_HAS_AUTH() || !state.user) return;
    if (state.checkoutAddressChoice !== "manual") return;
    if (!els.saveAddressOnOrder || !els.saveAddressOnOrder.checked) return;

    var row = {
      user_id: state.user.id,
      label: "배송지",
      recipient_name: data.customerName,
      recipient_phone: data.customerPhone,
      postal_code: data.customerPostalCode,
      address: data.customerAddress,
      address_detail: data.customerAddressDetail || "",
      is_default: !state.addresses.length
    };
    els.saveAddressOnOrder.checked = false;
    sb.from("addresses").insert(row).then(function (res) {
      if (res && res.error) {
        if (window.console) console.warn("[오늘의과일] 주문 주소 저장 실패:", res.error);
        return;
      }
      toast("입력한 주소를 내 배송지에 저장했습니다.");
      loadAddresses();
    });
  }

  function setFieldError(name, message) {
    var box = document.querySelector('[data-error-for="' + name + '"]');
    if (box) box.textContent = message || "";
    var input = $(name);
    if (input && input.type !== "checkbox") input.classList.toggle("is-invalid", !!message);
  }

  function readForm() {
    return {
      customerName: String(els.customerName.value || "").trim(),
      customerPhone: String(els.customerPhone.value || "").trim(),
      customerPostalCode: digitsOnly(els.customerPostalCode.value),
      customerAddress: String(els.customerAddress.value || "").trim(),
      customerAddressDetail: String(els.customerAddressDetail.value || "").trim(),
      customerRequest: String(els.customerRequest.value || "").trim(),
      depositorName: String(els.depositorName.value || "").trim(),
      guestName: String(els.guestName && els.guestName.value || "").trim(),
      guestPhone: String(els.guestPhone && els.guestPhone.value || "").trim(),
      guestEmail: String(els.guestEmail && els.guestEmail.value || "").trim(),
      guestPassword: String(els.guestPassword && els.guestPassword.value || ""),
      guestAgreeTerms: !!(els.guestAgreeTerms && els.guestAgreeTerms.checked),
      guestAgreePrivacy: !!(els.guestAgreePrivacy && els.guestAgreePrivacy.checked),
      agreeTerms: !!(els.agreeTerms && els.agreeTerms.checked),
      agreePrivacy: !!(els.agreePrivacy && els.agreePrivacy.checked),
      agreePolicy: !!(els.agreePolicy && els.agreePolicy.checked)
    };
  }

  function validateOrder(data) {
    var errors = {};
    var opt = currentPayOption();

    if (!data.customerName || data.customerName.length < 2) {
      errors.customerName = "받는 분 이름을 2자 이상 입력해 주세요.";
    }
    if (!/^01[016789]-?\d{3,4}-?\d{4}$/.test(data.customerPhone.replace(/\s/g, ""))) {
      errors.customerPhone = "휴대폰 번호 형식으로 입력해 주세요. (예: 010-1234-5678)";
    }
    if (!/^\d{5}$/.test(data.customerPostalCode)) {
      errors.customerPostalCode = "우편번호 5자리를 입력해 주세요.";
    }
    if (!data.customerAddress || data.customerAddress.length < 5) {
      errors.customerAddress = "주소를 입력해 주세요.";
    }
    var region = classifyShippingRegion(data.customerPostalCode, [data.customerAddress, data.customerAddressDetail].join(" "));
    var shipping = computeShippingForLines(cartLines(), region);
    if (shipping.blocked.length) {
      errors.shipping = (region === "jeju" ? "제주" : "도서산간") +
        " 지역은 다음 상품을 배송할 수 없습니다: " + shipping.blocked.join(", ") + " — 장바구니에서 해당 상품을 빼 주세요.";
    }
    if (!opt.toss && !data.depositorName) {
      errors.depositorName = "입금자명을 입력해 주세요.";
    }
    if (!data.agreePolicy) errors.agreePolicy = "주문 확인 및 교환·환불·배송 정책에 동의해 주세요.";
    if (state.checkoutGuest) {
      if (!data.guestName || data.guestName.length < 2) {
        errors.guestName = "주문자 이름을 2자 이상 입력해 주세요.";
      }
      if (!/^01[016789]-?\d{3,4}-?\d{4}$/.test(String(data.guestPhone || "").replace(/\s/g, ""))) {
        errors.guestPhone = "주문자 휴대폰 번호 형식으로 입력해 주세요. (예: 010-1234-5678)";
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.guestEmail || "")) {
        errors.guestEmail = "주문·배송 안내를 받을 이메일 주소를 정확히 입력해 주세요.";
      }
      if (String(data.guestPassword || "").length < 4) {
        errors.guestPassword = "주문조회 비밀번호는 4자 이상이어야 합니다.";
      }
      if (!data.guestAgreeTerms) errors.guestAgreeTerms = "이용약관에 동의해 주세요.";
      if (!data.guestAgreePrivacy) errors.guestAgreePrivacy = "개인정보 수집·이용 및 제3자 제공에 동의해 주세요.";
    }
    return errors;
  }

  function randomCode() {
    if (window.crypto && window.crypto.getRandomValues) {
      var buf = new Uint32Array(1);
      window.crypto.getRandomValues(buf);
      return buf[0].toString(36).toUpperCase().slice(-4).padStart(4, "0");
    }
    return Math.random().toString(36).toUpperCase().slice(2, 6).padEnd(4, "0");
  }

  function makeOrderNumber() {
    var now = new Date();
    var ymd = "" + now.getFullYear() + pad2(now.getMonth() + 1) + pad2(now.getDate());
    var issued = safeRead(ISSUED_KEY, []);
    if (!Array.isArray(issued)) issued = [];

    var orderNumber = "";
    for (var attempt = 0; attempt < 20; attempt++) {
      orderNumber = "OF-" + ymd + "-" + randomCode();
      if (issued.indexOf(orderNumber) === -1) break;
    }
    issued.push(orderNumber);
    safeWrite(ISSUED_KEY, issued.slice(-100));
    return orderNumber;
  }

  function orderName(lines) {
    if (!lines.length) return "오늘의과일 주문";
    var name = lines[0].productName;
    if (lines.length > 1) name += " 외 " + (lines.length - 1) + "건";
    return name.length > 90 ? name.slice(0, 90) : name;
  }

  function buildLocalOrder(data, lines, amounts, serverOrder) {
    var opt = currentPayOption();
    var isGuest = !!(state.checkoutGuest || (serverOrder && serverOrder.isGuest));
    return {
      userOrderNumber: (serverOrder && serverOrder.userOrderNumber) || makeOrderNumber(),
      createdAt: new Date().toISOString(),
      items: lines,
      subtotalAmount: serverOrder ? Number(serverOrder.subtotalAmount) : amounts.subtotal,
      extraShippingAmount: serverOrder ? Number(serverOrder.extraShippingFee || 0) : (amounts.extraShipping || 0),
      shippingRegion: amounts.region || "mainland",
      discountAmount: serverOrder ? Number(serverOrder.discountAmount || 0) : amounts.discount,
      couponId: amounts.coupon ? amounts.coupon.id : null,
      couponTitle: amounts.coupon ? (amounts.coupon.title || "") : "",
      totalAmount: serverOrder ? Number(serverOrder.totalAmount) : amounts.total,
      isGuest: isGuest,
      guest: isGuest ? { name: data.guestName, phone: data.guestPhone, email: data.guestEmail } : null,
      customer: {
        name: data.customerName,
        phone: data.customerPhone,
        postalCode: data.customerPostalCode,
        address: data.customerAddress,
        addressDetail: data.customerAddressDetail,
        request: data.customerRequest
      },
      depositorName: data.depositorName || data.customerName,
      payment: { method: opt.method, provider: opt.provider || "", tossMethod: opt.toss || "" }
    };
  }

  function submitOrder(event) {
    if (event) event.preventDefault();
    if (state.paymentBusy) return;

    var names = ["customerName", "customerPhone", "customerPostalCode", "customerAddress",
      "depositorName", "agreeTerms", "agreePrivacy", "agreePolicy", "shipping",
      "guestName", "guestPhone", "guestEmail", "guestPassword", "guestAgreeTerms", "guestAgreePrivacy"];
    names.forEach(function (name) { setFieldError(name, ""); });
    if (els.guestCheckoutError) els.guestCheckoutError.textContent = "";

    var data = readForm();
    var errors = validateOrder(data);
    if (data.customerPostalCode === POSTAL_EXAMPLE) {
      if (!state.postalExampleAcknowledged) {
        errors.customerPostalCode = "우편번호가 예시값(12345)으로 입력되어 있어요. 실제 우편번호가 맞으면 한 번 더 결제하기를 눌러 주세요.";
        state.postalExampleAcknowledged = true;
      }
    } else {
      state.postalExampleAcknowledged = false;
    }
    var errorNames = Object.keys(errors);
    if (errorNames.length) {
      errorNames.forEach(function (name) { setFieldError(name, errors[name]); });
      if (errors.shipping && els.checkoutShippingNotice) els.checkoutShippingNotice.textContent = errors.shipping;
      var target = $(errorNames[0]);
      if (target && target.focus) target.focus();
      toast(errors[errorNames[0]]);
      return;
    }

    var lines = cartLines();
    if (!lines.length) {
      toast("장바구니가 비어 있습니다.");
      return;
    }

    var amounts = updateCheckoutTotals();

    // 비회원 주문 — 서버(POST /api/orders)가 주문번호·금액을 확정하고 주문을 만든다(쿠폰 없음).
    if (state.checkoutGuest) {
      submitGuestOrder(data, lines, amounts);
      return;
    }

    var order = buildLocalOrder(data, lines, amounts);

    if (MEMBER_MODE && !state.user) {
      state.afterAuth = "checkout";
      openAuth("login", "checkout");
      return;
    }

    if (!MEMBER_MODE) {
      finishOrderLocally(order);
      return;
    }

    state.paymentBusy = true;
    if (els.submitOrderBtn) { els.submitOrderBtn.disabled = true; els.submitOrderBtn.textContent = "주문을 준비하는 중…"; }

    var row = {
      user_order_number: order.userOrderNumber,
      user_id: state.user.id,
      status: "pending_payment",
      payment_method: order.payment.method,
      subtotal_amount: order.subtotalAmount,
      extra_shipping_fee: order.extraShippingAmount || 0,
      discount_amount: order.discountAmount,
      coupon_id: order.couponId || null,
      total_amount: order.totalAmount,
      customer_name: order.customer.name,
      customer_phone: order.customer.phone,
      customer_postal_code: order.customer.postalCode,
      customer_address: [order.customer.address, order.customer.addressDetail].filter(Boolean).join(" "),
      customer_request: order.customer.request || null,
      items: order.items
    };

    sb.from("orders").insert(row).select("id, user_order_number").then(function (res) {
      state.paymentBusy = false;
      if (els.submitOrderBtn) {
        els.submitOrderBtn.disabled = false;
        els.submitOrderBtn.textContent = currentPayOption().toss ? "결제하기" : "주문 완료하기";
      }
      if (res && res.error) {
        toast("주문을 저장하지 못했습니다. " + (res.error.message || ""));
        return;
      }
      state.lastOrder = order;
      maybeSaveCheckoutAddress(data);

      if (PAY_MODE && order.payment.tossMethod) {
        startTossPayment(order);
      } else {
        finishOrderLocally(order);
      }
    });
  }

  /* 비회원 주문 생성 — POST /api/orders (Authorization 없음)
       서버가 단가표로 금액을 다시 계산하고 주문번호를 발급한다. 쿠폰(coupon_id)은 보내지 않는다. */
  function submitGuestOrder(data, lines, amounts) {
    var opt = currentPayOption();
    var restoreBtn = function () {
      state.paymentBusy = false;
      if (els.submitOrderBtn) {
        els.submitOrderBtn.disabled = false;
        els.submitOrderBtn.textContent = currentPayOption().toss ? "결제하기" : "주문 완료하기";
      }
    };
    if (!PAY_MODE) {
      toast("비회원 주문을 사용할 수 없습니다.");
      return;
    }
    state.paymentBusy = true;
    if (els.submitOrderBtn) { els.submitOrderBtn.disabled = true; els.submitOrderBtn.textContent = "주문을 준비하는 중…"; }

    var payload = {
      items: lines,
      customer_name: data.customerName,
      customer_phone: data.customerPhone,
      customer_postal_code: data.customerPostalCode,
      customer_address: [data.customerAddress, data.customerAddressDetail].filter(Boolean).join(" "),
      customer_request: data.customerRequest || null,
      payment_method: opt.method,
      guest_name: data.guestName,
      guest_phone: data.guestPhone,
      guest_email: data.guestEmail,
      guest_password: data.guestPassword,
      agree_terms: !!data.guestAgreeTerms,
      agree_privacy: !!data.guestAgreePrivacy,
      agree_policy: !!data.agreePolicy
    };

    fetch(apiUrl("/api/orders"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    })
      .then(function (res) {
        return res.json().then(function (body) { return { ok: res.ok, status: res.status, body: body }; });
      })
      .then(function (result) {
        restoreBtn();
        var body = result.body || {};
        if (!result.ok || !body.ok || !body.order) {
          var detail = body && body.detail ? body.detail : body;
          var message = (detail && (detail.message || detail.code)) || "주문을 준비하지 못했습니다. 잠시 후 다시 시도해 주세요.";
          if (els.guestCheckoutError) els.guestCheckoutError.textContent = message;
          toast(message);
          return;
        }
        var order = buildLocalOrder(data, lines, amounts, body.order);
        state.lastOrder = order;
        if (PAY_MODE && opt.toss) {
          startTossPayment(order);
        } else {
          finishOrderLocally(order);
        }
      })
      .catch(function () {
        restoreBtn();
        var message = "주문을 준비하지 못했습니다. 네트워크 연결을 확인하고 다시 시도해 주세요.";
        if (els.guestCheckoutError) els.guestCheckoutError.textContent = message;
        toast(message);
      });
  }

  function finishOrderLocally(order) {
    state.lastOrder = order;

    var orders = safeRead(ORDER_KEY, []);
    if (!Array.isArray(orders)) orders = [];
    orders.push(order);
    safeWrite(ORDER_KEY, orders.slice(-50));

    renderConfirmation(order, null);
    sendToWebhook(order);

    state.cart = [];
    persistCart();
    updateCartUi();
    renderCart();
  }

  /* ------------------------------------------------------------------ */
  /* 토스페이먼츠 결제                                                    */
  /* ------------------------------------------------------------------ */

  function startTossPayment(order) {
    var showLoadError = function () {
      toast("결제 모듈을 불러오지 못했습니다. 새로고침 후 다시 시도해 주세요.");
      renderPaymentFailure("결제 모듈을 불러오지 못했습니다.", order.userOrderNumber);
    };
    var runPayment = function () {
      var TossPayments = window.TossPayments;
      if (typeof TossPayments !== "function") {
        showLoadError();
        return;
      }

      var opt = currentPayOption();
      var origin = siteOrigin();
      var params = {
        method: opt.toss,
        amount: { currency: "KRW", value: order.totalAmount },
        orderId: order.userOrderNumber,
        orderName: orderName(order.items),
        customerName: order.customer.name,
        customerMobilePhone: digitsOnly(order.customer.phone),
        successUrl: origin + "?payment=success",
        failUrl: origin + "?payment=fail",
        windowTarget: "self"
      };
      if (opt.toss === "EASY_PAY") params.easyPay = { easyPayProvider: opt.provider };
      if (opt.toss === "VIRTUAL_ACCOUNT") params.virtualAccount = { validHours: 24 };

      safeWrite(PENDING_KEY, {
        userOrderNumber: order.userOrderNumber,
        orderName: orderName(order.items),
        totalAmount: order.totalAmount,
        extraShippingAmount: order.extraShippingAmount || 0,
        method: opt.method,
        provider: opt.provider || "",
        items: order.items,
        customer: order.customer,
        depositorName: order.depositorName,
        isGuest: !!order.isGuest,
        createdAt: order.createdAt
      });

      try {
        // 회원은 로그인 사용자 id, 비회원은 브라우저별 임의 guestKey 를 토스 customerKey 로 쓴다.
        var customerKey = (state.user && state.user.id) ? state.user.id : guestCustomerKey();
        var payment = TossPayments(CONFIG.tossClientKey).payment({ customerKey: customerKey });
        var ret = payment.requestPayment(params);
        if (ret && typeof ret.then === "function") {
          ret.then(function () { /* 리다이렉트 전에는 아무것도 하지 않는다 */ })
            .catch(function (err) { showTossError(err, order.userOrderNumber); });
        }
        // 장바구니는 결제 성공이 확인된 뒤에 비운다(실패·취소 시 다시 결제할 수 있게).
      } catch (err) {
        showTossError(err, order.userOrderNumber);
      }
    };
    if (typeof window.TossPayments === "function") {
      runPayment();
      return;
    }
    // 토스페이먼츠 SDK 는 첫 결제 시점에 동적으로 불러온다(Promise 캐시).
    loadTossSdk().then(runPayment, showLoadError);
  }

  function showTossError(err, orderNumber) {
    var message = (err && (err.message || err.errorMessage)) || "결제를 시작하지 못했습니다.";
    if (err && err.code) message = message + " (" + err.code + ")";
    renderPaymentFailure(message, orderNumber);
  }

  function handlePaymentReturn() {
    var flag = queryParam("payment");
    if (!flag) return;

    var pending = safeRead(PENDING_KEY, null) || {};
    if (flag === "fail") {
      var reason = queryParam("message") || "결제가 취소되었거나 승인되지 않았습니다.";
      var code = queryParam("code");
      if (code) reason += " (" + code + ")";
      renderPaymentFailure(reason, pending.userOrderNumber || queryParam("orderId"));
      cleanPaymentQuery();
      return;
    }

    if (flag !== "success") return;

    var paymentKey = queryParam("paymentKey");
    var orderId = queryParam("orderId") || pending.userOrderNumber || "";
    var amount = Number(queryParam("amount") || pending.totalAmount || 0);

    if (!paymentKey || !orderId) {
      renderPaymentFailure("결제 정보를 확인하지 못했습니다. 주문 내역을 확인해 주세요.", orderId);
      cleanPaymentQuery();
      return;
    }
    if (!PAY_MODE) {
      renderPaymentFailure("결제 확인 서버가 설정되지 않아 승인을 마치지 못했습니다. 고객문의로 알려 주세요.", orderId);
      cleanPaymentQuery();
      return;
    }

    // 결제창이 돌아온 직후: 승인 요청 전 화면
    openModal(els.checkoutModal);
    els.checkoutStep.hidden = true;
    els.confirmStep.hidden = false;
    els.confirmSuccess.hidden = false;
    els.confirmFail.hidden = true;
    if (els.confirmRefund) els.confirmRefund.hidden = true;
    els.confirmTitle.textContent = "결제를 확인하는 중입니다";
    els.confirmSubtitle.textContent = "잠시만 기다려 주세요. 결제 승인을 확인하고 있습니다.";
    els.orderNumber.textContent = orderId;
    if (els.confirmDepositBox) els.confirmDepositBox.hidden = true;
    if (els.confirmPaymentBox) els.confirmPaymentBox.hidden = true;
    if (els.sendOrderBtn) els.sendOrderBtn.hidden = true;
    if (els.copyOrderBtn) els.copyOrderBtn.hidden = true;
    if (els.confirmMailHelp) els.confirmMailHelp.hidden = true;
    if (els.goMyPageBtn) els.goMyPageBtn.hidden = true;

    confirmPaymentOnServer(paymentKey, orderId, amount, pending);
  }

  function confirmPaymentOnServer(paymentKey, orderId, amount, pending) {
    fetch(apiUrl("/api/payments/confirm"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paymentKey: paymentKey, orderId: orderId, amount: amount })
    })
      .then(function (res) {
        return res.json().then(function (body) { return { ok: res.ok, status: res.status, body: body }; });
      })
      .then(function (result) {
        var body = result.body || {};
        if (result.ok && body.ok) {
          var autoRefunded = !!((body.order && body.order.status === "cancelled") ||
            (body.vendor && body.vendor.autoRefunded === true));
          if (autoRefunded) {
            // 산지 품절 → 결제 자동 취소(환불). 장바구니를 비우고 이전 결제 대기 정보를 정리한다.
            state.lastOrder = null;
            safeRemove(PENDING_KEY);
            state.cart = [];
            persistCart();
            updateCartUi();
            renderCart();
            renderAutoRefundNotice(body, orderId, pending);
          } else {
            var order = {
              userOrderNumber: (body.order && body.order.userOrderNumber) || orderId,
              totalAmount: (body.order && body.order.totalAmount) || amount,
              extraShippingAmount: (pending && pending.extraShippingAmount) || 0,
              items: (pending && pending.items) || [],
              customer: (pending && pending.customer) || {},
              isGuest: !!(pending && pending.isGuest),
              payment: { method: (body.payment && body.payment.method) || (pending && pending.method) || "" }
            };
            state.lastOrder = order;
            renderConfirmation(order, body);
            state.cart = [];
            persistCart();
            updateCartUi();
            renderCart();
          }
          if (MEMBER_MODE && state.user) {
            loadOrderHistory();
            loadCoupons();
          }
        } else {
          var detail = body && body.detail ? body.detail : body;
          var message = (detail && (detail.message || detail.code)) || "결제 승인에 실패했습니다.";
          renderPaymentFailure(message, orderId);
        }
        cleanPaymentQuery();
      })
      .catch(function () {
        renderPaymentFailure(
          "결제는 되었을 수 있지만 승인 확인에 실패했습니다. 주문번호와 함께 고객문의로 알려 주세요.",
          orderId
        );
        cleanPaymentQuery();
      });
  }

  function cleanPaymentQuery() {
    if (!window.history || typeof window.history.replaceState !== "function") return;
    try {
      var origin = siteOrigin();
      window.history.replaceState({}, document.title || "", origin);
    } catch (err) { /* 무시 */ }
  }

  /* ------------------------------------------------------------------ */
  /* 주문 완료 / 실패 화면                                                */
  /* ------------------------------------------------------------------ */

  function renderConfirmation(order, serverResult) {
    els.checkoutStep.hidden = true;
    els.confirmStep.hidden = false;
    els.confirmSuccess.hidden = false;
    els.confirmFail.hidden = true;
    if (els.confirmRefund) els.confirmRefund.hidden = true;

    var payment = (serverResult && serverResult.payment) || {};
    var isToss = !!(serverResult && serverResult.ok);
    var requiresDeposit = !!(serverResult && serverResult.requiresDeposit);
    var methodLabel = payment.method || (order.payment && order.payment.method) || "무통장입금";

    els.confirmTitle.textContent = requiresDeposit ? "주문이 접수되었습니다" : "주문이 완료되었습니다";
    els.confirmSubtitle.textContent = requiresDeposit
      ? "아래 가상계좌로 입금해 주시면 확인 후 순차 출고됩니다."
      : (isToss ? "결제가 정상적으로 승인되었습니다. 상품 준비가 끝나 출고되면 주문 내역에서 송장을 확인할 수 있습니다." : "아래 계좌로 입금해 주시면 확인 후 순차 출고됩니다.");

    els.orderNumber.textContent = order.userOrderNumber;
    els.confirmItems.innerHTML = orderItemsMarkup(order.items || []);
    els.confirmTotal.textContent = won(order.totalAmount);

    // 무통장 안내 (미리보기 모드 · 무통장 주문)
    if (els.confirmDepositBox) els.confirmDepositBox.hidden = isToss;
    els.confirmAccount.textContent = CONFIG.bank.name + " " + CONFIG.bank.account;
    els.confirmHolder.textContent = CONFIG.bank.holder;
    els.confirmAmount.textContent = won(order.totalAmount);
    els.confirmDepositor.textContent = order.depositorName || "-";

    // 결제 정보 (토스)
    if (els.confirmPaymentBox) els.confirmPaymentBox.hidden = !isToss;
    if (isToss) {
      els.confirmPaymentMethod.textContent = methodLabel;
      els.confirmPaidAmount.textContent = won(order.totalAmount);
      els.confirmPaymentStatus.textContent = requiresDeposit ? "입금 대기" : "결제완료";
      var va = payment.virtualAccount;
      if (els.confirmVaccountRow) els.confirmVaccountRow.hidden = !va;
      if (va) {
        els.confirmVaccount.textContent = (va.bankCode ? va.bankCode + " " : "") + (va.accountNumber || "") +
          (va.customerName ? " (예금주 " + va.customerName + ")" : "");
      }
      if (els.confirmDueRow) els.confirmDueRow.hidden = !(va && va.dueDate);
      if (va && va.dueDate) els.confirmDue.textContent = formatDateTime(va.dueDate);
      if (els.confirmReceiptRow) els.confirmReceiptRow.hidden = !payment.receiptUrl;
      if (payment.receiptUrl && els.confirmReceipt) els.confirmReceipt.href = payment.receiptUrl;
    }

    // 주문 준비 안내 (내부 공급처 주문 결과는 고객 문구로 노출하지 않는다)
    if (els.confirmVendor) {
      var vendor = serverResult && serverResult.vendor;
      if (vendor && vendor.ok === true) {
        els.confirmVendor.hidden = false;
        els.confirmVendor.classList.remove("is-warn");
        els.confirmVendor.textContent = vendor.dryRun
          ? "결제 테스트(dryRun)가 정상 처리되었습니다."
          : (order.isGuest
            ? "결제가 완료되었습니다. 출고되면 입력하신 이메일로 안내드리며, AI 고객센터의 '비회원 주문조회'에서 주문번호·연락처·비밀번호로 배송 상태·송장 확인과 결제 취소를 할 수 있습니다."
            : "결제가 완료되었습니다. 상품 준비가 끝나 출고되면 출고 안내 메일을 보내드리며, 마이페이지 주문 내역의 송장을 누르면 배송조회로 연결됩니다.");
      } else if (vendor && vendor.ok === false) {
        els.confirmVendor.hidden = false;
        els.confirmVendor.classList.add("is-warn");
        els.confirmVendor.textContent = "결제는 완료되었습니다. 상품 준비는 확인 후 진행됩니다. (문의 시 주문번호를 알려 주세요)";
      } else {
        els.confirmVendor.hidden = true;
      }
    }

    var address = "(" + (order.customer.postalCode || "") + ") " + (order.customer.address || "");
    if (order.customer.addressDetail) address += " " + order.customer.addressDetail;
    els.confirmAddress.textContent = address;

    if (order.customer.request) {
      els.confirmRequest.hidden = false;
      els.confirmRequest.textContent = "요청사항 · " + order.customer.request;
    } else {
      els.confirmRequest.hidden = true;
      els.confirmRequest.textContent = "";
    }

    // 카드·간편결제 등 서버 승인(온라인) 완료 화면에서는 '판매자에게 주문서 보내기'·'주문 내용 복사'와
    // 메일 안내 문구를 숨기고 '주문 내역 보기'를 메인 버튼으로 둔다. 무통장입금 fallback에서만 보여 준다.
    if (els.sendOrderBtn) els.sendOrderBtn.hidden = isToss;
    if (els.copyOrderBtn) els.copyOrderBtn.hidden = isToss;
    if (els.confirmMailHelp) els.confirmMailHelp.hidden = isToss;
    // 온라인 결제 완료 화면에서는 버튼이 '주문 내역 보기' 하나만 남으므로 데스크톱 2열 그리드를 1열로 바꿔 꽉 차게 둔다.
    if (els.confirmActions) els.confirmActions.classList.toggle("is-single", isToss);
    if (els.goMyPageBtn) {
      els.goMyPageBtn.hidden = !state.user;
      els.goMyPageBtn.classList.toggle("btn-primary", isToss);
      els.goMyPageBtn.classList.toggle("btn-outline", !isToss);
    }
    if (els.confirmGuestLookupBtn) {
      var isGuestOrder = !!(order && order.isGuest);
      els.confirmGuestLookupBtn.hidden = !isGuestOrder;
      els.confirmGuestLookupBtn.classList.toggle("btn-primary", isToss);
      els.confirmGuestLookupBtn.classList.toggle("btn-outline", !isToss);
    }

    els.confirmStep.scrollIntoView({ block: "start" });
    var focusBtn = isToss
      ? ((order && order.isGuest && els.confirmGuestLookupBtn && !els.confirmGuestLookupBtn.hidden)
        ? els.confirmGuestLookupBtn : els.goMyPageBtn)
      : els.sendOrderBtn;
    if (focusBtn && !focusBtn.hidden) focusBtn.focus({ preventScroll: true });
  }

  function renderAutoRefundNotice(serverResult, orderId, pending) {
    var body = serverResult || {};
    var orderInfo = body.order || {};
    var vendor = body.vendor || {};
    var payment = body.payment || {};
    var orderNo = orderInfo.userOrderNumber || orderId || "-";
    var methodLabel = payment.method || (pending && pending.method) || orderInfo.paymentMethod || "-";
    var amount = Number(orderInfo.totalAmount || payment.totalAmount || (pending && pending.totalAmount) || 0);

    els.checkoutStep.hidden = true;
    els.confirmStep.hidden = false;
    els.confirmSuccess.hidden = true;
    els.confirmFail.hidden = true;
    if (els.confirmRefund) els.confirmRefund.hidden = false;
    if (els.refundGoMyPageBtn) els.refundGoMyPageBtn.hidden = !!(pending && pending.isGuest);

    if (els.refundTitle) els.refundTitle.textContent = "산지 품절로 결제가 자동 취소되었습니다";
    if (els.refundMessage) {
      els.refundMessage.textContent = "방금 주문하신 상품이 산지 품절·판매중단되어 결제가 즉시 자동 취소(환불)되었습니다. " +
        "사용한 쿠폰이 있었다면 함께 복구되었습니다." +
        (vendor.refundReason ? " (사유: " + vendor.refundReason + ")" : "");
    }
    if (els.refundOrderNumber) els.refundOrderNumber.textContent = orderNo;
    if (els.refundPaymentMethod) els.refundPaymentMethod.textContent = methodLabel;
    if (els.refundPaidAmount) els.refundPaidAmount.textContent = won(amount);
    if (els.refundPaymentStatus) els.refundPaymentStatus.textContent = "자동 취소(환불) 완료";

    els.confirmStep.scrollIntoView({ block: "start" });
    if (els.refundBrowseBtn && els.refundBrowseBtn.focus) els.refundBrowseBtn.focus({ preventScroll: true });
  }

  function renderPaymentFailure(message, orderNumber) {
    els.checkoutStep.hidden = true;
    els.confirmStep.hidden = false;
    els.confirmSuccess.hidden = true;
    els.confirmFail.hidden = false;
    if (els.confirmRefund) els.confirmRefund.hidden = true;
    if (els.failMessage) els.failMessage.textContent = message || "결제가 완료되지 않았습니다.";
    if (els.failOrderNumber) els.failOrderNumber.textContent = orderNumber || "-";
    if (!els.checkoutModal.hidden) return;
    openModal(els.checkoutModal);
  }

  function orderSummaryText(order) {
    if (!order) return "";
    var lines = (order.items || []).map(function (line) {
      return "- " + line.productName + " / " + line.optionName + " x" + line.qty + " : " + won(line.amount);
    });

    var address = "(" + (order.customer.postalCode || "") + ") " + (order.customer.address || "");
    if (order.customer.addressDetail) address += " " + order.customer.addressDetail;

    var parts = [
      "[오늘의과일] 주문서",
      "주문번호: " + order.userOrderNumber,
      "주문일시: " + formatDateTime(order.createdAt),
      "",
      "■ 주문 상품",
      lines.join("\n"),
      "상품 금액: " + won(order.subtotalAmount != null ? order.subtotalAmount : order.totalAmount),
      "추가배송비(제주/도서산간): " + won(order.extraShippingAmount || 0),
      "쿠폰 할인: " + (order.discountAmount ? ("-" + won(order.discountAmount)) : won(0)),
      "총 결제 금액: " + won(order.totalAmount),
      "",
      "■ 결제",
      (order.payment && order.payment.method ? order.payment.method : "무통장입금")
    ];
    var paidByPg = !!(order.payment && order.payment.method && order.payment.method !== "무통장입금");
    if (!paidByPg) {
      parts.push(CONFIG.bank.name + " " + CONFIG.bank.account + " (예금주 " + CONFIG.bank.holder + ")");
      parts.push("입금자명: " + (order.depositorName || "-"));
    }
    parts.push("");
    parts.push("■ 받는 분");
    parts.push(order.customer.name + " / " + order.customer.phone);
    parts.push(address);
    if (order.customer.request) parts.push("요청사항: " + order.customer.request);
    parts.push("");
    parts.push("문의: " + CONFIG.sellerEmail + " / " + CONFIG.sellerPhone);
    return parts.join("\n");
  }

  function sendMail() {
    var order = state.lastOrder;
    if (!order) return;
    var subject = "[오늘의과일] 주문서 " + order.userOrderNumber;
    var body = orderSummaryText(order);
    var href = "mailto:" + CONFIG.sellerEmail +
      "?subject=" + encodeURIComponent(subject) +
      "&body=" + encodeURIComponent(body);
    window.location.href = href;
    toast("메일 앱을 엽니다. 보내기 버튼을 눌러 주세요.");
  }

  function sendToWebhook(order) {
    if (!CONFIG.webhookUrl) {
      if (els.webhookStatus) els.webhookStatus.hidden = true;
      return;
    }
    els.webhookStatus.hidden = false;
    els.webhookStatus.classList.remove("is-error");
    els.webhookStatus.textContent = "주문서를 판매자에게 전송하는 중입니다…";

    fetch(CONFIG.webhookUrl, {
      method: "POST",
      mode: "no-cors",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        source: "today-fruit-web",
        userOrderNumber: order.userOrderNumber,
        createdAt: order.createdAt,
        items: order.items,
        totalAmount: order.totalAmount,
        customer: order.customer,
        depositorName: order.depositorName,
        payment: order.payment
      })
    })
      .then(function () {
        els.webhookStatus.classList.remove("is-error");
        els.webhookStatus.textContent = "주문서가 판매자에게 전달되었습니다.";
      })
      .catch(function () {
        els.webhookStatus.classList.add("is-error");
        els.webhookStatus.textContent = "자동 전송에 실패했습니다. 아래 '메일 보내기' 또는 '주문 내용 복사'로 알려 주세요.";
      });
  }

  function finishOrder() {
    closeModal(els.checkoutModal);
    els.checkoutStep.hidden = false;
    els.confirmStep.hidden = true;
    els.confirmSuccess.hidden = false;
    els.confirmFail.hidden = true;
    if (els.confirmRefund) els.confirmRefund.hidden = true;
    if (els.orderForm) els.orderForm.reset();
    ["customerName", "customerPhone", "customerPostalCode", "customerAddress", "depositorName",
      "agreeTerms", "agreePrivacy", "agreePolicy",
      "guestName", "guestPhone", "guestEmail", "guestPassword", "guestAgreeTerms", "guestAgreePrivacy"].forEach(function (name) {
      setFieldError(name, "");
    });
    if (els.guestCheckoutError) els.guestCheckoutError.textContent = "";
    els.webhookStatus.hidden = true;
    els.customerAddressDetail.value = "";
    els.customerRequest.value = "";
    state.checkoutAddressChoice = "manual";
    state.checkoutCouponChoice = "";
    state.checkoutGuest = false;
    state.postalExampleAcknowledged = false;
    if (els.sameAsGuest) els.sameAsGuest.checked = false;
    setSameAsGuest(false);
    if (els.customerPostalHint) els.customerPostalHint.hidden = true;
    if (els.checkoutCoupon) els.checkoutCoupon.value = "";
    if (els.saveAddressOnOrder) els.saveAddressOnOrder.checked = false;
    if (els.checkoutAddressPicker) els.checkoutAddressPicker.hidden = true;
    if (els.saveAddressOnOrderField) els.saveAddressOnOrderField.hidden = true;
    setCheckoutAddressLocked(false);
    syncCheckoutGuestUi();
  }

  /* ------------------------------------------------------------------ */
  /* 모달 · 드로어                                                        */
  /* ------------------------------------------------------------------ */

  var MODAL_FOCUSABLE = 'a[href], button:not([disabled]):not([hidden]), input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  var MODAL_BACKGROUND_SELECTOR = ".site-header, .notice-banner, main, .site-footer, #cartBar, #csFab, .skip-link";

  function modalFocusable(container) {
    if (!container || typeof container.querySelectorAll !== "function") return [];
    var nodes = container.querySelectorAll(MODAL_FOCUSABLE);
    return Array.prototype.filter.call(nodes, function (node) {
      return node && node.offsetParent !== null && !node.hidden && node.disabled !== true;
    });
  }

  function focusFirstInModal(container) {
    var list = modalFocusable(container);
    var target = list.length ? list[0] : null;
    if (!target && container.querySelector) target = container.querySelector(".modal-close");
    if (target && typeof target.focus === "function") target.focus({ preventScroll: true });
  }

  function setModalBackgroundInert(on) {
    if (typeof document.querySelectorAll !== "function") return;
    var nodes = document.querySelectorAll(MODAL_BACKGROUND_SELECTOR);
    Array.prototype.forEach.call(nodes || [], function (node) {
      if (!node) return;
      if (on) {
        node.setAttribute("inert", "");
        node.setAttribute("aria-hidden", "true");
        try { node.inert = true; } catch (err) { /* 무시 */ }
      } else {
        node.removeAttribute("inert");
        node.removeAttribute("aria-hidden");
        try { node.inert = false; } catch (err) { /* 무시 */ }
      }
    });
  }

  function openModal(el) {
    if (!el || !el.hidden) return;
    if (!modalStack.length) lastFocused = document.activeElement;
    el.hidden = false;
    modalStack.push(el);
    modalFocusStack.push(document.activeElement);
    document.body.classList.add("is-locked");
    setModalBackgroundInert(true);
    focusFirstInModal(el);
  }

  function closeModal(el, silent) {
    if (!el) return;
    var index = modalStack.indexOf(el);
    var previous = null;
    if (index !== -1) {
      modalStack.splice(index, 1);
      if (index < modalFocusStack.length) {
        previous = modalFocusStack[index];
        modalFocusStack.splice(index, 1);
      }
    }
    if (!el.hidden) el.hidden = true;
    if (el === els.emailReturnModal) stopEmailVerifiedCountdown();
    if (el === els.productModal) {
      setProductQueryParam("");
      if (els.productStickyBar) els.productStickyBar.hidden = true;
    }
    if (!modalStack.length) {
      document.body.classList.remove("is-locked");
      setModalBackgroundInert(false);
      vvResetAfterModalClosed();
    }
    if (!silent) {
      var restore = previous || lastFocused;
      if (restore && typeof restore.focus === "function") restore.focus({ preventScroll: true });
    }
  }

  function closeAllModals() {
    modalStack.slice().reverse().forEach(function (el) { closeModal(el, true); });
    modalFocusStack = [];
    setModalBackgroundInert(false);
    vvResetAfterModalClosed();
  }

  /* ------------------------------------------------------------------ */
  /* 모바일 키보드 · visualViewport 대응                                  */
  /* - iOS Safari 입력 확대 방지: styles.css 모바일 입력 font-size 16px    */
  /* - 키보드가 올라오면 --vv-top/--vv-height + body.has-keyboard 로       */
  /*   .modal 높이를 가시 영역에 맞추고 포커스된 입력칸을 화면 중앙으로 스크롤  */
  /* ------------------------------------------------------------------ */

  var VV_MOBILE_MAX = 859;
  var VV_KEYBOARD_GAP = 120;
  var VV_NON_TEXT_INPUT_TYPES = {
    checkbox: true, radio: true, file: true, hidden: true,
    submit: true, button: true, reset: true, image: true, range: true, color: true
  };
  var vvLastFocus = null;
  var vvScrollTimers = [];

  function vvIsMobileWidth() {
    var width = Number(window.innerWidth) || 0;
    return width > 0 && width <= VV_MOBILE_MAX;
  }

  function vvIsEditableElement(el) {
    if (!el) return false;
    var tag = String(el.tagName || el.nodeName || "").toUpperCase();
    if (tag === "TEXTAREA" || tag === "SELECT") return true;
    if (tag !== "INPUT") return false;
    var type = String(el.type || "text").toLowerCase();
    return !VV_NON_TEXT_INPUT_TYPES[type];
  }

  function vvSetRootVar(name, value) {
    var root = document.documentElement;
    if (!root || !root.style) return;
    if (typeof root.style.setProperty === "function") root.style.setProperty(name, value);
    else root.style[name] = value;
  }

  function vvRemoveRootVar(name) {
    var root = document.documentElement;
    if (!root || !root.style) return;
    if (typeof root.style.removeProperty === "function") root.style.removeProperty(name);
    else delete root.style[name];
  }

  function vvOpenModalContaining(target) {
    if (!target) return null;
    for (var i = modalStack.length - 1; i >= 0; i -= 1) {
      var modal = modalStack[i];
      if (!modal || modal.hidden) continue;
      if (typeof modal.contains === "function" && modal.contains(target)) return modal;
    }
    return null;
  }

  function vvScrollPanelFor(target) {
    var modal = vvOpenModalContaining(target);
    if (!modal && modalStack.length) modal = modalStack[modalStack.length - 1];
    if (!modal || typeof modal.querySelector !== "function") return null;
    var isDrawer = modal.classList && typeof modal.classList.contains === "function" && modal.classList.contains("drawer");
    return modal.querySelector(isDrawer ? ".drawer-body" : ".modal-panel");
  }

  function vvClearKeyboardState() {
    if (document.body && document.body.classList) document.body.classList.remove("has-keyboard");
    vvRemoveRootVar("--vv-top");
    vvRemoveRootVar("--vv-height");
  }

  function vvClearScrollTimers() {
    vvScrollTimers.forEach(function (id) { clearTimeout(id); });
    vvScrollTimers = [];
  }

  function vvResetAfterModalClosed() {
    vvLastFocus = null;
    vvClearScrollTimers();
    vvRefreshLayout();
  }

  function vvRefreshLayout() {
    var vv = window.visualViewport;
    if (!vv || !vvIsMobileWidth()) {
      vvClearKeyboardState();
      return false;
    }
    var vvHeight = Number(vv.height) || 0;
    var vvTop = Number(vv.offsetTop) || 0;
    var innerHeight = Number(window.innerHeight) || 0;
    var gap = innerHeight - vvHeight;
    var focusedInsideModal = vvIsEditableElement(vvLastFocus) && !!vvOpenModalContaining(vvLastFocus);
    var keyboardOpen = gap > VV_KEYBOARD_GAP || focusedInsideModal;
    if (!keyboardOpen) {
      vvClearKeyboardState();
      return false;
    }
    vvSetRootVar("--vv-top", Math.round(vvTop) + "px");
    vvSetRootVar("--vv-height", Math.round(vvHeight) + "px");
    if (document.body && document.body.classList) document.body.classList.add("has-keyboard");
    return true;
  }

  function vvScrollFocusedIntoView(target) {
    if (!target || !vvIsEditableElement(target)) return;
    if (document.activeElement !== target) return;
    var panel = vvScrollPanelFor(target);
    if (panel) {
      var targetRect = typeof target.getBoundingClientRect === "function" ? target.getBoundingClientRect() : null;
      var panelRect = typeof panel.getBoundingClientRect === "function" ? panel.getBoundingClientRect() : null;
      var visibleHeight = (typeof panel.clientHeight === "number" && panel.clientHeight) || (panelRect && panelRect.height) || 0;
      if (targetRect && panelRect && visibleHeight > 0 && typeof panel.scrollTop === "number") {
        var targetCenter = (targetRect.top - panelRect.top) + panel.scrollTop + ((targetRect.height || 0) / 2);
        var nextTop = Math.round(targetCenter - (visibleHeight / 2));
        panel.scrollTop = nextTop > 0 ? nextTop : 0;
      }
    }
    if (typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "center", inline: "nearest" });
    }
  }

  function vvScheduleScrollCorrections(target) {
    vvClearScrollTimers();
    vvScrollFocusedIntoView(target);
    [160, 320].forEach(function (delay) {
      vvScrollTimers.push(setTimeout(function () {
        if (document.activeElement !== target) return;
        vvScrollFocusedIntoView(target);
      }, delay));
    });
  }

  function handleVisualViewportChange() {
    vvRefreshLayout();
    if (document.body && document.body.classList && document.body.classList.contains("has-keyboard") && vvLastFocus) {
      vvScrollFocusedIntoView(vvLastFocus);
    }
  }

  function handleVisualFocusIn(event) {
    var target = event && event.target ? event.target : document.activeElement;
    if (!vvIsEditableElement(target)) return;
    vvLastFocus = target;
    if (!vvRefreshLayout()) return;
    if (vvOpenModalContaining(target)) vvScheduleScrollCorrections(target);
  }

  function handleVisualFocusOut() {
    setTimeout(function () {
      var active = document.activeElement;
      if (vvIsEditableElement(active)) {
        vvLastFocus = active;
        vvRefreshLayout();
        return;
      }
      vvLastFocus = null;
      vvClearScrollTimers();
      vvClearKeyboardState();
    }, 0);
  }

  function setupVisualViewportKeyboardSupport() {
    var vv = window.visualViewport;
    if (vv && typeof vv.addEventListener === "function") {
      vv.addEventListener("resize", handleVisualViewportChange);
      vv.addEventListener("scroll", handleVisualViewportChange);
    }
    document.addEventListener("focusin", handleVisualFocusIn);
    document.addEventListener("focusout", handleVisualFocusOut);
    vvRefreshLayout();
  }

  function openCart() {
    renderCart();
    updateCartUi();
    openModal(els.cartDrawer);
    var closeBtn = els.cartDrawer.querySelector(".modal-close");
    if (closeBtn) closeBtn.focus({ preventScroll: true });
  }

  function handleGlobalEscape(event) {
    if (event.key !== "Escape") return;
    if (!modalStack.length) return;
    var top = modalStack[modalStack.length - 1];
    // 회원가입 직후 이메일 인증 안내 팝업은 [확인]·[×] 버튼으로만 닫는다(ESC 무시).
    if (top === els.signupVerifyModal) return;
    if (top === els.checkoutModal && !els.confirmStep.hidden) {
      finishOrder();
      return;
    }
    closeModal(top);
  }

  /* ------------------------------------------------------------------ */
  /* 이벤트 연결                                                          */
  /* ------------------------------------------------------------------ */

  function bindImageFallback() {
    document.addEventListener(
      "error",
      function (event) {
        var img = event.target;
        if (!img || img.tagName !== "IMG") return;
        img.classList.add("is-broken");
        var box = img.parentElement;
        if (box) box.classList.add("is-broken");
      },
      true
    );
  }

  function bindEvents() {
    // 검색 — 입력마다 전체 그리드를 다시 그리지 않고 140ms 디바운스로 렌더한다(INP).
    els.searchInput.addEventListener("input", function () {
      state.query = els.searchInput.value;
      els.searchClear.hidden = !state.query;
      syncFeaturedVisibility(featuredProducts().length > 0);
      if (searchRenderTimer) clearTimeout(searchRenderTimer);
      searchRenderTimer = setTimeout(function () {
        searchRenderTimer = null;
        renderGrid();
      }, 140);
    });
    els.searchClear.addEventListener("click", function () {
      resetFilters();
      els.searchInput.focus();
    });
    els.resetFilters.addEventListener("click", resetFilters);
    els.retryLoad.addEventListener("click", loadProducts);

    // 카테고리 탭 (위임)
    els.categoryScroll.addEventListener("click", function (event) {
      var tab = event.target.closest(".cat-tab");
      if (tab) setCategory(tab.getAttribute("data-category"));
    });

    // 상품 카드 (위임)
    els.productGrid.addEventListener("click", function (event) {
      var card = event.target.closest(".product-card");
      if (card) openProduct(card.getAttribute("data-product-id"));
    });

    // 영상 속 오늘의 과일 (위임) — 클릭 시 같은 상세 뷰·product_click 추적
    if (els.featuredGrid) {
      els.featuredGrid.addEventListener("click", function (event) {
        var card = event.target.closest(".product-card");
        if (card) openProduct(card.getAttribute("data-product-id"));
      });
    }

    if (els.noticeHideTodayBtn) els.noticeHideTodayBtn.addEventListener("click", hideNoticesToday);
    if (els.noticeBannerBtn) els.noticeBannerBtn.addEventListener("click", openNoticeDetail);

    // 닫기 (data-close) · 약관 열기 (data-legal)
    document.addEventListener("click", function (event) {
      var legalBtn = event.target.closest("[data-legal]");
      if (legalBtn) {
        openLegal(legalBtn.getAttribute("data-legal"));
        return;
      }
      var csBtn = event.target.closest("[data-cs-open]");
      if (csBtn) {
        openCs({
          orderId: csBtn.getAttribute("data-cs-order") || "",
          category: csBtn.getAttribute("data-cs-category") || "",
          tab: csBtn.getAttribute("data-cs-tab") || ""
        });
        return;
      }
      var reviewBtn = event.target.closest("[data-review-write]");
      if (reviewBtn) {
        openReviewWrite(
          reviewBtn.getAttribute("data-review-product") || "",
          reviewBtn.getAttribute("data-review-name") || "",
          reviewBtn.getAttribute("data-review-write") || ""
        );
        return;
      }
      var closer = event.target.closest("[data-close]");
      if (!closer) return;
      var which = closer.getAttribute("data-close");
      if (which === "product") closeModal(els.productModal);
      else if (which === "cart") closeModal(els.cartDrawer);
      else if (which === "auth") closeModal(els.authModal);
      else if (which === "mypage") closeModal(els.myPageModal);
      else if (which === "orderdetail") {
        closeModal(els.orderDetailModal);
        state.orderDetailNo = "";
      }
      else if (which === "legal") closeModal(els.legalModal);
      else if (which === "cs") closeModal(els.csModal);
      else if (which === "admindashboard") closeModal(els.adminDashboardView);
      else if (which === "admin2fa") closeModal(els.admin2faModal);
      else if (which === "resetpw") closeModal(els.resetPasswordModal);
      else if (which === "emailreturn") closeModal(els.emailReturnModal);
      else if (which === "signupverify") closeModal(els.signupVerifyModal);
      else if (which === "rejoinblocked") closeModal(els.rejoinBlockedModal);
      else if (which === "reviewphoto") closeModal(els.reviewPhotoModal);
      else if (which === "notice") {
        closeModal(els.noticeModal);
        state.visibleNoticeIds = [];
      }
      else if (which === "checkout") {
        if (!els.confirmStep.hidden) finishOrder();
        else closeModal(els.checkoutModal);
      }
    });

    // 상세: 옵션 / 수량
    els.optionList.addEventListener("change", function (event) {
      var input = event.target;
      if (input && input.type === "radio") {
        state.activeOptionId = input.value;
        updateProductTotals();
      }
    });
    els.qtyMinus.addEventListener("click", function () {
      state.qty = Math.max(1, state.qty - 1);
      updateProductTotals();
    });
    els.qtyPlus.addEventListener("click", function () {
      state.qty = Math.min(99, state.qty + 1);
      updateProductTotals();
    });

    // 갤러리
    els.galleryPrev.addEventListener("click", function () { moveGallery(-1); });
    els.galleryNext.addEventListener("click", function () { moveGallery(1); });
    els.galleryThumbs.addEventListener("click", function (event) {
      var thumb = event.target.closest(".gallery-thumb");
      if (!thumb) return;
      var product = findProduct(state.activeProductId);
      if (!product) return;
      state.galleryIndex = parseInt(thumb.getAttribute("data-index"), 10) || 0;
      renderGallery(product);
    });

    // 담기 / 바로 주문
    els.addToCartBtn.addEventListener("click", function () {
      if (!state.activeProductId || !state.activeOptionId) return;
      if (addToCart(state.activeProductId, state.activeOptionId, state.qty)) {
        toast("장바구니에 담았습니다.");
      }
    });
    els.buyNowBtn.addEventListener("click", function () {
      if (!state.activeProductId || !state.activeOptionId) return;
      if (addToCart(state.activeProductId, state.activeOptionId, state.qty)) {
        openCheckout();
      }
    });
    // 하단 고정 구매 바 버튼 — 기존 담기·바로 주문과 같은 동작을 한다.
    if (els.stickyAddCartBtn) els.stickyAddCartBtn.addEventListener("click", stickyAddToCart);
    if (els.stickyBuyNowBtn) els.stickyBuyNowBtn.addEventListener("click", stickyBuyNow);

    // 장바구니
    els.cartButton.addEventListener("click", openCart);
    els.cartBar.addEventListener("click", openCart);
    els.cartBody.addEventListener("click", function (event) {
      var btn = event.target.closest("[data-cart-action]");
      if (!btn) return;
      var index = parseInt(btn.getAttribute("data-index"), 10);
      var action = btn.getAttribute("data-cart-action");
      if (action === "inc") changeQty(index, 1);
      else if (action === "dec") changeQty(index, -1);
      else if (action === "remove") removeItem(index);
    });
    els.checkoutBtn.addEventListener("click", function () { openCheckout(); });

    // 주문서
    els.orderForm.addEventListener("submit", submitOrder);
    if (els.checkoutCoupon) {
      els.checkoutCoupon.addEventListener("change", function () {
        state.checkoutCouponChoice = els.checkoutCoupon.value || "";
        updateCheckoutTotals();
      });
    }

    els.customerPhone.addEventListener("input", function () {
      var digits = els.customerPhone.value.replace(/[^0-9]/g, "").slice(0, 11);
      var formatted = digits;
      if (digits.length > 7) formatted = digits.replace(/(\d{3})(\d{3,4})(\d{4})/, "$1-$2-$3");
      else if (digits.length > 3) formatted = digits.replace(/(\d{2,3})(\d{3,4})/, "$1-$2");
      els.customerPhone.value = formatted;
    });

    els.customerPostalCode.addEventListener("input", function () {
      els.customerPostalCode.value = els.customerPostalCode.value.replace(/[^0-9]/g, "").slice(0, 5);
      state.postalExampleAcknowledged = false;
      updatePostalExampleHint(els.customerPostalCode, els.customerPostalHint);
      if (els.checkoutTotal) updateCheckoutTotals();
    });
    if (els.customerAddress) els.customerAddress.addEventListener("input", function () {
      if (els.checkoutTotal) updateCheckoutTotals();
    });
    if (els.customerAddressDetail) els.customerAddressDetail.addEventListener("input", function () {
      if (els.checkoutTotal) updateCheckoutTotals();
    });

    els.postcodeBtn.addEventListener("click", function () {
      openPostcode(function (data) {
        els.customerPostalCode.value = data.zonecode || "";
        els.customerAddress.value = data.address;
        els.postcodeNote.hidden = true;
        if (els.customerPostalHint) els.customerPostalHint.hidden = true;
        state.postalExampleAcknowledged = false;
        els.customerAddressDetail.focus();
        if (els.checkoutTotal) updateCheckoutTotals();
      });
    });

    if (els.checkoutAddressList) {
      els.checkoutAddressList.addEventListener("change", function (event) {
        var input = event.target;
        if (input && input.type === "radio" && input.name === "checkoutAddress") {
          onCheckoutAddressChange(input.value);
        }
      });
    }

    els.paymentMethods.addEventListener("change", function (event) {
      var input = event.target;
      if (input && input.type === "radio") {
        state.paymentKey = input.value;
        syncPaymentUi();
      }
    });

    els.copyAccountBtn.addEventListener("click", function () {
      copyText(CONFIG.bank.name + " " + CONFIG.bank.account + " (예금주 " + CONFIG.bank.holder + ")", "입금 계좌를 복사했습니다.");
    });
    els.confirmCopyAccount.addEventListener("click", function () {
      copyText(CONFIG.bank.account, "계좌번호를 복사했습니다.");
    });

    // 주문 완료 화면
    els.sendOrderBtn.addEventListener("click", sendMail);
    els.copyOrderBtn.addEventListener("click", function () {
      if (!state.lastOrder) return;
      copyText(orderSummaryText(state.lastOrder), "주문 내용을 복사했습니다.");
    });
    els.continueShopping.addEventListener("click", finishOrder);
    if (els.goMyPageBtn) els.goMyPageBtn.addEventListener("click", function () { openMyPage(); });
    if (els.refundBrowseBtn) {
      els.refundBrowseBtn.addEventListener("click", function () {
        finishOrder();
        var catalog = document.getElementById("catalog");
        if (catalog && catalog.scrollIntoView) catalog.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
    if (els.refundGoMyPageBtn) els.refundGoMyPageBtn.addEventListener("click", function () { openMyPage(); });
    if (els.retryPaymentBtn) {
      els.retryPaymentBtn.addEventListener("click", function () {
        els.confirmFail.hidden = true;
        els.confirmSuccess.hidden = true;
        els.confirmStep.hidden = true;
        els.checkoutStep.hidden = false;
        openCheckout(true);
      });
    }
    if (els.failCloseBtn) els.failCloseBtn.addEventListener("click", finishOrder);

    // 회원
    els.accountButton.addEventListener("click", function () {
      if (state.user) openMyPage();
      else openAuth("login");
    });

    // 비회원 주문(게스트 체크아웃) · 비회원 주문조회
    if (els.guestLoginCta) {
      els.guestLoginCta.addEventListener("click", function () {
        state.afterAuth = "checkout";
        state.checkoutGuest = false;
        closeModal(els.checkoutModal, true);
        openAuth("login", "checkout");
      });
    }
    if (els.guestName) {
      els.guestName.addEventListener("input", function () { syncGuestToCustomer(); });
    }
    if (els.guestPhone) {
      els.guestPhone.addEventListener("input", function () {
        var digits = els.guestPhone.value.replace(/[^0-9]/g, "").slice(0, 11);
        if (digits.length > 7) els.guestPhone.value = digits.replace(/(\d{3})(\d{3,4})(\d{4})/, "$1-$2-$3");
        else if (digits.length > 3) els.guestPhone.value = digits.replace(/(\d{2,3})(\d{3,4})/, "$1-$2");
        else els.guestPhone.value = digits;
        syncGuestToCustomer();
      });
    }
    if (els.sameAsGuest) {
      els.sameAsGuest.addEventListener("change", function () {
        setSameAsGuest(!!(els.sameAsGuest && els.sameAsGuest.checked));
      });
    }
    if (els.authGuestLookupBtn) {
      els.authGuestLookupBtn.addEventListener("click", function () {
        closeModal(els.authModal, true);
        openCsChat({ guestLookup: true });
      });
    }
    if (els.confirmGuestLookupBtn) {
      els.confirmGuestLookupBtn.addEventListener("click", function () {
        var no = (state.lastOrder && state.lastOrder.userOrderNumber) || "";
        openCsChat({ guestLookup: true, prefillOrderNo: no });
      });
    }
    if (els.csAiGuestForm) els.csAiGuestForm.addEventListener("submit", submitGuestLookup);
    if (els.aiGuestCancelBtn) els.aiGuestCancelBtn.addEventListener("click", cancelGuestOrder);
    if (els.aiGuestAgainBtn) els.aiGuestAgainBtn.addEventListener("click", resetGuestLookupForm);
    if (els.aiGuestPhone) {
      els.aiGuestPhone.addEventListener("input", function () {
        var digits = els.aiGuestPhone.value.replace(/[^0-9]/g, "").slice(0, 11);
        if (digits.length > 7) els.aiGuestPhone.value = digits.replace(/(\d{3})(\d{3,4})(\d{4})/, "$1-$2-$3");
        else if (digits.length > 3) els.aiGuestPhone.value = digits.replace(/(\d{2,3})(\d{3,4})/, "$1-$2");
        else els.aiGuestPhone.value = digits;
      });
    }
    els.authTabLogin.addEventListener("click", function () { setAuthMode("login"); });
    els.authTabSignup.addEventListener("click", function () { setAuthMode("signup"); });
    if (els.googleLoginBtn) els.googleLoginBtn.addEventListener("click", startGoogleLogin);
    if (els.emailVerifiedLoginBtn) els.emailVerifiedLoginBtn.addEventListener("click", handleEmailVerifiedLoginClick);
    if (els.emailVerifiedHomeBtn) els.emailVerifiedHomeBtn.addEventListener("click", handleEmailVerifiedHomeClick);
    if (els.signupVerifyConfirmBtn) els.signupVerifyConfirmBtn.addEventListener("click", closeSignupVerifyModal);
    if (els.signupVerifyResendBtn) els.signupVerifyResendBtn.addEventListener("click", resendSignupVerifyEmail);
    if (els.emailResendForm) els.emailResendForm.addEventListener("submit", submitEmailResend);
    if (els.authResendBtn) els.authResendBtn.addEventListener("click", resendAuthEmail);
    if (els.authPassword) els.authPassword.addEventListener("input", function () { updatePasswordMatchError(false); });
    if (els.authPasswordConfirm) els.authPasswordConfirm.addEventListener("input", function () { updatePasswordMatchError(false); });
    els.authForm.addEventListener("submit", submitAuth);
    // 비밀번호 찾기(재설정 메일) · 마이페이지 비밀번호 변경 · 새 비밀번호 설정
    if (els.authForgotBtn) els.authForgotBtn.addEventListener("click", openForgotPassword);
    if (els.forgotForm) els.forgotForm.addEventListener("submit", submitForgotPassword);
    if (els.forgotBackBtn) {
      els.forgotBackBtn.addEventListener("click", function () {
        closeForgotPassword();
        if (els.authEmail) els.authEmail.focus({ preventScroll: true });
      });
    }
    if (els.passwordForm) els.passwordForm.addEventListener("submit", submitPasswordChange);
    if (els.resetPasswordForm) els.resetPasswordForm.addEventListener("submit", submitResetPassword);
    els.authPhone.addEventListener("input", function () {
      var digits = els.authPhone.value.replace(/[^0-9]/g, "").slice(0, 11);
      els.authPhone.value = digits.length > 7
        ? digits.replace(/(\d{3})(\d{3,4})(\d{4})/, "$1-$2-$3")
        : digits;
    });
    if (els.authPostalCode) {
      els.authPostalCode.addEventListener("input", function () {
        els.authPostalCode.value = els.authPostalCode.value.replace(/[^0-9]/g, "").slice(0, 5);
        state.authPostalExampleAcknowledged = false;
        updatePostalExampleHint(els.authPostalCode, els.authPostalHint);
      });
    }
    if (els.authPostcodeBtn) {
      els.authPostcodeBtn.addEventListener("click", function () {
        openPostcode(function (data) {
          els.authPostalCode.value = data.zonecode || "";
          els.authAddress.value = data.address;
          if (els.authPostcodeNote) els.authPostcodeNote.hidden = true;
          if (els.authPostalHint) els.authPostalHint.hidden = true;
          state.authPostalExampleAcknowledged = false;
          els.authAddressDetail.focus();
        }, els.authPostcodeNote, els.authPostalCode);
      });
    }
    els.profileForm.addEventListener("submit", saveProfile);
    if (els.copyReferralCodeBtn) els.copyReferralCodeBtn.addEventListener("click", copyMyReferralCode);
    els.logoutBtn.addEventListener("click", signOut);
    if (els.withdrawBtn) els.withdrawBtn.addEventListener("click", openWithdrawConfirm);
    if (els.withdrawCancelBtn) els.withdrawCancelBtn.addEventListener("click", closeWithdrawConfirm);
    if (els.withdrawConfirmBtn) els.withdrawConfirmBtn.addEventListener("click", confirmWithdraw);

    // 주문 내역 — 주문 상세 열기 · 결제 대기 주문 바로 취소
    if (els.myOrdersList) {
      els.myOrdersList.addEventListener("click", function (event) {
        var detailBtn = event.target.closest("[data-order-detail]");
        if (detailBtn) {
          openOrderDetail(detailBtn.getAttribute("data-order-detail") || "");
          return;
        }
        var cancelBtn = event.target.closest("[data-order-cancel]");
        if (!cancelBtn) return;
        cancelMyOrder(cancelBtn.getAttribute("data-order-cancel") || "");
      });
    }

    // 주문 상세 모달 — 결제 대기 주문 바로 취소(나머지 CS·닫기 버튼은 문서 위임 핸들러가 처리)
    if (els.orderDetailActions) {
      els.orderDetailActions.addEventListener("click", function (event) {
        var detailCancelBtn = event.target.closest("[data-order-cancel]");
        if (!detailCancelBtn) return;
        cancelMyOrder(detailCancelBtn.getAttribute("data-order-cancel") || "");
      });
    }

    // 배송지 관리 (마이페이지)
    if (els.addressList) {
      els.addressList.addEventListener("click", function (event) {
        var btn = event.target.closest("[data-address-action]");
        if (!btn) return;
        var action = btn.getAttribute("data-address-action");
        var id = btn.getAttribute("data-address-id");
        if (action === "default") setDefaultAddress(id);
        else if (action === "delete") deleteAddress(id);
      });
    }
    if (els.addAddressBtn) {
      els.addAddressBtn.addEventListener("click", function () {
        if (els.addressForm.hidden) openAddressForm();
        else closeAddressForm();
      });
    }
    if (els.addressForm) els.addressForm.addEventListener("submit", submitAddress);
    if (els.addressCancelBtn) els.addressCancelBtn.addEventListener("click", closeAddressForm);
    if (els.addressPhone) {
      els.addressPhone.addEventListener("input", function () {
        var digits = els.addressPhone.value.replace(/[^0-9]/g, "").slice(0, 11);
        if (digits.length > 7) els.addressPhone.value = digits.replace(/(\d{3})(\d{3,4})(\d{4})/, "$1-$2-$3");
        else if (digits.length > 3) els.addressPhone.value = digits.replace(/(\d{2,3})(\d{3,4})/, "$1-$2");
        else els.addressPhone.value = digits;
      });
    }
    if (els.addressPostalCode) {
      els.addressPostalCode.addEventListener("input", function () {
        els.addressPostalCode.value = els.addressPostalCode.value.replace(/[^0-9]/g, "").slice(0, 5);
        state.addressPostalExampleAcknowledged = false;
        updatePostalExampleHint(els.addressPostalCode, els.addressPostalHint);
      });
    }
    if (els.addressPostcodeBtn) {
      els.addressPostcodeBtn.addEventListener("click", function () {
        openPostcode(function (data) {
          els.addressPostalCode.value = data.zonecode || "";
          els.addressLine.value = data.address;
          if (els.addressPostcodeNote) els.addressPostcodeNote.hidden = true;
          if (els.addressPostalHint) els.addressPostalHint.hidden = true;
          state.addressPostalExampleAcknowledged = false;
          els.addressDetail.focus();
        }, els.addressPostcodeNote, els.addressPostalCode);
      });
    }

    // AI 고객센터 · 1:1 고객문의
    if (els.csForm) els.csForm.addEventListener("submit", submitCs);
    if (els.csTabAi) els.csTabAi.addEventListener("click", function () { setCsTab("ai"); });
    if (els.csTabForm) {
      els.csTabForm.addEventListener("click", function () {
        // 1:1 문의 접수는 로그인 후 이용 — 로그인하면 접수 탭에서 이어서 작성한다.
        if (!csMemberLoggedIn()) { state.csTab = "form"; openAuth("login", "cs"); return; }
        setCsTab("form");
      });
    }
    if (els.csTabHistory) {
      els.csTabHistory.addEventListener("click", function () {
        if (!csMemberLoggedIn()) { state.csTab = "history"; openAuth("login", "cs"); return; }
        setCsTab("history");
        loadCsHistory();
      });
    }
    if (els.csAiForm) els.csAiForm.addEventListener("submit", submitCsAi);
    if (els.csAiChips) {
      els.csAiChips.addEventListener("click", function (event) {
        var chip = event.target.closest("[data-ai-quick]");
        if (!chip) return;
        askCsAi(chip.getAttribute("data-ai-quick") || "");
      });
    }
    if (els.csAiMessages) {
      els.csAiMessages.addEventListener("click", function (event) {
        var actionBtn = event.target.closest("[data-ai-action]");
        if (!actionBtn) return;
        var action = actionBtn.getAttribute("data-ai-action") || "form";
        if (action === "guest") {
          askCsAi("비회원 주문조회");
          return;
        }
        if (action === "mypage") {
          closeModal(els.csModal);
          openMyPage();
          return;
        }
        aiConnectToForm(
          actionBtn.getAttribute("data-ai-order") || "",
          actionBtn.getAttribute("data-ai-category") || ""
        );
      });
    }
    if (els.csCategorySelect) {
      els.csCategorySelect.addEventListener("change", function () {
        state.csCategory = currentCsCategory();
        setCsError("");
        syncCsCategoryUi();
      });
    }
    if (els.csOrderSelect) {
      els.csOrderSelect.addEventListener("change", function () {
        state.csOrderId = currentCsOrderId();
      });
    }
    if (els.csPhotoFields) {
      els.csPhotoFields.addEventListener("change", onCsPhotoChange);
      els.csPhotoFields.addEventListener("click", function (event) {
        var removeBtn = event.target.closest("[data-cs-photo-remove]");
        if (!removeBtn) return;
        clearCsPhoto(removeBtn.getAttribute("data-cs-photo-remove") || "");
      });
    }

    // 관리자 대시보드 (profile.role === 'admin')
    if (els.adminDashboardButton) {
      els.adminDashboardButton.addEventListener("click", function () { openAdminDashboard(state.adminDashTab || "orders"); });
    }
    if (els.adminDashboardOpenBtn) {
      els.adminDashboardOpenBtn.addEventListener("click", function () {
        closeModal(els.myPageModal, true);
        openAdminDashboard(state.adminDashTab || "orders");
      });
    }
    if (els.adminShowStoreBtn) els.adminShowStoreBtn.addEventListener("click", function () { closeModal(els.adminDashboardView); });
    if (els.adminDashboardRefreshBtn) els.adminDashboardRefreshBtn.addEventListener("click", refreshAdminDashboard);
    ADMIN_DASH_TABS.forEach(function (key) {
      var tabEl = els[ADMIN_DASH_PANELS[key].tab];
      if (tabEl) tabEl.addEventListener("click", function () { setAdminDashTab(key); });
    });
    ADMIN_CS_FILTERS.forEach(function (tab) {
      var tabEl = els[tab.id];
      if (tabEl) tabEl.addEventListener("click", function () { setAdminCsFilter(tab.value); });
    });
    if (els.adminCsRefreshBtn) els.adminCsRefreshBtn.addEventListener("click", loadAdminInquiries);
    if (els.adminCsList) {
      els.adminCsList.addEventListener("click", function (event) {
        var saveBtn = event.target.closest("[data-admin-save]");
        if (!saveBtn) return;
        saveAdminInquiry(saveBtn.getAttribute("data-admin-save") || "", saveBtn);
      });
    }
    // 관리자 2차 인증 모달 (6자리 인증번호)
    if (els.admin2faForm) els.admin2faForm.addEventListener("submit", submitAdmin2fa);
    if (els.admin2faResendBtn) els.admin2faResendBtn.addEventListener("click", requestAdmin2faCode);
    if (els.admin2faCode) {
      els.admin2faCode.addEventListener("input", function () {
        els.admin2faCode.value = String(els.admin2faCode.value || "").replace(/\D/g, "").slice(0, 6);
      });
    }

    // 관리자 전체 주문 조회 (profile.role === 'admin')
    ADMIN_ORDER_FILTERS.forEach(function (tab) {
      var tabEl = els[tab.id];
      if (tabEl) tabEl.addEventListener("click", function () { setAdminOrderFilter(tab.value); });
    });
    if (els.adminOrdersRefreshBtn) els.adminOrdersRefreshBtn.addEventListener("click", loadAdminOrders);
    if (els.adminOrdersSearchForm) els.adminOrdersSearchForm.addEventListener("submit", submitAdminOrderSearch);

    // 리뷰
    if (els.reviewForm) els.reviewForm.addEventListener("submit", submitReview);
    if (els.reviewContent) {
      els.reviewContent.addEventListener("input", function () {
        var len = String(els.reviewContent.value || "").length;
        if (els.reviewCountNote) els.reviewCountNote.textContent = len + " / 500";
      });
    }
    if (els.reviewPhotosInput) els.reviewPhotosInput.addEventListener("change", onReviewPhotosChange);
    if (els.reviewPhotosPreview) els.reviewPhotosPreview.addEventListener("click", onReviewPhotoRemoveClick);
    if (els.reviewList) {
      els.reviewList.addEventListener("click", function (event) {
        var thumb = event && event.target && typeof event.target.closest === "function"
          ? event.target.closest("[data-review-photo]") : null;
        if (!thumb) return;
        openReviewPhoto(thumb.getAttribute("data-review-photo") || "");
      });
    }
    if (els.reviewSection) {
      els.reviewSection.addEventListener("change", function (event) {
        var input = event.target;
        if (input && input.name === "reviewRating") state.reviewRating = Number(input.value) || 0;
      });
    }
    if (els.reviewLoginBtn) {
      els.reviewLoginBtn.addEventListener("click", function () {
        if (!MEMBER_MODE) openAuth("login");
        else openAuth("login");
      });
    }

    // 키보드
    document.addEventListener("keydown", handleGlobalEscape);

    // 모달 포커스 트랩 — 열린 모달(최상단) 안에서만 Tab 이 돈다. 배경으로 포커스가 빠져도 다시 안으로.
    document.addEventListener("keydown", function (event) {
      if (event.key !== "Tab" || !modalStack.length) return;
      var container = modalStack[modalStack.length - 1];
      var visible = modalFocusable(container);
      if (!visible.length) return;
      var first = visible[0];
      var last = visible[visible.length - 1];
      var active = document.activeElement;
      var inside = container && typeof container.contains === "function" ? container.contains(active) : false;
      if (event.shiftKey && (active === first || !inside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !inside)) {
        event.preventDefault();
        first.focus();
      }
    });
  }

  function openPostcode(onComplete, failNote, failInput) {
    var runPostcode = function () {
      if (window.daum && window.daum.Postcode) {
        new window.daum.Postcode({
          oncomplete: function (data) {
            var address = data.roadAddress || data.jibunAddress || data.address || "";
            if (data.buildingName && data.roadAddress) address += " (" + data.buildingName + ")";
            onComplete({ zonecode: data.zonecode || "", address: address });
          }
        }).open();
        return true;
      }
      return false;
    };
    var fail = function () {
      var note = failNote || els.postcodeNote;
      if (note) {
        note.hidden = false;
        note.textContent = "주소 검색을 불러오지 못했습니다. 우편번호와 주소를 직접 입력해 주세요.";
      }
      var input = failInput || els.customerPostalCode;
      if (input) input.focus();
    };
    if (runPostcode()) return;
    // 다음 우편번호 스크립트는 우편번호 찾기를 누를 때 동적으로 불러온다(Promise 캐시).
    loadPostcodeSdk().then(function () {
      if (!runPostcode()) fail();
    }, fail);
  }

  function updateHero() {
    var cutoff = CONFIG.cutoffTime || "09:00";
    var parts = cutoff.split(":");
    var now = new Date();
    var limit = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(parts[0] || 9), Number(parts[1] || 30), 0, 0);
    if (now < limit) {
      els.heroEyebrow.textContent = "오늘 " + cutoff + " 주문 마감";
    } else {
      els.heroEyebrow.textContent = "내일 " + cutoff + " 주문 마감";
    }
  }

  function isCsOpenNow(now) {
    var d = now instanceof Date ? now : new Date();
    var kst = new Date(d.getTime() + 9 * 3600000);
    var day = kst.getUTCDay(); // 0=Sun, 6=Sat
    var hour = kst.getUTCHours();
    if (day === 0 || day === 6) return false;
    return hour >= 10 && hour < 18 && hour !== 12;
  }

  function fillBizInfo(now) {
    var map = {
      bizName: BIZ.name,
      bizOwner: BIZ.owner,
      bizNumber: BIZ.number,
      bizEcomNumber: BIZ.ecomNumber || "신고 준비 중",
      bizAddress: BIZ.address,
      bizHours: BIZ.hours
    };
    Object.keys(map).forEach(function (id) {
      var el = $(id);
      if (el) el.textContent = map[id];
    });
    if (els.bizEmail) {
      els.bizEmail.textContent = BIZ.email;
      els.bizEmail.setAttribute("href", "mailto:" + BIZ.email);
    }
    var open = isCsOpenNow(now);
    if (els.bizPhone) {
      els.bizPhone.textContent = BIZ.phone;
      els.bizPhone.setAttribute("href", "tel:" + digitsOnly(BIZ.phone));
      els.bizPhone.hidden = false;
    }
    if (els.bizPhoneClosed) {
      els.bizPhoneClosed.hidden = open;
    }
  }

  function renderSetupBanner() {
    if (!els.setupBanner) return;
    if (!MEMBER_MODE) {
      els.setupBanner.hidden = false;
      els.setupBannerText.innerHTML = "<strong>미리보기 모드</strong> — Supabase 키가 없어 로그인·주문 저장이 꺼져 있습니다. 주문서는 이 기기에만 저장됩니다.";
    } else if (!PAY_MODE) {
      els.setupBanner.hidden = false;
      els.setupBannerText.innerHTML = "<strong>결제 연동 준비 중</strong> — 토스 클라이언트 키와 주문 서버 주소를 넣으면 카드 결제가 켜집니다. 지금은 무통장입금으로 주문됩니다.";
    } else {
      els.setupBanner.hidden = true;
      els.setupBannerText.textContent = "";
    }
  }

  function cacheElements() {
    [
      "searchInput", "searchClear", "cartButton", "cartBadge", "cartBar", "cartBarCount", "cartBarTotal",
      "categoryScroll", "productGrid", "emptyState", "resultCount", "loadingState", "loadError", "loadErrorHint",
      "retryLoad", "resetFilters", "catalogSub", "heroEyebrow", "setupBanner", "setupBannerText",
      "accountButton", "accountLabel", "authGuestLookupBtn",
      "productModal", "productModalTitle", "productBadges", "productOrigin", "galleryMain", "galleryImage",
      "galleryFallback", "galleryPrev", "galleryNext", "galleryCounter", "galleryThumbs",
      "productPrice", "shipNotice", "optionCountLabel", "optionList", "qtyMinus", "qtyPlus", "qtyValue",
      "productTotal", "addToCartBtn", "buyNowBtn", "guestBuyHint", "productDetailSection", "productDetailImages",
      "reviewSection", "reviewScore", "reviewAverage", "reviewStars", "reviewCount", "reviewEmpty",
      "reviewEventBox", "reviewEventNotice", "reviewEventTerms", "reviewFormEvent",
      "reviewList", "reviewForm", "reviewContent", "reviewSubmitBtn", "reviewCountNote", "reviewError",
      "reviewNicknameHint", "reviewPhotosInput", "reviewPhotoCount", "reviewPhotoHint", "reviewPhotosPreview",
      "reviewPhotoModal", "reviewPhotoModalTitle", "reviewPhotoModalImg",
      "reviewPrompt", "reviewPromptText", "reviewLoginBtn",
      "cartDrawer", "cartBody", "cartSubtotal", "cartTotal", "checkoutBtn",
      "checkoutModal", "checkoutStep", "checkoutTitle", "orderForm", "checkoutItems", "checkoutSubtotal",
      "checkoutShippingRow", "checkoutShipping", "checkoutShippingNotice",
      "checkoutTotal", "checkoutCouponBox", "checkoutCoupon", "checkoutCouponNote", "checkoutDiscountRow", "checkoutDiscount",
      "checkoutGuestBar", "guestLoginCta", "guestCheckoutSection", "guestCheckoutNotice", "guestCheckoutError",
      "guestName", "guestPhone", "guestEmail", "guestPassword", "guestAgreeTerms", "guestAgreePrivacy",
      "confirmGuestLookupBtn",
      "postcodeBtn", "postcodeNote", "paymentMethods", "paymentNote", "depositorField",
      "depositorName", "depositBox", "payBank", "payAccount", "payHolder", "payAmount", "copyAccountBtn",
      "payInfoBox", "agreePolicy", "formFootNote",
      "submitOrderBtn", "confirmStep", "confirmSuccess", "confirmFail", "confirmTitle", "confirmSubtitle",
      "orderNumber", "confirmDepositBox", "confirmAccount", "confirmHolder", "confirmAmount", "confirmDepositor",
      "confirmPaymentBox", "confirmPaymentMethod", "confirmPaidAmount", "confirmPaymentStatus",
      "confirmVaccountRow", "confirmVaccount", "confirmDueRow", "confirmDue", "confirmReceiptRow", "confirmReceipt",
      "confirmVendor", "confirmItems", "confirmTotal", "confirmAddress", "confirmRequest", "sendOrderBtn",
      "confirmMailHelp", "copyOrderBtn", "confirmActions", "goMyPageBtn", "webhookStatus", "continueShopping", "toast", "failMessage",
      "failOrderNumber", "retryPaymentBtn", "failCloseBtn",
      "confirmRefund", "refundTitle", "refundMessage", "refundOrderNumber", "refundPaymentBox",
      "refundPaymentMethod", "refundPaidAmount", "refundPaymentStatus", "refundBrowseBtn", "refundGoMyPageBtn",
      "customerName", "customerPhone", "customerPostalCode", "customerAddress", "customerAddressDetail",
      "customerRequest", "confirmCopyAccount",
      "sameAsGuestField", "sameAsGuest", "customerPostalHint",
      "checkoutAddressPicker", "checkoutAddressList", "saveAddressOnOrderField", "saveAddressOnOrder",
      "authModal", "authTitle", "authForm", "authEmail", "authPassword", "authPasswordConfirmField", "authPasswordConfirm", "authPasswordMatchError", "authName", "authPhone",
      "authOAuthBox", "googleLoginBtn",
      "authNameField", "authNicknameField", "authNickname", "authReferralField", "authReferralCode", "authPhoneField", "authSubmitBtn", "authError", "authVerifyBox", "authVerifyText", "authResendBtn", "authNotice",
      "authTabLogin", "authTabSignup", "authTabs", "authForgotBtn", "authForgotPanel", "forgotForm", "forgotEmail", "forgotError", "forgotStatus", "forgotSubmitBtn", "forgotBackBtn",
      "resetPasswordModal", "resetPasswordForm", "resetNewPassword", "resetNewPasswordConfirm", "resetPasswordError", "resetPasswordStatus", "resetPasswordSubmitBtn",
      "emailReturnModal", "emailReturnMark", "emailReturnTitle", "emailReturnMessage", "emailReturnCountdown", "emailVerifiedActions", "emailVerifiedHomeBtn", "emailVerifiedLoginBtn", "emailResendForm", "emailResendInput", "emailResendError", "emailResendStatus", "emailResendBtn",
      "signupVerifyModal", "signupVerifyMark", "signupVerifyTitle", "signupVerifyEmail", "signupVerifyMessage", "signupVerifyError", "signupVerifyStatus", "signupVerifyResendBtn", "signupVerifyConfirmBtn",
      "rejoinBlockedModal", "rejoinBlockedMessage", "rejoinBlockedConfirmBtn",
      "authAddressFields", "authPostalCode", "authPostcodeBtn", "authAddress", "authAddressDetail", "authPostcodeNote", "authPostalHint",
      "authAgreeFields", "authAgreeTerms", "authAgreePrivacy", "authAgreeMarketing",
      "myPageModal", "myAccountEmail", "myOrdersList", "myOrdersEmpty", "myOrdersLoading",
      "orderDetailModal", "orderDetailBody", "orderDetailActions",
      "myReferralCode", "copyReferralCodeBtn", "myCouponsList", "myCouponsEmpty", "myCouponsLoading",
      "profileForm", "profileName", "myNicknameInput", "profilePhone", "profileSaveBtn", "profileStatus", "logoutBtn", "myProfileCompleteNotice",
      "passwordForm", "newPassword", "newPasswordConfirm", "passwordChangeStatus", "passwordChangeBtn",
      "myMarketingAgreed", "myMarketingAgreedAt", "marketingStatus",
      "withdrawBtn", "withdrawConfirmBox", "withdrawAgree", "withdrawError", "withdrawConfirmBtn", "withdrawCancelBtn",
      "addressList", "addressEmpty", "addressLoading", "addressForm", "addAddressBtn",
      "addressLabel", "addressRecipient", "addressPhone", "addressPostalCode", "addressPostcodeBtn",
      "addressLine", "addressDetail", "addressPostcodeNote", "addressPostalHint", "addressDefault", "addressFormError",
      "addressSaveBtn", "addressCancelBtn",
      "legalModal", "legalTitle", "termsContent", "privacyContent", "policyContent", "marketingContent",
      "csModal", "csTitle", "csSubtitle", "csTabAi", "csTabForm", "csTabHistory", "csAiPane", "csFormPane", "csHistoryPane",
      "csAiMessages", "csAiChips", "csAiForm", "csAiInput", "csAiSendBtn",
      "csAiGuestCard", "csAiGuestForm", "aiGuestOrderNo", "aiGuestPhone", "aiGuestEmail", "aiGuestPassword",
      "aiGuestError", "aiGuestSubmitBtn", "aiGuestResult", "aiGuestBody",
      "aiGuestCancelNote", "aiGuestCancelBtn", "aiGuestAgainBtn",
      "csForm", "csOrderSelect", "csCategorySelect", "csRuleNotice", "csPhotoFields",
      "csPhotoWaybill", "csPhotoWaybillPreview", "csPhotoAll", "csPhotoAllPreview",
      "csPhotoIssue", "csPhotoIssuePreview", "csContentInput", "csAgreePrivacy", "csFormError", "csSubmitBtn",
      "csHistoryList", "csHistoryEmpty", "csHistoryLoading",
      "adminDashboardButton", "myAdminSection", "adminDashboardOpenBtn", "adminDashboardView",
      "adminShowStoreBtn", "adminDashboardRefreshBtn", "adminDashTabOrders", "adminDashTabCs", "adminDashTabTraffic",
      "adminDashPanelOrders", "adminDashPanelCs", "adminDashPanelTraffic",
      "adminSummaryVisits", "adminSummaryVisitsAdmin", "adminSummaryClicks", "adminSummaryClicksAdmin",
      "adminSummaryCarts", "adminSummaryCartsAdmin", "adminSummaryCheckouts", "adminSummaryCheckoutsAdmin",
      "adminSummaryPaid", "adminSummaryPaidSub", "adminSummaryInquiries", "adminSummaryInquiriesSub",
      "adminTrafficLoading", "adminTrafficError", "adminTrafficFunnel24h", "adminTrafficFunnel7d",
      "adminTrafficTopProducts24h", "adminTrafficTopProducts7d", "adminTrafficAdminBox",
      "adminTrafficAdmin24h", "adminTrafficAdmin7d", "adminTrafficCfBox", "adminTrafficCfValues",
      "adminCsTabReceived", "adminCsTabInProgress", "adminCsTabResolved",
      "adminCsRefreshBtn", "adminCsLoading", "adminCsError", "adminCsList", "adminCsEmpty",
      "admin2faModal", "admin2faForm", "admin2faCode", "admin2faError", "admin2faStatus", "admin2faVerifyBtn", "admin2faResendBtn",
      "adminOrdersRefreshBtn", "adminOrdersTabPaid", "adminOrdersTabShipped",
      "adminOrdersTabDelivered", "adminOrdersTabPending", "adminOrdersTabCancelled",
      "adminOrdersSearchForm", "adminOrdersQuery", "adminOrdersLoading", "adminOrdersError", "adminOrdersList", "adminOrdersEmpty",
      "noticeModal", "noticeTitle", "noticeList", "noticeHideTodayBtn", "noticeCloseBtn",
      "noticeBanner", "noticeBannerBtn", "noticeBannerBadge", "noticeBannerText",
      "featuredSection", "featuredGrid", "shipEta", "giftChip",
      "productStickyBar", "stickyTrustLine", "stickyOptionName", "stickyTotal", "stickyAddCartBtn", "stickyBuyNowBtn",
      "bizName", "bizOwner", "bizNumber", "bizEcomNumber", "bizAddress", "bizEmail", "bizPhone", "bizPhoneClosed", "bizHours"
    ].forEach(function (id) { els[id] = $(id); });
  }

  function init() {
    var redirectContext = isRedirectReturnContext();
    cacheElements();
    fillBizInfo();
    renderSetupBanner();
    sb = initSupabase();
    bindImageFallback();
    bindEvents();
    setupPageTracking();
    setupVisualViewportKeyboardSupport();
    updateHero();
    els.payAccount.textContent = CONFIG.bank.account;
    els.confirmAccount.textContent = CONFIG.bank.name + " " + CONFIG.bank.account;
    els.confirmHolder.textContent = CONFIG.bank.holder;
    els.payHolder.textContent = CONFIG.bank.holder;
    els.payBank.textContent = CONFIG.bank.name;
    renderPaymentMethods();
    renderCart();
    restoreSession();
    handleAuthReturn();
    loadProducts();
    loadImageSizes();
    loadReviewStats();
    handlePaymentReturn();
    loadNotices(redirectContext);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
