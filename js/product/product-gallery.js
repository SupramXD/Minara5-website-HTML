// Studio Extrait - Product Gallery & Touch Slider Module

(function() {
  let currentSlideIndex = 0;
  let lastTouchSwipeAt = 0;

  // ---------- HOVER CLOSE-UP: AMAZON-STYLE POPUP (DESKTOP POINTERS ONLY) ----------
  // Hovering a gallery photo shows a square "lens" over the image and opens a floating
  // close-up panel beside it (never scales the photo in place). Styles live in
  // css/product/product-layout.css - keep ZOOM_SCALE in step with that file's docs.
  const ZOOM_SCALE = 2.4;
  const ZOOM_POPUP_ID = "galleryZoomPopup";

  let zoomPopupEl = null;
  let zoomPopupImg = null;
  let zoomActive = null; // { slide, baseImg, lens, lastEvent }

  function supportsHoverZoom() {
    return !!(window.matchMedia && window.matchMedia("(hover: hover) and (pointer: fine)").matches) &&
      window.innerWidth > 900;
  }

  function stripQuery(src) {
    return String(src || "").split("?")[0].split("#")[0].trim();
  }

  // Only the product's main photo has a higher-resolution copy (`image_zoom`, up to
  // 2400px, produced by the admin upload). Every other slide (a customisation photo or
  // an extra gallery shot) zooms itself, so a close-up can never show the wrong bottle.
  function resolveZoomSrc(src, prod) {
    const raw = (src || "").trim();
    if (!raw || raw.startsWith("data:") || raw.startsWith("blob:")) return raw;
    if (!prod || !prod.image_zoom) return raw;
    const mainPhoto = stripQuery(String(prod.image || "").split(",")[0]);
    return mainPhoto && stripQuery(raw) === mainPhoto ? String(prod.image_zoom) : raw;
  }

  // The single floating panel is created on first hover and re-used by every slide.
  function ensureZoomPopup() {
    if (zoomPopupEl && zoomPopupEl.parentNode) return zoomPopupEl;
    const popup = document.createElement("div");
    popup.id = ZOOM_POPUP_ID;
    popup.className = "gallery-zoom-popup";
    popup.setAttribute("aria-hidden", "true");
    const img = document.createElement("img");
    img.className = "gallery-zoom-popup-img";
    img.alt = "";
    img.decoding = "async";
    popup.appendChild(img);
    (document.body || document.documentElement).appendChild(popup);
    zoomPopupEl = popup;
    zoomPopupImg = img;
    return popup;
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  // ---------- MOBILE / TAP ZOOM: FULLSCREEN PINCH + PAN VIEWER ----------
  // Phones have no hover, so tapping a gallery photo opens a dark fullscreen viewer
  // showing the high-res `image_zoom` copy (the same photo the desktop close-up uses).
  // Pinch to zoom, drag to pan, tap the photo to toggle 1x <-> 2.4x, X (or a tap
  // outside the photo) closes it. The viewer is built only on first use.
  const MOBILE_ZOOM_MIN = 1;
  const MOBILE_ZOOM_MAX = 4;
  const MOBILE_ZOOM_STEP = 2.4;
  let mobileZoomEl = null;
  let mobileZoomImg = null;
  let mobileZoomOpen = false;
  let mobileZoomGesture = null;
  let mobileZoomLastTouchAt = 0;
  let mobileZoomState = { scale: 1, tx: 0, ty: 0 };

  function mobileZoomBaseSize() {
    const ow = mobileZoomEl ? mobileZoomEl.clientWidth : 0;
    const oh = mobileZoomEl ? mobileZoomEl.clientHeight : 0;
    const nw = mobileZoomImg ? mobileZoomImg.naturalWidth : 0;
    const nh = mobileZoomImg ? mobileZoomImg.naturalHeight : 0;
    if (!ow || !oh || !nw || !nh) return { w: ow, h: oh };
    const k = Math.min(ow / nw, oh / nh);
    return { w: nw * k, h: nh * k };
  }

  function applyMobileZoom() {
    if (!mobileZoomImg) return;
    const base = mobileZoomBaseSize();
    const maxX = Math.max(0, (base.w * mobileZoomState.scale - base.w) / 2);
    const maxY = Math.max(0, (base.h * mobileZoomState.scale - base.h) / 2);
    mobileZoomState.tx = clamp(mobileZoomState.tx, -maxX, maxX);
    mobileZoomState.ty = clamp(mobileZoomState.ty, -maxY, maxY);
    mobileZoomImg.style.transform = `translate3d(${mobileZoomState.tx}px, ${mobileZoomState.ty}px, 0) scale(${mobileZoomState.scale})`;
    if (mobileZoomEl) mobileZoomEl.classList.toggle("is-zoomed", mobileZoomState.scale > 1.01);
  }

  function resetMobileZoom() {
    mobileZoomState = { scale: 1, tx: 0, ty: 0 };
    applyMobileZoom();
  }

  // Zoom while keeping the tapped / pinched point anchored in place.
  function zoomMobileTo(nextScale, clientX, clientY) {
    const s0 = mobileZoomState.scale || 1;
    const next = clamp(nextScale, MOBILE_ZOOM_MIN, MOBILE_ZOOM_MAX);
    if (mobileZoomEl) {
      const rect = mobileZoomEl.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const px = (clientX !== undefined ? clientX : cx) - cx;
      const py = (clientY !== undefined ? clientY : cy) - cy;
      mobileZoomState.tx = px - (next / s0) * (px - mobileZoomState.tx);
      mobileZoomState.ty = py - (next / s0) * (py - mobileZoomState.ty);
    }
    mobileZoomState.scale = next;
    applyMobileZoom();
  }

  function ensureMobileZoomEl() {
    if (mobileZoomEl && mobileZoomEl.parentNode) return mobileZoomEl;
    const el = document.createElement("div");
    el.id = "galleryMobileZoom";
    el.className = "gallery-mobile-zoom";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", "Product photo zoom");
    el.setAttribute("aria-hidden", "true");

    const img = document.createElement("img");
    img.className = "gallery-mobile-zoom-img";
    img.alt = "";
    img.draggable = false;
    img.decoding = "async";

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "gallery-mobile-zoom-close";
    closeBtn.setAttribute("aria-label", "Close zoom");
    closeBtn.textContent = "✕";

    const hint = document.createElement("div");
    hint.className = "gallery-mobile-zoom-hint";
    hint.textContent = "Pinch or tap to zoom";

    el.appendChild(img);
    el.appendChild(closeBtn);
    el.appendChild(hint);
    (document.body || document.documentElement).appendChild(el);

    closeBtn.addEventListener("click", (e) => { e.stopPropagation(); closeMobileZoom(); });

    // Mouse/trackpad (narrow desktop windows): clicking the photo toggles zoom too.
    img.addEventListener("click", (e) => {
      if (!mobileZoomOpen) return;
      if (Date.now() - mobileZoomLastTouchAt < 700) return;
      if (mobileZoomState.scale > 1.01) resetMobileZoom();
      else zoomMobileTo(MOBILE_ZOOM_STEP, e.clientX, e.clientY);
    });

    el.addEventListener("touchstart", (e) => {
      if (!mobileZoomOpen) return;
      mobileZoomLastTouchAt = Date.now();
      if (e.touches.length === 2) {
        const a = e.touches[0], b = e.touches[1];
        mobileZoomGesture = {
          type: "pinch",
          startDist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1,
          startScale: mobileZoomState.scale,
          startTx: mobileZoomState.tx,
          startTy: mobileZoomState.ty,
          startMidX: (a.clientX + b.clientX) / 2,
          startMidY: (a.clientY + b.clientY) / 2
        };
      } else if (e.touches.length === 1) {
        mobileZoomGesture = {
          type: "pan",
          startX: e.touches[0].clientX,
          startY: e.touches[0].clientY,
          startTx: mobileZoomState.tx,
          startTy: mobileZoomState.ty,
          startScale: mobileZoomState.scale,
          moved: false
        };
      }
    }, { passive: true });

    el.addEventListener("touchmove", (e) => {
      if (!mobileZoomGesture || !mobileZoomOpen) return;
      const g = mobileZoomGesture;
      if (g.type === "pinch" && e.touches.length >= 2) {
        e.preventDefault();
        const a = e.touches[0], b = e.touches[1];
        const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
        const midX = (a.clientX + b.clientX) / 2;
        const midY = (a.clientY + b.clientY) / 2;
        const nextScale = clamp(g.startScale * (dist / g.startDist), MOBILE_ZOOM_MIN, MOBILE_ZOOM_MAX);
        const rect = el.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        mobileZoomState.scale = nextScale;
        mobileZoomState.tx = (midX - cx) - (nextScale / g.startScale) * ((g.startMidX - cx) - g.startTx);
        mobileZoomState.ty = (midY - cy) - (nextScale / g.startScale) * ((g.startMidY - cy) - g.startTy);
        applyMobileZoom();
      } else if (g.type === "pan" && e.touches.length === 1) {
        const dx = e.touches[0].clientX - g.startX;
        const dy = e.touches[0].clientY - g.startY;
        if (Math.abs(dx) > 6 || Math.abs(dy) > 6) g.moved = true;
        if (mobileZoomState.scale > 1.01) {
          e.preventDefault();
          mobileZoomState.tx = g.startTx + dx;
          mobileZoomState.ty = g.startTy + dy;
          applyMobileZoom();
        }
      }
    }, { passive: false });

    el.addEventListener("touchend", (e) => {
      mobileZoomLastTouchAt = Date.now();
      if (!mobileZoomOpen) { mobileZoomGesture = null; return; }
      const g = mobileZoomGesture;
      if (g && g.type === "pan" && e.touches.length === 0 && e.changedTouches && e.changedTouches.length) {
        const tap = !g.moved && Math.abs(mobileZoomState.scale - g.startScale) < 0.01;
        if (tap) {
          const t = e.changedTouches[0];
          if (t.target === img) {
            if (mobileZoomState.scale > 1.01) resetMobileZoom();
            else zoomMobileTo(MOBILE_ZOOM_STEP, t.clientX, t.clientY);
          } else if (t.target === el) {
            closeMobileZoom();
          }
        }
      }
      if (e.touches.length === 0) {
        mobileZoomGesture = null;
        if (mobileZoomState.scale <= 1.02) {
          mobileZoomState.scale = 1;
          mobileZoomState.tx = 0;
          mobileZoomState.ty = 0;
          applyMobileZoom();
        }
      }
    }, { passive: true });

    mobileZoomEl = el;
    mobileZoomImg = img;
    return el;
  }

  function bindMobileZoomGlobalHandlers() {
    if (window.__minaraMobileZoomBound) return;
    window.__minaraMobileZoomBound = true;
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && mobileZoomOpen) closeMobileZoom();
    });
    window.addEventListener("resize", () => {
      if (!mobileZoomOpen) return;
      if (window.innerWidth > 900) { closeMobileZoom(); return; }
      resetMobileZoom();
    });
  }

  function openMobileZoom(zoomSrc, fallbackSrc) {
    if (!zoomSrc && !fallbackSrc) return;
    const el = ensureMobileZoomEl();
    const img = mobileZoomImg;
    bindMobileZoomGlobalHandlers();
    img.onerror = () => {
      if (fallbackSrc && img.getAttribute("src") !== fallbackSrc) img.src = fallbackSrc;
    };
    img.src = zoomSrc || fallbackSrc;
    resetMobileZoom();
    el.classList.add("is-open");
    el.setAttribute("aria-hidden", "false");
    mobileZoomOpen = true;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
  }

  function closeMobileZoom() {
    if (!mobileZoomEl || !mobileZoomOpen) return;
    mobileZoomOpen = false;
    mobileZoomGesture = null;
    mobileZoomEl.classList.remove("is-open");
    mobileZoomEl.setAttribute("aria-hidden", "true");
    document.body.style.overflow = "";
    document.documentElement.style.overflow = "";
    resetMobileZoom();
  }


  // Where the hovered point sits in the *photo* (0..1), undoing the square frame's
  // `object-fit: cover; object-position: 50% 50%` crop.
  function photoPoint(rect, clientX, clientY, baseImg) {
    const frame = rect.width || rect.height;
    const Wb = baseImg ? baseImg.naturalWidth : 0;
    const Hb = baseImg ? baseImg.naturalHeight : 0;
    if (!frame || !Wb || !Hb) return { u: 0.5, v: 0.5, frame: frame || 0 };
    const kb = Math.max(frame / Wb, frame / Hb);
    const dispW = Wb * kb;
    const dispH = Hb * kb;
    const ox = (frame - dispW) / 2;
    const oy = (frame - dispH) / 2;
    const u = clamp((clientX - rect.left - ox) / dispW, 0, 1);
    const v = clamp((clientY - rect.top - oy) / dispH, 0, 1);
    return { u, v, frame, dispW, dispH, ox, oy };
  }

  function hideZoom() {
    if (zoomActive && zoomActive.slide) zoomActive.slide.classList.remove("is-zoomed");
    if (zoomPopupEl) zoomPopupEl.classList.remove("is-visible");
    zoomActive = null;
  }

  function renderZoom(slide, baseImg, lens, clientX, clientY) {
    if (!zoomActive || zoomActive.slide !== slide) return;
    const popup = ensureZoomPopup();
    const img = zoomPopupImg;
    if (!img.naturalWidth || !img.naturalHeight) return;

    const rect = slide.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const pt = photoPoint(rect, clientX, clientY, baseImg);
    const frame = pt.frame;

    // Panel size follows the image (Amazon-style: as big as the photo, capped).
    const size = Math.round(clamp(frame, 260, 460));
    const gap = 20;
    let left = rect.right + gap;
    if (left + size > window.innerWidth - 16) left = rect.left - gap - size;
    if (left < 16) left = 16;
    let top = rect.top;
    if (top + size > window.innerHeight - 16) top = Math.max(16, window.innerHeight - size - 16);
    popup.style.width = size + "px";
    popup.style.height = size + "px";
    popup.style.left = Math.round(left) + "px";
    popup.style.top = Math.round(top) + "px";

    // Magnified photo inside the panel: photo scale = base-frame cover scale * ZOOM_SCALE.
    const Wz = img.naturalWidth;
    const Hz = img.naturalHeight;
    const kz = Math.max(frame / Wz, frame / Hz) * ZOOM_SCALE;
    const dispW = Math.round(Wz * kz);
    const dispH = Math.round(Hz * kz);
    img.style.width = dispW + "px";
    img.style.height = dispH + "px";
    const imgLeft = clamp(size / 2 - pt.u * dispW, Math.min(0, size - dispW), 0);
    const imgTop = clamp(size / 2 - pt.v * dispH, Math.min(0, size - dispH), 0);
    img.style.left = Math.round(imgLeft) + "px";
    img.style.top = Math.round(imgTop) + "px";

    // Lens rectangle on the base image: the region the panel is showing.
    if (lens && pt.dispW) {
      const lensW = frame / ZOOM_SCALE;
      const lensH = frame / ZOOM_SCALE;
      const cx = pt.ox + pt.u * pt.dispW;
      const cy = pt.oy + pt.v * pt.dispH;
      lens.style.width = Math.round(lensW) + "px";
      lens.style.height = Math.round(lensH) + "px";
      lens.style.left = Math.round(clamp(cx - lensW / 2, 0, frame - lensW)) + "px";
      lens.style.top = Math.round(clamp(cy - lensH / 2, 0, frame - lensH)) + "px";
    }
  }

  function renderProductGallery(images, prod) {
    const track = document.getElementById('sliderTrack') || document.querySelector('.slider-track');
    const sliderWrap = document.getElementById('slider');
    const dotsContainer = document.querySelector('.slider-dots');
    const arrowLeft = document.getElementById("arrowLeft");
    const arrowRight = document.getElementById("arrowRight");
    
    if (!track || !sliderWrap) return;

    if (prod && prod.isBundle) {
      sliderWrap.classList.add('bundle-slider');
    } else {
      sliderWrap.classList.remove('bundle-slider');
    }

    hideZoom();
    closeMobileZoom();
    track.innerHTML = "";
    let imgList = images;
    if (!imgList || !Array.isArray(imgList) || imgList.length === 0) {
      imgList = prod && prod.image ? (prod.image.startsWith('data:') ? [prod.image] : prod.image.split(',').map(s => s.trim()).filter(Boolean)) : ["Studio Extrait Icon Svg only logo.svg"];
    }

    imgList.forEach((src, idx) => {
      const cleanSrc = (src || "").trim();
      if (!cleanSrc) return;
      const imgEl = document.createElement('img');
      imgEl.src = cleanSrc;
      imgEl.alt = `${(prod && prod.name) || 'Product'} ${idx + 1}`;
      imgEl.loading = idx === 0 ? "eager" : "lazy";
      imgEl.onerror = () => {
        if (idx === 0 && prod && prod.image) {
          imgEl.src = prod.image.split(',')[0].trim();
        }
      };

      // Bundle art keeps its own plain <img> markup: css/product/product-bundle.css
      // shows it uncropped at natural height, so it never gets the square zoom frame.
      if (prod && prod.isBundle) {
        track.appendChild(imgEl);
        return;
      }

      const slide = document.createElement('div');
      slide.className = 'gallery-slide';
      slide.appendChild(imgEl);

      // The lens marks the part of the photo the floating close-up panel is showing.
      const lens = document.createElement('div');
      lens.className = 'gallery-zoom-lens';
      slide.appendChild(lens);

      const zoomSrc = resolveZoomSrc(cleanSrc, prod);
      let zoomRequested = false;

      const ensureZoomImage = () => {
        if (zoomRequested) return;
        zoomRequested = true;
        ensureZoomPopup();
        zoomPopupImg.onload = () => {
          if (zoomActive && zoomActive.slide === slide) {
            zoomPopupEl.classList.add('is-visible');
            slide.classList.add('is-zoomed');
            if (zoomActive.lastEvent) {
              renderZoom(slide, imgEl, lens, zoomActive.lastEvent.clientX, zoomActive.lastEvent.clientY);
            }
          }
        };
        zoomPopupImg.onerror = () => {
          // A missing high-res file must never leave a blank frame - fall back to the
          // catalogue photo (same picture, just softer), then give up.
          if (zoomPopupImg.getAttribute('src') !== cleanSrc) {
            zoomPopupImg.src = cleanSrc;
          } else {
            hideZoom();
          }
        };
        zoomPopupImg.src = zoomSrc;
      };

      slide.addEventListener('pointerenter', (e) => {
        if ((e.pointerType && e.pointerType !== 'mouse') || !supportsHoverZoom()) return;
        hideZoom();
        ensureZoomPopup();
        zoomActive = { slide, baseImg: imgEl, lens, lastEvent: { clientX: e.clientX, clientY: e.clientY } };
        ensureZoomImage();
        if (zoomPopupImg.complete && zoomPopupImg.naturalWidth > 0) {
          zoomPopupEl.classList.add('is-visible');
          slide.classList.add('is-zoomed');
          renderZoom(slide, imgEl, lens, e.clientX, e.clientY);
        }
      });

      slide.addEventListener('pointermove', (e) => {
        if ((e.pointerType && e.pointerType !== 'mouse') || !zoomActive || zoomActive.slide !== slide) return;
        zoomActive.lastEvent = { clientX: e.clientX, clientY: e.clientY };
        renderZoom(slide, imgEl, lens, e.clientX, e.clientY);
      });

      const endZoom = () => {
        if (zoomActive && zoomActive.slide === slide) hideZoom();
        slide.classList.remove('is-zoomed');
      };
      slide.addEventListener('pointerleave', endZoom);
      slide.addEventListener('pointercancel', endZoom);

      // Phones/touch: tapping the photo opens the fullscreen pinch-zoom viewer.
      slide.addEventListener("click", () => {
        if (!window.matchMedia("(max-width: 900px)").matches) return;
        if (Date.now() - lastTouchSwipeAt < 350) return;
        openMobileZoom(resolveZoomSrc(cleanSrc, prod), cleanSrc);
      });

      track.appendChild(slide);
    });

    const totalSlides = track.children.length;
    currentSlideIndex = 0;

    function goToSlide(index) {
      if (index < 0) index = 0;
      if (index >= totalSlides) index = totalSlides - 1;
      currentSlideIndex = index;

      if (window.innerWidth <= 900) {
        const slideWidth = sliderWrap.offsetWidth || window.innerWidth;
        track.style.transform = `translateX(-${currentSlideIndex * slideWidth}px)`;
      } else {
        track.style.transform = "none";
      }

      if (dotsContainer) {
        const dots = dotsContainer.querySelectorAll('div');
        dots.forEach((d, i) => {
          if (i === currentSlideIndex) d.classList.add('active');
          else d.classList.remove('active');
        });
      }

      if (arrowLeft) arrowLeft.classList.toggle("visible", currentSlideIndex > 0);
      if (arrowRight) arrowRight.classList.toggle("visible", currentSlideIndex < totalSlides - 1);
    }
    window.goToProductSlide = goToSlide;

    // Arrow navigation click handlers
    if (arrowLeft) {
      arrowLeft.onclick = () => goToSlide(currentSlideIndex - 1);
    }
    if (arrowRight) {
      arrowRight.onclick = () => goToSlide(currentSlideIndex + 1);
    }

    // Setup dots for mobile
    if (dotsContainer) {
      if (totalSlides > 1) {
        let dotsHtml = "";
        for (let i = 0; i < totalSlides; i++) {
          dotsHtml += `<div class="${i === 0 ? 'active' : ''}" onclick="window.goToProductSlide(${i})"></div>`;
        }
        dotsContainer.innerHTML = dotsHtml;
      } else {
        dotsContainer.innerHTML = "";
      }
    }

    // Touch swipe listeners for mobile
    let touchStartX = 0;
    let touchStartY = 0;
    let touchEndX = 0;
    let isSwiping = false;

    sliderWrap.ontouchstart = function(e) {
      if (window.innerWidth > 900 || totalSlides <= 1) return;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
      touchEndX = touchStartX;
      isSwiping = true;
    };

    sliderWrap.ontouchmove = function(e) {
      if (!isSwiping || window.innerWidth > 900 || totalSlides <= 1) return;
      const currentX = e.touches[0].clientX;
      const currentY = e.touches[0].clientY;
      const diffX = currentX - touchStartX;
      const diffY = currentY - touchStartY;
      if (Math.abs(diffX) > Math.abs(diffY)) {
        touchEndX = currentX;
      }
    };

    sliderWrap.ontouchend = function() {
      if (!isSwiping || window.innerWidth > 900 || totalSlides <= 1) return;
      isSwiping = false;
      const swipeDiff = touchStartX - touchEndX;
      if (Math.abs(swipeDiff) > 35) {
        lastTouchSwipeAt = Date.now();
        if (swipeDiff > 0) {
          goToSlide(currentSlideIndex + 1);
        } else {
          goToSlide(currentSlideIndex - 1);
        }
      }
      touchStartX = 0;
      touchEndX = 0;
    };

    // Auto update slider transform on window resize
    window.addEventListener('resize', () => {
      goToSlide(currentSlideIndex);
    });

    goToSlide(0);
  }

  window.renderProductGallery = renderProductGallery;

  // Keep the floating close-up glued to the hovered photo while the page scrolls, and
  // drop it on resize (the layout/panel position is re-derived on the next hover).
  window.addEventListener("scroll", () => {
    if (!zoomActive || !zoomActive.lastEvent) return;
    renderZoom(zoomActive.slide, zoomActive.baseImg, zoomActive.lens,
      zoomActive.lastEvent.clientX, zoomActive.lastEvent.clientY);
  }, { passive: true });
  window.addEventListener("resize", hideZoom);
})();
