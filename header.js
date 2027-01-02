let lastRemovedItem = null;
import "./js/core/cart.js?v=20261223_1";
import "./js/core/search.js?v=20261220_6";
import "./js/core/auth.js?v=20260826_1615";
import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/11.0.1/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/11.0.1/firebase-auth.js";

// Global helpers (Available immediately to all inline page scripts)
window.escapeHTML = function(str) {
    if (str === null || str === undefined) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
};
window.formatPrice = function(value) {
    if (value === undefined || value === null || isNaN(value)) return "0";
    return Math.round(Number(value)).toString();
};

// --- IMAGE CACHE-BUSTING -------------------------------------------------
// Product/hero images keep the same file name forever and Firebase Hosting caches
// images aggressively (firebase.json used to allow 7 days), so a photo swapped in the
// admin panel stayed stale. Every admin-editable image is therefore requested with a
// `?v=<version>` tag derived from the row's own Firestore `timestamp` (registered by
// loadLiveProducts / the hero loaders), so only images that actually changed get a new
// URL - no "hard refresh" needed by anyone.
window.minaraImageVersions = window.minaraImageVersions || {};

window.minaraRegisterImageVersions = function(paths, version) {
    if (!version) return;
    if (!window.minaraImageVersions) window.minaraImageVersions = {};
    (Array.isArray(paths) ? paths : [paths]).forEach(function(p) {
        if (!p || typeof p !== "string") return;
        const clean = p.trim().split("?")[0];
        if (!clean || clean.startsWith("data:") || clean.startsWith("blob:")) return;
        window.minaraImageVersions[clean] = version;
    });
};

// Build salt: bump on each release to force one clean refetch of every admin image.
window.minaraImageSalt = "20261230_1";

// Idempotent: calling it twice never appends `v` twice.
window.minaraVersionedImage = function(url) {
    if (!url || typeof url !== "string") return url || "";
    const trimmed = url.trim();
    if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("blob:")) return trimmed;
    if (/[?&](v|t)=/.test(trimmed)) return trimmed;
    if (/^https?:\/\//i.test(trimmed) && trimmed.indexOf(location.host) === -1) return trimmed;
    const path = trimmed.split("#")[0].split("?")[0];
    let version = window.minaraImageVersions ? window.minaraImageVersions[path] : null;
    if (!version) return trimmed;
    // A freshly minted `?v=<timestamp>` can be requested a few seconds BEFORE GitHub Pages
    // has published the new file. Cloudflare then pins the OLD photo to that exact URL for
    // 4 hours (max-age=14400) and the card stays stale even though the file is live.
    // While a version is younger than 10 minutes a rolling bucketed suffix is used instead,
    // so the stable `?v=<timestamp>` key is only requested once the file is surely live.
    const numeric = Number(version);
    if (isFinite(numeric) && numeric > 0) {
        const age = Date.now() - numeric;
        if (age >= 0 && age < 10 * 60 * 1000) {
            version = version + "-" + Math.floor(age / 120000);
        }
    }
    if (window.minaraImageSalt) version = version + "." + window.minaraImageSalt;
    return trimmed + (trimmed.indexOf("?") === -1 ? "?" : "&") + "v=" + encodeURIComponent(version);
};

function minaraVersionImageList(value) {
    if (typeof value !== "string" || !value.trim()) return value;
    const trimmed = value.trim();
    if (trimmed.startsWith("data:") || trimmed.startsWith("blob:")) return trimmed;
    const parts = trimmed.split(",").map(function(s) { return s.trim(); }).filter(Boolean)
        .map(window.minaraVersionedImage);
    return parts.length > 1 ? parts.join(", ") : parts[0];
}

// Rewrites every image field of a product list in place, so ALL renderers (cards,
// product gallery, customisation thumbs, bundle picker, cart, search) get versioned URLs.
window.minaraDecorateProductImages = function(products) {
    if (!Array.isArray(products)) return products;
    products.forEach(function(p) {
        if (!p) return;
        if (p.image) p.image = minaraVersionImageList(p.image);
        if (p.image_thumb) p.image_thumb = minaraVersionImageList(p.image_thumb);
        // High-resolution hover close-up on the product page (same version as its row).
        if (p.image_zoom) p.image_zoom = minaraVersionImageList(p.image_zoom);
        if (Array.isArray(p.galleryImages)) p.galleryImages = p.galleryImages.map(window.minaraVersionedImage);
        ["standardBottleImg", "masculinePremiumBottleImg", "femininePremiumBottleImg"].forEach(function(k) {
            if (p[k]) p[k] = window.minaraVersionedImage(p[k]);
        });
        if (Array.isArray(p.customisations)) {
            p.customisations.forEach(function(c) {
                if (!c) return;
                if (c.image) c.image = minaraVersionImageList(c.image);
                if (c.image_thumb) c.image_thumb = minaraVersionImageList(c.image_thumb);
            });
        }
    });
    return products;
};

// Hero / second-hero images are versioned from the settings object's own timestamp.
window.minaraDecorateHeroImages = function(settingsObj) {
    if (!settingsObj || typeof settingsObj !== "object") return settingsObj;
    const ts = settingsObj.timestamp ? (Date.parse(settingsObj.timestamp) || settingsObj.timestamp) : "";
    if (!ts) return settingsObj;
    ["leftImage", "rightImage", "mobileImage"].forEach(function(k) {
        const v = settingsObj[k];
        if (typeof v === "string" && v && !/[?&](v|t)=/.test(v)) {
            settingsObj[k] = v + (v.indexOf("?") === -1 ? "?" : "&") + "v=" + encodeURIComponent(ts);
        }
    });
    return settingsObj;
};

window.getThumbnailImageUrl = function(src, thumbSrc) {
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

// --- DYNAMICALLY INJECT FADE-IN & CUSTOM LOGO SIZE CSS ---
function applyDynamicLogoStyles(settings) {
    const headerDHeight = settings.logoHeaderDesktopHeight !== undefined ? settings.logoHeaderDesktopHeight : 50;
    const headerMHeight = settings.logoHeaderMobileHeight !== undefined ? settings.logoHeaderMobileHeight : 36;
    
    let styleEl = document.getElementById("minara-custom-logo-style");
    if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = "minara-custom-logo-style";
        document.head.appendChild(styleEl);
    }
    styleEl.textContent = `
      img:not(.loaded) {
        opacity: 0 !important;
      }
      img.loading-fade {
        transition: opacity 0.45s ease-in-out !important;
      }
      /* THE STICKY BRAND WATERMARK MUST NEVER FADE IN.
         index.html's pre-paint "minara-logo-init-style" block paints #logo before
         the first frame. This stylesheet is injected later (header.js is the last
         module in <body>), so the generic "img:not(.loaded)" rule used to blank the
         logo for a frame and then fade it back over 0.45s - and its two <img>s
         (mobile-logo / desktop-logo) finished at different times, which is the
         "logo dips in and out / one replaces the other" flicker on load.
         The watermark is positioned by home-main.js, never revealed, so it is
         excluded here and its filter swap is instant. */
      #logo img {
        opacity: 1 !important;
        transition: none !important;
      }
      .center-logo {
        height: ${headerDHeight}px !important;
      }
      @media (max-width: 900px) {
        .center-logo {
          height: ${headerMHeight}px !important;
        }
      }
      .header-logo {
        height: ${Math.round(headerDHeight * 0.7)}px !important;
      }
      .product-box, .hp-box, .slider {
        background-color: #fcfaf8 !important;
      }
      .header-construction-sign {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        background: rgba(0, 0, 0, 0.035);
        border: 1px solid rgba(0, 0, 0, 0.08);
        border-radius: 999px;
        padding: 3px 8px 2.5px 7px;
        margin-left: 20px;
        margin-top: 3px;
        line-height: 1;
        white-space: nowrap;
        user-select: none;
        pointer-events: none;
        box-sizing: border-box;
      }
      .header-construction-sign .construction-dot {
        width: 4px;
        height: 4px;
        border-radius: 50%;
        background: #c5a880;
        display: inline-block;
        flex-shrink: 0;
        animation: minaraDotPulse 2.5s ease-in-out infinite;
      }
      .header-construction-sign .construction-text {
        font-family: 'Gotham Narrow Bold', 'Gotham Narrow Book', -apple-system, BlinkMacSystemFont, sans-serif;
        font-size: 8px;
        font-weight: 700;
        letter-spacing: 1.8px;
        text-transform: uppercase;
        color: #555555;
      }
      @keyframes minaraDotPulse {
        0%, 100% { opacity: 0.45; transform: scale(0.9); }
        50% { opacity: 1; transform: scale(1.15); }
      }
      @media (max-width: 900px) {
        .header-construction-sign {
          margin-left: 10px;
          margin-top: 0;
          padding: 2.5px 6px 2px 5px;
          gap: 4px;
        }
        .header-construction-sign .construction-dot {
          width: 3.5px;
          height: 3.5px;
        }
        .header-construction-sign .construction-text {
          font-size: 7px;
          letter-spacing: 1.1px;
        }
      }
      @media (max-width: 380px) {
        .header-construction-sign {
          margin-left: 6px;
          padding: 2px 5px 1.5px 4px;
        }
        .header-construction-sign .construction-text {
          font-size: 6.5px;
          letter-spacing: 0.8px;
        }
      }
    `;
}

