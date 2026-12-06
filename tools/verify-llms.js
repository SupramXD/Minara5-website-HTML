// Validates llms.txt / llms-full.txt against the repo.
//   node tools/verify-llms.js
// Checks: index.html's JSON-LD parses, every page carries the rel="describedby" link,
// every absolute studioextrait.co.za link in llms.txt points at a file that really exists,
// and the llms.txt structure still matches the spec (H1 first, blockquote summary, H2 lists).
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

let problems = 0;
const ok = (msg) => console.log('OK   ' + msg);
const bad = (msg) => {
  problems += 1;
  console.log('FAIL ' + msg);
};

// 1. JSON-LD on the homepage
const idx = read('index.html');
const ld = idx.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
if (!ld) {
  bad('index.html has no application/ld+json block');
} else {
  try {
    const j = JSON.parse(ld[1]);
    ok('JSON-LD parses (@type ' + j['@type'] + ', ' + j.name + ')');
  } catch (e) {
    bad('JSON-LD does not parse: ' + e.message);
  }
}

// 2. rel="describedby" on every public page
const expectedPages = [
  'index.html',
  'about.html',
  'catalog.html',
  'contact.html',
  'returns-shipping.html',
  'terms.html',
  'privacy.html',
  'track-order.html',
  'social media.html',
  'product.html'
];
expectedPages.forEach((f) => {
  const has = /rel="describedby"[^>]*llms\.txt/.test(read(f));
  has ? ok('describedby in ' + f) : bad('describedby missing from ' + f);
});

// 3. Every internal link in llms.txt resolves to a real file
const short = read('llms.txt');
const links = (short.match(/\]\((https:\/\/studioextrait\.co\.za\/[^)\s]*)\)/g) || []).map((s) =>
  s.replace(/^\]\(/, '').replace(/\)$/, '')
);
if (!links.length) bad('llms.txt contains no links');
links.forEach((u) => {
  const rel = decodeURIComponent(u.replace('https://studioextrait.co.za/', '').split(/[?#]/)[0]);
  const target = rel === '' ? 'index.html' : rel;
  fs.existsSync(path.join(root, target)) ? ok('link ' + u) : bad('link points at nothing: ' + u);
});

// 4. Spec shape of llms.txt
const lines = short.split(/\r?\n/);
lines[0].startsWith('# ') ? ok('H1 first line: ' + lines[0]) : bad('llms.txt must start with "# Title"');
lines.some((l) => l.startsWith('> ')) ? ok('blockquote summary present') : bad('llms.txt needs a "> summary" blockquote');
const h2 = lines.filter((l) => l.startsWith('## ')).length;
h2 >= 2 ? ok(h2 + ' H2 file-list sections') : bad('llms.txt needs at least 2 "## " sections');

console.log(problems ? '\n' + problems + ' problem(s) found.' : '\nAll checks passed.');
process.exit(problems ? 1 : 0);
