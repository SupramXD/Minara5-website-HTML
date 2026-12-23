// Studio Extrait - verification for the catalog-driven 2+ bottle launch offer + sale prices.
//
//   node tools/verify-two-bottle-rule.js
//
// Loads the real js/core/cart.js in a sandboxed VM with tiny DOM/localStorage stubs and
// asserts the rule against the SHIPPED catalog (products.json), DERIVED from it rather
// than hardcoded: the tiers were changed once already (R465 / R495 / R575 singles with a
// R749 duo) and hardcoded expectations went red while the code was right.
//
// The rule under test (2026-12-23):
//   - ANY TWO standard singles in the bag cost the duo price (the two dearest are the pair)
//   - every bottle after those two saves the extra-bottle amount = 2 * entry single - duo
//   - the entry single is the CHEAPEST active single
// It also checks that a sale price is what lands in the cart, that the regular price is
// kept on the line for the crossout, and that "sale price only" (saleDisplay) drops it.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const cartSource = fs.readFileSync(path.join(root, 'js', 'core', 'cart.js'), 'utf8');
const productsJson = JSON.parse(fs.readFileSync(path.join(root, 'products.json'), 'utf8'));

// --- the shipped catalog, read once -----------------------------------------------
const effective = (p) => {
  const price = Number(p.price) || 0;
  const sale = Number(p.salePrice);
  return (isFinite(sale) && sale > 0 && sale < price) ? sale : price;
};
const duoProduct = productsJson.find((p) => p && p.isBundle);
if (!duoProduct) {
  console.error('FAIL no bundle product in products.json');
  process.exit(1);
}
const DUO = effective(duoProduct);
const SINGLE_TIERS = Array.from(new Set(
  productsJson
    .filter((p) => p && !p.isBundle && (!p.status || String(p.status).toLowerCase() === 'active'))
    .map(effective)
    .filter((v) => v > 0)
)).sort((a, b) => a - b);
const ENTRY = SINGLE_TIERS[0];
const TOP = SINGLE_TIERS[SINGLE_TIERS.length - 1];
const EXTRA = Math.max(0, 2 * ENTRY - DUO);

function makeContext(catalog, initialCart) {
  const storage = new Map();
  if (initialCart) storage.set('minara_cart', JSON.stringify(initialCart));
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  const listeners = {};
  const document = {
    addEventListener: () => {},
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    body: { classList: { toggle: () => {} } },
  };
  const fetch = (url) => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(url.startsWith('cart_settings') ? { upsellEnabled: false } : catalog),
  });
  const context = {
    addEventListener: (name, fn) => { (listeners[name] = listeners[name] || []).push(fn); },
    dispatchEvent: () => true,
    formatPrice: (v) => String(Math.round(Number(v) || 0)),
    location: { pathname: '/index.html', search: '', href: 'https://studioextrait.co.za/' },
    document,
    localStorage,
    fetch,
    console,
    setTimeout,
    clearTimeout,
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
  };
  // The browser's `window` IS the global object; mirror that so bare helpers like
  // renderCartUI() resolve exactly as they do in a real page.
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(cartSource, context, { filename: 'js/core/cart.js' });
  return { window: context, localStorage, storage };
}