// Initial application from cache
let cachedSettings = {};
try {
    const cachedHero = localStorage.getItem("minara_hero_settings");
    if (cachedHero) {
        cachedSettings = JSON.parse(cachedHero);
    }
} catch (e) {
    console.warn("Failed to load hero logo settings in header.js:", e);
}
applyDynamicLogoStyles(cachedSettings);

// Background fetch of latest settings
setTimeout(async () => {
    try {
        const response = await fetch("hero_settings.json?t=" + Date.now());
        if (response.ok) {
            const data = await response.json();
            let currentLocal = {};
            try {
                const cached = localStorage.getItem("minara_hero_settings");
                if (cached) currentLocal = JSON.parse(cached);
            } catch (e) {}
            
            const updated = Object.assign({}, currentLocal, data);
            localStorage.setItem("minara_hero_settings", JSON.stringify(updated));
            applyDynamicLogoStyles(updated);
        }
    } catch (err) {
        console.warn("Background fetch of logo settings failed in header.js:", err);
    }
}, 100);

const markImageLoaded = (img) => {
    if (img.classList.contains('loaded')) return;
    img.classList.add('loading-fade');
    // Force reflow
    img.offsetWidth;
    img.classList.add('loaded');
    setTimeout(() => {
        img.classList.remove('loading-fade');
    }, 500);
};

// --- GLOBAL IMAGE FADE-IN HANDLER (CAPTURED LOAD EVENT) ---
document.addEventListener('load', (event) => {
    if (event.target && event.target.tagName === 'IMG') {
        markImageLoaded(event.target);
    }
}, true);

// Handle cached/already complete images
const markAllComplete = () => {
    const images = document.querySelectorAll('img');
    images.forEach(img => {
        if (img.complete) {
            markImageLoaded(img);
        }
    });
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', markAllComplete);
} else {
    markAllComplete();
}
window.addEventListener('load', markAllComplete);

const firebaseConfig = {
    apiKey: "AIzaSyC8srbzH_DcCYQJXe9MNOyy2OHZSaLidIo",
    authDomain: "minara5.firebaseapp.com",
    projectId: "minara5",
    storageBucket: "minara5.firebasestorage.app",
    messagingSenderId: "860405871052",
    appId: "1:860405871052:web:2aead90773c24721f72d69"
};

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();

const auth = getAuth(app);
const isLocalFile = window.location.protocol === "file:";

window.auth = auth;
// What the browser is willing to say about itself, with no cookie, probe or permission
// prompt. This is what lets the admin tell "my iPhone" from "my desktop" from "Mom's
// Samsung" when the IP alone says nothing (and a mobile IP changes on its own).
function collectDeviceFingerprint() {
    const ua = navigator.userAgent || "";
    const browser = (() => {
        const m = ua.match(/(Edg|EdgA|OPR|SamsungBrowser|Chrome|CriOS|Firefox|FxiOS)\/(\d+)/);
        if (m) {
            const names = { Edg: "Edge", EdgA: "Edge", OPR: "Opera", SamsungBrowser: "Samsung Internet", Chrome: "Chrome", CriOS: "Chrome", Firefox: "Firefox", FxiOS: "Firefox" };
            return (names[m[1]] || m[1]) + " " + m[2];
        }
        const safari = ua.match(/Version\/(\d+)[\d.]*\s.*Safari/);
        if (safari) return "Safari " + safari[1];
        return /Safari/.test(ua) ? "Safari" : "Unknown browser";
    })();
    const os = (() => {
        if (/iPhone/.test(ua)) return "iPhone";
        if (/iPad/.test(ua)) return "iPad";
        if (/Android/.test(ua)) {
            const m = ua.match(/Android (\d+(?:\.\d+)?)/);
            return "Android" + (m ? " " + m[1] : "");
        }
        if (/Mac OS X/.test(ua)) return "macOS";
        if (/Windows NT/.test(ua)) return "Windows";
        if (/CrOS/.test(ua)) return "Chromebook";
        if (/Linux/.test(ua)) return "Linux";
        return "Unknown OS";
    })();
    const screenSize = (window.screen && window.screen.width && window.screen.height)
        ? `${window.screen.width}x${window.screen.height}` : "";
    const viewport = `${window.innerWidth}x${window.innerHeight}`;
    let timezone = "";
    try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) {}
    const platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || "";
    const cores = Number(navigator.hardwareConcurrency) || 0;
    const memory = Number(navigator.deviceMemory) || 0;
    const touch = Number(navigator.maxTouchPoints) > 0;

    return {
        browser,
        os,
        screen: screenSize,
        viewport,
        timezone,
        language: navigator.language || "",
        platform: String(platform || ""),
        cores,
        memory,
        touch,
        // One-line "who is this?" label shown on the admin visitor cards.
        label: [os, screenSize, browser, timezone].filter(Boolean).join(" · ")
    };
}

