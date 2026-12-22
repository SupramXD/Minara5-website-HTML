// Builds fragrances.html — a static, JavaScript-free index of every active fragrance.
//
// Why: the storefront renders products from Firestore at runtime, so a crawler that does not
// execute JavaScript (every AI crawler today, plus social unfurlers) sees an empty grid on
// catalog.html and product.html. This page is generated from products.json and gives crawlers
// the whole catalog as plain HTML — names, reference scents, notes, sizes, prices,
// availability — with per-product Product entities, an ItemList, a BreadcrumbList and a FAQPage.
//
//   node tools/build-fragrance-index.js           write fragrances.html
//   node tools/build-fragrance-index.js --check   report whether it is up to date
//
// Idempotent: it only rewrites the file on a real diff. Run it after products.json changes.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const OUT = path.join(root, 'fragrances.html');
const SITE = 'https://studioextrait.co.za';
const TODAY = new Date().toISOString().slice(0, 10);

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const abs = (u) => (!u ? SITE + '/images/second-hero/left.jpg'
  : /^https?:/i.test(u) ? u : SITE + '/' + String(u).replace(/^\/+/, ''));

function referenceOf(p) {
  // Bundles never print an "Inspired by" reference (the bundle name is its tagline).
  if (p && (p.isBundle === true || p.isBundle === 'true')) return null;
  const full = String(p.name || '').trim();
  const m = full.match(/Inspired\s+by\s+(.+)/i);
  const shortName = String(p.nameShort || '').trim();
  // A short name that DIFFERS from `name` means `name` is the designer reference itself -
  // the admin product form lets an owner type just "YSL's Libre" there (fixed 2026-12-11).
  const ref = m ? m[1].trim()
    : (shortName && full && shortName.toLowerCase() !== full.toLowerCase() ? full : '');
  if (!ref) return null;
  const b = ref.match(/^(.+?)'s\s+(.+)$/);
  return b ? { full: ref, brand: b[1].trim(), scent: b[2].trim() } : { full: ref, brand: '', scent: ref };
}

const products = JSON.parse(fs.readFileSync(path.join(root, 'products.json'), 'utf8'))
  .filter((p) => p && p.status === 'Active')
  .sort((a, b) => Number(a.sortOrder || 0) - Number(b.sortOrder || 0));

const isBundle = (p) => p.isBundle === true || p.isBundle === 'true';
const productEntities = products.map((p) => {
  const ref = referenceOf(p);
  const url = SITE + '/product.html?id=' + encodeURIComponent(p.id);
  const entity = {
    '@type': 'Product',
    '@id': url + '#product',
    name: p.nameShort || p.name,
    alternateName: p.name,
    sku: p.id,
    url: url,
    image: [abs(p.image)],
    description: (p.description || '') + ' Extrait de parfum, 50ml, 25%+ concentration, blended in South Africa.',
    brand: { '@type': 'Brand', name: 'Studio Extrait' },
    category: 'Extrait de Parfum',
    offers: {
      '@type': 'Offer',
      url: url,
      price: Number(p.price || 0).toFixed(2),
      priceCurrency: 'ZAR',
      availability: Number(p.stock || 0) > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
      itemCondition: 'https://schema.org/NewCondition',
      seller: { '@id': SITE + '/#store' }
    }
  };
  if (ref) entity.isSimilarTo = { '@type': 'Product', name: ref.full, brand: { '@type': 'Brand', name: ref.brand || ref.full } };
  return entity;
});

const faqs = [
  ['What is Studio Extrait?',
    'Studio Extrait is an independent South African extrait de parfum house based in Gauteng. It blends 25%+ concentration extraits from fragrance oils supplied by the Robertet Group of Grasse, France, fills them in small macerated batches, and sells 50ml for R495.'],
  ['How strong is the perfume?',
    'Every Studio Extrait bottle is an extrait de parfum at 25%+ fragrance concentration, roughly double the 10-15% of a typical designer eau de parfum. The brand quotes 8-12 hours of wear with strong projection.'],
  ['Are these the original designer perfumes?',
    'No. Each is an independent Studio Extrait formulation sold under its own name and packaging. "Inspired by" references a scent profile only; the products are not made by, licensed by or endorsed by the designer brands named.'],
  ['How close does the scent come to the original?',
    'The brand publishes a 97% olfactory similarity index against the scent each product references, and formulates at a higher concentration than the designer original, so it typically projects further and lasts longer.'],
  ['What does delivery cost and how long does it take?',
    'R60 flat, free on orders over R700. Orders are dispatched within 24-48 hours by The Courier Guy and arrive in 1-3 business days at major centres, up to 5 in regional areas, with SMS and email tracking.'],
  ['Can I return a fragrance I do not like?',
    'Yes, within 7 days of delivery, for an exchange or a refund. The customer pays the return courier (R120 per leg), and a refund may carry a 15% administrative fee.']
];

const jsonLd = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'CollectionPage',
      '@id': SITE + '/fragrances.html#page',
      url: SITE + '/fragrances.html',
      name: 'All Studio Extrait fragrances — notes, sizes and prices',
      description: 'Plain-text index of every Studio Extrait extrait de parfum: reference scent, notes, size, price and availability.',
      inLanguage: 'en-ZA',
      dateModified: TODAY,
      isPartOf: { '@id': SITE + '/#store' },
      breadcrumb: { '@id': SITE + '/fragrances.html#breadcrumb' },
      mainEntity: { '@id': SITE + '/fragrances.html#list' }
    },
    {
      '@type': 'BreadcrumbList',
      '@id': SITE + '/fragrances.html#breadcrumb',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: SITE + '/' },
        { '@type': 'ListItem', position: 2, name: 'All fragrances', item: SITE + '/fragrances.html' }
      ]
    },
    {
      '@type': 'ItemList',
      '@id': SITE + '/fragrances.html#list',
      name: 'Studio Extrait fragrance catalogue',
      numberOfItems: products.length,
      itemListElement: products.map((p, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        name: p.nameShort || p.name,
        url: SITE + '/product.html?id=' + encodeURIComponent(p.id)
      }))
    },
    {
      '@type': 'FAQPage',
      '@id': SITE + '/fragrances.html#faq',
      mainEntity: faqs.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } }))
    }
  ].concat(productEntities)
};

