/**
 * Studio Extrait - Catalog Grid Controller
 * Manages dynamic product catalog rendering, category/gender filtering,
 * instant local storage caching, reviews rating integration, search query parsing,
 * and background products.json synchronization.
 */

(function () {
  // Global helper fallbacks
  if (!window.escapeHTML) {
    window.escapeHTML = function (str) {
      if (!str) return "";
      return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
    };
  }

  async function initCatalog() {
    const qp = new URLSearchParams(window.location.search);
    // The upsell ("2nd bottle") price may ONLY ever appear for a shopper who already has
    // a bottle in the bag. Guard the URL flag with real bag contents so the discounted
    // price can never surface on its own (e.g. after the bag is emptied).
    const requestedTopup = qp.get('topup') === '1';
    const cartHasItems = () => {
      if (typeof window.minaraCartHasItems === 'function') return window.minaraCartHasItems();
      try {
        const items = JSON.parse(localStorage.getItem('minara_cart')) || [];
        return Array.isArray(items) && items.some(it => it && !it.removed);
      } catch (e) {
        return false;
      }
    };
    const upsellEnabled = () => window.minaraUpsellEnabled === true;
    const syncTopupState = () => {
      // The discounted ?topup=1 prices render only when the admin has the upsell
      // switched ON (Admin -> Cart). With it off, a shared ?topup=1 link shows the
      // normal catalog prices, never the R254 crossout.
      if (document.body) document.body.classList.toggle('topup', requestedTopup && cartHasItems() && upsellEnabled());
    };
    syncTopupState();
    // Emptying the bag must immediately drop the upsell price from this page too.
    window.addEventListener('minara:cart-updated', syncTopupState);
    // Re-sync when the cart_settings.json flag arrives (it is fetched asynchronously).
    window.addEventListener('minara:upsell-settings', syncTopupState);
    const formatPrice = window.formatPrice || (val => {
      if (val === undefined || val === null || isNaN(val)) return "0";
      return Math.round(Number(val)).toString();
    });

    const formatRetailPrice = val => {
      if (val === undefined || val === null || isNaN(val)) return "0";
      const cleanVal = Math.round(Number(val)).toString();
      return cleanVal.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    };

    const grid = document.querySelector('.catalog-grid');
    if (!grid) return;

    // Default products list starting empty to load purely dynamic products
    let products = [];
    let allReviews = [];

    // Fetch reviews from reviews.json once to avoid per-card queries
    const loadStaticReviews = async () => {
      try {
        const res = await fetch("reviews.json?t=" + Date.now());
        if (res.ok) {
          allReviews = await res.json();
        }
      } catch (err) {
        console.warn("Failed to fetch reviews.json for catalog:", err);
      }

      // Merge local session reviews so user's own submissions show up instantly
      try {
        const sessionReviews = JSON.parse(sessionStorage.getItem("my_session_reviews") || "[]");
        sessionReviews.forEach(sr => {
          const isDuplicate = allReviews.some(pr =>
            pr.productId === sr.productId &&
            pr.name === sr.name &&
            pr.text === sr.text &&
            pr.rating === sr.rating &&
            (sr.timestamp ? pr.timestamp === sr.timestamp : true)
          );
          if (!isDuplicate) {
            allReviews.push(sr);
          }
        });
      } catch (e) {
        console.error("Failed to merge session reviews:", e);
      }
    };
    await loadStaticReviews();

    // 1. Fetch custom products from local storage
    const loadLocalProducts = () => {
      try {
        const localProds = JSON.parse(localStorage.getItem("minara_products") || "[]");
        localProds.forEach(p => {
          const itemCustomisations = (p.customisations && Array.isArray(p.customisations)) ? p.customisations : [];
          if (!products.some(item => item.id === p.id)) {
            products.push({
              ...p,
              customisations: itemCustomisations,
              isBundle: !!p.isBundle,
              bundleSize: Number(p.bundleSize) || 0,
              url: `product.html?id=${p.id}`
            });
          } else {
            const existingIdx = products.findIndex(item => item.id === p.id);
            if (existingIdx > -1) {
              products[existingIdx] = {
                ...products[existingIdx],
                ...p,
                customisations: itemCustomisations.length > 0 ? itemCustomisations : (products[existingIdx].customisations || []),
                isBundle: !!p.isBundle,
                bundleSize: Number(p.bundleSize) || 0,
                url: `product.html?id=${p.id}`
              };
            }
          }
        });
      } catch (e) {
        console.error("Local storage products read failed:", e);
      }
    };

    // Dynamic image thumbnail switcher (main/thumbnail quality swap)
    const getThumbnailImageUrl = (src, thumbSrc) => {
      let out;
      if (thumbSrc) {
        out = thumbSrc;
      } else if (!src) {
        out = "";
      } else {
        const cleanSrc = src.split(',')[0].trim();
        out = cleanSrc.endsWith("-main.avif") ? cleanSrc.replace("-main.avif", "-thumb.avif") : cleanSrc;
      }
      return window.minaraVersionedImage ? window.minaraVersionedImage(out) : out;
    };


    // --- VISIBLE-FIRST THUMBNAIL LOADING -------------------------------------
    // Cards keep a 1x1 placeholder until an IntersectionObserver sees them enter
    // the viewport, so the first paint only fetches the photos a shopper can
    // actually see. Off-screen cards further down the page (and the ones scrolled
    // off to the right of the carousel) load when they come into view.
    const LAZY_IMG_PLACEHOLDER = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
    const lazyImageObservers = new WeakMap();

    const revealLazyImage = (img) => {
      const realSrc = img.getAttribute("data-src");
      if (!realSrc) return;
      img.removeAttribute("data-src");
      img.src = realSrc;
    };

    const observeVisibleProductImages = (root) => {
      if (!root) return;
      const previous = lazyImageObservers.get(root);
      if (previous) previous.disconnect();
      const images = Array.from(root.querySelectorAll("img.product-img[data-src]"));
      if (images.length === 0) {
        lazyImageObservers.delete(root);
        return;
      }
      if (!("IntersectionObserver" in window)) {
        images.forEach(revealLazyImage);
        return;
      }
      const observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          observer.unobserve(entry.target);
          revealLazyImage(entry.target);
        });
      }, { rootMargin: "100px 0px", threshold: 0.01 });
      images.forEach((img) => observer.observe(img));
      lazyImageObservers.set(root, observer);
    };

    // Render function
    const renderGrid = () => {
      const urlParams = new URLSearchParams(window.location.search);
      const genderFilter = urlParams.get('gender');
      const heading = document.querySelector('.catalog-title-header h1');
      if (heading) {
        if (genderFilter === 'men') {
          heading.textContent = "MEN'S FRAGRANCES";
          document.title = "Studio Extrait - Shop Men's Fragrances";
        } else if (genderFilter === 'women') {
          heading.textContent = "WOMEN'S FRAGRANCES";
          document.title = "Studio Extrait - Shop Women's Fragrances";
        } else if (genderFilter === 'gifts') {
          heading.textContent = "GIFTS & SETS";
          document.title = "Studio Extrait - Shop Gifts";
        } else {
          heading.textContent = "CATALOG";
          document.title = "Studio Extrait | Extrait De Parfum | South Africa";
        }
      }

      let activeProducts = products.filter(p => p.status === 'Active');

      // 1. Filter by Gender / Category Classification
      if (genderFilter === 'men') {
        activeProducts = activeProducts.filter(p => {
          const f = (p.flair || '').toLowerCase();
          const invF = (p.invisibleFlair || '').toLowerCase();
          return f === 'masculine' || f === 'unisex' || invF === 'men' || invF === 'unisex' || p.isBundle;
        });
      } else if (genderFilter === 'women') {
        activeProducts = activeProducts.filter(p => {
          const f = (p.flair || '').toLowerCase();
          const invF = (p.invisibleFlair || '').toLowerCase();
          return f === 'feminine' || f === 'unisex' || invF === 'women' || invF === 'unisex' || p.isBundle;
        });
      } else if (genderFilter === 'gifts') {
        const giftItems = [];
        activeProducts.forEach(p => {
          if (p.customisations && Array.isArray(p.customisations) && p.customisations.length > 0) {
            p.customisations.forEach((c, idx) => {
              const lbl = (c.label || '').toUpperCase().trim();
              if (lbl === 'STANDARD') return;

              const basePrice = Number(p.price) || 0;
              let finalPrice;
              if (c.price !== undefined && c.price !== null && c.price !== "") {
                // Official absolute price set by admin.
                finalPrice = Number(c.price);
              } else {
                let extra = 0;
                if (c.priceExtra !== undefined && c.priceExtra !== null) {
                  extra = Number(c.priceExtra);
                } else if (lbl.includes("PREMIUM")) {
                  extra = 145;
                } else if (lbl.includes("100ML") && basePrice <= 550) {
                  extra = 254;
                }
                finalPrice = basePrice + extra;
              }
              let rawName = p.name ? p.name.replace(/<br>/gi, ' ').replace(/\s+/g, ' ').trim() : "";
              let optSize = c.size || (lbl.includes("100ML") ? "100ml" : "50ml");

              giftItems.push({
                ...p,
                id: p.id,
                name: `${rawName} – ${lbl}`,
                nameShort: `${p.nameShort || rawName}`,
                price: finalPrice,
                // A customisation block carries an absolute price, so the product-level
                // sale must not be applied on top of it (it would strike the block price
                // and show the sale price instead of the block price).
                salePrice: null,
                basePrice: basePrice,
                priceExtra: (finalPrice - basePrice),
                giftSize: optSize,
                retailPrice: p.retailPrice ? (p.retailPrice + (finalPrice - basePrice)) : null,
                stock: (c.stock !== undefined && c.stock !== null && c.stock !== '') ? Number(c.stock) : p.stock,
                image: c.image || c.image_data || c.image_thumb || p.image,
                image_thumb: c.image_thumb || c.image || c.image_data || p.image_thumb || p.image,
                url: `product.html?id=${p.id}&customisation=${idx}`,
                isGiftItem: true,
                giftIndex: idx,
                giftLabel: lbl,
                isBundle: false
              });
            });
          }
          if (p.isBundle || (p.flair && p.flair.toLowerCase().includes('gift')) || (p.invisibleFlair && p.invisibleFlair.toLowerCase().includes('gift'))) {
            giftItems.push(p);
          }
        });
        activeProducts = giftItems;
      }

      // 2. Filter by search query if active
      const searchInput = document.getElementById("catalogSearchInput");
      const query = searchInput ? searchInput.value.trim() : "";

      // Reset any old searchMatchMessage fields
      products.forEach(p => delete p.searchMatchMessage);

      if (query) {
        let matchedIds = [];
        let matches = [];

        if (typeof window.findSearchMatchedProductIds === 'function') {
          matches = window.findSearchMatchedProductIds(query);
          matchedIds = matches.map(m => m.id);
        }

        // Locally scan current products list for name, ID, flair, or short name matches
        const cleanQuery = query.toLowerCase();
        products.forEach(p => {
          const normName = (p.name || "").toLowerCase();
          const normShort = (p.nameShort || "").toLowerCase();
          const normId = (p.id || "").toLowerCase();
          const normFlair = (p.flair || "").toLowerCase();

          if (normName.includes(cleanQuery) || normShort.includes(cleanQuery) || normId.includes(cleanQuery) || normFlair.includes(cleanQuery)) {
            const existingIdx = matches.findIndex(m => m.id === p.id);
            if (existingIdx === -1) {
              matchedIds.push(p.id);
              matches.push({ id: p.id, isDirect: true, popularMatch: null });
            } else {
              matches[existingIdx].isDirect = true;
              matches[existingIdx].popularMatch = null;
            }
          }
        });

        activeProducts = activeProducts.filter(p => matchedIds.includes(p.id) || p.isBundle);

        // Attach the closest match warning message to products we don't stock directly
        matches.forEach(m => {
          if (!m.isDirect && m.popularMatch) {
            const p = products.find(prod => prod.id === m.id);
            if (p) {
              p.searchMatchMessage = `<b>${m.popularMatch.brand.toUpperCase()} ${m.popularMatch.name.toUpperCase()}</b> IS IN OUR DATABASE BUT WE DO NOT STOCK IT.<br>HERE IS OUR CLOSEST SCENT MATCH:`;
            }
          }
        });
      }

      // 3. Extract the bundle product (hidden in the topup flow to reduce friction)
      const isTopupFlow = !!(document.body && document.body.classList.contains('topup'));
      const bundleProduct = isTopupFlow ? null : activeProducts.find(p => p.isBundle);
      let nonBundleProducts = activeProducts.filter(p => !p.isBundle);

      // Sort non-bundle products
      nonBundleProducts.sort((a, b) => {
        const hasA = a.sortOrder !== undefined && a.sortOrder !== null && a.sortOrder !== "";
        const hasB = b.sortOrder !== undefined && b.sortOrder !== null && b.sortOrder !== "";

        if (hasA && !hasB) return -1;
        if (!hasA && hasB) return 1;
        if (hasA && hasB) {
          const diff = Number(a.sortOrder) - Number(b.sortOrder);
          if (diff !== 0) return diff;
        }

        const nameA = (a.nameShort || a.name || "").toLowerCase();
        const nameB = (b.nameShort || b.name || "").toLowerCase();
        return nameA.localeCompare(nameB);
      });

      // Reconstruct active products list with the bundle product in the second slot
      if (bundleProduct) {
        activeProducts = [
          ...nonBundleProducts.slice(0, 1),
          bundleProduct,
          ...nonBundleProducts.slice(1)
        ];
      } else {
        activeProducts = nonBundleProducts;
      }

      grid.innerHTML = "";

      if (activeProducts.length === 0) {
        grid.innerHTML = `<div style="grid-column: 1 / -1; text-align: center; padding: 60px 0; font-family: 'Gotham Narrow Bold', sans-serif; font-size: 11px; font-weight: bold; letter-spacing: 1.5px; text-transform: uppercase; color: #777777;">NO FRAGRANCES FOUND</div>`;
        return;
      }

      activeProducts.forEach(p => {
        const item = document.createElement('div');

        if (p.searchMatchMessage) {
          const messageItem = document.createElement('div');
          messageItem.className = "search-match-message-card";
          messageItem.innerHTML = `
            <div class="search-match-message-text">
              ${p.searchMatchMessage}
            </div>
          `;
          grid.appendChild(messageItem);
        }

        item.className = "catalog-item";

        item.innerHTML = `
          <a class="product-link" style="text-decoration:none; color:inherit; display:flex; flex-direction:column; flex-grow:1;">
            <div class="product-box">
              <img class="product-img" loading="lazy" decoding="async" src="${LAZY_IMG_PLACEHOLDER}" alt="">
              <div class="product-flair product-flair-overlay" style="font-family: 'Gotham Narrow Bold', sans-serif; font-size: 8px; font-weight: bold; text-transform: uppercase; letter-spacing: 1.2px; padding: 3px 9px; border-radius: 999px; line-height: 1; flex-shrink: 0;"></div>
            </div>
            <div class="product-info" style="display: flex; flex-direction: column; flex-grow: 1;">
              <div class="product-flair-row" style="display:flex; align-items:center; justify-content:space-between; gap:6px;">
                <h3 class="product-title"></h3>
                <div class="product-flair" style="font-family: 'Gotham Narrow Bold', sans-serif; font-size: 8px; font-weight: bold; text-transform: uppercase; letter-spacing: 1.2px; padding: 3px 9px; border-radius: 999px; line-height: 1; flex-shrink: 0;"></div>
              </div>
              <div class="product-type" style="font-family: Georgia, serif; font-style: italic; font-size: 9px; opacity: 0.6; color: #555; text-transform: none; letter-spacing: 0.5px; margin-top: 1px; margin-bottom: 3px; display: none;"></div>
              <div class="product-inspired"></div>
              <div class="product-retail-price" style="display:none;"></div>
              <div class="product-reviews-row">
                <span class="product-stars">★★★★★</span>
                <span class="product-reviews-count"></span>
              </div>
              <div class="catalog-stock-status"></div>
            </div>
          </a>
          <div class="product-price-action-row">
            <div class="product-price-block"></div>
            <button class="add-to-cart-btn"></button>
          </div>
        `;

        // Both flair chips (beside the title on desktop, over the photo on mobile) are
        // filled here; CSS decides which one is visible (.has-flair toggles display).
        const hasFlair = !!(p.flairText && p.flairColor);
        item.querySelectorAll('.product-flair').forEach((flairEl) => {
          if (hasFlair) {
            flairEl.textContent = p.flairText;
            flairEl.style.background = 'color-mix(in srgb, ' + p.flairColor + ' 18%, transparent)';
            flairEl.style.color = p.flairColor;
            flairEl.style.opacity = '1';
            flairEl.style.width = 'fit-content';
            flairEl.classList.add('has-flair');
          } else {
            flairEl.classList.remove('has-flair');
          }
        });

        const titleEl = item.querySelector('.product-title');
        const inspiredEl = item.querySelector('.product-inspired');

        let rawName = p.name ? p.name.replace(/<br>/gi, ' ').replace(/\s+/g, ' ').trim() : "";
        // A product's OWN title lives in `nameShort`; `name` holds the designer scent it
        // is inspired by. That reference is normally written "Inspired by X", but the
        // admin product form lets an owner type just "YSL's Libre" there (their own name
        // goes in the short-name field), so a short name that DIFFERS from `name` also
        // makes this an inspired-by product. Without that rule the designer reference
        // became the card title, the real product name never showed and the retail price
        // dropped onto its own lonely line (fixed 2026-12-11).
        const shortName = p.nameShort ? String(p.nameShort).replace(/<br>/gi, ' ').replace(/\s+/g, ' ').trim() : "";
        const inspiredMatch = rawName.match(/^inspired\s+by\s+(.+)/i);
        const hasOwnTitle = !!rawName && !!shortName && shortName.toLowerCase() !== rawName.toLowerCase();
        // Bundles never carry an "inspired by" reference (the bundle name is its tagline).
        const isInspired = !p.isBundle && (!!inspiredMatch || hasOwnTitle || (p.id.startsWith("inspired-by-") || p.id.startsWith("profile-")));
        const retailVal = window.getRetailNumber ? window.getRetailNumber(p.retailPrice) : null;
        const retailRText = window.formatRetailLabel ? window.formatRetailLabel(p.retailPrice) : '';

        const formatBrandName = (brandName) => {
          if (!brandName) return "";
          return brandName.replace(/\w\S*/g, (txt) => {
            const lower = txt.toLowerCase();
            if (lower === 'jpg') return 'JPG';
            if (lower === 'le') return 'Le';
            return txt.charAt(0).toUpperCase() + txt.substr(1).toLowerCase();
          });
        };

        const typeEl = item.querySelector('.product-type');
        if (typeEl) {
          typeEl.textContent = p.isBundle ? "97% designer scent match" : "";
          typeEl.style.display = p.isBundle ? 'block' : 'none';
        }

        if (p.isGiftItem && p.giftLabel) {
          titleEl.textContent = shortName || rawName;
          titleEl.style.fontSize = "12px";
          titleEl.style.color = "#111111";
          titleEl.style.fontFamily = "'Gotham Narrow Bold', sans-serif";
          titleEl.style.fontWeight = "700";
          titleEl.style.display = 'block';
          titleEl.style.textTransform = "uppercase";
          titleEl.style.letterSpacing = "0.04em";
          titleEl.style.marginBottom = "2px";

          inspiredEl.innerHTML = `<span style="font-family:'Gotham Narrow Bold', sans-serif; font-size: 8px; font-weight: bold; color: #1106e8; letter-spacing: 0.8px; text-transform: uppercase; display: block; margin-bottom: 6px;">${p.giftLabel}</span>`;
          inspiredEl.style.display = 'block';
        } else if (isInspired) {
          const fragranceName = inspiredMatch ? inspiredMatch[1] : rawName;

          titleEl.textContent = shortName || rawName;
          titleEl.style.fontSize = "12px";
          titleEl.style.color = "#111111";
          titleEl.style.fontFamily = "'Gotham Narrow Bold', sans-serif";
          titleEl.style.fontWeight = "700";
          titleEl.style.display = 'block';
          titleEl.style.textTransform = "uppercase";
          titleEl.style.letterSpacing = "0.04em";
          titleEl.style.marginBottom = "2px";

          inspiredEl.innerHTML = `<span style="font-family:'Gotham Narrow Bold', sans-serif; font-size: 7px; font-weight: bold; color: #999999; letter-spacing: 1.2px; text-transform: uppercase; display: block; margin-bottom: 1px;">INSPIRED BY</span><i style="font-family:'Gotham Narrow Bold', sans-serif; font-style: italic; font-weight: 500; font-size: 9.5px; text-transform: uppercase; color: #444444; letter-spacing: 0.5px; display: block; margin-bottom: 6px;">${formatBrandName(fragranceName)}${retailVal ? ` <span class="hp-retail-price">${retailRText}</span>` : ''}</i>`;
          inspiredEl.style.display = 'block';
        } else {
          titleEl.textContent = (p.isBundle && !shortName) ? "PICK ANY 2 50ML" : (shortName || rawName);
          titleEl.style.fontSize = "12px";
          titleEl.style.color = "#111111";
          titleEl.style.fontFamily = "'Gotham Narrow Bold', sans-serif";
          titleEl.style.fontWeight = "700";
          titleEl.style.display = 'block';
          titleEl.style.textTransform = "uppercase";
          titleEl.style.letterSpacing = "0.04em";

          inspiredEl.innerHTML = "";
          inspiredEl.style.display = 'none';
        }

        const retailPriceEl = item.querySelector('.product-retail-price');
        if (retailPriceEl && !isInspired && p.retailPrice && window.getRetailNumber && window.getRetailNumber(p.retailPrice)) {
          retailPriceEl.textContent = `${p.isBundle ? 'Value ' : ''}${retailRText}`;
          retailPriceEl.style.display = 'block';
        }

        // Bind static URL
        item.querySelector('.product-link').href = p.url;

        // Image properties
        const img = item.querySelector('.product-img');
        const tSrc = getThumbnailImageUrl(p.image, p.image_thumb);
        if (tSrc) {
          img.setAttribute('data-src', tSrc);
          img.style.display = 'block';
        } else {
          img.style.display = 'none';
        }
        img.setAttribute('alt', shortName || rawName);
        const pBox = item.querySelector('.product-box');
        if (pBox && Number(p.stock) <= 2 && !p.isBundle) {
          const cardBadge = document.createElement('span');
          cardBadge.className = 'se-card-badge';
          cardBadge.textContent = Number(p.stock) <= 0 ? 'OUT OF STOCK' : `ONLY ${p.stock} LEFT`;
          pBox.classList.add('has-stock-badge');
          pBox.appendChild(cardBadge);
        }

        // Reviews & stars
        const reviewsCountEl = item.querySelector('.product-reviews-count');
        const starsEl = item.querySelector('.product-stars');
        const reviewsRowEl = item.querySelector('.product-reviews-row');

        const emptyStarsHTML = `
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#cea44c" stroke-width="1.5" style="margin-right: 2px;"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
        `.repeat(5);

        if (starsEl) {
          starsEl.innerHTML = emptyStarsHTML;
        }
        if (reviewsCountEl) {
          reviewsCountEl.textContent = '(0)';
        }
        if (reviewsRowEl) {
          reviewsRowEl.style.opacity = '0.35';
        }

        const cardReviews = allReviews.filter(r => r.productId === p.id);
        let totalRating = 0;
        let count = 0;
        cardReviews.forEach(r => {
          if (r.rating) {
            totalRating += Number(r.rating);
            count++;
          }
        });
        if (count > 0) {
          const avg = totalRating / count;
          const rounded = Math.round(avg);
          let starsHTML = "";
          for (let i = 1; i <= 5; i++) {
            if (i <= rounded) {
              starsHTML += `<svg width="13" height="13" viewBox="0 0 24 24" fill="#cea44c" stroke="#cea44c" stroke-width="1.5" style="margin-right: 2px;"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
            } else {
              starsHTML += `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#cea44c" stroke-width="1.5" style="margin-right: 2px;"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
            }
          }
          if (starsEl) {
            starsEl.innerHTML = starsHTML;
          }
          if (reviewsCountEl) {
            reviewsCountEl.textContent = `(${count})`;
          }
          if (reviewsRowEl) {
            reviewsRowEl.style.opacity = '1';
          }
        }

        // Price block
        const priceBlockEl = item.querySelector('.product-price-block');
        const hasDiscount = localStorage.getItem("minara_discount_5") === "active";
        const regularPrice = Number(p.price) || 0;
        const effectivePrice = typeof window.minaraEffectivePrice === 'function'
          ? window.minaraEffectivePrice(p)
          : ((Number(p.salePrice) > 0 && Number(p.salePrice) < regularPrice) ? Number(p.salePrice) : regularPrice);
        const hasSale = effectivePrice > 0 && effectivePrice < regularPrice;
        // 2nd-bottle price = the duo price minus this bottle (js/core/cart.js
        // minaraSecondBottlePrice): 2 x R465 = R749, so the 2nd R465 is R284 and a 2nd
        // R575 is R174. Quoting (duo - price) instead of (price - extraSaving) is what
        // keeps the ?topup=1 card honest now that the single prices are tiered.
        const perExtraBottle = typeof window.getTwoBottleDiscount === 'function' ? window.getTwoBottleDiscount() : 181;
        const secondBottlePrice = Math.max(0, Math.round(
          typeof window.minaraSecondBottlePrice === 'function'
            ? window.minaraSecondBottlePrice(p)
            : (window.getTwoBottleRule ? (Number(window.getTwoBottleRule().duoPrice) || 0) - effectivePrice : effectivePrice - perExtraBottle)
        ));
        const saleNowHtml = `<span class="sale-price sale-now">R${formatPrice(effectivePrice)}</span>`;
        const regularHtml = `<span class="sale-price">R${formatPrice(regularPrice)}</span>`;
        // On sale: the price the shopper pays sits on the LEFT in the saving blue and
        // the old regular price follows on the RIGHT, struck through, smaller and
        // top-aligned (owner request 2026-12-20).
        const wasHtml = `<span class="original-price">R${formatPrice(regularPrice)}</span>`;
        // "Sale price only" (Admin -> Sale display): the sale price in the saving blue
        // with a small chip next to it, and NO crossed-out regular price at all. The
        // chip is the limited/duo label the owner typed in the admin.
        const saleOnly = hasSale && String(p.saleDisplay || '').trim().toLowerCase() === 'only';
        const chipHtml = (saleOnly && p.saleBadge)
          ? `<span class="sale-chip">${window.escapeHTML ? window.escapeHTML(p.saleBadge) : p.saleBadge}</span>`
          : '';
        const salePairHtml = saleOnly ? `${saleNowHtml}${chipHtml}` : `${saleNowHtml}${wasHtml}`;
        if (!p.isBundle) {
          const normalHtml = hasSale ? salePairHtml : regularHtml;
          priceBlockEl.innerHTML = `
            <span class="js-price-empty" style="display:inline-flex;align-items:center;gap:8px;">${normalHtml}</span>
            <span class="sale-price js-bundle-price">R${formatPrice(secondBottlePrice)}</span>
            <span class="original-price js-bundle-was">R${formatPrice(effectivePrice)}</span>
          `;
        } else {
          priceBlockEl.innerHTML = hasSale
            ? salePairHtml
            : regularHtml;
        }

        // Add to bag button
        const btn = item.querySelector('.add-to-cart-btn');
        if (p.stock > 0) {
          if (p.isBundle) {
            btn.innerHTML = `
              <svg class="cart-icon" style="width: 12px; height: 12px;" viewBox="0 0 30 30" fill="none">
                <rect x="7" y="12" width="16" height="11" fill="none" stroke="currentColor" stroke-width="2"/>
                <path d="M10 12 V7 H20 V12" fill="none" stroke="currentColor" stroke-width="2"/>
              </svg>
              <span>CREATE BUNDLE</span>
            `;
            // The bundle button carries the longest label, so it gets the tighter
            // desktop box (catalog.css .add-to-cart-btn.bundle-btn) that keeps the
            // price + chip + button on one line inside a 5-column card.
            btn.classList.add('bundle-btn');
            btn.disabled = false;
            btn.style.opacity = "";
            btn.style.cursor = "pointer";
            btn.setAttribute('onclick', `window.location.href='${p.url}'`);
          } else if (p.isGiftItem) {
            btn.innerHTML = `
              <svg class="cart-icon" style="width: 12px; height: 12px;" viewBox="0 0 30 30" fill="none">
                <rect x="7" y="12" width="16" height="11" fill="none" stroke="currentColor" stroke-width="2"/>
                <path d="M10 12 V7 H20 V12" fill="none" stroke="currentColor" stroke-width="2"/>
              </svg>
              <span>ADD TO BAG</span>
            `;
            btn.disabled = false;
            btn.style.opacity = "";
            btn.style.cursor = "pointer";
            const safeLabel = (p.giftLabel || '').replace(/'/g, "\\'");
            const safeImg = (p.image || '').replace(/'/g, "\\'");
            const safeThumb = (p.image_thumb || '').replace(/'/g, "\\'");
            btn.setAttribute('onclick', `addToCart('${p.id}', '${p.giftSize || "50ml"}', null, '${safeLabel}', ${p.priceExtra || 0}, '${safeImg}', '${safeThumb}')`);
          } else {
            btn.innerHTML = `
              <svg class="cart-icon" style="width: 12px; height: 12px;" viewBox="0 0 30 30" fill="none">
                <rect x="7" y="12" width="16" height="11" fill="none" stroke="currentColor" stroke-width="2"/>
                <path d="M10 12 V7 H20 V12" fill="none" stroke="currentColor" stroke-width="2"/>
              </svg>
              <span>ADD TO BAG</span>
            `;
            btn.disabled = false;
            btn.style.opacity = "";
            btn.style.cursor = "";
            btn.setAttribute('onclick', `addToCart('${p.id}')`);
          }
        } else {
          const notifyName = String(p.nameShort || p.name || "").replace(/'/g, "\\'");
          const bell = window.minaraBellIcon ? window.minaraBellIcon(12) : "";
          btn.innerHTML = `${bell}<span>NOTIFY ME</span>`;
          btn.style.display = "inline-flex";
          btn.style.alignItems = "center";
          btn.style.justifyContent = "center";
          btn.style.gap = "6px";
          btn.disabled = false;
          btn.style.opacity = "";
          btn.style.cursor = "pointer";
          btn.setAttribute('onclick', `event.preventDefault();event.stopPropagation();window.openStockNotify('${p.id}', '${notifyName}')`);
        }

        const stockStatusEl = item.querySelector('.catalog-stock-status');
        if (stockStatusEl) {
          stockStatusEl.style.display = 'none';
        }

        grid.appendChild(item);
      });

      observeVisibleProductImages(grid);
    };

    // Sale price, live from Firestore. Admin -> Catalog & Inventory writes `salePrice`
    // to the product document the moment it is saved, while products.json only catches
    // up after the GitHub sync + deploy. A valid live sale (0 < salePrice < price) is
    // therefore applied to the card at once, and one that was emptied in the admin
    // (no live sale) is cleared again - but only when the live document carries the
    // same regular price, so a divergent/older Firestore copy can never wipe a sale
    // that came from products.json.
    const applyLiveSalePrice = (target, live) => {
      if (!target || !live) return false;
      const price = Number(target.price);
      if (!isFinite(price) || price <= 0) return false;
      const rawSale = live.salePrice;
      const liveSale = (rawSale !== undefined && rawSale !== null && isFinite(Number(rawSale)) && Number(rawSale) > 0 && Number(rawSale) < price) ? Number(rawSale) : null;
      const current = (target.salePrice !== undefined && target.salePrice !== null && isFinite(Number(target.salePrice)) && Number(target.salePrice) > 0) ? Number(target.salePrice) : null;
      // `saleDisplay` ("only" hides the crossed-out price) and `saleBadge` (the chip
      // text) travel with the sale. They are only overridden when the live document
      // actually carries them, so an older Firestore copy can never wipe a reviewed
      // products.json display mode.
      let displayChanged = false;
      if (typeof live.saleDisplay === 'string' && live.saleDisplay.trim() !== '' && String(live.saleDisplay).trim() !== String(target.saleDisplay || '').trim()) {
        target.saleDisplay = String(live.saleDisplay).trim();
        displayChanged = true;
      }
      if (typeof live.saleBadge === 'string' && live.saleBadge.trim() !== '' && String(live.saleBadge).trim() !== String(target.saleBadge || '').trim()) {
        target.saleBadge = String(live.saleBadge).trim();
        displayChanged = true;
      }
      if (liveSale !== null) {
        if (current === liveSale) return displayChanged;
        target.salePrice = liveSale;
        return true;
      }
      const livePrice = Number(live.price);
      const livePriceKnown = live.price !== undefined && live.price !== null && live.price !== '' && isFinite(livePrice) && livePrice > 0;
      if (current !== null && livePriceKnown && livePrice === price) {
        target.salePrice = null;
        return true;
      }
      return displayChanged;
    };

    // Firestore is the source of truth for stock (main + each customisation block).
    // Override the static/local stock with live values so admin changes appear for
    // every visitor immediately, without a redeploy.
    const applyLiveStock = async () => {
      if (!window.loadLiveProducts) return;
      const live = await window.loadLiveProducts();
      if (!live || !Array.isArray(live) || live.length === 0) return;
      const liveMap = {};
      live.forEach(l => { liveMap[l.id] = l; });
      let changed = false;
      products.forEach(p => {
        const l = liveMap[p.id];
        if (!l) return;
        if (l.stock !== undefined && l.stock !== null && l.stock !== '' && Number(l.stock) !== Number(p.stock)) {
          p.stock = Number(l.stock);
          changed = true;
        }
        if (applyLiveSalePrice(p, l)) changed = true;
        if (Array.isArray(l.customisations) && Array.isArray(p.customisations)) {
          for (let i = 0; i < p.customisations.length; i++) {
            const lc = l.customisations[i] || l.customisations.find(x => String(x.label || '') === String(p.customisations[i].label || ''));
            if (lc && lc.stock !== undefined && lc.stock !== null && lc.stock !== '' && Number(lc.stock) !== Number(p.customisations[i].stock)) {
              p.customisations[i].stock = Number(lc.stock);
              changed = true;
            }
          }
        }
      });
      // Cache-busting: give changed images a new URL so every visitor fetches the new
      // photo immediately (see window.minaraDecorateProductImages in header.js).
      if (window.minaraDecorateProductImages) {
        const beforeImgs = products.map(p => (p.image || '') + '|' + (p.image_thumb || '')).join('~');
        window.minaraDecorateProductImages(products);
        if (beforeImgs !== products.map(p => (p.image || '') + '|' + (p.image_thumb || '')).join('~')) changed = true;
      }
      if (changed) {
        try {
          const localProds = JSON.parse(localStorage.getItem("minara_products") || "[]");
          products.forEach(p => {
            const idx = localProds.findIndex(x => x.id === p.id);
            const stored = { ...p, syncStatus: "synced" };
            if (idx > -1) localProds[idx] = stored; else localProds.push(stored);
          });
          localStorage.setItem("minara_products", JSON.stringify(localProds));
        } catch (e) {}
        renderGrid();
      }
    };

    window.renderCatalogGrid = renderGrid;

    // Load local cache and render instantly
    loadLocalProducts();
    renderGrid();

    window.addEventListener('minara_stock_updated', () => {
      loadLocalProducts();
      renderGrid();
    });

    // 2. Fetch custom products from products.json in background
    setTimeout(async () => {
      try {
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Static products query timed out")), 10000)
        );
        const response = await Promise.race([
          fetch("products.json?t=" + Date.now()),
          timeoutPromise
        ]);

        if (!response.ok) {
          throw new Error(`Failed to load products.json: Status ${response.status}`);
        }

        const fetchedProds = await response.json();
        let updated = false;
        let firestoreProds = [];

        fetchedProds.forEach((data) => {
          const p = {
            id: data.id,
            nameShort: data.nameShort || "",
            name: window.escapeHTML(data.name),
            price: Number(data.price),
            salePrice: (data.salePrice !== undefined && data.salePrice !== null && String(data.salePrice).trim() !== "" && Number(data.salePrice) > 0) ? Number(data.salePrice) : null,
            saleDisplay: data.saleDisplay || "",
            saleBadge: data.saleBadge || "",
            retailPrice: (data.retailPrice !== undefined && data.retailPrice !== null && String(data.retailPrice).trim() !== "") ? data.retailPrice : null,
            stock: Number(data.stock),
            image: data.image,
            image_thumb: data.image_thumb || "",
            status: data.status,
            flair: data.flair || "",
            flairText: data.flairText || "",
            flairColor: data.flairColor || "",
            invisibleFlair: data.invisibleFlair || "",
            customisations: (data.customisations && Array.isArray(data.customisations)) ? data.customisations : [],
            isBundle: !!data.isBundle,
            bundleSize: Number(data.bundleSize) || 0,
            sortOrder: data.sortOrder !== undefined && data.sortOrder !== null ? Number(data.sortOrder) : null,
            url: `product.html?id=${data.id}`
          };
          firestoreProds.push(p);

          const existingIdx = products.findIndex(item => item.id === p.id);
          if (existingIdx > -1) {
            const current = products[existingIdx];
            if (
              current.nameShort !== p.nameShort ||
              current.name !== p.name ||
              current.price !== p.price ||
              current.salePrice !== p.salePrice ||
              current.saleDisplay !== p.saleDisplay ||
              current.saleBadge !== p.saleBadge ||
              current.retailPrice !== p.retailPrice ||
              current.stock !== p.stock ||
              current.image !== p.image ||
              current.image_thumb !== p.image_thumb ||
              current.status !== p.status ||
              current.flair !== p.flair ||
              current.flairText !== p.flairText ||
              current.flairColor !== p.flairColor ||
              current.invisibleFlair !== p.invisibleFlair ||
              JSON.stringify(current.customisations || []) !== JSON.stringify(p.customisations || []) ||
              current.isBundle !== p.isBundle ||
              current.bundleSize !== p.bundleSize ||
              current.sortOrder !== p.sortOrder
            ) {
              products[existingIdx] = p;
              updated = true;
            }
          } else {
            products.push(p);
            updated = true;
          }
        });

        // Update localStorage with the latest state
        try {
          const localProds = JSON.parse(localStorage.getItem("minara_products") || "[]");
          let localUpdated = false;
          firestoreProds.forEach(fp => {
            const idx = localProds.findIndex(lp => lp.id === fp.id);
            if (idx > -1) {
              localProds[idx] = { ...fp, syncStatus: "synced" };
              localUpdated = true;
            } else {
              localProds.push({ ...fp, syncStatus: "synced" });
              localUpdated = true;
            }
          });

          // Check if any product was deleted from repository but is still in local cache
          if (firestoreProds.length > 0) {
            const cleanedLocalProds = localProds.filter(lp => {
              if (lp.syncStatus === 'pending') return true;
              const existsInFirestore = firestoreProds.some(fp => fp.id === lp.id);
              if (!existsInFirestore) {
                localUpdated = true;
                return false;
              }
              return true;
            });

            if (localUpdated) {
              localStorage.setItem("minara_products", JSON.stringify(cleanedLocalProds));

              products = cleanedLocalProds.map(lp => ({
                ...lp,
                url: `product.html?id=${lp.id}`
              }));
              updated = true;
            }
          } else if (localUpdated) {
            localStorage.setItem("minara_products", JSON.stringify(localProds));
          }
        } catch (err) {
          console.error("Failed to sync products back to local storage cache:", err);
        }

        if (updated) {
          renderGrid();
        }
      } catch (dbErr) {
        console.error("products.json background load failed:", dbErr);
      }

      // Firestore is the authoritative source for stock — override the static value
      await applyLiveStock();
    }, 0);

    window.addEventListener("minaraDiscountActivated", () => {
      renderGrid();
    });

    // Inline Search event bindings & Keyboard adjustments
    const searchBtn = document.getElementById("catalogPageSearchBtn");
    const searchInputWrap = document.getElementById("catalogSearchInputWrap");
    const searchInput = document.getElementById("catalogSearchInput");

    if (searchBtn && searchInputWrap && searchInput) {
      searchBtn.onclick = (e) => {
        e.preventDefault();
        searchBtn.style.display = "none";
        searchInputWrap.style.display = "flex";
        searchInput.focus();
      };

      const clearSearch = document.getElementById("clearCatalogSearch");
      if (clearSearch) {
        clearSearch.onclick = () => {
          searchInput.value = "";
          searchInputWrap.style.display = "none";
          searchBtn.style.display = "inline-flex";
          renderGrid();
        };
      }

      searchInput.oninput = () => {
        renderGrid();
      };

      const updateKeyboardState = () => {
        if (window.visualViewport) {
          const vv = window.visualViewport;
          const keyboardHeight = window.innerHeight - vv.height;
          const isKeyboard = keyboardHeight > 150 && document.activeElement === searchInput;

          if (isKeyboard) {
            document.body.classList.add("keyboard-open");
            const header = document.querySelector("header");
            if (header) {
              header.style.display = "none";
            }
          } else {
            document.body.classList.remove("keyboard-open");
            const header = document.querySelector("header");
            if (header) {
              header.style.display = "";
            }
          }
        }
      };

      if (window.visualViewport) {
        window.visualViewport.addEventListener("resize", updateKeyboardState);
        window.visualViewport.addEventListener("scroll", updateKeyboardState);
      }

      searchInput.addEventListener("focus", () => setTimeout(updateKeyboardState, 100));
      searchInput.addEventListener("blur", () => setTimeout(updateKeyboardState, 100));
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initCatalog);
  } else {
    initCatalog();
  }
})();