// Dynamic Session Interaction Tracker
async function startSessionTracker(db, doc, setDoc) {
    if (window.location.pathname.includes("admin.html")) return;
    
    let sessionId = sessionStorage.getItem("extrait_session_id");
    let isNewSession = false;
    if (!sessionId) {
        sessionId = "SESS-" + Math.random().toString(36).substring(2, 12).toUpperCase() + "-" + Date.now().toString().slice(-4);
        sessionStorage.setItem("extrait_session_id", sessionId);
        isNewSession = true;
    }

    // ---- Stable visitor identity -------------------------------------------------
    // sessionStorage's sessionId dies when the tab closes and a mobile IP rotates on its
    // own, so one person used to show up as several "unique visitors" in the admin. The
    // visitorId lives in localStorage: one browser profile = one visitor, whatever the
    // IP does. `visitNumber` counts how many sessions that browser has ever opened.
    let visitorId = "";
    try {
        visitorId = localStorage.getItem("minara_visitor_id") || "";
        if (!visitorId) {
            visitorId = "VIS-" + Math.random().toString(36).slice(2, 8).toUpperCase() + "-" + Date.now().toString(36).slice(-5).toUpperCase();
            localStorage.setItem("minara_visitor_id", visitorId);
        }
    } catch (e) { visitorId = ""; }

    let visitNumber = 0;
    if (isNewSession) {
        try {
            visitNumber = (Number(localStorage.getItem("minara_visit_count")) || 0) + 1;
            localStorage.setItem("minara_visit_count", String(visitNumber));
        } catch (e) { visitNumber = 1; }
    }
    const deviceFingerprint = collectDeviceFingerprint();

    const device = window.innerWidth <= 900 ? "Mobile" : "Desktop";
    const referrer = document.referrer || "Direct";
    const currentPage = window.location.pathname.split("/").pop() || "index.html";

    let sessionData = {
        sessionId: sessionId,
        visitorId: visitorId,
        visitNumber: visitNumber || 1,
        device: device,
        referrer: referrer,
        ip: "Pending...",
        location: "Loading...",
        pages: [],
        clicks: [],
        maxScrollDepth: 0,
        createdAt: new Date().toISOString(),
        lastActive: new Date().toISOString()
    };

    const cached = sessionStorage.getItem("extrait_session_data");
    if (cached) {
        try {
            sessionData = JSON.parse(cached);
        } catch(e) {}
    }

    // Visitor identity + device fingerprint: written once per session, so the cached copy
    // in this tab keeps the landing page and the numbers from when the visit started.
    if (isNewSession || !sessionData.visitorId) {
        sessionData.visitorId = visitorId;
        sessionData.visitNumber = visitNumber || sessionData.visitNumber || 1;
        sessionData.landingPage = sessionData.landingPage || currentPage;
        sessionData.browser = deviceFingerprint.browser;
        sessionData.os = deviceFingerprint.os;
        sessionData.screen = deviceFingerprint.screen;
        sessionData.viewport = sessionData.viewport || deviceFingerprint.viewport;
        sessionData.timezone = deviceFingerprint.timezone;
        sessionData.language = deviceFingerprint.language;
        sessionData.platform = deviceFingerprint.platform;
        sessionData.cores = deviceFingerprint.cores;
        sessionData.memory = deviceFingerprint.memory;
        sessionData.touch = deviceFingerprint.touch;
        sessionData.fingerprint = deviceFingerprint.label;
        sessionData.trackingVersion = 2;
    }

    const pageExists = sessionData.pages.some(p => p.page === currentPage);
    if (!pageExists) {
        sessionData.pages.push({
            page: currentPage,
            timestamp: new Date().toISOString()
        });
    }

    function saveCache() {
        sessionData.lastActive = new Date().toISOString();
        sessionStorage.setItem("extrait_session_data", JSON.stringify(sessionData));
    }

    async function syncFirestore() {
        try {
            // Skip tracking if authenticated as primary owner
            const user = auth.currentUser;
            if (user && user.email === 'sub2meboyi@gmail.com') return;

            const sessionRef = doc(db, "sessions", sessionId);
            await setDoc(sessionRef, sessionData);
        } catch (err) {
            console.warn("Tracker sync failed:", err);
        }
    }

    // Load Geo IP / location (includes VPNs, Proxies & Geoblocked hits)
    if (isNewSession || sessionData.ip === "Pending...") {
        let detectedIp = null;
        let detectedLocation = null;
        let isGeoBlockedOrVpn = false;

        try {
            const res = await fetch("https://ipapi.co/json/", { cache: "no-store" });
            if (res.ok) {
                const geo = await res.json();
                if (geo && geo.ip) {
                    detectedIp = geo.ip;
                    const parts = [geo.city, geo.region, geo.country_name].filter(Boolean);
                    detectedLocation = parts.join(", ") || "Unknown Location";
                }
            }
        } catch (e) {
            // ipapi failed or blocked by VPN/adblock/georestriction
        }

        if (!detectedIp) {
            // Fallback 1: ipify IPv4
            try {
                const res = await fetch("https://api.ipify.org?format=json");
                if (res.ok) {
                    const ipify = await res.json();
                    if (ipify && ipify.ip) {
                        detectedIp = ipify.ip;
                        detectedLocation = "Unknown (VPN / Geoblocked)";
                        isGeoBlockedOrVpn = true;
                    }
                }
            } catch (err) {}
        }

        if (!detectedIp) {
            // Fallback 2: ipify universal IPv4/IPv6
            try {
                const res = await fetch("https://api64.ipify.org?format=json");
                if (res.ok) {
                    const ipify64 = await res.json();
                    if (ipify64 && ipify64.ip) {
                        detectedIp = ipify64.ip;
                        detectedLocation = "Unknown (VPN / Geoblocked)";
                        isGeoBlockedOrVpn = true;
                    }
                }
            } catch (err) {}
        }

        sessionData.ip = detectedIp || "Protected / VPN";
        sessionData.location = detectedLocation || "Unknown Location";
        sessionData.isGeoBlocked = isGeoBlockedOrVpn || (sessionData.location && (sessionData.location.includes("Geo Blocked") || sessionData.location.includes("VPN")));
        sessionData.isVpn = isGeoBlockedOrVpn || (sessionData.ip && sessionData.ip.includes("VPN"));

        saveCache();
        await syncFirestore();
    } else {
        saveCache();
    }

    // Track clicks on actionable elements
    window.addEventListener("click", (e) => {
        const target = e.target;
        const clickable = target.closest("button, a, .cart-btn, .account-trigger, .close-btn, .track-submit-btn, .submit-order-btn, .product-card");
        if (clickable) {
            let desc = clickable.textContent.trim() || clickable.value || clickable.alt || clickable.className || "clickable element";
            if (desc.length > 50) desc = desc.substring(0, 47) + "...";
            sessionData.clicks.push({
                element: clickable.tagName.toLowerCase(),
                text: desc,
                page: currentPage,
                timestamp: new Date().toISOString()
            });
            saveCache();

            // High-intent actions trigger immediate Firestore sync (checkout, checkout buttons, etc.)
            const isHighIntent = clickable.matches("[href*='checkout'], [href*='yoco'], .submit-order-btn, .track-submit-btn, [class*='checkout'], [class*='pay']");
            if (isHighIntent) {
                syncFirestore();
            }
        }
    });

    // Track scroll depth
    let lastLoggedDepth = 0;
    window.addEventListener("scroll", () => {
        const scrollH = document.documentElement.scrollHeight - window.innerHeight;
        if (scrollH <= 0) return;
        const pct = Math.round((window.scrollY / scrollH) * 100);
        if (pct > sessionData.maxScrollDepth && pct > lastLoggedDepth + 10) {
            lastLoggedDepth = pct;
            sessionData.maxScrollDepth = pct;
            saveCache();
        }
    });

    // Modern browser lifecycle hooks for reliable page exit logging
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") {
            syncFirestore();
        }
    });

    window.addEventListener("pagehide", () => {
        syncFirestore();
    });

    // Initial page load entry sync
    await syncFirestore();
}

window.db = null;

// Dynamic Firestore Loader Promise
window.dbPromise = import("https://www.gstatic.com/firebasejs/11.0.1/firebase-firestore.js")
    .then(m => {
        const dbInstance = m.initializeFirestore(app, isLocalFile ? {
            experimentalForceLongPolling: true
        } : {});
        window.db = dbInstance;
        window.dbDoc = m.doc;
        window.dbGetDoc = m.getDoc;
        window.dbSetDoc = m.setDoc;
        window.dbCollection = m.collection;
        window.dbAddDoc = m.addDoc;
        window.dbQuery = m.query;
        window.dbWhere = m.where;
        window.dbGetDocs = m.getDocs;
        window.dbOrderBy = m.orderBy;

        // Initialize user interaction tracker
        startSessionTracker(dbInstance, m.doc, m.setDoc);

        return dbInstance;
    })
    .catch(err => {
        console.error("Failed to dynamically load Firestore:", err);
    });

