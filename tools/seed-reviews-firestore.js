// Studio Extrait - Seed the Firestore `reviews` collection from reviews.json
//
//   node tools/seed-reviews-firestore.js --dry-run   # report what WOULD be written
//   node tools/seed-reviews-firestore.js             # write to Firestore
//   node tools/seed-reviews-firestore.js --delete <docId>   # remove that doc first (repeatable)
//
// `--delete` exists because the script only ADDS: when a row is pulled out of
// reviews.json the matching Firestore doc has to be named explicitly, otherwise
// the trigger rebuild would put it straight back into reviews.json.
//
// WHY THIS EXISTS
// ---------------
// The storefront reads the static reviews.json, but that file is a MIRROR:
// `onReviewCreated` / `onReviewDeleted` (and the admin's "Sync Reviews to Git"
// button) rebuild it from the Firestore `reviews` collection. So a review that
// only exists in reviews.json disappears the moment a real customer leaves one.
// Anything added to reviews.json by hand therefore has to be seeded here too.
//
// Auth: the Firestore rules let the world READ `reviews` but never write, so the
// script uses the OAuth refresh token the logged-in Firebase CLI already stores
// (`firebase login`) together with firebase-tools' public installed-app client
// id/secret. No secret is written anywhere - the access token stays in memory.
//
// Idempotent: docs are written with a deterministic id (`seed-<productId>-<name>`), and
// the match key is `productId|name|rating|text` - the productId is part of the identity
// because the SAME customer review is deliberately carried on both the single-product
// page and the duo bundle page (with a different `purchased` flair). Matching on
// name|rating|text alone made the bundle copy "repair" the single review's productId and
// delete the single-page row (caught by a --dry-run on 2027-01-02).

const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..');
const DRY_RUN = process.argv.includes('--dry-run');
const DELETE_IDS = [];
process.argv.forEach((arg, i) => {
  if (arg === '--delete' && process.argv[i + 1]) DELETE_IDS.push(process.argv[i + 1]);
});
const REVIEWS_JSON = path.join(root, 'reviews.json');

// Public installed-app credentials shipped inside firebase-tools (not a secret).
const FIREBASE_CLI_CLIENT_ID = '563584335869-fgrhgmd47bqnekij5i8b5pr03ho849e6.apps.googleusercontent.com';
const FIREBASE_CLI_CLIENT_SECRET = 'j9iVZfS8kkCEFUPaAeJV0sAi';

function firebaseConfig() {
  const src = fs.readFileSync(path.join(root, 'js', 'admin', 'admin-auth.js'), 'utf8');
  const project = (src.match(/projectId:\s*"([^"]+)"/) || [])[1];
  if (!project) throw new Error('Could not read projectId from js/admin/admin-auth.js');
  return {project};
}

function refreshToken() {
  const candidates = [
    path.join(os.homedir(), '.config', 'configstore', 'firebase-tools.json'),
    path.join(process.env.APPDATA || '', 'configstore', 'firebase-tools.json'),
  ];
  const file = candidates.find((p) => p && fs.existsSync(p));
  if (!file) throw new Error('Firebase CLI is not logged in (no configstore/firebase-tools.json). Run: firebase login');
  const tokens = (JSON.parse(fs.readFileSync(file, 'utf8')) || {}).tokens || {};
  if (!tokens.refresh_token) throw new Error('Firebase CLI has no refresh token. Run: firebase login');
  return tokens.refresh_token;
}

async function accessToken() {
  const body = new URLSearchParams({
    client_id: FIREBASE_CLI_CLIENT_ID,
    client_secret: FIREBASE_CLI_CLIENT_SECRET,
    refresh_token: refreshToken(),
    grant_type: 'refresh_token',
  });
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: {'Content-Type': 'application/x-www-form-urlencoded'},
    body,
  });
  const json = await res.json();
  if (!res.ok || !json.access_token) {
    throw new Error('Could not mint an access token (HTTP ' + res.status + '): ' + JSON.stringify(json).slice(0, 200));
  }
  return json.access_token;
}

function decodeValue(v) {
  if (v == null) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('nullValue' in v) return null;
  return null;
}

function decodeFields(fields) {
  const out = {};
  for (const k of Object.keys(fields || {})) out[k] = decodeValue(fields[k]);
  return out;
}