function assertEqual(label, actual, expected) {
  if (actual !== expected) {
    console.error(`FAIL ${label}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
    process.exitCode = 1;
  } else {
    console.log(`ok   ${label}: ${JSON.stringify(actual)}`);
  }
}

const single = (price, quantity) => ({
  id: 's' + price, name: 'Scent', nameShort: 'Scent', price, priceExtra: 0, quantity,
});

(async () => {
  console.log(`catalog: duo R${DUO}, single tiers R${SINGLE_TIERS.join(' / R')}, entry R${ENTRY}, extra R${EXTRA}`);

  // 1. The rule itself, derived from the shipped catalog.
  {
    const { window } = makeContext(productsJson);
    await new Promise((r) => setTimeout(r, 10));
    const rule = window.minaraComputeTwoBottleRule(productsJson);
    assertEqual('shipped rule.duoPrice', rule.duoPrice, DUO);
    assertEqual('shipped rule.singlePrice (entry tier)', rule.singlePrice, ENTRY);
    assertEqual('shipped rule.discount (extra bottle)', rule.discount, EXTRA);
    assertEqual('shipped live rule.discount', window.getTwoBottleDiscount(), EXTRA);
    assertEqual('label', window.TWO_BOTTLE_LABEL, '2+ BOTTLE LAUNCH OFFER');
  }

  // 2. ANY two singles cost the duo price - whichever tiers the shopper picks.
  {
    const { window } = makeContext(productsJson);
    await new Promise((r) => setTimeout(r, 10));
    const cases = [
      ['entry + entry', [single(ENTRY, 2)], ENTRY * 2],
      ['top + top', [single(TOP, 2)], TOP * 2],
      ['entry + top', [single(ENTRY, 1), single(TOP, 1)], ENTRY + TOP],
    ];
    for (const [label, items, raw] of cases) {
      const pricing = window.calculateCartPricing(items);
      assertEqual(`pair ${label} subtotal = duo`, pricing.subtotalAfterBundle, DUO);
      assertEqual(`pair ${label} discount`, pricing.bundleDiscount, raw - DUO);
    }
  }

  // 3. A third bottle adds only the extra-bottle saving on top of the duo price.
  {
    const { window } = makeContext(productsJson);
    await new Promise((r) => setTimeout(r, 10));
    const pricing = window.calculateCartPricing([single(ENTRY, 3)]);
    assertEqual('3 x entry discount', pricing.bundleDiscount, (2 * ENTRY - DUO) + EXTRA);
    assertEqual('3 x entry subtotal', pricing.subtotalAfterBundle, DUO + ENTRY - EXTRA);
  }

  // 4. The 2nd-bottle price the ?topup=1 catalog quotes = duo - this bottle.
  {
    const { window } = makeContext(productsJson);
    await new Promise((r) => setTimeout(r, 10));
    assertEqual('2nd bottle entry tier', window.minaraSecondBottlePrice({ price: ENTRY }), DUO - ENTRY);
    assertEqual('2nd bottle top tier', window.minaraSecondBottlePrice({ price: TOP }), DUO - TOP);
  }

  // 5. Bundle items never earn the 2+ saving.
  {
    const { window } = makeContext(productsJson);
    await new Promise((r) => setTimeout(r, 10));
    const pricing = window.calculateCartPricing([
      { id: 'any-2-50ml-fragrances', name: '97% designer scent match', nameShort: 'CHOOSE ANY 2', price: DUO, priceExtra: 0, isBundle: true, bottleCount: 2, quantity: 1 },
    ]);
    assertEqual('bundle in bag bundleDiscount', pricing.bundleDiscount, 0);
    assertEqual('bundle in bag subtotal', pricing.subtotalAfterBundle, DUO);
  }

  // 6. Shipping: R60 flat courier, free from R700 (after the 2+ saving).
  {
    const { window } = makeContext(productsJson);
    await new Promise((r) => setTimeout(r, 10));
    const oneBottle = window.calculateCartPricing([single(ENTRY, 1)]);
    assertEqual('1 bottle shippingFee', oneBottle.shippingFee, 60);
    assertEqual('1 bottle finalTotal', oneBottle.finalTotal, ENTRY + 60);
    const under700 = window.calculateCartPricing([single(699, 1)]);
    assertEqual('R699 subtotal shippingFee', under700.shippingFee, 60);
    const at700 = window.calculateCartPricing([single(700, 1)]);
    assertEqual('R700 subtotal shippingFee', at700.shippingFee, 0);
  }

  // 7. addToCart uses the sale price and keeps the regular price for the crossout -
  //    and drops the crossout when the product is set to "sale price only".
  {
    const base = {
      id: 'sale-test', nameShort: 'Sale Test', name: 'Sale Test',
      price: 495, salePrice: 400, stock: 5,
      image: 'images/products/x.webp', image_thumb: '', sizes: ['50ml'],
    };
    const { window, storage } = makeContext(productsJson, []);
    storage.set('minara_products', JSON.stringify([base]));
    window.addToCart('sale-test');
    const saved = JSON.parse(storage.get('minara_cart') || '[]');
    assertEqual('sale cart line count', saved.length, 1);
    assertEqual('sale cart price', saved[0] && saved[0].price, 400);
    assertEqual('sale cart originalPrice', saved[0] && saved[0].originalPrice, 495);

    const only = Object.assign({}, base, { id: 'sale-only', saleDisplay: 'only', saleBadge: 'LIMITED DUO' });
    const ctx2 = makeContext(productsJson, []);
    ctx2.storage.set('minara_products', JSON.stringify([only]));
    ctx2.window.addToCart('sale-only');
    const saved2 = JSON.parse(ctx2.storage.get('minara_cart') || '[]');
    assertEqual('sale-only cart price', saved2[0] && saved2[0].price, 400);
    assertEqual('sale-only cart originalPrice (no crossout)', saved2[0] && saved2[0].originalPrice, null);
  }

  // 8. Server parity: functions/index.js computeTwoBottleRuleCents + calculateOrderPricing
  //    must price the exact same bags to the cent.
  {
    const functionsSource = fs.readFileSync(path.join(root, 'functions', 'index.js'), 'utf8');
    const start = functionsSource.indexOf('// >>> PROMO-PRICING-START');
    const end = functionsSource.indexOf('// <<< PROMO-PRICING-END');
    const pricingBlock = functionsSource.slice(start, end);
    const serverCtx = {
      logger: { warn: () => {}, info: () => {}, error: () => {} },
      firestore: { collection: () => ({ get: async () => ({ docs: [] }) }) },
      console,
    };
    serverCtx.globalThis = serverCtx;
    vm.createContext(serverCtx);
    vm.runInContext(
      pricingBlock + '\nglobalThis.__api = { computeTwoBottleRuleCents, computeTwoBottleDiscountCents, calculateOrderPricing };',
      serverCtx,
      { filename: 'functions/index.js (pricing block)' }
    );
    const api = serverCtx.__api;
    const rule = api.computeTwoBottleRuleCents(productsJson);
    assertEqual('server rule.duoCents', rule.duoCents, DUO * 100);
    assertEqual('server rule.singleCents (entry tier)', rule.singleCents, ENTRY * 100);
    assertEqual('server rule.extraCents', rule.extraCents, EXTRA * 100);
    assertEqual('server computeTwoBottleDiscountCents', api.computeTwoBottleDiscountCents(productsJson), EXTRA * 100);

    const { window } = makeContext(productsJson);
    await new Promise((r) => setTimeout(r, 10));
    const shapes = [
      ['entry + entry', [single(ENTRY, 2)]],
      ['top + top', [single(TOP, 2)]],
      ['entry + top', [single(ENTRY, 1), single(TOP, 1)]],
      ['3 x entry', [single(ENTRY, 3)]],
      ['1 bottle', [single(ENTRY, 1)]],
    ];
    for (const [label, items] of shapes) {
      const client = window.calculateCartPricing(items);
      const server = api.calculateOrderPricing(items.map((it) => Object.assign({}, it)), false, rule);
      assertEqual(`server ${label} rawCents`, server.rawCents, Math.round(client.rawSubtotal * 100));
      assertEqual(`server ${label} bundleCents`, server.bundleCents, Math.round(client.bundleDiscount * 100));
      assertEqual(`server ${label} goodsCents`, server.goodsCents, Math.round(client.subtotalAfterBundle * 100));
      assertEqual(`server ${label} shippingCents`, server.shippingCents, Math.round(client.shippingFee * 100));
    }

    // The old numeric shape (extra cents only, no pair rule) still prices a flat pair
    // the way it used to, so nothing that still passes a number breaks.
    const legacy = api.calculateOrderPricing([single(ENTRY, 2)], false, EXTRA * 100);
    assertEqual('server legacy numeric bundleCents', legacy.bundleCents, EXTRA * 100);
  }

  if (process.exitCode) {
    console.error('\nOne or more checks failed.');
  } else {
    console.log('\nAll 2+ bottle / sale-price checks passed.');
  }
})();