// --- LIVE PRODUCTS HELPER ---
// Firestore is the source of truth for stock. This reads the live `products`
// collection (publicly readable per firestore.rules) so storefront stock badges
// reflect admin changes immediately, without waiting for a redeploy.
// Primary path uses the Firestore REST API (CORS-enabled for this origin and
// verified to return live data); falls back to the Web SDK if the fetch fails.
window.loadLiveProducts = async () => {
  const intVal = (f) => {
    if (!f) return undefined;
    if (f.integerValue !== undefined) return Number(f.integerValue);
    if (f.stringValue !== undefined) return Number(f.stringValue);
    return undefined;
  };
  const numVal = (f) => {
    if (!f) return undefined;
    if (f.doubleValue !== undefined) return Number(f.doubleValue);
    if (f.integerValue !== undefined) return Number(f.integerValue);
    if (f.stringValue !== undefined && f.stringValue !== '' && !isNaN(Number(f.stringValue))) return Number(f.stringValue);
    return undefined;
  };
  try {
    const apiKey = "AIzaSyC8srbzH_DcCYQJXe9MNOyy2OHZSaLidIo";
    const url = "https://firestore.googleapis.com/v1/projects/minara5/databases/(default)/documents/products?key=" + apiKey + "&pageSize=500";
    const res = await fetch(url);
    if (!res.ok) throw new Error("REST status " + res.status);
    const data = await res.json();
    if (!data.documents) return [];
    return data.documents.map(d => {
      const id = (d.name || "").split("/").pop();
      const f = d.fields || {};
      const strVal = (x) => (x && typeof x.stringValue === "string") ? x.stringValue : "";
      const customisations = [];
      const imagePaths = [];
      const collectPaths = (v) => {
        if (!v) return;
        v.split(",").forEach(part => {
          const clean = part.trim().split("?")[0];
          if (clean && !clean.startsWith("data:") && !clean.startsWith("blob:")) imagePaths.push(clean);
        });
      };
      if (f.customisations && f.customisations.arrayValue && f.customisations.arrayValue.values) {
        f.customisations.arrayValue.values.forEach(v => {
          const cf = (v && v.mapValue && v.mapValue.fields) || {};
          customisations.push({
            label: (cf.label && cf.label.stringValue) ? cf.label.stringValue : "",
            stock: intVal(cf.stock)
          });
          collectPaths(strVal(cf.image));
          collectPaths(strVal(cf.image_thumb));
        });
      }
      // Cache-busting version = the doc's own last-saved timestamp.
      const tsRaw = strVal(f.timestamp);
      const version = tsRaw ? (Date.parse(tsRaw) || tsRaw) : "";
      if (version) {
        collectPaths(strVal(f.image));
        collectPaths(strVal(f.image_thumb));
        collectPaths(strVal(f.image_zoom));
        collectPaths(strVal(f.standardBottleImg));
        collectPaths(strVal(f.masculinePremiumBottleImg));
        collectPaths(strVal(f.femininePremiumBottleImg));
        if (f.galleryImages && f.galleryImages.arrayValue && f.galleryImages.arrayValue.values) {
          f.galleryImages.arrayValue.values.forEach(v => collectPaths(strVal(v)));
        }
        if (window.minaraRegisterImageVersions) window.minaraRegisterImageVersions(imagePaths, version);
      }
      // Prices travel too so the storefront can price the 2+ bottle saving from the
      // live duo-bundle price (js/core/cart.js) without waiting for a redeploy.
      const priceVal = numVal(f.price);
      const saleVal = numVal(f.salePrice);
      const bundleSizeVal = numVal(f.bundleSize);
      const statusVal = strVal(f.status);
      const sizesVal = (f.sizes && f.sizes.arrayValue && f.sizes.arrayValue.values)
        ? f.sizes.arrayValue.values.map(v => (v && v.stringValue) || '').filter(Boolean)
        : undefined;
      return {
        id,
        stock: intVal(f.stock),
        customisations,
        price: priceVal !== undefined ? priceVal : null,
        salePrice: (saleVal !== undefined && saleVal > 0) ? saleVal : null,
        // Sale display mode ("only" hides the crossed-out price) + the chip next to it.
        saleDisplay: strVal(f.saleDisplay),
        saleBadge: strVal(f.saleBadge),
        // Per-product "Honest Comparison" copy (product page accordion). Empty on docs
        // that never had one - product-core.js only overrides when it is non-empty.
        honestComparison: strVal(f.honestComparison),
        isBundle: !!(f.isBundle && f.isBundle.booleanValue === true),
        bundleSize: bundleSizeVal || 0,
        status: statusVal || 'Active',
        sizes: sizesVal
      };
    });
  } catch (err) {
    console.error("loadLiveProducts REST failed:", err);
    // Fallback: read via the Firestore Web SDK
    try {
      await window.dbPromise;
      if (!window.db || !window.dbCollection || !window.dbGetDocs) return null;
      const snap = await window.dbGetDocs(window.dbCollection(window.db, "products"));
      return snap.docs.map(d => ({ id: d.id, ...d.data() }));
    } catch (e2) {
      console.error("loadLiveProducts SDK fallback failed:", e2);
      return null;
    }
  }
};

// --- DYNAMICALLY LOAD CLOUDFLARE TURNSTILE DEFERRED ---
window.addEventListener('load', () => {
    if (!document.getElementById("cloudflare-turnstile-script")) {
        const script = document.createElement("script");
        script.id = "cloudflare-turnstile-script";
        script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        script.async = true;
        script.defer = true;
        document.head.appendChild(script);
    }
});