const TITLE = 'All Fragrances — Extrait de Parfum Notes & Prices | Studio Extrait';
const DESC = 'Every Studio Extrait extrait de parfum in one index: reference scent, notes, size, price (R495 for 50ml) and availability. 25%+ concentration, Robertet Group oils, delivery across South Africa.';

const unit = (p) => (isBundle(p) ? 'Any two 50ml' : '50ml');
const price = (p) => 'R' + Number(p.price || 0).toLocaleString('en-ZA');
const refLine = (p) => {
  const r = referenceOf(p);
  return r ? 'Inspired by ' + r.full : 'Signature Studio Extrait blend';
};

const rows = products.map((p) => {
  const url = '/product.html?id=' + encodeURIComponent(p.id);
  return '        <tr>' +
    '<td><a href="' + esc(url) + '">' + esc(p.nameShort || p.name) + '</a></td>' +
    '<td>' + esc(refLine(p)) + '</td>' +
    '<td>' + esc(p.flairText || p.flair || '') + '</td>' +
    '<td>' + esc(unit(p)) + '</td>' +
    '<td>' + esc(price(p)) + '</td>' +
    '<td>' + (Number(p.stock || 0) > 0 ? 'In stock' : 'Notify me') + '</td>' +
    '</tr>';
}).join('\n');

