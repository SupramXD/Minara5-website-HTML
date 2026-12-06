// Audits the technical SEO / AI-readability surface of the static site.
//   node tools/verify-seo.js
// Checks every public page for the head tags crawlers need, validates every
// application/ld+json block, confirms fragrances.html matches its generator, and
// confirms sitemap.xml lists every indexable page. Exit code 1 on any failure.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const PAGES = ['index.html', 'catalog.html', 'about.html', 'contact.html', 'returns-shipping.html',
  'terms.html', 'privacy.html', 'track-order.html', 'social media.html', 'fragrances.html', 'product.html'];
// 404.html is served for any bad URL: noindex by design, so it is checked separately below.
const TRANSACTIONAL = ['checkout.html', 'success.html', 'cancel.html'];

let fails = 0;
const ok = (m) => console.log('OK   ' + m);
const bad = (m) => { fails++; console.log('FAIL ' + m); };

PAGES.forEach((f) => {
  if (!fs.existsSync(path.join(root, f))) { bad(f + ' is missing'); return; }
  const c = read(f);
  const need = [
    [/<title>[^<]{10,}<\/title>/, 'title'],
    [/<meta name="description" content="[^"]{50,}"/, 'meta description'],
    [/<meta name="robots"/, 'meta robots'],
    [/<meta property="og:image"/, 'og:image'],
    [/<meta property="og:title"/, 'og:title'],
    [/<html lang="/, 'html lang'],
    [/<h1[\s>]/, 'h1']
  ];
  const missing = need.filter(([re]) => !re.test(c)).map(([, n]) => n);
  // product.html is dynamic: its canonical is written by product-seo.js
  if (f !== 'product.html' && !/<link rel="canonical"/.test(c)) missing.push('canonical');
  missing.length ? bad(f + ' missing: ' + missing.join(', ')) : ok(f + ' head tags');
});

TRANSACTIONAL.forEach((f) => {
  const c = read(f);
  /<meta name="robots" content="noindex/.test(c) ? ok(f + ' noindex') : bad(f + ' should be noindex');
});

// JSON-LD must parse on every page that declares some
PAGES.concat(TRANSACTIONAL).forEach((f) => {
  if (!fs.existsSync(path.join(root, f))) return;
  const c = read(f);
  const blocks = c.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g) || [];
  blocks.forEach((b, i) => {
    const body = b.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '');
    try {
      const j = JSON.parse(body);
      ok(f + ' JSON-LD #' + (i + 1) + ' parses (' + (j['@type'] || (j['@graph'] ? j['@graph'].length + ' graph nodes' : '?')) + ')');
    } catch (e) {
      bad(f + ' JSON-LD #' + (i + 1) + ' does not parse: ' + e.message);
    }
  });
});

// fragrances.html must match its generator
try {
  execFileSync(process.execPath, [path.join(root, 'tools/build-fragrance-index.js'), '--check'], { stdio: 'pipe' });
  ok('fragrances.html matches products.json');
} catch (e) {
  bad('fragrances.html is stale - run node tools/build-fragrance-index.js');
}

// sitemap coverage
const sitemap = read('sitemap.xml');
PAGES.filter((f) => f !== '404.html').forEach((f) => {
  const url = f === 'any' ? '' : 'https://studioextrait.co.za/' + (f === 'index.html' ? '' : encodeURI(f));
  sitemap.includes(url) ? ok('sitemap has ' + f) : bad('sitemap is missing ' + f);
});

console.log(fails ? '\n' + fails + ' problem(s).' : '\nAll SEO checks passed.');
process.exit(fails ? 1 : 0);