// --- PROGRAMMATIC INVISIBLE TURNSTILE CHALLENGE ---
window.runTurnstile = function() {
    return new Promise((resolve) => {
        if (typeof turnstile === 'undefined') {
            console.error("Turnstile not loaded yet.");
            resolve(null);
            return;
        }

        // Create temporary container for Turnstile
        let container = document.getElementById("minara-turnstile-container");
        if (!container) {
            container = document.createElement("div");
            container.id = "minara-turnstile-container";
            container.style.display = "none";
            document.body.appendChild(container);
        }

        container.innerHTML = ""; // Clear previous elements
        const widgetDiv = document.createElement("div");
        container.appendChild(widgetDiv);

        try {
            const widgetId = turnstile.render(widgetDiv, {
                sitekey: "0x4AAAAAADg4x-vWHIwzY7Xu",
                size: "invisible",
                callback: function(token) {
                    resolve(token);
                },
                "error-callback": function(err) {
                    console.error("Turnstile error:", err);
                    resolve(null);
                },
                "expired-callback": function() {
                    console.warn("Turnstile token expired.");
                    resolve(null);
                }
            });
            turnstile.execute(widgetId);
        } catch (e) {
            console.error("Failed to render/execute Turnstile:", e);
            resolve(null);
        }
    });
};
window.getThumbnailImageUrl = function(src, thumbSrc) {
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
window.formatPrice = function(value) {
    if (value === undefined || value === null || isNaN(value)) return "0";
    return Math.round(Number(value)).toString();
};
const formatPrice = window.formatPrice;

// Retail price can be a number (2200) or free text ("3500+", "R2200+", "+"). Helpers handle both.
window.normalizeRetailPrice = function(value) {
    if (value === undefined || value === null) return null;
    const s = String(value).trim();
    if (s === "") return null;
    return s;
};
window.formatRetailLabel = function(value) {
    if (value === undefined || value === null || value === "") return "";
    const raw = String(value).trim();
    const hasPlus = raw.indexOf("+") > -1;
    const num = Number(raw);
    if (!isNaN(num) && num > 0) {
        return "R" + Math.round(num).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (hasPlus ? "+" : "");
    }
    // Free-text that contains digits, e.g. "3500+", "R3500+"
    const digits = String(raw).replace(/[^0-9]/g, "");
    if (digits) {
        const n = Number(digits);
        if (!isNaN(n) && n > 0) {
            const formatted = Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
            return "R" + formatted + (hasPlus ? "+" : "");
        }
    }
    return raw;
};
window.getRetailNumber = function(value) {
    if (value === undefined || value === null || value === "") return null;
    const num = Number(String(value).replace(/[^0-9.]/g, ""));
    return (!isNaN(num) && num > 0) ? num : null;
};


// Global helper to safely render user input from Firestore and prevent XSS
window.escapeHTML = function(str) {
    if (str === null || str === undefined) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
};
/* ===============================
   AUTH & ACCOUNT LOGIC
   Moved to js/core/auth.js
================================ */

/* ===============================
   CART & BAG DRAWER LOGIC
   Moved to js/core/cart.js
================================ */

/* ===============================
   QUALITY OF LIFE (QoL) IMPROVEMENTS
================================ */

// 1. "ADDED TO BAG" Feedback
document.addEventListener('click', (e) => {
    const btn = e.target.closest('.add-to-cart-btn, .add-to-cart, button[onclick*="addToCart"]');
    if (btn && !btn.disabled && !btn.classList.contains('placeholder-btn') && !btn.textContent.includes('CREATE BUNDLE')) {
        const originalText = btn.textContent;
        btn.textContent = "ADDED ✓";
        btn.style.backgroundColor = "#4caf50"; 
        btn.style.color = "#fff";
        btn.style.borderColor = "#4caf50";
        setTimeout(() => {
            btn.textContent = originalText;
            btn.style.backgroundColor = ""; 
            btn.style.color = "";
            btn.style.borderColor = "";
        }, 1500);
    }
});

// 2. Global "Click Outside to Close" & CSS Injections
document.addEventListener('DOMContentLoaded', () => {
    // Inject QoL Global Styles safely
    const style = document.createElement('style');
    style.innerHTML = `
        /* Smooth Scrolling */
        html { scroll-behavior: smooth; }
        
        /* Active Nav Link Styling */
        .active-nav {
            font-weight: bold;
            opacity: 1 !important;
        }
        
        /* Underline effect for active desktop nav (left nav and right header links) */
        .left-nav a.active-nav, nav ul li a.active-nav {
            text-decoration: underline;
            text-underline-offset: 4px;
        }

        /* Hover fix for mobile */
        @media (hover: none) {
            .cart-btn:hover, .account-trigger:hover, .view-more-btn:hover, a:hover, button:hover {
                opacity: inherit;
                background-color: inherit;
                color: inherit;
            }
        }
    `;
    document.head.appendChild(style);

    // Active Navigation Highlighting (Includes query parameter checks for Men's and Women's)
    const rawPage = window.location.pathname.split("/").pop() || "index.html";
    const currentPage = decodeURIComponent(rawPage);
    const currentQuery = window.location.search;
    const currentFull = currentPage + currentQuery;
    
    document.querySelectorAll('.left-nav a, nav ul li a').forEach(link => {
        const linkHref = link.getAttribute('href');
        if (!linkHref) return;
        const decodedHref = decodeURIComponent(linkHref);
        
        // Match the full relative href including query, or fallback to exact page matching if no query is active
        if (decodedHref === currentFull || (currentQuery === "" && decodedHref === currentPage)) {
            link.classList.add('active-nav');
        } else {
            link.classList.remove('active-nav');
        }
    });

    // Dimmer enhancement: Make sure mobile account dropdown closes when clicking outside
    document.addEventListener('click', (e) => {
        const mobileAccBlock = document.getElementById("mobileAccountBlock");
        const mobileDrop = document.getElementById("mobileAccountDropdown");
        const myAcc = document.getElementById("mobileMyAccount");
        
        // If the mobile account dropdown exists and is open
        if (mobileDrop && mobileDrop.style.display === "block") {
            // Check if click was outside the account block
            if (!mobileAccBlock.contains(e.target)) {
                mobileDrop.style.display = "none";
                const arrow = myAcc?.querySelector(".mobile-arrow");
                if (arrow) arrow.style.transform = "rotate(0deg)";
            }
        }
    });

    // Setup newsletter and discounts
    setupMobileNewsletter();
    setupDesktopNewsletter();
    window.applyGlobalDiscount();
});

/* ===============================
   NEWSLETTER SUBSCRIPTIONS & 5% DISCOUNT
================================ */

window.submitNewsletter = async function(event, type) {
    if (event) event.preventDefault();
    
    const emailInput = document.getElementById(type === 'mobile' ? 'mobileNewsletterEmail' : 'desktopSignupEmail');
    const email = emailInput ? emailInput.value.trim() : "";
    
    if (!email) return;
    
    console.log("Submitting email to newsletter: " + email);

    // Get form elements for immediate premium visual feedback
    const form = document.getElementById(type === 'mobile' ? 'mobileNewsletterForm' : 'desktopSignupForm');
    const submitBtn = form ? form.querySelector('button[type="submit"]') : null;
    const originalBtnText = submitBtn ? submitBtn.innerHTML : "SUBMIT";

    // Immediate loading visual state changes
    if (emailInput) emailInput.disabled = true;
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = "SAVING...";
        submitBtn.style.opacity = "0.5";
        submitBtn.style.cursor = "not-allowed";
    }

    // Run Cloudflare Turnstile challenge (proceed even if verification fails/warns due to domain changes)
    let token = null;
    try {
        token = await window.runTurnstile();
    } catch (e) {
        console.warn("Turnstile error:", e);
    }
    if (!token) {
        console.warn("Security verification (Turnstile) returned null or failed. Proceeding with registration anyway.");
    }
    
    try {
        if (window.dbPromise) {
            await window.dbPromise;
        }
        if (window.db && window.dbAddDoc && window.dbCollection) {
            const timeoutPromise = new Promise((_, reject) => 
                setTimeout(() => reject(new Error("Timeout waiting for Firestore")), 10000)
            );
            await Promise.race([
                window.dbAddDoc(window.dbCollection(window.db, "subscribers"), {
                    email: email,
                    timestamp: new Date().toISOString()
                }),
                timeoutPromise
            ]);
            console.log("Newsletter subscription saved to Firebase!");
        } else {
            console.warn("Firestore database reference not available.");
            throw new Error("Firestore not initialized");
        }
    } catch (error) {
        console.error("Firestore write failed, triggering local offline cache fallback. Raw error object:", error);
        console.error("Firestore error code:", error.code);
        
        // Save to offline cache in localStorage so the admin panel can still read it
        try {
            const offlineSubs = JSON.parse(localStorage.getItem("minara_offline_subscribers") || "[]");
            if (!offlineSubs.some(sub => sub.email.toLowerCase() === email.toLowerCase())) {
                offlineSubs.push({
                    email: email,
                    timestamp: new Date().toISOString()
                });
                localStorage.setItem("minara_offline_subscribers", JSON.stringify(offlineSubs));
            }
        } catch (storageError) {
            console.error("Failed to save to local storage:", storageError);
        }
    }

    // Mark as subscribed for early access
    localStorage.setItem("minara_subscribed_early_access", "active");
    localStorage.setItem("minara_discount_email", email);

    // Clean inputs and reset button state
    if (emailInput) {
        emailInput.disabled = false;
        emailInput.value = "";
    }
    if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = originalBtnText;
        submitBtn.style.opacity = "";
        submitBtn.style.cursor = "";
    }

    // Inject fade-in keyframe animations if missing
    if (!document.getElementById('minara-fadein-style')) {
        const style = document.createElement('style');
        style.id = 'minara-fadein-style';
        style.innerHTML = `
            @keyframes fadeIn {
                from { opacity: 0; transform: translateY(4px); }
                to { opacity: 1; transform: translateY(0); }
            }
        `;
        document.head.appendChild(style);
    }
    
    // Show premium styled success alert state
    if (type === 'mobile') {
        const formWrap = document.getElementById("mobileNewsletterFormWrap");
        const successEl = document.getElementById("mobileNewsletterSuccess");
        const promoText = document.querySelector("#mobileNewsletterPromo span");
        if (formWrap) formWrap.style.display = "none";
        if (successEl) {
            successEl.innerHTML = `
                <div style="margin-top: 14px; padding: 8px 16px; border: 1px solid rgba(0, 0, 0, 0.45); border-radius: 0px; animation: fadeIn 0.4s ease; text-align: left; display: inline-block; opacity: 0.75;">
                    <span style="color: #000; font-family: 'Gotham Narrow Bold', sans-serif; font-size: 8px; font-weight: 900; letter-spacing: 1px; text-transform: uppercase;">✓ SUBSCRIBED</span>
                </div>
            `;
            successEl.style.display = "block";
        }
        if (promoText) promoText.textContent = "SUBSCRIBED";
    } else {
        const form = document.getElementById("desktopSignupForm");
        const successEl = document.getElementById("desktopSignupSuccess");
        if (form) form.style.display = "none";
        if (successEl) {
            successEl.innerHTML = `
                <div style="margin-top: 14px; padding: 8px 16px; border: 1px solid rgba(0, 0, 0, 0.45); border-radius: 0px; animation: fadeIn 0.4s ease; text-align: left; display: inline-block; opacity: 0.75;">
                    <span style="color: #000; font-family: 'Gotham Narrow Bold', sans-serif; font-size: 8px; font-weight: 900; letter-spacing: 1px; text-transform: uppercase;">✓ SUCCESSFULLY SUBSCRIBED</span>
                </div>
            `;
            successEl.style.display = "block";
        }
    }
    
    if (typeof renderCartUI === 'function') {
        renderCartUI();
    }
};