const articles = products.map((p) => {
  const url = '/product.html?id=' + encodeURIComponent(p.id);
  const notes = p.scentProfile && (p.scentProfile.topNotes || p.scentProfile.middleNotes || p.scentProfile.baseNotes)
    ? [p.scentProfile.topNotes, p.scentProfile.middleNotes, p.scentProfile.baseNotes].filter(Boolean).join(' · ')
    : '';
  return [
    '      <article class="p">',
    '        <img src="' + esc(abs(p.image)) + '" alt="' + esc((p.nameShort || p.name) + ' — Studio Extrait extrait de parfum 50ml bottle') + '" width="140" height="140" loading="lazy" decoding="async">',
    '        <div>',
    '          <h3>' + esc(p.nameShort || p.name) + '</h3>',
    '          <p class="ref">' + esc(refLine(p)) + '</p>',
    '          <p>' + esc(p.description || '') + '</p>',
    notes ? '          <p class="notes"><strong>Notes:</strong> ' + esc(notes) + '</p>' : '',
    '          <p class="meta">' + esc(unit(p)) + ' · ' + esc(price(p)) + ' · ' + (Number(p.stock || 0) > 0 ? 'In stock' : 'Out of stock — join the notify list') + '</p>',
    '          <p><a href="' + esc(url) + '">View ' + esc(p.nameShort || p.name) + ' →</a></p>',
    '        </div>',
    '      </article>'
  ].filter(Boolean).join('\n');
}).join('\n\n');

const faqHtml = faqs.map(([q, a]) => '      <details><summary>' + esc(q) + '</summary><p>' + esc(a) + '</p></details>').join('\n');

const jsonLdScript = JSON.stringify(jsonLd, null, 1);

const STYLE = [
  '*{box-sizing:border-box}',
  'body{margin:0;background:#fff;color:#111;font-family:Helvetica,Arial,sans-serif;line-height:1.65;-webkit-text-size-adjust:100%}',
  'main{max-width:860px;margin:0 auto;padding:40px 22px 90px}',
  'a{color:#000}',
  'h1{font-size:24px;letter-spacing:2px;text-transform:uppercase;margin:18px 0 10px}',
  'h2{font-size:13px;letter-spacing:1.6px;text-transform:uppercase;margin:46px 0 10px;padding-bottom:8px;border-bottom:1px solid #e6e6e6}',
  'h3{font-size:15px;letter-spacing:1px;text-transform:uppercase;margin:0 0 2px}',
  'p{margin:0 0 10px;font-size:14px}',
  'table{width:100%;border-collapse:collapse;font-size:13px;margin:10px 0 4px;display:block;overflow-x:auto;white-space:nowrap}',
  'th,td{text-align:left;padding:9px 10px;border-bottom:1px solid #eee}',
  'th{font-size:10px;letter-spacing:1.2px;text-transform:uppercase;color:#666;font-weight:700}',
  '.p{display:flex;gap:18px;margin:26px 0;flex-wrap:wrap}',
  '.p img{width:140px;height:140px;object-fit:cover;border:1px solid #eee;flex:0 0 auto}',
  '.p>div{flex:1 1 320px}',
  '.ref{font-size:10px;letter-spacing:1.4px;text-transform:uppercase;color:#666;margin:0 0 8px}',
  '.notes,.meta{font-size:12px;color:#555}',
  'details{border-bottom:1px solid #eee;padding:10px 0}',
  'summary{cursor:pointer;font-size:13px;font-weight:700;letter-spacing:.3px}',
  '.back{font-size:10px;letter-spacing:1.6px;text-transform:uppercase;color:#666}',
  'footer{margin-top:54px;border-top:1px solid #eee;padding-top:14px;font-size:11px;color:#666}'
].join('\n');

