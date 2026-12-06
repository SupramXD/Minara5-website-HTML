// Pings IndexNow with every URL in sitemap.xml (or the URLs you pass in).
//
//   node tools/indexnow.js                      submit the whole sitemap
//   node tools/indexnow.js --dry                print the payload instead of sending it
//   node tools/indexnow.js <url> [<url> ...]    submit specific URLs
//
// IndexNow is shared: one request reaches Bing (and therefore Copilot / ChatGPT search
// surfaces), Yandex, Seznam, Naver and Yep. Ownership is proven by the key file at the
// site root — the filename is the key and the file contains the key.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const HOST = 'studioextrait.co.za';
const ENDPOINT = 'https://api.indexnow.org/indexnow';
const DRY = process.argv.includes('--dry');
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));

const keyFile = fs.readdirSync(root).find((f) => /^[a-f0-9]{32}\.txt$/.test(f));
if (!keyFile) {
  console.error('No IndexNow key file found at the repo root ([32 hex chars].txt).');
  process.exit(1);
}
const key = fs.readFileSync(path.join(root, keyFile), 'utf8').trim();

let urls = args;
if (!urls.length) {
  const sitemap = fs.readFileSync(path.join(root, 'sitemap.xml'), 'utf8');
  urls = Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g))
    .map((m) => m[1].trim())
    .filter((u) => u.includes(HOST));
}
urls = Array.from(new Set(urls)).slice(0, 10000);

const payload = {
  host: HOST,
  key: key,
  keyLocation: 'https://' + HOST + '/' + keyFile,
  urlList: urls
};

if (DRY) {
  console.log(JSON.stringify(payload, null, 2));
  process.exit(0);
}

fetch(ENDPOINT, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
  body: JSON.stringify(payload)
})
  .then(async (res) => {
    const body = await res.text();
    console.log('IndexNow ' + res.status + ' (' + urls.length + ' URLs) ' + (body || '').slice(0, 300));
    // 200 = submitted, 202 = accepted but key validation pending. Anything else is worth seeing.
    process.exit(res.status === 200 || res.status === 202 ? 0 : 1);
  })
  .catch((err) => {
    console.error('IndexNow request failed: ' + err.message);
    process.exit(1);
  });
