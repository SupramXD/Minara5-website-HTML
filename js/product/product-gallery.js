// Studio Extrait - Product Gallery & Touch Slider Module

(function() {
  let currentSlideIndex = 0;

  // ---------- HOVER CLOSE-UP (DESKTOP POINTERS ONLY) ----------
  // Keep the scale in step with `.slider-track .gallery-slide.is-zoomed .gallery-zoom-img`
  // in css/product/product-layout.css.
  const ZOOM_SCALE = 2.4;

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
      slide.style.setProperty('--zoom-scale', String(ZOOM_SCALE));
      slide.appendChild(imgEl);

      const zoomEl = document.createElement('img');
      zoomEl.className = 'gallery-zoom-img';
      zoomEl.alt = '';
      zoomEl.decoding = 'async';
      zoomEl.setAttribute('aria-hidden', 'true');
      slide.appendChild(zoomEl);

      const zoomSrc = resolveZoomSrc(cleanSrc, prod);
      let zoomRequested = false;

      const ensureZoomImage = () => {
        if (zoomRequested) return;
        zoomRequested = true;
        zoomEl.onload = () => {
          if (slide.classList.contains('is-hovered')) slide.classList.add('is-zoomed');
        };
        zoomEl.onerror = () => {
          // A missing high-res file must never leave a blank frame - fall back to
          // the catalogue photo (same picture, just softer), then give up.
          if (zoomEl.getAttribute('src') !== cleanSrc) {
            zoomEl.src = cleanSrc;
          } else {
            slide.classList.remove('is-zoomed');
          }
        };
        zoomEl.src = zoomSrc;
      };

      slide.addEventListener('pointerenter', (e) => {
        if ((e.pointerType && e.pointerType !== 'mouse') || !supportsHoverZoom()) return;
        slide.classList.add('is-hovered');
        ensureZoomImage();
        if (zoomEl.complete && zoomEl.naturalWidth > 0) slide.classList.add('is-zoomed');
      });

      slide.addEventListener('pointermove', (e) => {
        if ((e.pointerType && e.pointerType !== 'mouse') || !slide.classList.contains('is-zoomed')) return;
        const rect = slide.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const x = Math.min(100, Math.max(0, ((e.clientX - rect.left) / rect.width) * 100));
        const y = Math.min(100, Math.max(0, ((e.clientY - rect.top) / rect.height) * 100));
        zoomEl.style.transformOrigin = `${x}% ${y}%`;
      });

      const endZoom = () => {
        slide.classList.remove('is-hovered');
        slide.classList.remove('is-zoomed');
      };
      slide.addEventListener('pointerleave', endZoom);
      slide.addEventListener('pointercancel', endZoom);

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
})();
