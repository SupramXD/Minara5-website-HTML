// Studio Extrait - Cart & Bag Drawer Core Module

(function() {
  // 1. PRODUCT DATA FALLBACK MAP
  const products = {};

  // 2. INITIALIZE CART
  let cart = [];
  try {
    cart = JSON.parse(localStorage.getItem('minara_cart')) || [];
  } catch (e) {
    console.error("Failed to parse cart from localStorage:", e);
    cart = [];
  }
  window.cart = cart;

  // Helper: true when the bag currently holds at least one active (non-removed) item.
  // Used to gate the upsell ("2nd bottle") pricing so the discounted price can NEVER
  // render while the bag is empty.
  window.minaraCartHasItems = function () {
    try {
      const items = JSON.parse(localStorage.getItem('minara_cart')) || [];
      return Array.isArray(items) && items.some(it => it && !it.removed);
    } catch (e) {
      return false;
    }
  };

  // ---------------------------------------------------------------------------
  // Upsell / 2nd-bottle offer flag (Admin -> Cart tab)
  // ---------------------------------------------------------------------------
  // The owner can switch the upsell off from Admin -> Cart. That flag is published
  // to `cart_settings.json` (public, same-origin) and mirrored in the admin-only
  // Firestore doc `settings/cart`. It is read here once per page and cached, so the
  // bag drawer's "add a 2nd bottle" nudge and the catalog's ?topup=1 prices can both
  // obey it. Default is OFF until the JSON proves otherwise - a missing/unreadable
  // file must never switch an offer ON.
  (function loadUpsellSetting() {
    if (typeof window === 'undefined') return;
    const KEY = 'minara_cart_settings';
    const apply = (enabled) => {
      window.minaraUpsellEnabled = enabled === true;
      try {
        window.dispatchEvent(new CustomEvent('minara:upsell-settings', { detail: { enabled: window.minaraUpsellEnabled } }));
      } catch (e) { /* CustomEvent unavailable - the drawer reads the flag directly */ }
    };

    // Cached answer first, so a returning visitor gets a stable value immediately.
    try {
      const cached = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (cached && typeof cached.upsellEnabled === 'boolean') apply(cached.upsellEnabled);
    } catch (e) { /* ignore a damaged cache */ }
    if (typeof window.minaraUpsellEnabled !== 'boolean') window.minaraUpsellEnabled = false;

    // Then refresh from the published JSON (tiny, cache-busted, same origin).
    try {
      fetch('cart_settings.json?t=' + Date.now(), { cache: 'no-store' })
        .then(res => (res && res.ok ? res.json() : null))
        .then(data => {
          if (!data || typeof data.upsellEnabled !== 'boolean') return;
          try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) { /* storage disabled */ }
          apply(data.upsellEnabled);
        })
        .catch(() => { /* keep the cached/default value */ });
    } catch (e) { /* fetch unavailable */ }
  })();

  // ---------------------------------------------------------------------------
  // Sale prices + the 2+ bottle saving (derived from the duo bundle price)
  // ---------------------------------------------------------------------------
  // A product may carry `salePrice` (Admin -> Catalog & Inventory). When it is a
  // real discount (0 < salePrice < price) that is what the shopper pays and the
  // regular price is shown crossed out - unless the product is set to "sale price
  // only" (`saleDisplay: "only"`), in which case the crossed-out price is hidden
  // everywhere, cart line included (see addToCart below).
  //
  // The "2+ bottle" saving is NOT a fixed number: it comes from the duo bundle.
  //   - ANY TWO standard singles in the bag cost the duo price - the two DEAREST
  //     bottles in the bag are the pair, so a shopper who picks two R575 scents
  //     saves R401 (R1150 -> R749) while two R465 scents still save R181. That is
  //     literally what the duo is: any two scents for one price.
  //   - every bottle AFTER those two saves the "extra bottle" amount
  //     = 2 * entry single - duo price (R181 with the R465 singles and the R749 duo)
  // With tiered single prices (R465 / R495 / R575) the reference single is the ENTRY
  // price - the cheapest active single - never the most common one: a mode is a
  // coin-flip once the tiers are not equal, and the entry price is the one every
  // shopper can always pay. The rule is recomputed from the catalog whenever a page
  // loads: products.json first, then the live Firestore prices from header.js.
  const TWO_BOTTLE_RULE_KEY = 'minara_two_bottle_rule';
  // Fallback only, used when the catalog cannot be read at all. Mirrors the shipped
  // catalog: entry single R465, any-2-50ml-fragrances R749 -> R181 off the extra bottle.
  const TWO_BOTTLE_DEFAULT = { singlePrice: 465, duoPrice: 749, discount: 181 };
  // The name of the saving, shown in the drawer + checkout summary. One constant so
  // the wording can be changed in one place.
  const TWO_BOTTLE_LABEL = '2+ BOTTLE LAUNCH OFFER';
  window.TWO_BOTTLE_LABEL = TWO_BOTTLE_LABEL;

  function validSalePrice(product) {
    const price = Number(product && product.price);
    const sale = Number(product && product.salePrice);
    if (!isFinite(price) || price <= 0) return null;
    if (!isFinite(sale) || sale <= 0 || sale >= price) return null;
    return sale;
  }

  window.minaraValidSalePrice = validSalePrice;
  window.minaraEffectivePrice = function(product) {
    const sale = validSalePrice(product);
    return sale !== null ? sale : (Number(product && product.price) || 0);
  };

  function isBundleProduct(p) {
    return !!(p && (p.isBundle === true || p.isBundle === 'true' || p.isBundle === 1));
  }

  function computeTwoBottleRule(list) {
    const products = (Array.isArray(list) ? list : []).filter(Boolean);
    const active = products.filter((p) => !p.status || String(p.status).toLowerCase() === 'active');
    const duo = active.find((p) => isBundleProduct(p) && Number(p.bundleSize) === 2) ||
                active.find((p) => isBundleProduct(p));
    if (!duo) return Object.assign({}, TWO_BOTTLE_DEFAULT);
    const duoPrice = window.minaraEffectivePrice(duo);
    if (!(duoPrice > 0)) return Object.assign({}, TWO_BOTTLE_DEFAULT);

    // Reference single: the ENTRY price - the cheapest active single (R465 today).
    // The mode was used when every 50ml single shared one price; with tiers the mode is
    // arbitrary (a 4-4 tie), and the entry price is the one a shopper can always pay.
    const singles = active.filter((p) => !isBundleProduct(p) && (Number(p.price) || 0) > 0);
    let singlePrice = TWO_BOTTLE_DEFAULT.singlePrice;
    if (singles.length) {
      const cheapest = singles.reduce((min, p) => {
        const value = Math.round(window.minaraEffectivePrice(p) * 100) / 100;
        return value > 0 && value < min ? value : min;
      }, Infinity);
      if (isFinite(cheapest) && cheapest > 0) singlePrice = cheapest;
    }

    const discount = Math.max(0, Math.round((2 * singlePrice - duoPrice) * 100) / 100);
    return { singlePrice, duoPrice, discount };
  }
  window.minaraComputeTwoBottleRule = computeTwoBottleRule;

  let twoBottleRule = (function() {
    try {
      const cached = JSON.parse(localStorage.getItem(TWO_BOTTLE_RULE_KEY) || 'null');
      if (cached && isFinite(Number(cached.discount)) && Number(cached.discount) >= 0) {
        return {
          singlePrice: Number(cached.singlePrice) || TWO_BOTTLE_DEFAULT.singlePrice,
          duoPrice: Number(cached.duoPrice) || TWO_BOTTLE_DEFAULT.duoPrice,
          discount: Number(cached.discount)
        };
      }
    } catch (e) { /* damaged cache - fall back to defaults */ }
    return Object.assign({}, TWO_BOTTLE_DEFAULT);
  })();

  window.getTwoBottleDiscount = function() { return Number(twoBottleRule.discount) || 0; };
  window.getTwoBottleRule = function() { return Object.assign({}, twoBottleRule); };

  // The 2+ bottle saving for a bag of standard singles, in rands.
  //   - the two DEAREST bottles in the bag are charged the duo price (so ANY pair costs
  //     the duo price: R465 + R465 = R930 -> R749, and R575 + R575 = R1150 -> R749)
  //   - each bottle after those two saves the extra-bottle amount (rule.discount)
  // The saving is capped at "the bag never drops below the duo price", so a bag of cheap
  // test products can never produce a negative line.
  function computeTwoBottleBundleDiscount(items) {
    const units = [];
    (Array.isArray(items) ? items : []).forEach((item) => {
      if (!item || isCartBundleItem(item)) return;
      const unit = (Number(item.price) || 0) + (Number(item.priceExtra) || 0);
      if (!(unit > 0)) return;
      const qty = Math.max(1, Math.floor(Number(item.quantity) || 1));
      for (let i = 0; i < qty; i++) units.push(unit);
    });
    if (units.length < 2) return 0;
    const duo = Number(twoBottleRule.duoPrice) || 0;
    if (!(duo > 0)) return 0;
    const sorted = units.slice().sort((a, b) => b - a);
    const total = units.reduce((sum, value) => sum + value, 0);
    const pairSaving = Math.max(0, sorted[0] + sorted[1] - duo);
    const extraSaving = Math.max(0, (units.length - 2) * (Number(twoBottleRule.discount) || 0));
    const cap = Math.max(0, total - duo);
    return Math.round(Math.min(pairSaving + extraSaving, cap) * 100) / 100;
  }
  window.minaraTwoBottleBundleDiscount = computeTwoBottleBundleDiscount;

  // What a SECOND bottle of this product costs today: the duo price minus the one you
  // already have. Used by the ?topup=1 catalog and the drawer's 2nd-bottle nudge, so
  // both quote the price the pair rule will actually charge (2 x R465 = R749, so the
  // second R465 is R284; a second R575 is R174).
  window.minaraSecondBottlePrice = function(product) {
    const duo = Number(twoBottleRule.duoPrice) || 0;
    const single = window.minaraEffectivePrice(product);
    if (!(duo > 0) || !(single > 0)) return 0;
    return Math.max(0, Math.round((duo - single) * 100) / 100);
  };

  function applyTwoBottleRule(list, source) {
    const next = computeTwoBottleRule(list);
    if (next.discount === twoBottleRule.discount &&
        next.singlePrice === twoBottleRule.singlePrice &&
        next.duoPrice === twoBottleRule.duoPrice) return;
    twoBottleRule = next;
    try { localStorage.setItem(TWO_BOTTLE_RULE_KEY, JSON.stringify(next)); } catch (e) { }
    try {
      window.dispatchEvent(new CustomEvent('minara:pricing-rule', {
        detail: { rule: Object.assign({}, next), source: source || '' }
      }));
    } catch (e) { }
    if (typeof window.renderCartUI === 'function') window.renderCartUI();
  }

  (function loadTwoBottleRule() {
    if (typeof window === 'undefined') return;
    // 1. The published catalog (what the storefront is serving right now).
    try {
      fetch('products.json?t=' + Date.now(), { cache: 'no-store' })
        .then(res => (res && res.ok ? res.json() : null))
        .then(data => { if (Array.isArray(data) && data.length) applyTwoBottleRule(data, 'products.json'); })
        .catch(() => { });
    } catch (e) { /* fetch unavailable */ }
    // 2. Live Firestore prices (header.js loadLiveProducts). That module defines the
    //    helper right after importing this file, so wait for it briefly.
    let liveTries = 0;
    const tryLive = () => {
      if (typeof window.loadLiveProducts === 'function') {
        Promise.resolve(window.loadLiveProducts())
          .then(list => {
            if (Array.isArray(list) && list.some(item => item && item.price !== undefined)) {
              applyTwoBottleRule(list, 'firestore');
            }
          })
          .catch(() => { });
      } else if (liveTries++ < 20) {
        setTimeout(tryLive, 250);
      }
    };
    setTimeout(tryLive, 0);
  })();

  // Helper to format price
  function getFormattedPrice(val) {
    if (typeof window.formatPrice === 'function') return window.formatPrice(val);
    if (val === undefined || val === null || isNaN(val)) return "0";
    return Math.round(Number(val)).toString();
  }

  // 3. THE ADD FUNCTION
  window.addToCart = function(productId, selectedSize, selectedScents, bottleCustomisation, priceExtra, customImage, customImageThumb, customisationPrice) {
    let product = null;
    let sizes = ["50ml", "100ml"];
    
    // Check custom local storage products first to pick up any admin edits (name, price, image)
    try {
      const localProds = JSON.parse(localStorage.getItem("minara_products") || "[]");
      const found = localProds.find(p => p.id === productId);
      if (found) {
        product = {
          id: found.id,
          name: found.name,
          nameShort: found.nameShort || found.name || "",
          price: found.price,
          salePrice: found.salePrice,
          saleDisplay: found.saleDisplay || "",
          image: found.image ? found.image.split(',')[0].trim() : "",
          image_thumb: found.image_thumb || ""
        };
        if (found.sizes) {
          sizes = found.sizes;
        }
      }
    } catch (e) {
      console.error("Local storage lookup failed in addToCart:", e);
    }
    
    // Check our hardcoded products map if not customized/edited
    if (!product) {
      product = products[productId];
    }
    
    if (!product) {
      console.warn("Product not found for addToCart:", productId);
      return;
    }

    // Determine target size
    let sizeToUse = selectedSize || (sizes && sizes.length > 0 ? sizes[0] : "50ml");
    if (bottleCustomisation && typeof bottleCustomisation === 'string' && bottleCustomisation.toUpperCase().includes("100ML")) {
      sizeToUse = "100ml";
    }

    // An admin-set absolute official price for a customisation block overrides everything.
    const hasFlatCustomisation = (customisationPrice !== undefined && customisationPrice !== null && customisationPrice !== "" && Number(customisationPrice) >= 0);
    let priceExtraToUse = hasFlatCustomisation ? 0 : (priceExtra !== undefined && priceExtra !== null ? Number(priceExtra) : ((bottleCustomisation || '').toUpperCase().includes('PREMIUM') ? 145 : 0));

    // If size is 100ml and base product price is 50ml price (<= 550) with 0 extra, add standard 100ml upgrade (+254 -> R749)
    const baseProdPrice = Number(product.price) || 0;
    if (!hasFlatCustomisation && sizeToUse.toLowerCase().includes("100ml") && baseProdPrice <= 550 && priceExtraToUse === 0) {
      priceExtraToUse = 254;
    }
    // A product-level sale price is what the shopper pays; the regular price is kept
    // on the line only so the cart can show it crossed out. A product set to "sale
    // price only" (Admin -> Sale display) never shows the crossed-out price, so the
    // cart line drops it too - a crossed-out price in the bag would undo the whole
    // point of hiding it on the card.
    const productSalePrice = validSalePrice(product);
    const saleOnly = String(product.saleDisplay || "").trim().toLowerCase() === "only";
    const effectiveBasePrice = productSalePrice !== null ? productSalePrice : baseProdPrice;
    const isCustomisedOpt = !!bottleCustomisation && String(bottleCustomisation).trim() !== "";
    const splitStandard = !selectedScents && !isCustomisedOpt && !(Number(priceExtraToUse) > 0) && !((bottleCustomisation || '').toUpperCase().includes('PREMIUM'));

    const existingItem = cart.find(item => {
      const idMatches = item.id === productId;
      const sizeMatches = item.size === sizeToUse;
      const customisationMatches = (item.bottleCustomisation || "") === (bottleCustomisation || "");
      
      let scentsMatches = false;
      if (!item.selectedScents && !selectedScents) {
        scentsMatches = true;
      } else if (item.selectedScents && selectedScents && item.selectedScents.length === selectedScents.length) {
        scentsMatches = item.selectedScents.every((scent, idx) => scent === selectedScents[idx]);
      }
      
      return idMatches && sizeMatches && customisationMatches && scentsMatches;
    });

    if (existingItem && existingItem.removed) {
        delete existingItem.removed;
        existingItem.quantity = 1;
      } else if (existingItem && !splitStandard) {
        existingItem.quantity += 1;
      } else {
      cart.push({
        id: product.id,
        name: product.name,
        nameShort: product.nameShort || product.name || "",
        price: hasFlatCustomisation ? Number(customisationPrice) : effectiveBasePrice,
        originalPrice: (!hasFlatCustomisation && productSalePrice !== null && !saleOnly) ? baseProdPrice : null,
        priceExtra: priceExtraToUse,
        image: customImage || product.image,
        image_thumb: customImageThumb || product.image_thumb || "",
        size: sizeToUse,
        bottleCustomisation: bottleCustomisation || null,
        quantity: 1,
        selectedScents: selectedScents || null
      });
    }

    saveAndSyncCart();
    
    // Auto-open panel
    if (typeof window.openCart === "function") {
      window.openCart();
    } else if (typeof openCart === "function") {
      openCart();
    }
  };

  // 4. THE SYNC FUNCTION
  function saveAndSyncCart() {
    window.cart = cart;
    try {
      localStorage.setItem('minara_cart', JSON.stringify(cart));
    } catch (e) {
      console.error("Failed to save cart to localStorage:", e);
    }
    
    const activeCartItems = cart.filter(item => !item.removed);

    const totalItems = activeCartItems.reduce((sum, item) => sum + item.quantity, 0);
    const countStr = totalItems.toString().padStart(2, '0');
    
    // Update every possible counter in the site
    const ids = ["cartCountHeader", "cartCountHeaderMobile", "bagCountLabel", "cartCountPanel"];
    ids.forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.textContent = (id === "bagCountLabel") ? `BAG ${countStr}` : countStr;
      }
    });

    // Update cart icon color across all layouts (Desktop + Mobile)
    const icons = document.querySelectorAll('.cart-header-btn img, .cart-btn img, .mobile-cart img, .cart-btn.mobile-cart img');
    icons.forEach(img => { img.src = totalItems > 0 ? "cart_green.svg" : "cart.svg"; });

    renderCartUI();

    // Notify listeners (e.g. the catalog upsell pricing) that the bag contents changed,
    // so a discounted "2nd bottle" price is dropped the instant the bag empties.
    try {
      window.dispatchEvent(new CustomEvent('minara:cart-updated'));
    } catch (e) {}
  }
  window.saveAndSyncCart = saveAndSyncCart;

  window.removeFromCart = function(index) {
    if (cart[index]) {
      cart[index].removed = true;
      saveAndSyncCart();
    }
  };

  // Helper to accurately count total physical bottles in cart
  window.getCartTotalBottles = function(items) {
    if (!items || !Array.isArray(items)) return 0;
    const activeItems = items.filter(item => !item.removed);
    let totalBottles = 0;
    
    activeItems.forEach(item => {
      let bottlesInItem = 1;
      if (item.selectedScents && Array.isArray(item.selectedScents) && item.selectedScents.length > 0) {
        bottlesInItem = item.selectedScents.length;
      } else if (item.bottleCount && item.bottleCount > 1) {
        bottlesInItem = item.bottleCount;
      } else {
        const name = (item.name || "").toLowerCase();
        const nameShort = (item.nameShort || "").toLowerCase();
        const id = (item.id || "").toLowerCase();
        
        if (item.isBundle || name.includes("bundle") || nameShort.includes("bundle") || id.includes("bundle") ||
            name.includes("set of") || name.includes("trio") || name.includes("duo") ||
            name.includes("3 bottle") || name.includes("2 bottle") || name.includes("5 bottle") ||
            name.includes("box set") || name.includes("collection") || name.includes("pack")) {
          
          if (name.includes("3") || id.includes("3")) bottlesInItem = 3;
          else if (name.includes("5") || id.includes("5")) bottlesInItem = 5;
          else bottlesInItem = 2;
        }
      }
      totalBottles += (bottlesInItem * (item.quantity || 1));
    });
    
    return totalBottles;
  };

  function isCartBundleItem(item) {
    if (!item) return false;
    if (item.isBundle === true || item.isBundle === "true") return true;
    if (item.selectedScents && Array.isArray(item.selectedScents) && item.selectedScents.length > 0) return true;
    if (item.bottleCount && item.bottleCount > 1) return true;
    
    // Premium bottle selections (+R145) do NOT qualify for standard 2-bottle discount
    if (Number(item.priceExtra) > 0) return true;
    const custUpper = (item.bottleCustomisation || "").toUpperCase();
    if (custUpper.includes("PREMIUM")) return true;

    const name = (item.name || "").toLowerCase();
    const nameShort = (item.nameShort || "").toLowerCase();
    const id = (item.id || "").toLowerCase();
    
    return name.includes("bundle") || nameShort.includes("bundle") || id.includes("bundle") ||
           name.includes("set of") || name.includes("trio") || name.includes("duo") ||
           name.includes("3 bottle") || name.includes("2 bottle") || name.includes("5 bottle") ||
           name.includes("box set") || name.includes("collection") || name.includes("pack");
  }

  // Comprehensive Cart Pricing, Free Shipping & Volume Savings Resolver
  window.calculateCartPricing = function(items) {
    const twoBottleDiscount = Number(window.getTwoBottleDiscount ? window.getTwoBottleDiscount() : TWO_BOTTLE_DEFAULT.discount) || 0;
    if (!items || !Array.isArray(items)) {
      return { totalBottles: 0, rawSubtotal: 0, bundleDiscount: 0, twoBottleDiscount: twoBottleDiscount, subtotalAfterBundle: 0, newsletterDiscountAmount: 0, shippingFee: 0, finalTotal: 0 };
    }
    const activeItems = items.filter(item => !item.removed);
    const totalBottles = window.getCartTotalBottles ? window.getCartTotalBottles(activeItems) : activeItems.reduce((s, i) => s + (i.quantity || 1), 0);
    const rawSubtotal = activeItems.reduce((sum, item) => sum + ((Number(item.price) + (Number(item.priceExtra) || 0)) * item.quantity), 0);

    const hasBundleInCart = activeItems.some(item => isCartBundleItem(item));

    let bundleDiscount = 0;
    
    // 2+ Bottle Launch Offer applies ONLY if there are NO bundles in the cart and the
    // shopper has 2+ single standard bottles. The saving comes from the duo bundle: the
    // two dearest singles are charged the duo price, each bottle after them saves the
    // extra-bottle amount (see computeTwoBottleBundleDiscount).
    if (!hasBundleInCart) {
      const singleBottleItems = activeItems.filter(item => !isCartBundleItem(item));
      const singleBottleCount = singleBottleItems.reduce((sum, item) => sum + (item.quantity || 1), 0);

      if (singleBottleCount >= 2) {
        bundleDiscount = window.minaraTwoBottleBundleDiscount
          ? window.minaraTwoBottleBundleDiscount(singleBottleItems)
          : (singleBottleCount - 1) * twoBottleDiscount;
      }
    }

    const subtotalAfterBundle = Math.max(0, rawSubtotal - bundleDiscount);

    // TEST HOOK: if any product's unit price is exactly R5, shipping is FREE so a
    // R5 test product can be paid for end-to-end without also paying R60 delivery.
    // Set a product's price to 5 in the admin to use it; set it back afterwards.
    const hasFiveRandTestItem = activeItems.some((item) =>
      (Number(item.price) + (Number(item.priceExtra) || 0)) === 5);

    // Free shipping threshold: Cart subtotal >= R700 -> FREE shipping, otherwise R60 flat fee.
    const shippingFee = (subtotalAfterBundle >= 700 || activeItems.length === 0 || hasFiveRandTestItem) ? 0 : 60;
    
    const hasNewsletterDiscount = localStorage.getItem("minara_discount_5") === "active";
    const newsletterDiscountAmount = hasNewsletterDiscount ? Math.round(subtotalAfterBundle * 0.05) : 0;
    
    const finalTotal = subtotalAfterBundle - newsletterDiscountAmount + shippingFee;

    return {
      totalBottles,
      rawSubtotal,
      bundleDiscount,
      twoBottleDiscount,
      subtotalAfterBundle,
      newsletterDiscountAmount,
      shippingFee,
      finalTotal
    };
  };

  // 5. CART UI RENDERING
  window.renderCartUI = function() {
    const cartContainer = document.querySelector('.cart-body');
    const asciiWrap = document.querySelector('.cart-ascii-wrap');
    const asciiContainer = document.querySelector('.cart-ascii');
    if (!cartContainer || !asciiContainer) return;

    // Ensure the cart body has zero padding and correct flex column layout
    cartContainer.style.setProperty('padding', '0', 'important');
    cartContainer.style.setProperty('display', 'flex', 'important');
    cartContainer.style.setProperty('flex-direction', 'column', 'important');
    cartContainer.style.setProperty('flex-grow', '1', 'important');
    cartContainer.style.setProperty('overflow', 'hidden', 'important');

    // Hide the static placeholder cart-bottom footer
    const staticBottom = document.querySelector('.cart-bottom');
    if (staticBottom) {
      staticBottom.style.setProperty('display', 'none', 'important');
    }

    const activeCartItems = cart.filter(item => !item.removed);
    const pricing = window.calculateCartPricing(cart);
    const stdBottleCount = activeCartItems.reduce((s, it) => s + (isCartBundleItem(it) ? 0 : (it.quantity || 1)), 0);
    const bundleQualify = stdBottleCount >= 2 && !activeCartItems.some(it => isCartBundleItem(it));
    const totalItems = activeCartItems.reduce((sum, item) => sum + item.quantity, 0);
    const hasItems = totalItems > 0;
    const hasAnyCartItems = cart.length > 0;

    const emptyArt = `
 _____   __  __   ____    _____  __   __
| ____| |  \\/  | |  _ \\  |_   _| \\ \\ / /
|  _|   | |\\/| | | |_) |   | |    \\ V / 
| |___  | |  | | |  __/    | |     | |  
|_____| |_|  |_| |_|       |_|     |_| 
                                         
                                         `;

    if (cart.length === 0) {
      asciiContainer.textContent = emptyArt;
      asciiWrap.style.display = "flex";
    } else {
      asciiWrap.style.display = "none";
    }

    asciiWrap.style.borderLeft = "none";         
    asciiWrap.style.alignItems = "center";       
    asciiWrap.style.justifyContent = "flex-start"; 
    asciiWrap.style.padding = "0 25px";
    asciiWrap.style.minHeight = "90px";          
    asciiContainer.style.fontSize = "9px";
    asciiContainer.style.lineHeight = "1.1";
    asciiContainer.style.whiteSpace = "pre";

    let html = '<div style="display:flex; flex-direction:column; height:100%; flex-grow:1; overflow:hidden;">';

    if (hasAnyCartItems) {
      html += '<div class="items-area" style="flex-grow:1; overflow-y:auto;">';
      cart.forEach((item, index) => {
        if (item.removed) {
          let removedScentsHtml = "";
          if (item.selectedScents && item.selectedScents.length > 0) {
            removedScentsHtml = `<div style="margin-top: 6px; padding-left: 10px; border-left: 2px solid #ff3b30; opacity: 0.7; display: flex; flex-direction: column; gap: 6px;">`;
            item.selectedScents.forEach((scent) => {
              let scentName = typeof scent === 'object' && scent ? (scent.nameShort || scent.name) : scent;
              let inspiredText = "";
              const img = typeof scent === 'object' && scent ? scent.image : "";

              if (typeof scent === 'object' && scent) {
                let rawName = scent.name || "";
                let clean = rawName.replace(/<br>/gi, ' ').replace(/\s+/g, ' ').trim();
                const match = clean.match(/^inspired\s+by\s+(.+)/i);
                
                const formatBrandName = (brandName) => {
                  if (!brandName) return "";
                  return brandName.replace(/\w\S*/g, (txt) => {
                    const lower = txt.toLowerCase();
                    if (lower === 'jpg') return 'JPG';
                    if (lower === 'le') return 'Le';
                    return txt.charAt(0).toUpperCase() + txt.substr(1).toLowerCase();
                  });
                };
                
                // The product's own title lives in `nameShort`; `name` is the designer
                // reference and may be typed without an "Inspired by" prefix, so a
                // distinct short name still earns the INSPIRED BY line (2026-12-11).
                const scentShort = scent.nameShort ? String(scent.nameShort).replace(/<br>/gi, ' ').replace(/\s+/g, ' ').trim() : "";
                const hasOwnTitle = !!clean && !!scentShort && scentShort.toLowerCase() !== clean.toLowerCase();
                if (match || hasOwnTitle || (scent.id && (scent.id.startsWith("inspired-by-") || scent.id.startsWith("profile-")))) {
                  const fragranceName = match ? match[1] : clean;
                  // Each chosen bundle fragrance names the designer scent it mirrors.
                  inspiredText = `INSPIRED BY ${formatBrandName(fragranceName)}`;
                }
              }
              
              const imgHtml = img ? `<img src="${img}" style="width: 18px; height: 24px; object-fit: contain; flex-shrink: 0; opacity: 0.7;">` : '';
              const inspiredHtml = inspiredText ? `<div style="font-family:Helvetica, Arial, sans-serif; font-size: 7px; opacity: 0.4; font-weight: bold; letter-spacing: 0.5px; text-transform: uppercase;">${inspiredText}</div>` : '';
              
              removedScentsHtml += `
                <div style="display: flex; align-items: center; gap: 6px;">
                  ${imgHtml}
                  <div style="display: flex; flex-direction: column; min-width: 0;">
                    <div style="font-family: Helvetica, Arial, sans-serif; font-size: 8px; font-weight: 600; color: #555; letter-spacing: 0.5px; text-transform: uppercase; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${scentName}</div>
                    ${inspiredHtml}
                  </div>
                </div>
              `;
            });
            removedScentsHtml += `</div>`;
          }
          html += `
          <div class="cart-item-row removed-item-row" style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #eaeaea; border-left:3px solid #ff3b30; padding:10px 15px 10px 12px; background:#fafafa; box-sizing:border-box; width:100%;">
            <div style="display:flex; flex-direction:column; gap:2px;">
              <span style="font-family:Helvetica, Arial, sans-serif; font-size:9px; font-weight:bold; color:#ff3b30; letter-spacing:0.5px; text-transform:uppercase; margin-bottom:2px;">REMOVED</span>
              ${window.formatCartInspiredNameHTML ? window.formatCartInspiredNameHTML(item.name, item.id, item.nameShort, isCartBundleItem(item)) : `<span style="font-family:Helvetica, Arial, sans-serif; font-size:11px; font-weight:500; text-transform:uppercase; letter-spacing:1px; color:#000;">${item.name}</span>`}
              <div style="font-family:Helvetica, Arial, sans-serif; font-size:9px; opacity:0.5; letter-spacing:0.5px;">SIZE: ${(item.size || '100ml').toUpperCase()}</div>
              ${removedScentsHtml}
            </div>
            <span onclick="window.undoRemove(${index})" style="color:#1106e8; font-size:11px; font-family:Helvetica, Arial, sans-serif; text-decoration:underline; cursor:pointer; font-weight:500; text-transform:uppercase; letter-spacing:1px;">UNDO</span>
          </div>`;
        } else {
          const hasDiscount = localStorage.getItem("minara_discount_5") === "active";
          const itemPrice = (Number(item.price) || 0) + (Number(item.priceExtra) || 0);
          const itemOriginalBase = Number(item.originalPrice);
          const hasItemSale = isFinite(itemOriginalBase) && itemOriginalBase > 0 && itemOriginalBase > (Number(item.price) || 0);
          const regularItemPrice = hasItemSale ? itemOriginalBase + (Number(item.priceExtra) || 0) : itemPrice;
          const isBundleItem = isCartBundleItem(item);
          // The price the shopper pays (blue) comes FIRST and the struck "before"
          // price follows on the right, smaller and top-aligned.
          const strike = (value) => `<span style="text-decoration: line-through; opacity: 0.5; margin-left: 6px; font-size: 0.85em; vertical-align: top;">R${getFormattedPrice(value)}</span>`;
          const blue = (value) => `<span style="color: #1106e8; font-weight: bold;">R${getFormattedPrice(value)}</span>`;
          // The 2+ bottle saving is NOT faked into these rows any more. Which two bottles
          // are the pair is a BAG-level fact now (the two dearest singles are charged the
          // duo price, so a R575 + R465 bag and a R465 + R465 bag save different amounts),
          // so it is shown once, as the named "2+ BOTTLE LAUNCH OFFER" row in the footer.
          // A price printed on a row is simply the price of that bottle.
          let displayPrice = `R${getFormattedPrice(itemPrice)}`;
          if (hasDiscount || hasItemSale) {
            const shownPrice = hasDiscount ? Math.round(itemPrice * 0.95) : itemPrice;
            const struckPrice = hasItemSale ? regularItemPrice : itemPrice;
            displayPrice = blue(shownPrice) + strike(struckPrice);
          }
          
          

          let scentsHtml = "";
          if (item.selectedScents && item.selectedScents.length > 0) {
            scentsHtml = `<div style="margin-top: 8px; padding-left: 12px; border-left: 2px solid #1106e8; display: flex; flex-direction: column; gap: 8px;">`;
            item.selectedScents.forEach((scent) => {
              let scentName = typeof scent === 'object' && scent ? (scent.nameShort || scent.name) : scent;
              let inspiredText = "";
              const img = typeof scent === 'object' && scent ? scent.image : "";

              if (typeof scent === 'object' && scent) {
                let rawName = scent.name || "";
                let clean = rawName.replace(/<br>/gi, ' ').replace(/\s+/g, ' ').trim();
                const match = clean.match(/^inspired\s+by\s+(.+)/i);
                
                const formatBrandName = (brandName) => {
                  if (!brandName) return "";
                  return brandName.replace(/\w\S*/g, (txt) => {
                    const lower = txt.toLowerCase();
                    if (lower === 'jpg') return 'JPG';
                    if (lower === 'le') return 'Le';
                    return txt.charAt(0).toUpperCase() + txt.substr(1).toLowerCase();
                  });
                };
                
                const scentShort = scent.nameShort ? String(scent.nameShort).replace(/<br>/gi, ' ').replace(/\s+/g, ' ').trim() : "";
                const hasOwnTitle = !!clean && !!scentShort && scentShort.toLowerCase() !== clean.toLowerCase();
                if (match || hasOwnTitle || (scent.id && (scent.id.startsWith("inspired-by-") || scent.id.startsWith("profile-")))) {
                  const fragranceName = match ? match[1] : clean;
                  // Each chosen bundle fragrance names the designer scent it mirrors.
                  inspiredText = `INSPIRED BY ${formatBrandName(fragranceName)}`;
                }
              }
              
              const imgHtml = img ? `<img src="${img}" style="width: 24px; height: 32px; object-fit: contain; flex-shrink: 0; background: #fafafa; border: 1px solid #eaeaea; border-radius: 1px;">` : '';
              const inspiredHtml = inspiredText ? `<div style="font-family:Helvetica, Arial, sans-serif; font-size: 7.5px; opacity: 0.5; font-weight: bold; letter-spacing: 0.5px; margin-top: 1px; text-transform: uppercase;">${inspiredText}</div>` : '';
              
              scentsHtml += `
                <div style="display: flex; align-items: center; gap: 8px;">
                  ${imgHtml}
                  <div style="display: flex; flex-direction: column; min-width: 0;">
                    <div style="font-family: Helvetica, Arial, sans-serif; font-size: 9px; font-weight: 600; color: #333; letter-spacing: 0.5px; text-transform: uppercase; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${scentName}</div>
                    ${inspiredHtml}
                  </div>
                </div>
              `;
            });
            scentsHtml += `</div>`;
          }

          const thumbUrl = window.getThumbnailImageUrl ? window.getThumbnailImageUrl(item.image, item.image_thumb) : (item.image_thumb || item.image);

          html += `
          <div class="cart-item-row" style="display:flex; gap:15px; border-bottom:1px solid #eaeaea; padding:12px 15px;">
            <img src="${thumbUrl}" style="width:64px; height:84px; object-fit:contain;">
            <div style="flex:1;">
              <div style="display:flex; justify-content:space-between; align-items:flex-start; width:100%;">
                <div style="font-family:Helvetica, Arial, sans-serif; font-size:11px; font-weight:600; letter-spacing:1px; text-transform:uppercase; color:#000; margin-bottom: 2px; line-height: 1.4;">
                  ${window.formatCartInspiredNameHTML ? window.formatCartInspiredNameHTML(item.name, item.id, item.nameShort, isCartBundleItem(item)) : (item.nameShort || item.name)}
                </div>
                <div style="font-family:Helvetica, Arial, sans-serif; font-size:11px; font-weight:600; letter-spacing:0.5px; color:#000; margin-left:10px; flex-shrink:0;">${displayPrice}</div>
              </div>
              <div style="font-family:Helvetica, Arial, sans-serif; font-size:9px; opacity:0.5; margin-top:2px; letter-spacing:0.5px;">SIZE: ${(item.size || '100ml').toUpperCase()} ${item.bottleCustomisation ? '• BOTTLE: ' + item.bottleCustomisation.toUpperCase() : ''}</div>
              ${scentsHtml}
              
              <div style="display:flex; align-items:center; gap:12px; margin-top:8px;">
                <div class="qty-stepper" style="display:flex; border:1px solid #eaeaea; width:fit-content; height:24px;">
                  <div class="qty-btn" ${item.quantity <= 1 ? 'style="width:24px; height:100%; display:flex; justify-content:center; align-items:center; opacity:0.3; cursor:not-allowed;"' : `onclick="window.changeQty(${index}, -1)" style="width:24px; height:100%; cursor:pointer; display:flex; justify-content:center; align-items:center;"`}>–</div>
                  <div class="qty-val" style="width:24px; height:100%; text-align:center; border-left:1px solid #eaeaea; border-right:1px solid #eaeaea; font-size:11px; display:flex; align-items:center; justify-content:center;">${item.quantity}</div>
                  <div class="qty-btn" onclick="window.changeQty(${index}, 1)" style="width:24px; height:100%; cursor:pointer; display:flex; justify-content:center; align-items:center;">+</div>
                </div>
                <div onclick="window.removeFromCart(${index})" style="font-family:Helvetica, Arial, sans-serif; font-size:9px; color:#1106e8; cursor:pointer; text-decoration:underline; font-weight:600; letter-spacing:1px; text-transform:uppercase;">✕ REMOVE</div>
              </div>
            </div>
          </div>`;
        }
      });
      
      html += '</div>';
    } else {
      html += '<div style="padding:10px 25px; flex-grow:1; display:flex; flex-direction:column; align-items:flex-start;">';
      html += `<div style="font-size:10px; color:rgba(0,0,0,0.6); letter-spacing:0.5px; text-transform:uppercase;">ADD ITEMS TO BAG</div>`;
      html += '</div>';
    }

    // SMART 2-BOTTLE NUDGE ONLY - the "R{amount} FROM FREE SHIPPING" progress meter
    // was REMOVED on 2026-12-08 at the owner's request. It printed a second, competing
    // number directly above the SHIPPING row, which already states the fee (and strikes
    // the R60 through when it is free), so the drawer sells free shipping on that row
    // alone and keeps only the upsell line here.
    if (hasItems) {
      const subtotal = pricing.subtotalAfterBundle;
      // `free` also honours the R5 test-product free-shipping hook (pricing.shippingFee
      // is already 0 in that case).
      const free = subtotal >= 700 || pricing.shippingFee === 0;
      let nudge = '';
      const bundleInCart = activeCartItems.some(it => (it.id && it.id.indexOf('any-2-50ml') > -1) || it.isBundle);
      if (!free && !bundleInCart) {
        const singles = activeCartItems.filter(it => !it.isBundle);
        // The nudge quotes the SECOND bottle the way the pair rule charges it: two
        // singles cost the duo price, so the 2nd bottle costs (duo - the one you have).
        // The CHEAPEST single in the bag sets the quoted price, so the line can never
        // promise a price the shopper then pays more than.
        const singleUnitPrices = singles
          .map(it => (Number(it.price) || 0) + (Number(it.priceExtra) || 0))
          .filter(v => v > 0);
        const repPrice = singleUnitPrices.length ? Math.min.apply(null, singleUnitPrices) : TWO_BOTTLE_DEFAULT.singlePrice;
        const ruleNow = window.getTwoBottleRule ? window.getTwoBottleRule() : TWO_BOTTLE_DEFAULT;
        const duoPrice = Number(ruleNow.duoPrice) || TWO_BOTTLE_DEFAULT.duoPrice;
        const bottlePrice = Math.max(0, duoPrice - repPrice);
        // Adding that 2nd bottle lands the bag on the duo price (never below it).
        const projSub = Math.max(subtotal, duoPrice);
        if (bottlePrice > 0 && projSub >= 700 && window.minaraUpsellEnabled === true) {
          nudge = `
          <a href="catalog.html?topup=1" style="margin-top:12px; display:flex; align-items:center; justify-content:center; gap:7px; padding-top:14px; padding-bottom:4px; border-top:1px solid #ececec; font-family:'Gotham Narrow Bold', sans-serif; font-size:10px; letter-spacing:0.9px; text-transform:uppercase; color:#000; text-decoration:none;">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#1106e8" stroke-width="2" style="flex-shrink:0;"><path d="M12 5v14M5 12h14"/></svg>
            <span>tap to add a 2nd bottle for <span style="color:#1106e8; font-weight:bold;">R${bottlePrice}</span> + free shipping</span>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#1106e8" stroke-width="2" style="flex-shrink:0;"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
          </a>`;
        }
      }
      if (nudge) {
        html += `
        <div style="padding: 12px 20px 0 20px; width:100%; box-sizing:border-box;">
          ${nudge}
        </div>`;
      }
    }

    // FOOTER
    const footBoxHeight = hasItems ? (pricing.bundleDiscount > 0 ? "72px" : "56px") : "80px"; 
    const paymentBoxHeight = hasItems ? "auto" : "50px"; 
    const paymentPadding = hasItems ? "20px 20px" : "8px 20px"; 

    // Free shipping keeps the R60 the customer would otherwise pay on the line, struck
    // through next to the FREE (same treatment as the checkout summary): "FREE" alone is
    // worth nothing to someone who never saw a delivery fee, and the struck price is what
    // turns the threshold into a saving. Grey strike + the site's money-blue #1106e8 for
    // FREE, exactly like every other saving we show.
    const shippingLabel = (pricing.shippingFee === 0 && hasItems)
      ? '<span style="text-decoration:line-through; color:#9ca3af; font-weight:normal; margin-right:6px;">R60</span><span style="color:#1106e8;">FREE</span>'
      : `R${pricing.shippingFee}`;
    const priceDisplay = 'R' + getFormattedPrice(pricing.finalTotal);

    html += `
      <div class="cart-footer-area" style="margin-top:auto; width:100%;">
        <div style="background:#f9f9f9; border-top:1px solid #eaeaea; padding:12px 20px; height:${footBoxHeight}; display:flex; flex-direction:column; justify-content:space-between; box-sizing:border-box;">
          <div style="display:flex; justify-content:space-between; font-size:11px; font-family:'Gotham Narrow Bold', sans-serif; font-weight:bold; letter-spacing:1.5px; color:#000;">
            <span>SHIPPING</span><span>${shippingLabel}</span>
          </div>
          ${pricing.bundleDiscount > 0 ? `
          <div style="display:flex; justify-content:space-between; font-size:10.5px; font-family:'Gotham Narrow Bold', sans-serif; font-weight:bold; letter-spacing:1.2px; color:#1106e8; text-transform:uppercase;">
            <span>${TWO_BOTTLE_LABEL}</span><span>-R${getFormattedPrice(pricing.bundleDiscount)}</span>
          </div>
          ` : ''}
          ${!hasItems ? `<div style="display:flex; justify-content:space-between; font-size:11px; font-family:'Gotham Narrow Bold', sans-serif; font-weight:bold; letter-spacing:1.5px; color:#000;"><span>TOTAL</span><span>R0</span></div>` : ''}
        </div>
        <div class="payment-section" style="background:#f2f2f2; border-top:1px solid #eaeaea; padding:${paymentPadding}; height:${paymentBoxHeight}; min-height:${paymentBoxHeight}; border-bottom:1px solid #eaeaea; display:flex; flex-direction:column; justify-content:center; box-sizing:border-box; width:100%;">
          <div style="display:flex; justify-content:space-between; font-size:11px; font-family:'Gotham Narrow Bold', sans-serif; font-weight:bold; letter-spacing:1.5px; margin-bottom:${hasItems ? '15px' : '4px'}; color:#000;">
            <span>${hasItems ? 'TOTAL' : 'PAYMENT'}</span>
            <span>${hasItems ? priceDisplay : ''}</span>
          </div>
          ${hasItems ? `<button onclick="location.href='checkout.html'" style="width:100%; background:#ccff00; border:1px solid #000; padding:12px; font-family:'Gotham Narrow Bold', sans-serif; font-size:11px; cursor:pointer; font-weight:bold; letter-spacing:1px; text-transform:uppercase;">CONTINUE TO CHECKOUT</button>` : ''}
          ${hasItems ? `<div style="display:flex; align-items:center; flex-wrap:wrap; column-gap:4px; row-gap:6px; margin-top:12px;">
            <!-- Official payment brand badges (self-hosted in images/payments), sized for THIS
                 container: the drawer is 85vw wide and the payment box pads 20px a side, so a
                 320px viewport leaves 231px - measured, not guessed (a measurement harness, not
                 the eye, is what settles a strip this crowded). The chips here are therefore one
                 step down from checkout.html's 20px: 18px for the card marks and 17px for the two
                 Ozow rails, which is what lets "EFT" and "Capitec Pay" both appear,
                 together with their processor marks, inside 231px. Order is checkout's order:
                 cards by Yoco, then EFT by Ozow, then Capitec Pay - Ozow's own Bank API
                 rail, which is why Capitec never appears in the Pay-by-Bank bank list. Each
                 symbol travels with its name inside one flex-shrink:0 group, so a wrap can never
                 leave a logo on one line and its label on the next. The Yoco wordmark is the
                 brand-blue copy (yoco-blue.svg, #00A9E0) because every chip here is a white chip -
                 yoco.svg (#141414) is only for a dark background. -->
            <span style="display:inline-flex; align-items:center; gap:4px; flex-shrink:0;">
              <span title="Card payments by Yoco" style="height:18px; padding:0 5px; background:#fff; border:1px solid #e6e6e6; display:inline-flex; align-items:center; justify-content:center; flex-shrink:0;">
                <img src="images/payments/yoco-blue.svg" alt="Yoco" style="display:block; height:10px; width:auto;">
              </span>
              <span title="Visa" style="height:18px; padding:0 5px; background:#fff; border:1px solid #e6e6e6; display:inline-flex; align-items:center; justify-content:center; flex-shrink:0;">
                <img src="images/payments/visa.svg" alt="Visa" style="display:block; height:10px; width:auto;">
              </span>
              <span title="Mastercard" style="height:18px; padding:0 5px; background:#fff; border:1px solid #e6e6e6; display:inline-flex; align-items:center; justify-content:center; flex-shrink:0;">
                <img src="images/payments/mastercard.svg" alt="Mastercard" style="display:block; height:12px; width:auto;">
              </span>
              <span title="Google Pay" style="height:18px; padding:0 5px; background:#fff; border:1px solid #e6e6e6; display:inline-flex; align-items:center; justify-content:center; flex-shrink:0;">
                <img src="images/payments/googlepay.svg" alt="Google Pay" style="display:block; height:10px; width:auto;">
              </span>
              <span title="Apple Pay" style="height:18px; display:inline-flex; align-items:center; justify-content:center; flex-shrink:0;">
                <img src="images/payments/applepay.svg" alt="Apple Pay" style="display:block; height:18px; width:auto;">
              </span>
            </span>
            <!-- EFT: the Ozow mark plus the type-drawn "EFT" chip (no official
                 Ozow EFT lockup exists at badge size), held in one group so the symbol
                 and the words can never be split by a wrap. Same chip as the checkout strip, one
                 size down for this narrower box. -->
            <span style="display:inline-flex; align-items:center; gap:4px; flex-shrink:0;">
              <span title="EFT by Ozow" style="height:17px; padding:0 4px; background:#fff; border:1px solid #e6e6e6; display:inline-flex; align-items:center; justify-content:center; flex-shrink:0;">
                <img src="images/payments/ozow.png" alt="Ozow EFT" style="display:block; height:9px; width:auto;">
              </span>
              <span title="EFT bank transfer" style="height:17px; padding:0 4px; background:#fff; border:1px solid #e6e6e6; display:inline-flex; align-items:center; justify-content:center; flex-shrink:0; gap:3px; font-family:Helvetica, Arial, sans-serif; font-size:8px; font-weight:bold; letter-spacing:0.6px; text-transform:uppercase; color:#111111; white-space:nowrap;">
                <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0;"><path d="M3 10h18"></path><path d="M5 6l7-3 7 3"></path><path d="M4 10v10"></path><path d="M9 10v10"></path><path d="M15 10v10"></path><path d="M20 10v10"></path><path d="M3 20h18"></path></svg>
                <span>EFT</span>
              </span>
            </span>
            <!-- Capitec Pay: Ozow's Bank API rail (never a bank in the Pay-by-Bank list), so its
                 chip is Ozow-adjacent on purpose - the official Capitec mark
                 (images/payments/capitec.svg, cropped from the public-domain Commons artwork)
                 plus the type-drawn "Capitec Pay" lockup in Capitec's own navy #004771, the same
                 treatment as the EFT chip, symbol and name in one unsplittable group. -->
            <span style="display:inline-flex; align-items:center; gap:4px; flex-shrink:0;">
              <span title="Capitec Pay by Ozow" style="height:17px; padding:0 4px; background:#fff; border:1px solid #e6e6e6; display:inline-flex; align-items:center; justify-content:center; flex-shrink:0;">
                <img src="images/payments/capitec.svg" alt="Capitec Pay" style="display:block; height:9px; width:auto;">
              </span>
              <span title="Capitec Pay" style="height:17px; padding:0 4px; background:#fff; border:1px solid #e6e6e6; display:inline-flex; align-items:center; justify-content:center; flex-shrink:0; font-family:Helvetica, Arial, sans-serif; font-size:8px; font-weight:bold; letter-spacing:0.6px; text-transform:uppercase; color:#004771; white-space:nowrap;">Capitec Pay</span>
            </span>
            <span title="Payments secured by Yoco and Ozow" style="font-size: 8px; font-weight: bold; letter-spacing: 0.5px; opacity: 0.45; margin-left: auto; text-transform: uppercase; white-space: nowrap; font-family: Helvetica, Arial, sans-serif;">SECURED CHECKOUT</span>
          </div>` : ''}
        </div>
      </div>
    </div>`;

    cartContainer.innerHTML = html;
  };

  window.changeQty = function(index, delta) {
    if (cart[index]) {
      if (delta === -1 && cart[index].quantity <= 1) {
        return;
      }
      cart[index].quantity += delta;
      saveAndSyncCart();
    }
  };

  window.undoRemove = function(index) {
    if (cart[index]) {
      delete cart[index].removed;
      saveAndSyncCart();
    }
  };

  // 6. INITIALIZATION & LIFECYCLE HOOKS
  document.addEventListener('DOMContentLoaded', () => {
    cart = cart.filter(item => !item.removed);
    saveAndSyncCart();

    const panel = document.getElementById('cartPanel');
    const dimmer = document.getElementById('pageDimmer');
    
    if (dimmer) {
      dimmer.addEventListener('click', () => {
        // Clean up removed items when cart closes
        cart = cart.filter(item => !item.removed);
        saveAndSyncCart();

        if (panel) panel.classList.remove('open');
        dimmer.classList.remove('active');
        if (typeof window.closeAccDropdown === 'function') {
          window.closeAccDropdown();
        }
        document.body.style.overflow = ''; 
        
        // If dimmer was clicked, pop state if cart was open
        if (history.state && history.state.cartOpen) {
          history.back();
        }
      });
    }
  });

  // History & Back Button Hooks
  setTimeout(() => {
    const originalOpenCart = window.openCart;
    if (typeof originalOpenCart === 'function') {
      window.openCart = function() {
        originalOpenCart();
        history.pushState({ cartOpen: true }, "");
      };
    }

    const originalCloseCart = window.closeCart;
    if (typeof originalCloseCart === 'function') {
      window.closeCart = function() {
        cart = cart.filter(item => !item.removed);
        saveAndSyncCart();

        originalCloseCart();
        if (history.state && history.state.cartOpen) {
          history.back();
        }
      };
    }
  }, 100);

  window.addEventListener('popstate', (event) => {
    if (!event.state || !event.state.cartOpen) {
      const cartPanel = document.getElementById("cartPanel");
      const dimmer = document.getElementById("pageDimmer");
      if (cartPanel && cartPanel.classList.contains("open")) {
        cart = cart.filter(item => !item.removed);
        saveAndSyncCart();

        cartPanel.classList.remove("open");
        if (dimmer) dimmer.classList.remove("active");
        document.body.style.overflow = '';
        document.documentElement.style.overflow = '';
      }
    }
  });

  // 7. STOCK RESERVATION & ROLLBACK SYSTEM
  window.reserveAndDeductStock = function(cartItems, paymentReference) {
    if (!cartItems || !Array.isArray(cartItems) || cartItems.length === 0) return;

    try {
      let localProds = JSON.parse(localStorage.getItem("minara_products") || "[]");
      let reservationItems = [];

      cartItems.forEach(item => {
        const pIdx = localProds.findIndex(p => p.id === item.id);
        if (pIdx > -1) {
          const prod = localProds[pIdx];
          const qty = Number(item.quantity) || 1;

          // Deduct main product stock
          const oldStock = Number(prod.stock) || 0;
          prod.stock = Math.max(0, oldStock - qty);

          let custLabel = item.bottleCustomisation || null;
          if (custLabel && prod.customisations && Array.isArray(prod.customisations)) {
            const cIdx = prod.customisations.findIndex(c => (c.label || '').toUpperCase().trim() === custLabel.toUpperCase().trim());
            if (cIdx > -1) {
              const cust = prod.customisations[cIdx];
              if (cust.stock !== undefined && cust.stock !== null) {
                const oldCustStock = Number(cust.stock) || 0;
                cust.stock = Math.max(0, oldCustStock - qty);
              }
            }
          }

          reservationItems.push({
            productId: item.id,
            bottleCustomisation: custLabel,
            quantity: qty
          });
        }
      });

      localStorage.setItem("minara_products", JSON.stringify(localProds));

      const reservationRecord = {
        reference: paymentReference || ("PAY_" + Date.now()),
        timestamp: Date.now(),
        status: 'pending',
        items: reservationItems
      };
      localStorage.setItem("minara_pending_stock_reservation", JSON.stringify(reservationRecord));

      console.log("✓ Reserved and deducted stock for items:", reservationItems);
      window.dispatchEvent(new CustomEvent('minara_stock_updated'));
    } catch (err) {
      console.error("Failed to reserve and deduct stock:", err);
    }
  };

  window.checkAndRollbackPendingStock = function(forceRollback = false) {
    try {
      const reservationStr = localStorage.getItem('minara_pending_stock_reservation');
      if (!reservationStr) return;
      const reservation = JSON.parse(reservationStr);
      if (!reservation || reservation.status !== 'pending') return;

      if (window.location.pathname.includes('success.html')) {
        return;
      }

      let localProds = JSON.parse(localStorage.getItem("minara_products") || "[]");
      let updated = false;

      if (reservation.items && Array.isArray(reservation.items)) {
        reservation.items.forEach(item => {
          const prod = localProds.find(p => p.id === item.productId);
          if (prod) {
            const qty = Number(item.quantity) || 1;
            prod.stock = (Number(prod.stock) || 0) + qty;
            updated = true;

            if (item.bottleCustomisation && prod.customisations && Array.isArray(prod.customisations)) {
              const cust = prod.customisations.find(c => (c.label || '').toUpperCase().trim() === item.bottleCustomisation.toUpperCase().trim());
              if (cust && cust.stock !== undefined && cust.stock !== null) {
                cust.stock = (Number(cust.stock) || 0) + qty;
              }
            }
          }
        });
      }

      if (updated) {
        localStorage.setItem("minara_products", JSON.stringify(localProds));
        console.log("✓ Rolled back (returned) stock for unconfirmed checkout reference:", reservation.reference);
      }

      reservation.status = 'rolled_back';
      localStorage.setItem('minara_pending_stock_reservation', JSON.stringify(reservation));
      window.dispatchEvent(new CustomEvent('minara_stock_updated'));
    } catch (err) {
      console.error("Stock rollback error:", err);
    }
  };

  window.finalizeStockReservation = function() {
    try {
      const reservationStr = localStorage.getItem('minara_pending_stock_reservation');
      if (!reservationStr) return;
      const reservation = JSON.parse(reservationStr);
      if (reservation && reservation.status === 'pending') {
        reservation.status = 'completed';
        localStorage.setItem('minara_pending_stock_reservation', JSON.stringify(reservation));
        console.log("✓ Stock reservation finalized for reference:", reservation.reference);
      }
    } catch (err) {
      console.error("Stock finalization error:", err);
    }
  };

  if (typeof window !== 'undefined') {
    if (window.location.pathname.includes('cancel.html')) {
      window.checkAndRollbackPendingStock(true);
    } else if (!window.location.pathname.includes('success.html')) {
      window.checkAndRollbackPendingStock(false);
    } else {
      window.finalizeStockReservation();
    }
  }

})();