window.applyGlobalDiscount = function() {
    const hasDiscount = localStorage.getItem("minara_discount_5") === "active";
    if (!hasDiscount) return;
    
    // 1. Homepage product cards
    const hpPrices = document.querySelectorAll(".hp-price");
    hpPrices.forEach(el => {
        if ((el.textContent.includes("R749") || el.textContent.includes("R749.00")) && !el.querySelector(".old-price")) {
            el.innerHTML = `<span class="old-price" style="text-decoration: line-through; opacity: 0.5; margin-right: 8px;">R749</span><span style="color: #1106e8; font-weight: bold;">R712</span>`;
        }
    });
    
    // 2. Catalog page product cards
    const catPrices = document.querySelectorAll(".price");
    catPrices.forEach(el => {
        if ((el.textContent.includes("R749") || el.textContent.includes("R749.00")) && !el.querySelector(".old-price")) {
            el.innerHTML = `<span class="old-price" style="text-decoration: line-through; opacity: 0.5; margin-right: 8px;">R749</span><span style="color: #1106e8; font-weight: bold;">R712</span>`;
        }
    });
    
    // 3. Product detail pages
    const productPrices = document.querySelectorAll(".product-price");
    productPrices.forEach(el => {
        if ((el.textContent.includes("R749") || el.textContent.includes("R749.00")) && !el.querySelector(".old-price")) {
            el.innerHTML = `<span class="old-price" style="text-decoration: line-through; opacity: 0.5; margin-right: 8px;">R749</span><span style="color: #1106e8; font-weight: bold;">R712</span>`;
        }
    });

    // 4. Dispatch re-render event for dynamic products
    window.dispatchEvent(new Event("minaraDiscountActivated"));
};

function setupMobileNewsletter() {
    const menuPanel = document.getElementById("menuPanel");
    if (!menuPanel) return;
    
    let mobileNews = document.getElementById("mobileNewsletterBlock");
    if (!mobileNews) {
        mobileNews = document.createElement("div");
        mobileNews.id = "mobileNewsletterBlock";
        mobileNews.style.cssText = `
            margin-top: auto;
            border-top: 1px solid #eaeaea;
            padding-top: 28px;
            padding-bottom: 10px;
        `;
        
        mobileNews.innerHTML = `
            <div id="mobileNewsletterPromo" style="font-family: 'Gotham Narrow Bold', sans-serif; font-size: 8.5px; font-weight: 900; letter-spacing: 3.5px; text-transform: uppercase; color: #999999; margin-bottom: 14px;">
                <span>SUBSCRIBE FOR EARLY ACCESS</span>
            </div>
            <div id="mobileNewsletterFormWrap" style="display: block;">
                <form id="mobileNewsletterForm" style="display: flex; border-bottom: 1px solid #000000; padding-bottom: 6px;">
                    <input type="email" id="mobileNewsletterEmail" placeholder="Enter your email" required style="border: none; background: transparent; font-family: inherit; font-size: 11px; letter-spacing: 0.8px; color: #000000; width: 100%; outline: none; text-transform: none;">
                    <button type="submit" style="background: transparent; border: none; font-family: 'Gotham Narrow Bold', sans-serif; font-size: 10px; font-weight: 900; letter-spacing: 2px; text-transform: uppercase; color: #000000; cursor: pointer; padding: 0 4px; width: auto; margin: 0; transition: opacity 0.25s ease;">SUBMIT</button>
                </form>
            </div>
            <div id="mobileNewsletterSuccess" style="display: none;"></div>
        `;
        
        menuPanel.appendChild(mobileNews);
        
        const form = mobileNews.querySelector("#mobileNewsletterForm");
        form.onsubmit = (e) => {
            window.submitNewsletter(e, 'mobile');
        };
    }
    
    const isSubscribed = localStorage.getItem("minara_subscribed_early_access") === "active";
    if (isSubscribed) {
        const formWrap = document.getElementById("mobileNewsletterFormWrap");
        const successEl = document.getElementById("mobileNewsletterSuccess");
        if (formWrap) formWrap.style.display = "none";
        if (successEl) {
            successEl.innerHTML = `
                <div style="margin-top: 14px; padding: 8px 16px; border: 1px solid rgba(0, 0, 0, 0.45); border-radius: 0px; animation: fadeIn 0.4s ease; text-align: left; display: inline-block; opacity: 0.75;">
                    <span style="color: #000; font-family: 'Gotham Narrow Bold', sans-serif; font-size: 8px; font-weight: 900; letter-spacing: 1px; text-transform: uppercase;">✓ SUBSCRIBED</span>
                </div>
            `;
            successEl.style.display = "block";
        }
        const promoText = document.querySelector("#mobileNewsletterPromo span");
        if (promoText) promoText.textContent = "SUBSCRIBED";
    }
}

function setupDesktopNewsletter() {
    const isSubscribed = localStorage.getItem("minara_subscribed_early_access") === "active";
    if (isSubscribed) {
        const form = document.getElementById("desktopSignupForm");
        const successEl = document.getElementById("desktopSignupSuccess");
        if (form) form.style.display = "none";
        if (successEl) {
            successEl.innerHTML = `
                <div style="margin-top: 14px; padding: 8px 16px; border: 1px solid rgba(0, 0, 0, 0.45); border-radius: 0px; animation: fadeIn 0.4s ease; text-align: left; display: inline-block; opacity: 0.75;">
                    <span style="color: #000; font-family: 'Gotham Narrow Bold', sans-serif; font-size: 8px; font-weight: 900; letter-spacing: 1px; text-transform: uppercase;">✓ SUCCESSFULLY SUBSCRIBED</span>
                </div>
            `;
            successEl.style.display = "block";
        }
    }
}

