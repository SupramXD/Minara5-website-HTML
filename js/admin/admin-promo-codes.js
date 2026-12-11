// Studio Extrait - Admin Promo Codes Module
//
// Codes live in `promo_codes/<CODE>` and are ADMIN-ONLY in firestore.rules - the
// storefront never reads this collection. Everything that actually spends a code
// (validation, the discount amount, the per-order hold and its redemption) happens in
// Cloud Functions (`validatePromoCode`, `createYocoCheckout`, `createOzowCheckout` and
// the payment webhooks), so this panel only creates and edits the records.
//
// Field notes:
//   type        "percent" (1-100) or "amount" (R off)
//   value       percent points, or rand
//   maxUses     0 = unlimited; counted from live redemption documents, never from a
//               client counter
//   minSubtotal minimum goods value (after the 2+ bottle saving) the code applies to
//   expiresAt   ISO timestamp; empty = never expires
//   oncePerEmail default ON - one use per email address
//   active      a switched-off code is refused even if it still has uses left

(function() {
  const COLLECTION = 'promo_codes';
  const CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{2,23}$/;

  let loadedPromoCodes = [];

  function text(id) {
    const el = document.getElementById(id);
    return el ? String(el.value || '').trim() : '';
  }

  function rand(value) {
    const n = Math.round((Number(value) || 0) * 100) / 100;
    return 'R' + n;
  }

  function setMessage(message, isError) {
    const el = document.getElementById('promoFormMessage');
    if (!el) return;
    el.textContent = message || '';
    el.style.color = isError ? '#f87171' : 'var(--accent)';
  }

  function describe(promo) {
    if (!promo) return '';
    const value = Number(promo.value) || 0;
    return promo.type === 'percent' ? `${Math.round(value)}% off` : `${rand(value)} off`;
  }

  function expiryText(value) {
    if (!value) return 'Never';
    const when = Date.parse(value);
    if (!Number.isFinite(when)) return 'Never';
    const day = new Date(when).toISOString().slice(0, 10);
    return when < Date.now() ? `${day} (expired)` : day;
  }

  async function fetchAll() {
    if (!window.db || !window.dbCollection || !window.dbGetDocs) {
      throw new Error('Database not initialized');
    }
    const collectionRef = window.dbCollection(window.db, COLLECTION);
    // Newest first; if the orderBy needs an index this project has not built yet, fall
    // back to an unordered read rather than showing an empty panel.
    try {
      const q = window.dbQuery(collectionRef, window.dbOrderBy('createdAt', 'desc'));
      const snap = await window.dbGetDocs(q);
      return snap.docs.map((doc) => Object.assign({ id: doc.id }, doc.data()));
    } catch (orderErr) {
      const snap = await window.dbGetDocs(collectionRef);
      return snap.docs.map((doc) => Object.assign({ id: doc.id }, doc.data()));
    }
  }

  window.loadPromoCodes = async function() {
    const body = document.getElementById('promoCodesTableBody');
    const countEl = document.getElementById('promoCodesCount');
    if (!body) return;
    body.innerHTML = `<tr><td colspan="8" style="text-align:center; opacity:0.5; padding:30px;">Loading promo codes from Firestore...</td></tr>`;

    try {
      loadedPromoCodes = await fetchAll();
      loadedPromoCodes.sort((a, b) => String(a.id).localeCompare(String(b.id)));
      if (countEl) {
        const active = loadedPromoCodes.filter((p) => p.active !== false).length;
        countEl.textContent = `${loadedPromoCodes.length} code${loadedPromoCodes.length === 1 ? '' : 's'} · ${active} active`;
      }
      renderRows();
      setMessage('', false);
    } catch (err) {
      console.error('Could not load promo codes:', err);
      body.innerHTML = `<tr><td colspan="8" style="text-align:center; color:#f87171; padding:30px;">Could not load promo codes: ${String((err && err.message) || err)}</td></tr>`;
    }
  };


  function renderRows() {
    const body = document.getElementById('promoCodesTableBody');
    if (!body) return;
    body.innerHTML = '';

    if (loadedPromoCodes.length === 0) {
      body.innerHTML = `<tr><td colspan="8" style="text-align:center; opacity:0.5; padding:30px;">No promo codes yet - create one above.</td></tr>`;
      return;
    }

    loadedPromoCodes.forEach((promo) => {
      const tr = document.createElement('tr');

      const codeTd = document.createElement('td');
      codeTd.style.color = 'var(--accent)';
      codeTd.style.fontWeight = 'bold';
      codeTd.textContent = promo.id;
      tr.appendChild(codeTd);

      const typeTd = document.createElement('td');
      typeTd.textContent = promo.type === 'percent' ? 'Percent off' : 'Amount off';
      tr.appendChild(typeTd);

      const valueTd = document.createElement('td');
      valueTd.textContent = describe(promo);
      tr.appendChild(valueTd);

      const usesTd = document.createElement('td');
      const maxUses = Number(promo.maxUses) || 0;
      usesTd.textContent = `${Number(promo.uses) || 0} / ${maxUses > 0 ? maxUses : 'unlimited'}`;
      tr.appendChild(usesTd);

      const minTd = document.createElement('td');
      minTd.textContent = Number(promo.minSubtotal) > 0 ? rand(promo.minSubtotal) : '—';
      tr.appendChild(minTd);

      const expiryTd = document.createElement('td');
      expiryTd.textContent = expiryText(promo.expiresAt);
      tr.appendChild(expiryTd);

      const statusTd = document.createElement('td');
      const badge = document.createElement('span');
      const isActive = promo.active !== false;
      badge.className = `status-badge ${isActive ? 'shipped' : 'pending'}`;
      badge.textContent = isActive ? 'Active' : 'Paused';
      statusTd.appendChild(badge);
      if (promo.oncePerEmail !== false) {
        const once = document.createElement('div');
        once.style.fontSize = '9px';
        once.style.opacity = '0.55';
        once.style.marginTop = '4px';
        once.textContent = 'one use per email';
        statusTd.appendChild(once);
      }
      tr.appendChild(statusTd);

      const actionsTd = document.createElement('td');
      const toggleBtn = document.createElement('button');
      toggleBtn.className = 'btn-action';
      toggleBtn.style.marginRight = '8px';
      toggleBtn.textContent = isActive ? 'Pause' : 'Activate';
      toggleBtn.onclick = () => window.togglePromoCode(promo.id, !isActive);
      actionsTd.appendChild(toggleBtn);

      const deleteBtn = document.createElement('button');
      deleteBtn.className = 'btn-action';
      deleteBtn.style.color = '#f87171';
      deleteBtn.textContent = 'Delete';
      deleteBtn.onclick = () => window.deletePromoCode(promo.id);
      actionsTd.appendChild(deleteBtn);
      tr.appendChild(actionsTd);

      body.appendChild(tr);
    });
  }


  window.createPromoCode = async function(event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();

    const code = text('promoCodeName').toUpperCase().replace(/\s+/g, '');
    const type = text('promoCodeType') === 'percent' ? 'percent' : 'amount';
    const value = Number(text('promoCodeValue'));
    const maxUses = Math.floor(Number(text('promoCodeMaxUses') || 0));
    const minSubtotal = Number(text('promoCodeMinSubtotal') || 0);
    const expiresRaw = text('promoCodeExpires');
    const onceEl = document.getElementById('promoCodeOncePerEmail');
    const activeEl = document.getElementById('promoCodeActive');
    const oncePerEmail = onceEl ? onceEl.checked : true;
    const active = activeEl ? activeEl.checked : true;

    if (!CODE_PATTERN.test(code)) {
      setMessage('Codes are 3-24 characters: A-Z, 0-9 and dashes only.', true);
      return;
    }
    if (!Number.isFinite(value) || value <= 0) {
      setMessage('Enter a discount value greater than zero.', true);
      return;
    }
    if (type === 'percent' && value > 100) {
      setMessage('A percentage discount cannot be more than 100%.', true);
      return;
    }
    if (type === 'amount' && value > 100000) {
      setMessage('An amount discount cannot be more than R100 000.', true);
      return;
    }
    if (!Number.isFinite(maxUses) || maxUses < 0) {
      setMessage('Uses must be 0 (unlimited) or a whole number.', true);
      return;
    }
    if (!Number.isFinite(minSubtotal) || minSubtotal < 0) {
      setMessage('The minimum order must be 0 or more.', true);
      return;
    }

    let expiresAt = '';
    if (expiresRaw) {
      // End of the chosen day, so a code still works on its expiry date.
      const when = new Date(`${expiresRaw}T23:59:59`);
      if (!Number.isFinite(when.getTime())) {
        setMessage('That expiry date is not valid.', true);
        return;
      }
      expiresAt = when.toISOString();
    }

    try {
      const ref = window.dbDoc(window.db, COLLECTION, code);
      const existing = await window.dbGetDoc(ref);
      const payload = {
        code: code,
        type: type,
        value: value,
        maxUses: maxUses,
        minSubtotal: minSubtotal,
        expiresAt: expiresAt,
        oncePerEmail: !!oncePerEmail,
        active: !!active,
        updatedAt: new Date().toISOString(),
        updatedBy: (window.auth && window.auth.currentUser && window.auth.currentUser.email) || ''
      };
      if (!existing.exists()) {
        payload.createdAt = new Date().toISOString();
        payload.uses = 0;
      }
      await window.dbSetDoc(ref, payload, { merge: true });
      setMessage(`${code} saved (${describe({ type, value })}${maxUses > 0 ? `, ${maxUses} uses` : ''}).`, false);
      const form = document.getElementById('promoCodeForm');
      if (form) form.reset();
      if (activeEl) activeEl.checked = true;
      if (onceEl) onceEl.checked = true;
      await window.loadPromoCodes();
    } catch (err) {
      console.error('Could not save the promo code:', err);
      setMessage(`Could not save that code: ${String((err && err.message) || err)}`, true);
    }
  };

  window.togglePromoCode = async function(codeId, active) {
    try {
      await window.dbUpdateDoc(window.dbDoc(window.db, COLLECTION, codeId), {
        active: !!active,
        updatedAt: new Date().toISOString()
      });
      await window.loadPromoCodes();
    } catch (err) {
      setMessage(`Could not update ${codeId}: ${String((err && err.message) || err)}`, true);
    }
  };

  window.deletePromoCode = async function(codeId) {
    const typed = window.prompt(`Delete the promo code ${codeId}?\n\nType DELETE to confirm. ` +
      'Orders that already used it keep their discount; the code simply stops working.');
    if (typed !== 'DELETE') return;
    try {
      await window.dbDeleteDoc(window.dbDoc(window.db, COLLECTION, codeId));
      await window.loadPromoCodes();
    } catch (err) {
      setMessage(`Could not delete ${codeId}: ${String((err && err.message) || err)}`, true);
    }
  };
})();
