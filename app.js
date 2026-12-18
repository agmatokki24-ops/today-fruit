/* ==========================================================================
   오늘의과일 — 프론트엔드
   정적 페이지 하나로 상품 목록 · 상세 · 장바구니 · 주문서 · 주문 완료를 처리합니다.
   ========================================================================== */
(function () {
  "use strict";

  var CONFIG = Object.assign(
    {
      webhookUrl: "",
      sellerEmail: "agmatokki24@gmail.com",
      sellerPhone: "010-9416-9521",
      bank: { name: "토스뱅크", account: "1002-7302-2311", holder: "악마토끼" },
      cutoffTime: "09:30"
    },
    window.TODAY_FRUIT_CONFIG || {}
  );

  var CART_KEY = "today-fruit.cart.v1";
  var ORDER_KEY = "today-fruit.orders.v1";
  var ISSUED_KEY = "today-fruit.issued.v1";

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
    lastOrder: null
  };

  var els = {};
  var modalStack = [];
  var lastFocused = null;
  var toastTimer = null;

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

  function pad2(n) { return String(n).padStart(2, "0"); }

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

  function toast(message) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.hidden = true; }, 2200);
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

  function thumbMarkup(url, emoji, alt) {
    return (
      '<img src="' + escapeHtml(url) + '" alt="' + escapeHtml(alt || "") + '" loading="lazy" decoding="async">' +
      '<span class="img-fallback" aria-hidden="true">' + (emoji || "🍊") + "</span>"
    );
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

  function emojiFor(product) {
    if (!product || !product.category) return "🍊";
    for (var i = 0; i < state.categories.length; i++) {
      if (state.categories[i].key === product.category) return state.categories[i].emoji || "🍊";
    }
    return "🍊";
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
    els.productGrid.innerHTML = "";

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
        updateCartUi();
        if (!state.products.length) {
          els.emptyState.hidden = false;
        }
      })
      .catch(function (err) {
        els.loadingState.hidden = true;
        els.loadError.hidden = false;
        els.catalogSub.textContent = "상품 정보를 불러오지 못했습니다.";
        if (window.location && window.location.protocol === "file:") {
          els.loadErrorHint.textContent = "파일을 직접 열면 상품 목록을 불러올 수 없습니다. 배포된 주소로 접속하거나, 폴더에서 python3 -m http.server 를 실행한 뒤 http://localhost:8000 으로 열어 주세요.";
        }
        if (window.console) console.warn("[오늘의과일] 상품 로드 실패:", err);
      });
  }

  /* ------------------------------------------------------------------ */
  /* 목록 렌더                                                           */
  /* ------------------------------------------------------------------ */

  function renderCategories() {
    var total = state.products.length;
    var html = '<button type="button" class="cat-tab is-active" data-category="all">전체 <span class="cat-count">' + total + "</span></button>";
    state.categories.forEach(function (cat) {
      html +=
        '<button type="button" class="cat-tab" data-category="' + escapeHtml(cat.key) + '">' +
        escapeHtml(cat.emoji || "") + " " + escapeHtml(cat.label) +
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

    list.forEach(function (p) {
      var emoji = emojiFor(p);
      var cutoff = p.orderCutoffTime
        ? '<span class="cutoff">당일 ' + escapeHtml(p.orderCutoffTime) + " 마감</span><span class=\"dot\"></span>"
        : "";

      html +=
        '<button type="button" class="product-card" data-product-id="' + escapeHtml(p.id) + '">' +
          '<span class="card-thumb">' +
            thumbMarkup(p.thumbnailUrl, emoji, p.name) +
            '<span class="card-badges">' +
              '<span class="badge badge-origin" title="' + escapeHtml("원산지 " + (p.origin || "국내산")) + '">' + escapeHtml(p.origin || "국내산") + "</span>" +
              '<span class="badge badge-free">무료배송</span>' +
            "</span>" +
          "</span>" +
          '<span class="card-body">' +
            '<span class="card-name" title="' + escapeHtml(p.name) + '">' + escapeHtml(p.name) + "</span>" +
            '<span class="card-meta">' + cutoff + '<span class="opt-count">옵션 ' +
              Number(p.optionCount || (p.options || []).length) + "개</span></span>" +
            '<span class="card-price"><strong>' + won(p.minPrice) + "</strong><span>부터</span></span>" +
          "</span>" +
        "</button>";
    });

    els.productGrid.innerHTML = html;
    els.emptyState.hidden = list.length > 0;
    els.resultCount.innerHTML = "<strong>" + list.length + "</strong>개 상품";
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

    state.activeProductId = productId;
    state.galleryIndex = 0;
    state.qty = 1;
    state.activeOptionId = product.options[0] ? product.options[0].id : null;

    var emoji = emojiFor(product);
    els.productModalTitle.textContent = product.name;
    els.productOrigin.textContent = "원산지 · " + (product.origin || "국내산");

    var badges =
      '<span class="badge badge-origin">' + escapeHtml(product.origin || "국내산") + "</span>" +
      '<span class="badge badge-free">무료배송</span>' +
      (product.orderCutoffTime ? '<span class="badge badge-cutoff">당일 ' + escapeHtml(product.orderCutoffTime) + " 마감</span>" : "") +
      (product.allowsDesiredShippingDate ? '<span class="badge badge-cutoff">배송일 지정 가능</span>' : "") +
      (cleanPrefix(product.prefixName) ? '<span class="badge badge-tag">' + escapeHtml(cleanPrefix(product.prefixName)) + "</span>" : "");
    els.productBadges.innerHTML = badges;

    // 배송 안내
    var notice = [];
    notice.push("<strong>전 상품 무료배송</strong><span>결제 금액에 배송비가 포함되어 있습니다.</span>");
    if (product.orderCutoffTime) {
      notice.push("<span>평일 " + escapeHtml(product.orderCutoffTime) + " 이전 주문 시 당일 산지 출고</span>");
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

    // 옵션
    els.optionCountLabel.textContent = "총 " + product.options.length + "개";
    els.optionList.classList.toggle("is-scroll", product.options.length > 8);
    els.optionList.innerHTML = product.options
      .map(function (opt) {
        return (
          '<div class="option-item">' +
            '<input type="radio" name="productOption" id="opt-' + escapeHtml(opt.id) + '" value="' + escapeHtml(opt.id) + '">' +
            '<label for="opt-' + escapeHtml(opt.id) + '">' +
              '<span class="option-name">' + escapeHtml(opt.name || "기본 옵션") +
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
    els.productDetailImages.innerHTML = urls
      .map(function (url, i) {
        return '<img src="' + escapeHtml(url) + '" alt="' + escapeHtml(product.name + " 상세 이미지 " + (i + 1)) + '" loading="lazy" decoding="async" onerror="this.remove()">';
      })
      .join("");
    els.productDetailSection.hidden = false;
  }

  function renderGallery(product) {
    var images = galleryImages(product);
    var emoji = emojiFor(product);
    var index = Math.min(state.galleryIndex, Math.max(images.length - 1, 0));

    els.galleryMain.classList.remove("is-broken");
    els.galleryFallback.textContent = emoji;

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
              thumbMarkup(url, emoji, product.name + " 사진 " + (i + 1)) +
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

    els.productPrice.textContent = option ? won(unit) : "-";
    els.qtyValue.textContent = String(state.qty);
    els.productTotal.textContent = won(unit * state.qty);
    els.qtyMinus.disabled = state.qty <= 1;
    els.qtyPlus.disabled = state.qty >= 99;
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
          '<div class="empty-emoji" aria-hidden="true">🧺</div>' +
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
            '<div class="cart-thumb">' + thumbMarkup(product.thumbnailUrl, emojiFor(product), product.name) + "</div>" +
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

  function openCheckout() {
    if (!state.cart.length) {
      toast("장바구니가 비어 있습니다.");
      return;
    }
    var lines = cartLines();
    var total = lines.reduce(function (sum, l) { return sum + l.amount; }, 0);

    els.checkoutItems.innerHTML = orderItemsMarkup(lines);
    els.checkoutSubtotal.textContent = won(total);
    els.checkoutTotal.textContent = won(total);
    els.payAmount.textContent = won(total);

    els.checkoutStep.hidden = false;
    els.confirmStep.hidden = true;
    els.webhookStatus.hidden = true;

    closeModal(els.productModal, true);
    closeModal(els.cartDrawer, true);
    openModal(els.checkoutModal);
    var first = $("customerName");
    if (first) first.focus({ preventScroll: true });
  }

  function setFieldError(name, message) {
    var box = document.querySelector('[data-error-for="' + name + '"]');
    if (box) box.textContent = message || "";
    var input = $(name);
    if (input && input.type !== "checkbox") input.classList.toggle("is-invalid", !!message);
  }

  function validateOrder(data) {
    var errors = {};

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
    if (!data.depositorName || data.depositorName.length < 1) {
      errors.depositorName = "입금자명을 입력해 주세요.";
    }
    if (!data.privacyAgree) {
      errors.privacyAgree = "개인정보 수집·이용에 동의해 주세요.";
    }
    return errors;
  }

  function readForm() {
    return {
      customerName: $("customerName").value.trim(),
      customerPhone: $("customerPhone").value.trim(),
      customerPostalCode: $("customerPostalCode").value.replace(/[^0-9]/g, ""),
      customerAddress: $("customerAddress").value.trim(),
      customerAddressDetail: $("customerAddressDetail").value.trim(),
      customerRequest: $("customerRequest").value.trim(),
      depositorName: $("depositorName").value.trim(),
      privacyAgree: $("privacyAgree").checked
    };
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

  function submitOrder(event) {
    if (event) event.preventDefault();

    var data = readForm();
    ["customerName", "customerPhone", "customerPostalCode", "customerAddress", "depositorName", "privacyAgree"].forEach(function (name) {
      setFieldError(name, "");
    });

    var errors = validateOrder(data);
    var errorNames = Object.keys(errors);
    if (errorNames.length) {
      errorNames.forEach(function (name) { setFieldError(name, errors[name]); });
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

    var total = lines.reduce(function (sum, l) { return sum + l.amount; }, 0);
    var now = new Date();
    var order = {
      userOrderNumber: makeOrderNumber(),
      createdAt: now.toISOString(),
      items: lines,
      totalAmount: total,
      customer: {
        name: data.customerName,
        phone: data.customerPhone,
        postalCode: data.customerPostalCode,
        address: data.customerAddress,
        addressDetail: data.customerAddressDetail,
        request: data.customerRequest
      },
      depositorName: data.depositorName,
      payment: {
        method: "무통장입금",
        bank: CONFIG.bank.name,
        account: CONFIG.bank.account,
        holder: CONFIG.bank.holder
      }
    };

    state.lastOrder = order;

    var orders = safeRead(ORDER_KEY, []);
    if (!Array.isArray(orders)) orders = [];
    orders.push(order);
    safeWrite(ORDER_KEY, orders.slice(-50));

    renderConfirmation(order);
    sendToWebhook(order);

    state.cart = [];
    persistCart();
    updateCartUi();
    renderCart();
  }

  function formatDateTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) +
      " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }

  function renderConfirmation(order) {
    els.checkoutStep.hidden = true;
    els.confirmStep.hidden = false;

    els.orderNumber.textContent = order.userOrderNumber;
    els.confirmAccount.textContent = order.payment.bank + " " + order.payment.account;
    els.confirmAmount.textContent = won(order.totalAmount);
    els.confirmDepositor.textContent = order.depositorName;
    els.confirmItems.innerHTML = orderItemsMarkup(order.items);
    els.confirmTotal.textContent = won(order.totalAmount);

    var address = "(" + order.customer.postalCode + ") " + order.customer.address;
    if (order.customer.addressDetail) address += " " + order.customer.addressDetail;
    els.confirmAddress.textContent = address;

    if (order.customer.request) {
      els.confirmRequest.hidden = false;
      els.confirmRequest.textContent = "요청사항 · " + order.customer.request;
    } else {
      els.confirmRequest.hidden = true;
      els.confirmRequest.textContent = "";
    }

    els.confirmStep.scrollIntoView({ block: "start" });
    var sendBtn = els.sendOrderBtn;
    if (sendBtn) sendBtn.focus({ preventScroll: true });
  }

  function orderSummaryText(order) {
    var lines = order.items.map(function (line) {
      return "- " + line.productName + " / " + line.optionName + " x" + line.qty + " : " + won(line.amount);
    });

    var address = "(" + order.customer.postalCode + ") " + order.customer.address;
    if (order.customer.addressDetail) address += " " + order.customer.addressDetail;

    var parts = [
      "[오늘의과일] 주문서",
      "주문번호: " + order.userOrderNumber,
      "주문일시: " + formatDateTime(order.createdAt),
      "",
      "■ 주문 상품",
      lines.join("\n"),
      "총 결제 금액: " + won(order.totalAmount),
      "",
      "■ 입금 정보",
      "무통장입금 / " + order.payment.bank + " " + order.payment.account + " (예금주 " + order.payment.holder + ")",
      "입금자명: " + order.depositorName,
      "",
      "■ 받는 분",
      order.customer.name + " / " + order.customer.phone,
      address
    ];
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
      els.webhookStatus.hidden = true;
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
    if (els.orderForm) els.orderForm.reset();
    ["customerName", "customerPhone", "customerPostalCode", "customerAddress", "depositorName", "privacyAgree"].forEach(function (name) {
      setFieldError(name, "");
    });
    els.webhookStatus.hidden = true;
    els.customerAddressDetail.value = "";
    els.customerRequest.value = "";
  }

  /* ------------------------------------------------------------------ */
  /* 모달 · 드로어                                                        */
  /* ------------------------------------------------------------------ */

  function openModal(el) {
    if (!el || !el.hidden) return;
    if (!modalStack.length) lastFocused = document.activeElement;
    el.hidden = false;
    modalStack.push(el);
    document.body.classList.add("is-locked");
  }

  function closeModal(el, silent) {
    if (!el) return;
    var index = modalStack.indexOf(el);
    if (index !== -1) modalStack.splice(index, 1);
    if (!el.hidden) el.hidden = true;
    if (!modalStack.length) {
      document.body.classList.remove("is-locked");
      if (!silent && lastFocused && lastFocused.focus) lastFocused.focus({ preventScroll: true });
    }
  }

  function closeAllModals() {
    modalStack.slice().reverse().forEach(function (el) { closeModal(el, true); });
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
    // 검색
    els.searchInput.addEventListener("input", function () {
      state.query = els.searchInput.value;
      els.searchClear.hidden = !state.query;
      renderGrid();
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

    // 닫기 (data-close)
    document.addEventListener("click", function (event) {
      var closer = event.target.closest("[data-close]");
      if (!closer) return;
      var which = closer.getAttribute("data-close");
      if (which === "product") closeModal(els.productModal);
      else if (which === "cart") closeModal(els.cartDrawer);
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
    els.checkoutBtn.addEventListener("click", openCheckout);

    // 주문서
    els.orderForm.addEventListener("submit", submitOrder);

    els.customerPhone.addEventListener("input", function () {
      var digits = els.customerPhone.value.replace(/[^0-9]/g, "").slice(0, 11);
      var formatted = digits;
      if (digits.length > 7) formatted = digits.replace(/(\d{3})(\d{3,4})(\d{4})/, "$1-$2-$3");
      else if (digits.length > 3) formatted = digits.replace(/(\d{2,3})(\d{3,4})/, "$1-$2");
      els.customerPhone.value = formatted;
    });

    els.customerPostalCode.addEventListener("input", function () {
      els.customerPostalCode.value = els.customerPostalCode.value.replace(/[^0-9]/g, "").slice(0, 5);
    });

    els.postcodeBtn.addEventListener("click", function () {
      if (window.daum && window.daum.Postcode) {
        new window.daum.Postcode({
          oncomplete: function (data) {
            els.customerPostalCode.value = data.zonecode || "";
            var address = data.roadAddress || data.jibunAddress || data.address || "";
            if (data.buildingName && data.roadAddress) address += " (" + data.buildingName + ")";
            els.customerAddress.value = address;
            els.postcodeNote.hidden = true;
            els.customerAddressDetail.focus();
          }
        }).open();
      } else {
        els.postcodeNote.hidden = false;
        els.postcodeNote.textContent = "주소 검색을 불러오지 못했습니다. 우편번호와 주소를 직접 입력해 주세요.";
        els.customerPostalCode.focus();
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

    // 키보드
    document.addEventListener("keydown", handleGlobalEscape);

    // 모달 포커스 트랩 (간단)
    document.addEventListener("keydown", function (event) {
      if (event.key !== "Tab" || !modalStack.length) return;
      var container = modalStack[modalStack.length - 1];
      var focusable = container.querySelectorAll(
        'button:not([disabled]):not([hidden]), [href], input:not([type=hidden]):not([disabled]), textarea, select, [tabindex]:not([tabindex="-1"])'
      );
      var visible = Array.prototype.filter.call(focusable, function (el) {
        return el.offsetParent !== null;
      });
      if (!visible.length) return;
      var first = visible[0];
      var last = visible[visible.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });
  }

  function updateHero() {
    var cutoff = CONFIG.cutoffTime || "09:30";
    var parts = cutoff.split(":");
    var now = new Date();
    var limit = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(parts[0] || 9), Number(parts[1] || 30), 0, 0);
    if (now < limit) {
      els.heroEyebrow.textContent = "오늘 " + cutoff + " 주문 마감";
    } else {
      els.heroEyebrow.textContent = "내일 " + cutoff + " 주문 마감";
    }
  }

  function cacheElements() {
    [
      "searchInput", "searchClear", "cartButton", "cartBadge", "cartBar", "cartBarCount", "cartBarTotal",
      "categoryScroll", "productGrid", "emptyState", "resultCount", "loadingState", "loadError", "loadErrorHint",
      "retryLoad", "resetFilters", "catalogSub", "heroEyebrow",
      "productModal", "productModalTitle", "productBadges", "productOrigin", "galleryMain", "galleryImage",
      "galleryFallback", "galleryPrev", "galleryNext", "galleryCounter", "galleryThumbs",
      "productPrice", "shipNotice", "optionCountLabel", "optionList", "qtyMinus", "qtyPlus", "qtyValue",
      "productTotal", "addToCartBtn", "buyNowBtn", "productDetailSection", "productDetailImages",
      "cartDrawer", "cartBody", "cartSubtotal", "cartTotal", "checkoutBtn",
      "checkoutModal", "checkoutStep", "checkoutTitle", "orderForm", "checkoutItems", "checkoutSubtotal",
      "checkoutTotal", "postcodeBtn", "postcodeNote", "payAccount", "payAmount", "copyAccountBtn",
      "submitOrderBtn", "confirmStep", "orderNumber", "confirmAccount", "confirmAmount", "confirmDepositor",
      "confirmItems", "confirmTotal", "confirmAddress", "confirmRequest", "sendOrderBtn", "copyOrderBtn",
      "webhookStatus", "continueShopping", "toast", "customerName", "customerPhone", "customerPostalCode",
      "customerAddress", "customerAddressDetail", "customerRequest", "depositorName", "privacyAgree",
      "confirmCopyAccount"
    ].forEach(function (id) { els[id] = $(id); });
  }

  function init() {
    cacheElements();
    bindImageFallback();
    bindEvents();
    updateHero();
    els.payAccount.textContent = CONFIG.bank.account;
    els.confirmAccount.textContent = CONFIG.bank.name + " " + CONFIG.bank.account;
    renderCart();
    loadProducts();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
