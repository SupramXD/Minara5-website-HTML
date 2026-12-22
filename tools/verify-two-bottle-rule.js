// Studio Extrait - verification for the catalog-driven 2+ bottle saving + sale prices.
//
//   node tools/verify-two-bottle-rule.js
//
// Loads the real js/core/cart.js in a sandboxed VM with tiny DOM/localStorage stubs
// and asserts the rule: second bottle = duo price - single price, saving = 2*single - duo.
// It also checks that a sale price is what lands in the cart and that the regular
// price is kept on the line for the crossout.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const cartSource = fs.readFileSync(path.join(root, 'js', 'core', 'cart.js'), 'utf8');
const productsJson = JSON.parse(fs.readFileSync(path.join(root, 'products.json'), 'utf8'));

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

(async () => {
  // 1. The shipped catalog: R495 singles + R849 duo -> R141 off (second bottle R354).
  {
    const { window } = makeContext(productsJson);
    await new Promise((r) => setTimeout(r, 10));
    const rule = window.minaraComputeTwoBottleRule(productsJson);
    assertEqual('shipped rule.discount', rule.discount, 141);
    assertEqual('shipped second bottle', 495 - rule.discount, 354);
    assertEqual('shipped live rule.discount', window.getTwoBottleDiscount(), 141);

    const twoBottles = [
      { id: 'a', name: 'A', nameShort: 'A', price: 495, priceExtra: 0, quantity: 2 },
    ];
    const pricing = window.calculateCartPricing(twoBottles);
    assertEqual('2 bottles bundleDiscount', pricing.bundleDiscount, 141);
    assertEqual('2 bottles subtotalAfterBundle', pricing.subtotalAfterBundle, 849);
    assertEqual('2 bottles free shipping', pricing.shippingFee, 0);

    // Shipping fee R60 and the R700 free-shipping threshold (2026-12-22).
    const oneBottle = window.calculateCartPricing([
      { id: 'a', name: 'A', nameShort: 'A', price: 495, priceExtra: 0, quantity: 1 },
    ]);
    assertEqual('1 bottle shippingFee', oneBottle.shippingFee, 60);
    assertEqual('1 bottle finalTotal', oneBottle.finalTotal, 555);
    const under700 = window.calculateCartPricing([
      { id: 'a', name: 'A', nameShort: 'A', price: 699, priceExtra: 0, quantity: 1 },
    ]);
    assertEqual('R699 subtotal shippingFee', under700.shippingFee, 60);
    const at700 = window.calculateCartPricing([
      { id: 'a', name: 'A', nameShort: 'A', price: 700, priceExtra: 0, quantity: 1 },
    ]);
    assertEqual('R700 subtotal shippingFee', at700.shippingFee, 0);
  }

  // 2. Duo on sale (R799): the saving follows automatically -> R191 off, R304 second bottle.
  {
    const catalog = JSON.parse(JSON.stringify(productsJson));
    const duo = catalog.find((p) => p.id === 'any-2-50ml-fragrances');
    duo.salePrice = 799;
    const { window } = makeContext(catalog);
    await new Promise((r) => setTimeout(r, 10));
    const rule = window.minaraComputeTwoBottleRule(catalog);
    assertEqual('duo sale rule.discount', rule.discount, 191);
    assertEqual('duo sale second bottle', 495 - rule.discount, 304);
    const pricing = window.calculateCartPricing([
      { id: 'a', name: 'A', nameShort: 'A', price: 495, priceExtra: 0, quantity: 2 },
    ]);
    assertEqual('duo sale bundleDiscount', pricing.bundleDiscount, 191);
    assertEqual('duo sale subtotal', pricing.subtotalAfterBundle, 799);
  }

  // 3. A single on sale (R450) + duo R849: saving R51 (2*450 - 849).
  {
    const catalog = JSON.parse(JSON.stringify(productsJson));
    catalog.filter((p) => !p.isBundle).forEach((p) => { p.salePrice = 450; });
    const { window } = makeContext(catalog);
    await new Promise((r) => setTimeout(r, 10));
    const rule = window.minaraComputeTwoBottleRule(catalog);
    assertEqual('single sale rule.discount', rule.discount, 51);
  }

  // 4. Bundle items never earn the 2+ saving.
  {
    const { window } = makeContext(productsJson);
    await new Promise((r) => setTimeout(r, 10));
    const pricing = window.calculateCartPricing([
      { id: 'any-2-50ml-fragrances', name: 'The Discovery Duet', nameShort: 'The Discovery Duet', price: 849, priceExtra: 0, isBundle: true, bottleCount: 2, quantity: 1 },
    ]);
    assertEqual('bundle in bag bundleDiscount', pricing.bundleDiscount, 0);
    assertEqual('bundle in bag subtotal', pricing.subtotalAfterBundle, 849);
  }

  // 5. addToCart uses the sale price and keeps the regular price for the crossout.
  {
    const product = {
      id: 'sale-test', nameShort: 'Sale Test', name: 'Sale Test',
      price: 495, salePrice: 400, stock: 5,
      image: 'images/products/x.webp', image_thumb: '', sizes: ['50ml'],
    };
    const { window, storage } = makeContext(productsJson, []);
    storage.set('minara_products', JSON.stringify([product]));
    window.addToCart('sale-test');
    const saved = JSON.parse(storage.get('minara_cart') || '[]');
    assertEqual('sale cart line count', saved.length, 1);
    assertEqual('sale cart price', saved[0] && saved[0].price, 400);
    assertEqual('sale cart originalPrice', saved[0] && saved[0].originalPrice, 495);
  }

  // 6. Server parity: functions/index.js computeTwoBottleDiscountCents + calculateOrderPricing.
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
      pricingBlock + '\nglobalThis.__api = { computeTwoBottleDiscountCents, calculateOrderPricing };',
      serverCtx,
      { filename: 'functions/index.js (pricing block)' }
    );
    const api = serverCtx.__api;
    assertEqual('server shipped saving cents', api.computeTwoBottleDiscountCents(productsJson), 14100);
    const serverPricing = api.calculateOrderPricing([
      { id: 'a', name: 'A', price: 495, priceExtra: 0, quantity: 2 },
    ], false, 14100);
    assertEqual('server 2 bottle rawCents', serverPricing.rawCents, 99000);
    assertEqual('server 2 bottle bundleCents', serverPricing.bundleCents, 14100);
    assertEqual('server 2 bottle goodsCents', serverPricing.goodsCents, 84900);
    assertEqual('server 2 bottle shippingCents', serverPricing.shippingCents, 0);

    // Server parity for the R60 fee and the R700 threshold.
    const serverOne = api.calculateOrderPricing([
      { id: 'a', name: 'A', price: 495, priceExtra: 0, quantity: 1 },
    ], false, 14100);
    assertEqual('server 1 bottle shippingCents', serverOne.shippingCents, 6000);
    const serverUnder700 = api.calculateOrderPricing([
      { id: 'a', name: 'A', price: 699, priceExtra: 0, quantity: 1 },
    ], false, 14100);
    assertEqual('server R699 shippingCents', serverUnder700.shippingCents, 6000);
    const serverAt700 = api.calculateOrderPricing([
      { id: 'a', name: 'A', price: 700, priceExtra: 0, quantity: 1 },
    ], false, 14100);
    assertEqual('server R700 shippingCents', serverAt700.shippingCents, 0);

    const duoCatalog = JSON.parse(JSON.stringify(productsJson));
    duoCatalog.find((p) => p.id === 'any-2-50ml-fragrances').salePrice = 799;
    assertEqual('server duo sale saving cents', api.computeTwoBottleDiscountCents(duoCatalog), 19100);
  }

  if (process.exitCode) {
    console.error('\nOne or more checks failed.');
  } else {
    console.log('\nAll 2+ bottle / sale-price checks passed.');
  }
})();
