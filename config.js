/* ==========================================================================
   오늘의과일 — 사이트 설정
   이 파일만 고치면 계정·결제·사업자 정보를 바꿀 수 있습니다.
   (시크릿 키는 절대 여기 넣지 마세요. 토스 시크릿 키·Supabase service_role 키는
    주문 서버의 환경변수에만 둡니다.)
   ========================================================================== */
window.TODAY_FRUIT_CONFIG = {
  /* ── 회원 (Supabase) ──────────────────────────────────────────────
     두 값을 채우면 로그인·주문 내역·리뷰가 켜집니다.
     비워 두면 '미리보기 모드'로 동작하며 주문서는 이 기기에만 저장됩니다. */
  supabaseUrl: "https://nxjjzqngcjciukojqnwm.supabase.co",
  supabaseAnonKey: "sb_publishable_A2tL5yjlEkSu-PyM7NYfHw_6HYF7c7K",

  /* ── 결제 (토스페이먼츠) ─────────────────────────────────────────
     tossClientKey: 개발자센터의 '클라이언트 키'(test_ck_… / live_ck_…).
       * 브리프 기본값은 토스 공식 문서의 테스트 키(결제창 연동용)입니다.
       * 실결제 전에는 전자결제 신청 후 발급되는 live_ck_… 로 바꾸세요.
     apiBaseUrl: 주문 서버 주소(예: https://todayfruit-order.fly.dev).
       * 결제 승인과 행운프레시 자동 발주는 이 서버가 처리합니다.
       * 비워 두면 카드 결제가 꺼지고 무통장입금으로만 주문됩니다. */
  tossClientKey: "live_ck_c19FA60CNxuEhc1POsqKNZp0vUlxn1iwR2",
  apiBaseUrl: "https://api.todayfruit.co.kr",

  /* 사이트 주소(결제 후 돌아올 주소). 비워 두면 현재 페이지 주소를 씁니다. */
  siteUrl: "",

  /* 주문서를 자동으로 받고 싶을 때 웹훅 주소(선택).
     비워 두면 주문 완료 화면의 '메일 보내기'와 '주문 내용 복사'만 사용합니다. */
  webhookUrl: "",

  sellerEmail: "agmatokki24@gmail.com",
  sellerPhone: "070-8098-2442",

  /* 무통장입금(결제 연동 전 fallback) 계좌 */
  bank: {
    name: "토스뱅크",
    account: "1002-7302-2311",
    holder: "악마토끼"
  },

  /* 주문 마감 시각 (카탈로그의 orderCutoffTime과 별개로 안내 문구에 사용) */
  cutoffTime: "09:00",

  /* ── 사업자 정보 (footer · 약관) ───────────────────────────────
     PG 심사에서 확인하는 항목입니다. 통신판매업 신고번호와 사업장 주소를
     실제 값으로 채워 주세요. */
  biz: {
    name: "악마토끼",
    owner: "이규찬",
    number: "560-02-03968",
    ecomNumber: "2026-용인수지-2976",
    address: "경기도 용인시 수지구 용구대로2790번길 7, 302동 S417호",
    email: "agmatokki24@gmail.com",
    phone: "070-8098-2442",
    hours: "고객센터 운영: 평일 10:00~18:00 (점심 12:00~13:00 · 주말·공휴일 휴무) · AI 고객센터 24시간 접수"
  }
};