// ==========================================
// OUT-OF-STOCK "NOTIFY ME" CAPTURE
// ==========================================
// One modal for every entry point (home/catalog cards and the product page).
// A request is written to the `stock_notifications` collection with the product
// id + name, so the admin "Notifications & Requests" tab lists exactly which
// item each customer is waiting for. Firestore rules allow anonymous create and
// admin-only read, which is all this needs.
(function() {
    const MODAL_ID = "minaraStockNotifyModal";

    window.minaraBellIcon = function (size, color) {
        const s = size || 13;
        const c = color || "currentColor";
        return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="${c}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0;vertical-align:middle;"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.7 21a2 2 0 0 1-3.4 0"></path></svg>`;
    };

    function injectStyles() {
        if (document.getElementById("minara-stock-notify-style")) return;
        const style = document.createElement("style");
        style.id = "minara-stock-notify-style";
        style.textContent = `
            #${MODAL_ID} { position: fixed; inset: 0; z-index: 4000; display: none; align-items: center; justify-content: center; padding: 18px; background: rgba(0,0,0,0.55); backdrop-filter: blur(2px); }
            #${MODAL_ID}.active { display: flex; }
            #${MODAL_ID} .sn-panel { width: 100%; max-width: 380px; background: #fff; border: 1px solid #111; padding: 26px 24px 22px; box-sizing: border-box; font-family: 'Gotham Narrow Book', Helvetica, Arial, sans-serif; animation: snFade .18s ease; }
            @keyframes snFade { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
            #${MODAL_ID} .sn-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
            #${MODAL_ID} .sn-eyebrow { font-family: 'Gotham Narrow Bold', sans-serif; font-size: 8px; font-weight: bold; letter-spacing: 2px; text-transform: uppercase; color: #999; display: flex; align-items: center; gap: 6px; }
            #${MODAL_ID} .sn-close { background: none; border: none; font-size: 16px; line-height: 1; color: #111; cursor: pointer; padding: 0 0 0 10px; font-family: inherit; }
            #${MODAL_ID} .sn-product { font-family: 'Gotham Narrow Bold', sans-serif; font-size: 16px; font-weight: bold; letter-spacing: 1px; text-transform: uppercase; color: #111; margin: 14px 0 8px; }
            #${MODAL_ID} .sn-copy { font-size: 11px; line-height: 1.65; color: #555; margin: 0 0 18px; letter-spacing: 0.2px; }
            #${MODAL_ID} .sn-form { display: flex; align-items: center; gap: 8px; border-bottom: 1px solid #111; padding-bottom: 6px; }
            #${MODAL_ID} .sn-input { flex: 1; border: none; outline: none; background: transparent; font-family: inherit; font-size: 12px; letter-spacing: 0.5px; color: #111; padding: 4px 0; min-width: 0; }
            #${MODAL_ID} .sn-submit { display: inline-flex; align-items: center; gap: 6px; background: #111; color: #fff; border: 1px solid #111; font-family: 'Gotham Narrow Bold', sans-serif; font-size: 9px; font-weight: bold; letter-spacing: 1.6px; text-transform: uppercase; padding: 11px 14px; cursor: pointer; white-space: nowrap; transition: background .18s ease, color .18s ease; }
            #${MODAL_ID} .sn-submit:hover { background: #fff; color: #111; }
            #${MODAL_ID} .sn-submit[disabled] { opacity: 0.5; cursor: default; }
            #${MODAL_ID} .sn-fine { font-size: 9px; letter-spacing: 0.4px; color: #9a9a9a; margin: 12px 0 0; line-height: 1.5; }
            #${MODAL_ID} .sn-error { display: none; font-size: 10px; font-weight: bold; letter-spacing: 0.4px; color: #c0392b; margin-top: 10px; }
            #${MODAL_ID} .sn-success { display: none; text-align: center; padding: 18px 0 6px; }
            #${MODAL_ID} .sn-success .sn-check { width: 34px; height: 34px; margin: 0 auto 12px; border: 1px solid #111; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 15px; }
            #${MODAL_ID} .sn-success-title { font-family: 'Gotham Narrow Bold', sans-serif; font-size: 12px; font-weight: bold; letter-spacing: 1.4px; text-transform: uppercase; color: #111; }
            #${MODAL_ID} .sn-success-copy { font-size: 10.5px; color: #666; margin-top: 8px; line-height: 1.6; }
            @media (max-width: 900px) {
                #${MODAL_ID} .sn-submit { padding: 10px 11px; font-size: 8.5px; letter-spacing: 1.2px; }
            }
        `;
        document.head.appendChild(style);
    }

    function buildModal() {
        injectStyles();
        let modal = document.getElementById(MODAL_ID);
        if (modal) return modal;

        modal = document.createElement("div");
        modal.id = MODAL_ID;
        modal.setAttribute("role", "dialog");
        modal.setAttribute("aria-modal", "true");
        modal.innerHTML = `
            <div class="sn-panel" role="document">
                <div class="sn-top">
                    <div class="sn-eyebrow">${window.minaraBellIcon(11)} OUT OF STOCK</div>
                    <button type="button" class="sn-close" aria-label="Close">&#10005;</button>
                </div>
                <div class="sn-product" id="snProductName">THIS FRAGRANCE</div>
                <p class="sn-copy">Leave your email and we will let you know the moment this bottle is back in stock.</p>
                <form class="sn-form" id="snForm" novalidate>
                    <input type="email" class="sn-input" id="snEmail" placeholder="ENTER YOUR EMAIL" autocomplete="email" required>
                    <button type="submit" class="sn-submit" id="snSubmit">${window.minaraBellIcon(11, "#fff")} <span>NOTIFY ME</span></button>
                </form>
                <div class="sn-error" id="snError"></div>
                <p class="sn-fine">We only use this address to tell you about this item. No newsletters unless you ask.</p>
                <div class="sn-success" id="snSuccess">
                    <div class="sn-check">&#10003;</div>
                    <div class="sn-success-title">YOU'RE ON THE LIST</div>
                    <div class="sn-success-copy" id="snSuccessCopy">We'll email you as soon as it's back.</div>
                </div>
            </div>`;
        document.body.appendChild(modal);

        const close = () => {
            modal.classList.remove("active");
            document.body.style.overflow = modal.dataset.prevOverflow || "";
        };
        modal.querySelector(".sn-close").addEventListener("click", close);
        modal.addEventListener("click", (e) => { if (e.target === modal) close(); });
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && modal.classList.contains("active")) close();
        });
        modal._close = close;
        return modal;
    }

    window.openStockNotify = function (productId, productName) {
        const modal = buildModal();
        const form = modal.querySelector("#snForm");
        const input = modal.querySelector("#snEmail");
        const submit = modal.querySelector("#snSubmit");
        const errorEl = modal.querySelector("#snError");
        const successEl = modal.querySelector("#snSuccess");
        const productEl = modal.querySelector("#snProductName");
        const successCopy = modal.querySelector("#snSuccessCopy");

        const label = String(productName || "").trim() || "THIS FRAGRANCE";
        productEl.textContent = label;
        errorEl.style.display = "none";
        successEl.style.display = "none";
        form.style.display = "";
        input.value = "";
        submit.disabled = false;
        submit.innerHTML = `${window.minaraBellIcon(11, "#fff")} <span>NOTIFY ME</span>`;
        modal.dataset.prevOverflow = document.body.style.overflow || "";
        document.body.style.overflow = "hidden";
        modal.classList.add("active");
        setTimeout(() => input.focus(), 60);

        form.onsubmit = async (e) => {
            e.preventDefault();
            const email = String(input.value || "").trim();
            if (!/^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/.test(email)) {
                errorEl.textContent = "Please enter a valid email address.";
                errorEl.style.display = "block";
                input.focus();
                return;
            }
            errorEl.style.display = "none";
            submit.disabled = true;
            submit.innerHTML = "SAVING...";

            try {
                if (window.dbPromise) { try { await window.dbPromise; } catch (dbErr) {} }
                if (!window.db || !window.dbAddDoc || !window.dbCollection) {
                    throw new Error("Firestore is not ready yet");
                }
                await window.dbAddDoc(window.dbCollection(window.db, "stock_notifications"), {
                    email: email,
                    emailLower: email.toLowerCase(),
                    productId: String(productId || ""),
                    productName: label,
                    size: window.selectedProductSize || window.selectedSize || "",
                    source: "notify-me",
                    timestamp: new Date().toISOString()
                });
                successCopy.textContent = `We'll email ${email} as soon as ${label} is back.`;
                form.style.display = "none";
                successEl.style.display = "block";
                setTimeout(() => { if (modal._close) modal._close(); }, 2600);
            } catch (err) {
                console.error("Notify-me request failed:", err);
                submit.disabled = false;
                submit.innerHTML = `${window.minaraBellIcon(11, "#fff")} <span>NOTIFY ME</span>`;
                errorEl.textContent = "We couldn't save that just now. Please try again in a moment.";
                errorEl.style.display = "block";
            }
        };
    };


})();