function encodeReview(r) {
  const fields = {
    productId: {stringValue: String(r.productId)},
    name: {stringValue: String(r.name)},
    text: {stringValue: String(r.text)},
    rating: {integerValue: String(Math.round(Number(r.rating) || 5))},
    timestamp: {stringValue: String(r.timestamp)},
  };
  // "What did you buy?" - printed as the amber BOUGHT: flair on the review card.
  if (r.purchased) fields.purchased = {stringValue: String(r.purchased)};
  return {fields};
}

// Which product page a review lives on + who wrote it + what it says. The productId is
// part of the key because the same review is intentionally carried on the bundle page too.
function reviewKey(r) {
  return [
    String(r.productId || '').trim(),
    String(r.name || '').trim(),
    Number(r.rating) || 5,
    String(r.text || '').trim(),
  ].join('|');
}

function seedId(r) {
  const slug = String(r.name || 'customer').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return ('seed-' + String(r.productId) + '-' + slug).slice(0, 200);
}

async function main() {
  const {project} = firebaseConfig();
  const reviews = JSON.parse(fs.readFileSync(REVIEWS_JSON, 'utf8'));
  if (!Array.isArray(reviews)) throw new Error('reviews.json is not an array');

  const token = await accessToken();
  const base = 'https://firestore.googleapis.com/v1/projects/' + project + '/databases/(default)/documents/reviews';
  const headers = {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'};

  // 1. Read what is already in Firestore.
  const existing = [];
  let pageToken = '';
  do {
    const res = await fetch(base + '?pageSize=300' + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''), {headers});
    if (!res.ok) throw new Error('Firestore read failed: HTTP ' + res.status + ' - ' + (await res.text()).slice(0, 300));
    const json = await res.json();
    (json.documents || []).forEach((d) => existing.push({id: d.name.split('/').pop(), data: decodeFields(d.fields || {})}));
    pageToken = json.nextPageToken || '';
  } while (pageToken);

  const byKey = new Map(existing.map((d) => [reviewKey(d.data), d]));
  console.log(`Firestore has ${existing.length} review(s); reviews.json has ${reviews.length}.`);

  let deleted = 0;

  // 0. Explicit removals first (a review the owner pulled out of reviews.json).
  for (const id of DELETE_IDS) {
    const target = existing.find((d) => d.id === id);
    if (!target) {
      console.log(`DELETE ${id} - not in Firestore, nothing to do`);
      continue;
    }
    console.log(`DELETE ${id}  (${target.data.name} - ${target.data.productId} - ${target.data.rating}*)`);
    if (!DRY_RUN) {
      const res = await fetch(base + '/' + encodeURIComponent(id), {method: 'DELETE', headers});
      if (!res.ok && res.status !== 404) {
        throw new Error('DELETE failed for ' + id + ': HTTP ' + res.status + ' - ' + (await res.text()).slice(0, 300));
      }
    }
    deleted++;
  }

  let created = 0;
  let patched = 0;
  let skipped = 0;

  for (const review of reviews) {
    const match = byKey.get(reviewKey(review));

    // Already in Firestore under the same product page: only the "purchased" flair can
    // still be out of date (reviews.json edited by hand). PATCH it and leave the rest.
    if (match) {
      const want = String(review.purchased || '');
      const have = String(match.data.purchased || '');
      if (want === have) {
        skipped++;
        continue;
      }
      console.log(`PATCH purchased  ${match.id}: "${have}" -> "${want}"`);
      if (!DRY_RUN) {
        const res = await fetch(base + '/' + encodeURIComponent(match.id) + '?updateMask.fieldPaths=purchased', {
          method: 'PATCH',
          headers,
          body: JSON.stringify({fields: {purchased: {stringValue: want}}}),
        });
        if (!res.ok) throw new Error('PATCH failed for ' + match.id + ': HTTP ' + res.status + ' - ' + (await res.text()).slice(0, 300));
      }
      patched++;
      continue;
    }

    const id = seedId(review);
    console.log(`CREATE ${id}  (${review.name} - ${review.productId} - ${review.rating}*)`);
    if (!DRY_RUN) {
      const res = await fetch(base + '/' + encodeURIComponent(id), {
        method: 'PATCH',
        headers,
        body: JSON.stringify(encodeReview(review)),
      });
      if (!res.ok) throw new Error('CREATE failed for ' + id + ': HTTP ' + res.status + ' - ' + (await res.text()).slice(0, 300));
    }
    created++;
  }

  console.log(`\n${DRY_RUN ? 'DRY RUN - ' : ''}deleted ${deleted}, created ${created}, patched ${patched}, already present ${skipped}.`);
}

main().catch((err) => {
  console.error('Seed failed:', err.message || err);
  process.exit(1);
});
