// Studio Extrait - Admin Cart Settings (2nd-bottle upsell toggle)
//
// One switch that publishes the storefront's upsell flag. It is written to BOTH
// places the storefront can see:
//   * the admin-only Firestore doc `settings/cart` (an instant value for this page's
//     own "what is live right now" read), and
//   * `cart_settings.json` through the `syncToGithub` callable, which the GitHub
//     Action redeploys to Hosting (the public file js/core/cart.js actually reads).
// Default OFF: a missing document/file never switches the offer on.
(function() {
  const DEFAULT_SETTINGS = { upsellEnabled: false };

  function reflect(enabled) {
    const cb = document.getElementById("cartUpsellEnabled");
    if (cb) cb.checked = !!enabled;

    const label = document.getElementById("cartUpsellStateLabel");
    if (label) {
      label.textContent = enabled ? "ON" : "OFF";
      label.style.color = enabled ? "var(--accent)" : "var(--danger)";
    }

    const track = document.getElementById("cartUpsellTrack");
    if (track) track.style.background = enabled ? "var(--accent)" : "#3a3a44";

    const knob = document.getElementById("cartUpsellKnob");
    if (knob) {
      knob.style.left = enabled ? "30px" : "4px";
      knob.style.background = enabled ? "#000" : "#fff";
    }

    const note = document.getElementById("cartUpsellStateNote");
    if (note) {
      note.textContent = enabled
        ? "The 2nd-bottle upsell is showing to shoppers."
        : "The 2nd-bottle upsell is hidden from shoppers.";
    }
  }

  function setStatus(text, tone) {
    const el = document.getElementById("cartSettingsStatus");
    if (!el) return;
    el.textContent = text;
    el.style.color = tone === "error" ? "var(--danger)" : (tone === "ok" ? "var(--success)" : "var(--text-muted)");
  }

  window.loadCartSettings = async function() {
    setStatus("Loading current setting…");
    let data = null;

    // Firestore is the most recent value (it is written the instant the switch is
    // flipped, before the Hosting redeploy lands).
    if (window.db && window.dbDoc && window.dbGetDoc) {
      try {
        const snap = await window.dbGetDoc(window.dbDoc(window.db, "settings", "cart"));
        if (snap && snap.exists()) data = snap.data() || {};
      } catch (err) {
        console.warn("Could not read settings/cart:", err);
      }
    }

    // Fall back to the published JSON when there is no Firestore doc yet.
    if (!data) {
      try {
        const res = await fetch("cart_settings.json?t=" + Date.now(), { cache: "no-store" });
        if (res && res.ok) data = await res.json();
      } catch (err) {
        console.warn("Could not read cart_settings.json:", err);
      }
    }

    const settings = Object.assign({}, DEFAULT_SETTINGS, data || {});
    reflect(settings.upsellEnabled === true);
    setStatus(
      settings.upsellEnabled === true
        ? "Upsell is ON and published. Shoppers will see the 2nd-bottle offer."
        : "Upsell is OFF and published. Shoppers will not see the 2nd-bottle offer.",
      "ok"
    );
  };

  // The switch saves itself on change, so it works like a single toggle button.
  window.handleToggleUpsell = function() {
    const cb = document.getElementById("cartUpsellEnabled");
    const enabled = !!(cb && cb.checked);
    reflect(enabled);
    window.saveCartSettings();
  };

  window.saveCartSettings = async function() {
    const cb = document.getElementById("cartUpsellEnabled");
    const enabled = !!(cb && cb.checked);
    const payload = { upsellEnabled: enabled, updatedAt: new Date().toISOString() };
    const toggle = cb;
    if (toggle) toggle.disabled = true;
    setStatus("Saving & publishing…");

    let dbSaved = false;
    let gitSynced = false;

    if (window.db && window.dbDoc && window.dbSetDoc) {
      try {
        await window.dbSetDoc(window.dbDoc(window.db, "settings", "cart"), payload, { merge: true });
        dbSaved = true;
      } catch (err) {
        console.error("Cart settings Firestore save failed:", err);
      }
    }

    if (window.syncToGithubCallable) {
      try {
        const res = await window.syncToGithubCallable({ action: "saveCartSettings", payload: payload });
        gitSynced = !!(res && res.data && res.data.success);
      } catch (err) {
        console.error("Cart settings GitHub sync failed:", err);
      }
    }

    if (toggle) toggle.disabled = false;

    if (gitSynced) {
      setStatus(
        enabled
          ? "Upsell switched ON and published. Live in a moment once Hosting redeploys."
          : "Upsell switched OFF and published. Live in a moment once Hosting redeploys.",
        "ok"
      );
    } else if (dbSaved) {
      setStatus("Saved to the database, but publishing to GitHub failed. The storefront will change once a publish succeeds.", "error");
    } else {
      setStatus("Could not save the setting. Check your connection and try again.", "error");
    }
  };
})();