// --- DYNAMIC CUSTOM TEXT LOADER ---
// Compliance guard: admin/Firestore copy that reintroduces clone/dupe/replica
// wording is ignored so the reviewed copy on the page always wins. "Inspired by"
// and "designer" are allowed - the storefront sells designer-inspired extraits.
window.minaraComplianceOk = function (minaraText) {
    const value = String(minaraText || "").toLowerCase();
    if (!value) return true;
    const blocked = ["{" + "br" + "and}", "cl" + "one", "dupe", "replica",
        "counterfeit", "knock-off", "match", "similarity" + " index", "olfactory" + " profile",
        "payfast", "1:1"];
    return !blocked.some(function (token) { return value.includes(token); });
};

function minaraTextListOk(list) {
    if (!Array.isArray(list)) return false;
    return list.every(function (item) {
        if (!item) return true;
        return window.minaraComplianceOk(item.title) && window.minaraComplianceOk(item.description);
    });
}
const DEFAULT_FOOTER_DESCRIPTION = "STUDIO EXTRAIT — South Africa's home of premium extrait de parfum. We craft niche-inspired fragrances at a dense 25% concentration that mirror the world's most iconic designer scents — for a fraction of the price. Every bottle is macerated to perfection for powerful projection and all-day longevity, delivering genuine affordable luxury straight to your door. Free nationwide delivery on orders over R700. Find your signature scent.\n\nStandard designers dilute to 10–15%. We formulate at a dense 25% Extrait concentration for maximum projection and longevity that easily outlasts the original.";

// Copy revision. Site Texts written before this revision still carry the old
// compliance wording, so they are ignored until the owner re-publishes the
// block from the admin (which stamps the revision - see admin-settings.js).
const CUSTOM_TEXT_REVISION = 20261123;
function customTextRevisionOk(data) {
    return Number(data && data.custom_text_version) >= CUSTOM_TEXT_REVISION;
}

// The courier fee was R85 with a R650 free-delivery threshold until 2026-12-22, when
// both became R60 / R700. Site Texts saved before that still carry the old numbers,
// and a stored copy (Firestore `settings/custom_text`, or the localStorage cache)
// BEATS custom_text_settings.json in this file - so the storefront rewrites the
// retired numbers on the way in instead of printing a fee we no longer charge.
// "R85" only counts as the courier fee when the sentence is about delivery/shipping,
// so a genuine R85 price in some other sentence is left untouched.
function fixStaleShippingString(text) {
    if (typeof text !== "string" || !text) return text;
    var out = text.replace(/R\s?85\b/g, function (match, offset, whole) {
        var ctx = whole.slice(Math.max(0, offset - 90), offset + 90).toLowerCase();
        return /deliver|courier|ship|postage|fee/.test(ctx) ? "R60" : match;
    });
    // The free-delivery threshold moved R650 -> R700 at the same time.
    out = out.replace(/R\s?650\b/g, "R700");
    return out;
}

function minaraFixStaleShippingCopy(value) {
    if (typeof value === "string") return fixStaleShippingString(value);
    if (Array.isArray(value)) return value.map(minaraFixStaleShippingCopy);
    if (value && typeof value === "object") {
        var out = {};
        Object.keys(value).forEach(function (key) {
            out[key] = minaraFixStaleShippingCopy(value[key]);
        });
        return out;
    }
    return value;
}
window.minaraFixStaleShippingCopy = minaraFixStaleShippingCopy;

function applyCustomText(data) {
    if (!data) return;
    // Never print the retired R85 fee / R650 threshold from a stored copy.
    data = minaraFixStaleShippingCopy(data);
    
    // 1. Update features if on index page
    if (data.features && customTextRevisionOk(data) && minaraTextListOk(data.features)) {
        const titleElms = document.querySelectorAll('.brand-feature-title');
        const descElms = document.querySelectorAll('.brand-feature-description');
        data.features.forEach((feature, idx) => {
            if (titleElms[idx] && feature.title) titleElms[idx].textContent = feature.title;
            if (descElms[idx] && feature.description) descElms[idx].textContent = feature.description;
        });
    }
    
    // 2. Update trust banner if exists
    if (data.trust_banner && minaraTextListOk(data.trust_banner)) {
        const trustItems = document.querySelectorAll('.trust-item');
        data.trust_banner.forEach((item, idx) => {
            if (trustItems[idx]) {
                const spans = trustItems[idx].querySelectorAll('span');
                if (spans.length >= 2) {
                    if (item.title) spans[0].textContent = item.title;
                    if (item.description) spans[1].textContent = item.description;
                }
            }
        });
    }

    // 3. Update footer description (single master injected on every page)
    const storedFooter = (customTextRevisionOk(data) && window.minaraComplianceOk(data.footer_description)) ? data.footer_description : "";
    const footerDescription = storedFooter || DEFAULT_FOOTER_DESCRIPTION;
    document.querySelectorAll('.footer-description').forEach(footerEl => {
        footerEl.textContent = footerDescription;
        // The footer copy is two paragraphs; keep the line break visible.
        if (footerDescription.indexOf("\n") !== -1) footerEl.style.whiteSpace = "pre-line";
    });
}

// Immediately load cache and fetch update
(function() {
    try {
        const cached = localStorage.getItem("minara_custom_text");
        if (cached) {
            const raw = JSON.parse(cached);
            const data = minaraFixStaleShippingCopy(raw);
            // Heal the cache too, so the old fee cannot come back on the next load.
            if (JSON.stringify(data) !== JSON.stringify(raw)) {
                try { localStorage.setItem("minara_custom_text", JSON.stringify(data)); } catch (e) { }
            }
            if (document.readyState === "loading") {
                document.addEventListener("DOMContentLoaded", () => applyCustomText(data));
            } else {
                applyCustomText(data);
            }
        }
    } catch (e) {
        console.error("Failed to load cached custom text:", e);
    }
    
    const fetchLatest = async () => {
        try {
            if (window.dbPromise) await window.dbPromise;
            if (window.db && window.dbDoc && window.dbGetDoc) {
                const docSnap = await window.dbGetDoc(window.dbDoc(window.db, "settings", "custom_text"));
                if (docSnap && docSnap.exists()) {
                    const data = minaraFixStaleShippingCopy(docSnap.data());
                    localStorage.setItem("minara_custom_text", JSON.stringify(data));
                    applyCustomText(data);
                    return;
                }
            }
        } catch (fsErr) { }

        fetch('custom_text_settings.json?t=' + Date.now())
            .then(res => {
                if (!res.ok) throw new Error("Status " + res.status);
                return res.json();
            })
            .then(data => {
                const fixed = minaraFixStaleShippingCopy(data);
                localStorage.setItem("minara_custom_text", JSON.stringify(fixed));
                applyCustomText(fixed);
            })
            .catch(err => {
                console.warn("Could not fetch latest custom text settings:", err);
            });
    };
    
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", fetchLatest);
    } else {
        fetchLatest();
    }
})();

// ==========================================
// DYNAMIC FRAGRANCE SEARCH DRAWER & LOGIC
// Moved to js/core/search.js
// ==========================================

// Centralized Stock Management, Reservation & Rollback moved to js/core/cart.js