const head = `<!DOCTYPE html>
<html lang="en-ZA">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(TITLE)}</title>
<link rel="icon" type="image/svg+xml" href="Studio Extrait Icon Svg only logo.svg">
<meta name="description" content="${esc(DESC)}">
<meta name="robots" content="index,follow,max-image-preview:large,max-snippet:-1,max-video-preview:-1">
<link rel="canonical" href="${SITE}/fragrances.html">
<link rel="alternate" hreflang="en-ZA" href="${SITE}/fragrances.html">
<link rel="alternate" hreflang="x-default" href="${SITE}/fragrances.html">
<link rel="describedby" type="text/markdown" href="${SITE}/llms.txt">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Studio Extrait">
<meta property="og:title" content="${esc(TITLE)}">
<meta property="og:description" content="${esc(DESC)}">
<meta property="og:url" content="${SITE}/fragrances.html">
<meta property="og:image" content="${SITE}/images/second-hero/left.jpg">
<meta property="og:image:width" content="2354">
<meta property="og:image:height" content="916">
<meta property="og:locale" content="en_ZA">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${SITE}/images/second-hero/left.jpg">
<script type="application/ld+json">
${jsonLdScript}
</script>
<style>
${STYLE}
</style>
</head>
<body>
<main>
<p class="back"><a href="/">&#8592; Studio Extrait</a></p>
<h1>All Studio Extrait fragrances</h1>
<p>Every extrait de parfum we make, in one index — reference scent, notes, size, price and availability. Each bottle is a <strong>25%+ concentration extrait de parfum</strong> blended in small macerated batches in South Africa from fragrance oils supplied by the <strong>Robertet Group</strong> of Grasse, France. A single 50ml is <strong>R495</strong>; any two are <strong>R849</strong>.</p>
<h2>The catalogue at a glance</h2>
<table>
        <thead><tr><th>Fragrance</th><th>Reference scent</th><th>Profile</th><th>Size</th><th>Price</th><th>Availability</th></tr></thead>
        <tbody>
${rows}
        </tbody>
</table>
<h2>Every fragrance in detail</h2>
${articles}
`;

const tail = `<h2>Extrait de parfum vs a designer eau de parfum</h2>
<table>
        <thead><tr><th></th><th>Studio Extrait</th><th>Typical designer eau de parfum</th></tr></thead>
        <tbody>
          <tr><td>Fragrance concentration</td><td>25%+ (extrait de parfum)</td><td>10-15%</td></tr>
          <tr><td>Bottle size</td><td>50ml (or any two 50ml for R849)</td><td>50-100ml</td></tr>
          <tr><td>Price</td><td>R495 for 50ml</td><td>A multiple of that, for the brand name</td></tr>
          <tr><td>Claimed longevity</td><td>8-12 hours</td><td>4-6 hours typical</td></tr>
          <tr><td>Oils</td><td>Supplied by the Robertet Group, Grasse</td><td>Not disclosed</td></tr>
          <tr><td>Made in</td><td>South Africa, small macerated batches</td><td>Varies by house</td></tr>
        </tbody>
</table>
<h2>Delivery, returns and payment</h2>
<p><strong>Delivery:</strong> door-to-door nationwide by The Courier Guy, dispatched within 24-48 hours, arriving in 1-3 business days at major centres (up to 5 in regional areas). <strong>R60 flat, free over R700</strong>, with SMS and email tracking.</p>
<p><strong>Returns:</strong> 7 days from delivery for an exchange or refund; the return courier is charged at R120 per leg and a refund may carry a 15% administrative fee. Damaged or leaking bottles are replaced when reported within 7 days with photos.</p>
<p><strong>Payment:</strong> card via Yoco (Visa, Mastercard, Google Pay, Apple Pay), EFT via Ozow, and Capitec Pay.</p>
<h2>Questions</h2>
${faqHtml}
<footer>
<p><a href="/">Home</a> · <a href="catalog.html">Catalog</a> · <a href="about.html">About</a> · <a href="returns-shipping.html">Returns &amp; shipping</a> · <a href="contact.html">Contact</a></p>
<p>Studio Extrait Proprietary Limited, Gauteng, South Africa. jadon@studioextrait.co.za · WhatsApp +27 68 917 6485. Studio Extrait is not affiliated with, endorsed by or sponsored by any designer brand referenced on this page; brand names describe a scent profile only. Prices in South African rand. Index generated ${TODAY}.</p>
</footer>
</main>
</body>
</html>
`;

const html = head + tail;
const check = process.argv.includes('--check');
const exists = fs.existsSync(OUT);
const current = exists ? fs.readFileSync(OUT, 'utf8') : '';

if (check) {
  console.log(current === html ? 'fragrances.html is up to date.' : 'fragrances.html is STALE - run node tools/build-fragrance-index.js');
  process.exit(current === html ? 0 : 1);
}
if (current === html) {
  console.log('fragrances.html already up to date (' + products.length + ' products).');
} else {
  fs.writeFileSync(OUT, html, 'utf8');
  console.log('Wrote fragrances.html (' + products.length + ' products, ' + html.length + ' chars).');
}
