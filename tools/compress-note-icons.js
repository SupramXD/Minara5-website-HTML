/**
 * compress-note-icons.js
 *
 * Shrinks scent-note icon artwork to the weight of the site's original icon set.
 * The "Perfume Note Icons/" webp set is ~101x101 px / 2.5-5.6 KB per icon, and the
 * storefront never draws a note icon bigger than 34 px (.scent-note-icon-wrap img,
 * 30 px in the admin grid), so anything heavier is wasted bytes on every product page.
 *
 * What it does, per file (in place, same file name, same folder):
 *   - resize the longest edge down to --max (default 120 px). NEVER upscales, so a
 *     40x40 source stays 40x40.
 *   - re-encode JPEG at --quality (default 80, 4:2:0) / WebP at --quality (method 6).
 *   - -strip every file: EXIF / IPTC / XMP / 8BIM blocks are stock-photo metadata the
 *     site never uses (some sources carried 2-3 KB of it). Verified sRGB 8-bit with no
 *     ICC colour profile, so nothing shifts visually.
 *   - a file is only replaced when the new one is actually SMALLER.
 *
 * Usage:
 *   node tools/compress-note-icons.js                       # V2 + V3 sets, max 120, q80
 *   node tools/compress-note-icons.js "Note icons V3"       # one folder
 *   node tools/compress-note-icons.js --dry                 # report only, no writes
 *   node tools/compress-note-icons.js --max 101 --quality 78
 *
 * Needs ImageMagick 7 (`magick`) on PATH.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const IMAGE_RE = /\.(jpe?g|webp|png|avif)$/i;
const DEFAULT_FOLDERS = ['ingredient Icons V2', 'Note icons V3'];

const argv = process.argv.slice(2);
let max = 120;
let quality = 80;
let dry = false;
const folders = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--max') { max = Number(argv[++i]) || max; }
  else if (a === '--quality') { quality = Number(argv[++i]) || quality; }
  else if (a === '--dry') { dry = true; }
  else if (a === '--help' || a === '-h') { console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0]); process.exit(0); }
  else folders.push(a);
}
const targets = folders.length ? folders : DEFAULT_FOLDERS;

const kb = (b) => `${(b / 1024).toFixed(1)} KB`;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'note-icon-'));
let scanned = 0, changed = 0, beforeTotal = 0, afterTotal = 0;
const skipped = [];

for (const folder of targets) {
  const dir = path.join(root, folder);
  if (!fs.existsSync(dir)) { console.log(`\n[skip] folder not found: ${folder}`); continue; }
  console.log(`\n=== ${folder} ===`);
  for (const name of fs.readdirSync(dir).sort()) {
    const src = path.join(dir, name);
    if (!fs.statSync(src).isFile() || !IMAGE_RE.test(name)) continue;
    scanned++;

    const ext = path.extname(name).toLowerCase();
    const before = fs.statSync(src).size;
    const dims = execFileSync('magick', ['identify', '-format', '%w %h', src], { encoding: 'utf8' }).trim().split(' ').map(Number);
    const out = path.join(tmpRoot, `${scanned}${ext === '.jpeg' ? '.jpg' : ext}`);

    const args = [src, '-resize', `${max}x${max}>`, '-strip'];
    if (ext === '.jpg' || ext === '.jpeg') args.push('-quality', String(quality), '-sampling-factor', '4:2:0');
    else if (ext === '.webp') args.push('-quality', String(quality), '-define', 'webp:method=6');
    else args.push('-quality', String(quality));
    args.push(out);
    execFileSync('magick', args);

    const after = fs.statSync(out).size;
    const newDims = execFileSync('magick', ['identify', '-format', '%w %h', out], { encoding: 'utf8' }).trim().split(' ').map(Number);
    beforeTotal += before;

    if (after >= before) {
      skipped.push(`${folder}/${name}`);
      afterTotal += before;
      console.log(`  keep    ${name}  ${kb(before)}  (re-encode was ${kb(after)} - not smaller)`);
      continue;
    }
    afterTotal += after;
    changed++;
    const pct = Math.round((1 - after / before) * 100);
    console.log(`  shrink  ${name}  ${kb(before)} -> ${kb(after)}  (-${pct}%)  ${dims[0]}x${dims[1]} -> ${newDims[0]}x${newDims[1]}`);
    if (!dry) fs.copyFileSync(out, src);
  }
}

fs.rmSync(tmpRoot, { recursive: true, force: true });

console.log(`\n${dry ? 'DRY RUN - nothing written. ' : ''}${changed} of ${scanned} file(s) shrunk: ` +
  `${kb(beforeTotal)} -> ${kb(afterTotal)} (saved ${kb(beforeTotal - afterTotal)}, ` +
  `${beforeTotal ? Math.round((1 - afterTotal / beforeTotal) * 100) : 0}%)`);
if (skipped.length) console.log(`Left untouched (already small enough): ${skipped.join(', ')}`);
