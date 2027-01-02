/**
 * Studio Extrait - Home Products Controller
 * Handles Best Sellers & Second Products grid rendering, reviews integration,
 * local storage caching, discount pricing, and dynamic products.json synchronization.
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

  async function initHomeProducts() {
    const formatPrice = window.formatPrice || (val => {
      if (val === undefined || val === null || isNaN(val)) return "0";
      return Math.round(Number(val)).toString();
    });

    const formatRetailPrice = val => {
      if (val === undefined || val === null || isNaN(val)) return "0";
      const cleanVal = Math.round(Number(val)).toString();
      return cleanVal.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    };

    const grids = document.querySelectorAll('.home-products-list');
    if (!grids || grids.length === 0) return;

    // Default products list starting empty to load purely dynamic products
    let products = [];
    let allReviews = [];

    // Fetch reviews from reviews.json once in a non-blocking background task
    const loadStaticReviews = async () => {
      try {
        const res = await fetch("reviews.json");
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

      // Trigger a re-render once reviews are fetched to apply ratings
      renderGrid();
    };

    // Trigger reviews load asynchronously without blocking local render
    loadStaticReviews();

    // 1. Fetch custom products from local storage
    const loadLocalProducts = () => {
      try {
        const localProds = JSON.parse(localStorage.getItem("minara_products") || "[]");
        localProds.forEach(p => {
          if (!products.some(item => item.id === p.id)) {
            products.push({
              id: p.id,
              nameShort: p.nameShort || "",
              name: p.name,
              price: p.price,
              salePrice: (p.salePrice !== undefined && p.salePrice !== null && Number(p.salePrice) > 0) ? Number(p.salePrice) : null,
              saleDisplay: p.saleDisplay || "",
              saleBadge: p.saleBadge || "",
              retailPrice: p.retailPrice || null,
              stock: p.stock,
              image: p.image,
              image_thumb: p.image_thumb || "",
              status: p.status,
              flair: p.flair || "",
              flairText: p.flairText || "",
              flairColor: p.flairColor || "",
              customisations: (p.customisations && Array.isArray(p.customisations)) ? p.customisations : [],
              isBundle: !!p.isBundle,
              bundleSize: Number(p.bundleSize) || 0,
              sortOrder: p.sortOrder !== undefined && p.sortOrder !== null ? Number(p.sortOrder) : null,
              url: `product.html?id=${p.id}`
            });
          } else {
            // Keep current local storage stock/values if already there
            const existingIdx = products.findIndex(item => item.id === p.id);
            if (existingIdx > -1) {
              products[existingIdx] = {
                ...products[existingIdx],
                id: p.id,
                nameShort: p.nameShort || "",
                name: p.name,
                price: p.price,
                salePrice: (p.salePrice !== undefined && p.salePrice !== null && Number(p.salePrice) > 0) ? Number(p.salePrice) : null,
                saleDisplay: p.saleDisplay || "",
                saleBadge: p.saleBadge || "",
                retailPrice: p.retailPrice || null,
                stock: p.stock,
                image: p.image,
                image_thumb: p.image_thumb || "",
                status: p.status,
                flair: p.flair || "",
                flairText: p.flairText || "",
                flairColor: p.flairColor || "",
                isBundle: !!p.isBundle,
                bundleSize: Number(p.bundleSize) || 0,
                sortOrder: p.sortOrder !== undefined && p.sortOrder !== null ? Number(p.sortOrder) : null,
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

    // Lazy load & unload manager for product sections
    let topGridHtml = "";
    let secondGridHtml = "";
    let topGridLoaded = false;
    let secondGridLoaded = false;
    let topSectionIntersecting = false;
    let secondSectionIntersecting = false;

    const topSection = document.querySelector('.home-products-section');
    const secondSection = document.querySelector('.second-products-outer-wrap');
    const topGrid = document.querySelector('.home-products-list:not(.second-products-list)');
    const secondGrid = document.querySelector('.home-products-list.second-products-list');

    // -----------------------------------------------------------------
    // Desktop product carousel (5 cards per view + prev/next arrows).
    // The homepage grids render EVERY active product. On desktop those used
    // to wrap onto a second row below the fold; now the extra cards live
    // off-screen and the arrows page through them. Mobile already swipes
    // horizontally, so the arrows stay hidden under 900px (see home.css).
    // -----------------------------------------------------------------
    const MAX_CARDS_PER_VIEW = 5;
    const carouselStates = [];

    const scrollCarousel = (grid, dir) => {
      const card = grid.querySelector('.home-product-card');
      if (!card) return;
      const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
      const perView = window.matchMedia('(max-width: 900px)').matches
        ? 1
        : MAX_CARDS_PER_VIEW;
      const step = (card.getBoundingClientRect().width + gap) * perView;
      grid.scrollBy({ left: step * dir, behavior: 'smooth' });
    };

    const ensureCarouselShell = (grid) => {
      if (!grid) return null;
      let state = carouselStates.find(s => s.grid === grid);
      if (state) return state;

      // Move the grid inside a positioned wrapper so the arrows can sit in
      // the 35px gutters the desktop layout already leaves on each side.
      const wrap = document.createElement('div');
      wrap.className = 'home-products-carousel';
      grid.parentNode.insertBefore(wrap, grid);
      wrap.appendChild(grid);

      const makeArrow = (dir) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `hp-carousel-arrow hp-carousel-arrow-${dir > 0 ? 'next' : 'prev'}`;
        btn.setAttribute('aria-label', dir > 0 ? 'Show more products' : 'Show previous products');
        btn.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="${dir > 0 ? '9 5 16 12 9 19' : '15 5 8 12 15 19'}"></polyline></svg>`;
        btn.addEventListener('click', () => scrollCarousel(grid, dir));
        return btn;
      };

      const prev = makeArrow(-1);
      const next = makeArrow(1);
      wrap.appendChild(prev);
      wrap.appendChild(next);

      grid.addEventListener('scroll', () => updateCarouselArrows(grid), { passive: true });

      state = { grid, wrap, prev, next };
      carouselStates.push(state);
      return state;
    };

    const updateCarouselArrows = (grid) => {
      const state = ensureCarouselShell(grid);
      if (!state) return;

      const isMobile = window.matchMedia('(max-width: 900px)').matches;
      const cardCount = grid.querySelectorAll('.home-product-card').length;
      const maxScroll = grid.scrollWidth - grid.clientWidth;
      const overflow = !isMobile && cardCount > MAX_CARDS_PER_VIEW && maxScroll > 2;

      state.wrap.classList.toggle('has-overflow', overflow);

      if (!overflow) {
        [state.prev, state.next].forEach(btn => {
          btn.classList.remove('is-hidden');
          btn.tabIndex = 0;
          btn.removeAttribute('aria-hidden');
        });
        return;
      }

      const atStart = grid.scrollLeft <= 2;
      const atEnd = grid.scrollLeft >= maxScroll - 2;

      const applyArrowState = (btn, hidden) => {
        btn.classList.toggle('is-hidden', hidden);
        btn.tabIndex = hidden ? -1 : 0;
        if (hidden) btn.setAttribute('aria-hidden', 'true');
        else btn.removeAttribute('aria-hidden');
      };

      applyArrowState(state.prev, atStart);
      applyArrowState(state.next, atEnd);
    };

    const refreshCarousels = () => {
      updateCarouselArrows(topGrid);
      updateCarouselArrows(secondGrid);
    };

    const mountTopGrid = () => {
      if (!topGrid || !topGridHtml) return;
      topGrid.innerHTML = topGridHtml;
      observeVisibleProductImages(topGrid);
      topGrid.style.minHeight = '';
      topGridLoaded = true;
      updateCarouselArrows(topGrid);
      if (typeof window.updateLogoPosition === 'function') window.updateLogoPosition();
    };

    const unmountTopGrid = () => {
      if (!topGrid || !topGridLoaded) return;
      if (topGrid.offsetHeight > 0) {
        topGrid.style.minHeight = topGrid.offsetHeight + 'px';
      }
      topGrid.innerHTML = '';
      observeVisibleProductImages(topGrid);
      topGridLoaded = false;
      updateCarouselArrows(topGrid);
      if (typeof window.updateLogoPosition === 'function') window.updateLogoPosition();
    };

    const mountSecondGrid = () => {
      if (!secondGrid || !secondGridHtml) return;
      secondGrid.innerHTML = secondGridHtml;
      observeVisibleProductImages(secondGrid);
      secondGrid.style.minHeight = '';
      secondGridLoaded = true;
      updateCarouselArrows(secondGrid);
      if (typeof window.updateLogoPosition === 'function') window.updateLogoPosition();
    };

    const unmountSecondGrid = () => {
      if (!secondGrid || !secondGridLoaded) return;
      if (secondGrid.offsetHeight > 0) {
        secondGrid.style.minHeight = secondGrid.offsetHeight + 'px';
      }
      secondGrid.innerHTML = '';
      observeVisibleProductImages(secondGrid);
      secondGridLoaded = false;
      updateCarouselArrows(secondGrid);
      if (typeof window.updateLogoPosition === 'function') window.updateLogoPosition();
    };

    let productObserver = null;
    if ('IntersectionObserver' in window) {
      productObserver = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
          if (entry.target === topSection) {
            topSectionIntersecting = entry.isIntersecting;
            if (topSectionIntersecting) {
              mountTopGrid();
            } else {
              unmountTopGrid();
            }
          } else if (entry.target === secondSection) {
            secondSectionIntersecting = entry.isIntersecting;
            if (secondSectionIntersecting) {
              mountSecondGrid();
            } else {
              unmountSecondGrid();
            }
          }
        });
      }, {
        rootMargin: '250px 0px 250px 0px',
        threshold: 0
      });

      if (topSection) productObserver.observe(topSection);
      if (secondSection) productObserver.observe(secondSection);
    }

    // Render function
    const renderGrid = () => {
      if (!topGrid && !secondGrid) return;

      let activeProducts = products.filter(p => p.status === 'Active');
      activeProducts.sort((a, b) => {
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

      const isMobile = window.matchMedia("(max-width: 900px)").matches;
      const hasDiscount = localStorage.getItem("minara_discount_5") === "active";

      // Pre-compute review summaries into O(1) map for zero-lag rendering
      const reviewStatsMap = {};
      if (allReviews && allReviews.length > 0) {
        allReviews.forEach(r => {
          if (r.productId && r.rating) {
            if (!reviewStatsMap[r.productId]) reviewStatsMap[r.productId] = { total: 0, count: 0 };
            reviewStatsMap[r.productId].total += Number(r.rating);
            reviewStatsMap[r.productId].count++;
          }
        });
      }

      const formatBrandName = (brandName) => {
        if (!brandName) return "";
        return brandName.replace(/\w\S*/g, (txt) => {
          const lower = txt.toLowerCase();
          if (lower === 'jpg') return 'JPG';
          if (lower === 'le') return 'Le';
          return txt.charAt(0).toUpperCase() + txt.substr(1).toLowerCase();
        });
      };

      const buildCardHtml = (p) => {
        const rawName = p.name ? p.name.replace(/<br>/gi, ' ').replace(/\s+/g, ' ').trim() : "";
        const tSrc = getThumbnailImageUrl(p.image, p.image_thumb);
        // A product's OWN title lives in `nameShort`; `name` holds the designer scent it
        // is inspired by. The admin product form lets an owner type just "YSL's Libre"
        // there (no "Inspired by" prefix), so a short name that DIFFERS from `name` is
        // also an inspired-by product - otherwise the designer reference became the card
        // title and the real product name never appeared (fixed 2026-12-11).
        const shortName = p.nameShort ? String(p.nameShort).replace(/<br>/gi, ' ').replace(/\s+/g, ' ').trim() : "";
        const inspiredMatch = rawName.match(/^inspired\s+by\s+(.+)/i);
        const hasOwnTitle = !!rawName && !!shortName && shortName.toLowerCase() !== rawName.toLowerCase();
        // Bundles never carry an "inspired by" reference (the bundle name is its tagline).
        const isInspired = !p.isBundle && (!!inspiredMatch || hasOwnTitle || (p.id.startsWith("inspired-by-") || p.id.startsWith("profile-")));

        const retailVal = window.getRetailNumber ? window.getRetailNumber(p.retailPrice) : null;
        const retailLabelText = window.formatRetailLabel ? window.formatRetailLabel(p.retailPrice) : '';
        const retailInline = retailVal && !p.isBundle ? ` <span class="hp-retail-price">${retailLabelText}</span>` : '';
        let inspiredHtml = '';
        let titleText = shortName || rawName;
        if (isInspired) {
          const fragranceName = inspiredMatch ? inspiredMatch[1] : rawName;
          titleText = shortName || rawName;
          inspiredHtml = `<span style="font-family:'Gotham Narrow Bold', sans-serif; font-size: 7px; font-weight: bold; color: #999999; letter-spacing: 1.2px; text-transform: uppercase; display: block; margin-bottom: 1px;">INSPIRED BY</span><i style="font-family:'Gotham Narrow Bold', sans-serif; font-style: italic; font-weight: 500; font-size: 9.5px; text-transform: uppercase; color: #444444; letter-spacing: 0.5px; display: block; margin-bottom: 6px;">${formatBrandName(fragranceName)}${retailInline}</i>`;
        } else if (p.isBundle && !shortName) { titleText = 'PICK ANY 2 50ML'; }

        let starsHtml = '';
        let reviewsCountText = '(0)';
        let reviewsOpacity = '0.35';
        const rStat = reviewStatsMap[p.id];
        if (rStat && rStat.count > 0) {
          const avg = rStat.total / rStat.count;
          const rounded = Math.round(avg);
          reviewsCountText = `(${rStat.count})`;
          reviewsOpacity = '1';
          for (let i = 1; i <= 5; i++) {
            if (i <= rounded) {
              starsHtml += `<svg width="13" height="13" viewBox="0 0 24 24" fill="#cea44c" stroke="#cea44c" stroke-width="1.5" style="margin-right: 2px;"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
            } else {
              starsHtml += `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#cea44c" stroke-width="1.5" style="margin-right: 2px;"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
            }
          }
        } else {
          starsHtml = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#cea44c" stroke-width="1.5" style="margin-right: 2px;"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`.repeat(5);
        }

        let typeText = p.isBundle ? '97% designer scent match' : '';
        // (retailVal computed above; retail anchor shown inline for singles / Value for bundles)
        const retailHtml = (retailVal && !isInspired) ? `<div class="hp-retail-price" style="display:block; margin-left:0; margin-top:1px;">${p.isBundle ? 'Value ' : ''}${retailLabelText}</div>` : '';
        // The scent bubble rides on the photo's bottom-right corner (the same placement as the
        // catalog cards on mobile) instead of beside the title, where it squeezed the product
        // name and, on the bundle, cut its title off on narrow screens.
        const hasStockBadge = (p.stock <= 2 && !p.isBundle);
        const flairHtml = (p.flairText && p.flairColor) ? `<span class="hp-flair hp-flair-overlay" style="background:color-mix(in srgb, ${p.flairColor} 18%, transparent); color:${p.flairColor}; font-family:'Gotham Narrow Bold', sans-serif; font-size:8px; font-weight:bold; text-transform:uppercase; letter-spacing:0.8px; padding:3px 9px; border-radius:999px; display:inline-flex; align-items:center; line-height:1; flex-shrink:0;">${window.escapeHTML(p.flairText)}</span>` : '';
        let priceHtml = '';
        const regularPrice = Number(p.price) || 0;
        const effectivePrice = typeof window.minaraEffectivePrice === 'function'
          ? window.minaraEffectivePrice(p)
          : ((Number(p.salePrice) > 0 && Number(p.salePrice) < regularPrice) ? Number(p.salePrice) : regularPrice);
        const hasSale = effectivePrice > 0 && effectivePrice < regularPrice;
        // 2nd-bottle price = duo price - this bottle (js/core/cart.js
        // minaraSecondBottlePrice): 2 x R465 = R749, so the 2nd R465 is R284 and a 2nd
        // R575 is R174.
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
        // "Sale price only" (Admin -> Sale display): sale price in the saving blue plus
        // the LIMITED/DUO chip next to it, with NO crossed-out regular price.
        const saleOnly = hasSale && String(p.saleDisplay || '').trim().toLowerCase() === 'only';
        const chipHtml = (saleOnly && p.saleBadge)
          ? `<span class="sale-chip">${window.escapeHTML ? window.escapeHTML(p.saleBadge) : p.saleBadge}</span>`
          : '';
        const salePairHtml = saleOnly ? `${saleNowHtml}${chipHtml}` : `${saleNowHtml}${wasHtml}`;
        if (!p.isBundle) {
          const normalHtml = hasSale ? salePairHtml : regularHtml;
          priceHtml = `<span class="js-price-empty" style="display:inline-flex;align-items:center;gap:8px;">${normalHtml}</span><span class="sale-price js-bundle-price">R${formatPrice(secondBottlePrice)}</span><span class="original-price js-bundle-was">R${formatPrice(effectivePrice)}</span>`;
        } else {
          priceHtml = hasSale
            ? salePairHtml
            : regularHtml;
        }

        let btnHtml = '';
        if (p.stock > 0) {
          if (p.isBundle) {
            btnHtml = `<button class="add-to-cart bundle-btn" onclick="window.location.href='${p.url}'"><svg class="cart-icon" style="width: 12px; height: 12px;" viewBox="0 0 30 30" fill="none"><rect x="7" y="12" width="16" height="11" fill="none" stroke="currentColor" stroke-width="2"/><path d="M10 12 V7 H20 V12" fill="none" stroke="currentColor" stroke-width="2"/></svg><span>CREATE BUNDLE</span></button>`;
          } else {
            btnHtml = `<button class="add-to-cart" onclick="addToCart('${p.id}')"><svg class="cart-icon" style="width: 12px; height: 12px;" viewBox="0 0 30 30" fill="none"><rect x="7" y="12" width="16" height="11" fill="none" stroke="currentColor" stroke-width="2"/><path d="M10 12 V7 H20 V12" fill="none" stroke="currentColor" stroke-width="2"/></svg><span>ADD TO BAG</span></button>`;
          }
        } else {
          const notifyName = (window.escapeHTML ? window.escapeHTML(titleText) : String(titleText || "")).replace(/'/g, "&#039;");
          const bell = window.minaraBellIcon ? window.minaraBellIcon(12) : "";
          btnHtml = `<button class="add-to-cart notify-me-btn" onclick="event.preventDefault();event.stopPropagation();window.openStockNotify('${p.id}','${notifyName}')" style="display:inline-flex;align-items:center;justify-content:center;gap:6px;">${bell}<span>NOTIFY ME</span></button>`;
        }

        return `
          <div class="home-product-card">
            <a href="${p.url}" class="product-link-anchor" style="text-decoration:none; color:inherit; display:block;">
              <div class="hp-box${hasStockBadge ? ' has-stock-badge' : ''}">
                ${tSrc ? `<img class="product-img" loading="lazy" decoding="async" src="${LAZY_IMG_PLACEHOLDER}" data-src="${tSrc}" alt="${window.escapeHTML ? window.escapeHTML(shortName || rawName) : (shortName || rawName)}">` : ''}
                ${hasStockBadge ? `<span class="se-card-badge">${p.stock <= 0 ? 'OUT OF STOCK' : `ONLY ${p.stock} LEFT`}</span>` : ''}
                ${flairHtml}
              </div>
            </a>
            <div class="hp-info">
              <a href="${p.url}" class="product-link-anchor-2" style="text-decoration:none; color:inherit; display:block;">
                <div class="hp-title-row" style="display:flex; align-items:center; justify-content:space-between; gap:6px; margin-bottom:2px;">
                  <h3 class="hp-title" style="font-size:12px; color:#111; font-family:'Gotham Narrow Bold', sans-serif; font-weight:700; display:block; text-transform:uppercase; letter-spacing:0.04em; margin-bottom:0;">${titleText}</h3>
                </div>
                ${typeText ? `<div class="hp-type" style="font-family: Georgia, serif; font-style: italic; font-size: 9px; opacity: 0.6; color: #555; letter-spacing: 0.5px; margin-top: 1px; margin-bottom: 3px; display: block;">${typeText}</div>` : ''}
                ${inspiredHtml ? `<div class="hp-inspired">${inspiredHtml}</div>` : ''}
                ${retailHtml}
                <div class="hp-reviews-row" style="opacity: ${reviewsOpacity}; margin-top: 4px;">
                  <span class="hp-stars">${starsHtml}</span>
                  <span class="hp-reviews-count">${reviewsCountText}</span>
                </div>
              </a>
              <div class="hp-price-action-row">
                <div class="hp-price-block">${priceHtml}</div>
                ${btnHtml}
              </div>
            </div>
          </div>
        `;
      };

      const viewMoreCardHtml = `
        <div class="home-product-card mobile-view-more-card">
          <a href="catalog.html" style="text-decoration:none; color:inherit; display:block;">
            <div class="hp-box">
              <span style="font-family: 'Gotham Narrow Bold', sans-serif; font-size: 11px; font-weight: 900; letter-spacing: 2.2px; text-transform: uppercase; color: #ffffff; line-height: 1.4;">VIEW FULL CATALOG</span>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="5" y1="12" x2="19" y2="12"></line>
                <polyline points="12 5 19 12 12 19"></polyline>
              </svg>
            </div>
          </a>
        </div>
      `;

      // Generate Top Grid HTML string (no "awaiting reveal" placeholders)
      let topHtml = activeProducts.map(buildCardHtml).join('');
      if (isMobile) topHtml += viewMoreCardHtml;
      topGridHtml = topHtml;

      // Generate Second Grid HTML string
      const secondProducts = activeProducts.length > 3 ? [...activeProducts].reverse() : activeProducts;
      let secondHtml = secondProducts.map(buildCardHtml).join('');
      if (isMobile) secondHtml += viewMoreCardHtml;
      secondGridHtml = secondHtml;

      // Apply HTML based on visibility
      if (!productObserver) {
        if (topGrid) { topGrid.innerHTML = topGridHtml; observeVisibleProductImages(topGrid); }
        if (secondGrid) { secondGrid.innerHTML = secondGridHtml; observeVisibleProductImages(secondGrid); }
        updateCarouselArrows(topGrid);
        updateCarouselArrows(secondGrid);
      } else {
        if (topSection) {
          const rect = topSection.getBoundingClientRect();
          const inViewport = rect.top <= window.innerHeight + 300 && rect.bottom >= -300;
          if (inViewport || topSectionIntersecting) {
            mountTopGrid();
          } else {
            unmountTopGrid();
          }
        }

        if (secondSection) {
          const rectSec = secondSection.getBoundingClientRect();
          const inViewportSec = rectSec.top <= window.innerHeight + 300 && rectSec.bottom >= -300;
          if (inViewportSec || secondSectionIntersecting) {
            mountSecondGrid();
          } else {
            unmountSecondGrid();
          }
        }
      }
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
      // text) travel with the sale. Only overridden when the live document actually
      // carries them, so an older Firestore copy can never wipe a reviewed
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

    window.renderHomeProducts = renderGrid;

    // Skeleton placeholders: reserve the product-card area during the very first load
    // so content below doesn't jump up while products.json / Firestore is still being
    // fetched. The real cards replace the skeletons the moment they render.
    const renderSkeletons = () => {
      if (products.length > 0) return;
      const sk = (grid) => {
        if (!grid || grid.children.length > 0) return;
        let html = '';
        for (let i = 0; i < 5; i++) {
          html += `
            <div class="home-product-card skel-card" aria-hidden="true">
              <div class="hp-box"></div>
              <div class="hp-info skel-info">
                <div class="skel-line w60"></div>
                <div class="skel-line w85"></div>
                <div class="skel-line w40"></div>
              </div>
            </div>`;
        }
        grid.innerHTML = html;
      };
      sk(topGrid);
      sk(secondGrid);
      refreshCarousels();
    };

    // Load local cache and render instantly!
    loadLocalProducts();
    renderGrid();
    renderSkeletons();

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
              products[existingIdx] = {
                ...current,
                nameShort: p.nameShort,
                name: p.name,
                price: p.price,
                salePrice: p.salePrice,
                saleDisplay: p.saleDisplay,
                saleBadge: p.saleBadge,
                retailPrice: p.retailPrice,
                stock: p.stock,
                image: p.image,
                image_thumb: p.image_thumb,
                status: p.status,
                flair: p.flair,
                flairText: p.flairText,
                flairColor: p.flairColor,
                invisibleFlair: p.invisibleFlair,
                customisations: p.customisations,
                isBundle: p.isBundle,
                bundleSize: p.bundleSize,
                sortOrder: p.sortOrder
              };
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

          // Remove products deleted from repository but lingering in cache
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

              products = [];
              cleanedLocalProds.forEach(p => {
                products.push({
                  id: p.id,
                  nameShort: p.nameShort || "",
                  name: p.name,
                  price: p.price,
                  // The sale price MUST survive this rebuild: dropping it here is what
                  // made a card show the regular price on the homepage while the catalog
                  // page (which keeps the whole cached row) showed the sale correctly.
                  salePrice: (p.salePrice !== undefined && p.salePrice !== null && Number(p.salePrice) > 0) ? Number(p.salePrice) : null,
                  // The sale DISPLAY MODE + chip text must survive this rebuild too - the
                  // 2026-12-20 bug was exactly this mapping dropping salePrice.
                  saleDisplay: p.saleDisplay || "",
                  saleBadge: p.saleBadge || "",
                  retailPrice: p.retailPrice || null,
                  stock: p.stock,
                  image: p.image,
                  image_thumb: p.image_thumb || "",
                  status: p.status,
                  flair: p.flair || "",
                  flairText: p.flairText || "",
                  flairColor: p.flairColor || "",
                  invisibleFlair: p.invisibleFlair || "",
                  customisations: (p.customisations && Array.isArray(p.customisations)) ? p.customisations : [],
                  isBundle: !!p.isBundle,
                  bundleSize: Number(p.bundleSize) || 0,
                  sortOrder: p.sortOrder !== undefined && p.sortOrder !== null ? Number(p.sortOrder) : null,
                  url: `product.html?id=${p.id}`
                });
              });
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

    let lastWasMobile = window.matchMedia("(max-width: 900px)").matches;
    let carouselResizeTimer = null;
    window.addEventListener("resize", () => {
      const isMobile = window.matchMedia("(max-width: 900px)").matches;
      if (isMobile !== lastWasMobile) {
        lastWasMobile = isMobile;
        renderGrid();
      }
      // Card widths are percentage-based, so a width change moves the scroll
      // limits: re-check which arrows should be visible.
      clearTimeout(carouselResizeTimer);
      carouselResizeTimer = setTimeout(refreshCarousels, 150);
    });

    // Fonts / late layout can change the scroll width once everything settles.
    if (document.readyState === "complete") {
      setTimeout(refreshCarousels, 0);
    } else {
      window.addEventListener("load", () => setTimeout(refreshCarousels, 0));
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initHomeProducts);
  } else {
    initHomeProducts();
  }
})();
