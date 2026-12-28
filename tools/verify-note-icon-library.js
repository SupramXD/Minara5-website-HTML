/**
 * verify-note-icon-library.js
 *
 * Guards the admin "Key Note Icons Showcase" picker (js/admin/admin-products.js):
 *   - the merged library holds the original "Perfume Note Icons/" webp set (v1),
 *     the "ingredient Icons V2/" jpg set (v2) and the "Note icons V3/" set (v3),
 *   - every icon path in the library really exists on disk (a missing file renders
 *     as a blank card in the admin and as nothing on the product page),
 *   - the newer sets stay in the weight/size class of the original icons (see
 *     tools/compress-note-icons.js) - no v2/v3 file over 8 KB or 128 px,
 *   - a note name appears at most twice (once per set),
 *   - the grid renders each entry with its own path, badges the V2/V3 sets and ticks
 *     only the artwork actually in use,
 *   - picking the other artwork of an already-selected note SWAPS the icon instead
 *     of adding a second identical note label.
 *
 * Run: node tools/verify-note-icon-library.js   (exit code 1 on any failure)
 * Needs ImageMagick 7 (`magick`) on PATH for the pixel-size check.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'js/admin/admin-products.js'), 'utf8');
let failures = 0;
const check = (label, ok, extra) => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra !== undefined ? ` -> ${extra}` : ''}`);
};

// --- 1. Evaluate just the library block -------------------------------------
const libStart = src.indexOf('window.PERFUME_NOTE_LIBRARY = [');
const libEnd = src.indexOf('window.currentEditKeyNotes = [];');
if (libStart < 0 || libEnd < 0) throw new Error('library block markers not found');

const win = {};
new Function('window', src.slice(libStart, libEnd))(win);
const lib = win.PERFUME_NOTE_LIBRARY;
const v1 = lib.filter((n) => n.set === 'v1');
const v2 = lib.filter((n) => n.set === 'v2');
const v3 = lib.filter((n) => n.set === 'v3');
const IMG_RE = /\.(jpe?g|png|webp|avif)$/i;
const onDisk = (folder) => fs.readdirSync(path.join(root, folder)).filter((f) => IMG_RE.test(f));
const v2OnDisk = onDisk('ingredient Icons V2').length;
const v3OnDisk = onDisk('Note icons V3').length;

console.log(`library entries: ${lib.length} (v1 ${v1.length}, v2 ${v2.length}, v3 ${v3.length})`);
check('all icon sets are merged into one library', v1.length > 0 && v2.length > 0 && v3.length > 0);
check('v2 set holds every file in "ingredient Icons V2/"', v2.length === v2OnDisk, `${v2.length} of ${v2OnDisk}`);
check('v3 set holds every file in "Note icons V3/"', v3.length === v3OnDisk, `${v3.length} of ${v3OnDisk}`);

// --- 2. Every icon file must exist ------------------------------------------
const missing = lib.filter((n) => !fs.existsSync(path.join(root, n.icon)));
check('every icon path exists on disk', missing.length === 0, missing.map((n) => n.icon).join(', ') || 'none missing');

// --- 2b. Newer sets stay in the weight class of the original icon set --------
// The "Perfume Note Icons/" set is ~101px / 2.5-5.6 KB per icon and no note icon is
// ever drawn bigger than 34px, so a heavier file is dead weight on every page.
// Tools: tools/compress-note-icons.js (resize to 120px max + strip + q80).
const MAX_ICON_BYTES = 8 * 1024;
const MAX_ICON_EDGE = 128;
const bloated = [...v2, ...v3].filter((n) => fs.statSync(path.join(root, n.icon)).size > MAX_ICON_BYTES);
check('no v2/v3 icon is heavier than 8 KB', bloated.length === 0, bloated.map((n) => `${n.icon} (${Math.round(fs.statSync(path.join(root, n.icon)).size / 1024)} KB)`).join(', ') || 'all light');
const v2v3Avg = [...v2, ...v3].reduce((s, n) => s + fs.statSync(path.join(root, n.icon)).size, 0) / (v2.length + v3.length);
const v1Avg = v1.reduce((s, n) => s + fs.statSync(path.join(root, n.icon)).size, 0) / v1.length;
check('v2/v3 average file weight is within 2x of the original set',
  v2v3Avg <= v1Avg * 2, `v1 avg ${(v1Avg / 1024).toFixed(1)} KB vs v2/v3 avg ${(v2v3Avg / 1024).toFixed(1)} KB`);
let tooBig = [];
for (const n of [...v2, ...v3]) {
  const out = require('child_process').execFileSync('magick', ['identify', '-format', '%w %h', path.join(root, n.icon)], { encoding: 'utf8' }).trim().split(' ').map(Number);
  if (Math.max(out[0], out[1]) > MAX_ICON_EDGE) tooBig.push(`${n.icon} ${out[0]}x${out[1]}`);
}
check('no v2/v3 icon is wider/taller than 128px', tooBig.length === 0, tooBig.join(', ') || 'all within 128px');

// --- 3. Name collisions are only v1/v2 artwork pairs ------------------------
const counts = {};
lib.forEach((n) => { counts[n.name] = (counts[n.name] || 0) + 1; });
const dupes = Object.entries(counts).filter(([, c]) => c > 1);
check('duplicated names are v1+v2 artwork pairs only', dupes.every(([, c]) => c === 2),
  dupes.map(([n, c]) => `${n} x${c}`).join(', '));

// --- 4. Sorting -------------------------------------------------------------
const names = lib.map((n) => n.name.toLowerCase());
check('library is sorted by note name', JSON.stringify(names) === JSON.stringify([...names].sort((a, b) => a.localeCompare(b))));

// --- 5. Selection / swap logic ---------------------------------------------
const hStart = src.indexOf('window.resolveNoteIconPath');
const hEnd = src.indexOf('window.handleNoteSearch');
if (hStart < 0 || hEnd < 0) throw new Error('helper block markers not found');
win.renderEditKeyNotesSelection = () => {};
win.renderNoteLibraryGrid = () => {};
win.updateScentProfileLivePreview = () => {};
win.currentEditKeyNotes = [];
new Function('window', 'document', src.slice(hStart, hEnd))(win, { getElementById: () => null });

const amberV1 = lib.find((n) => n.name === 'Amber' && n.set === 'v1');
const amberV2 = lib.find((n) => n.name === 'Amber' && n.set === 'v2');
const peachV2 = lib.find((n) => n.name === 'Peach' && n.set === 'v2');
if (!amberV1 || !amberV2 || !peachV2) throw new Error('expected Amber (v1+v2) and Peach (v2) in the library');

win.toggleKeyNoteSelection(amberV1.name, amberV1.icon);
check('picking V1 Amber stores the webp path', win.currentEditKeyNotes.length === 1 && win.currentEditKeyNotes[0].icon === amberV1.icon);
win.toggleKeyNoteSelection(amberV2.name, amberV2.icon);
check('picking V2 Amber swaps the artwork (no duplicate label)',
  win.currentEditKeyNotes.length === 1 && win.currentEditKeyNotes[0].icon === amberV2.icon, JSON.stringify(win.currentEditKeyNotes));
check('only the in-use artwork is ticked', win.isKeyNoteSelected(amberV2) && !win.isKeyNoteSelected(amberV1));
win.toggleKeyNoteSelection(amberV2.name, amberV2.icon);
check('picking the in-use artwork again deselects the note', win.currentEditKeyNotes.length === 0);

win.currentEditKeyNotes = ['Amber']; // legacy string-only product row
check('legacy string note matches the V1 card', win.isKeyNoteSelected(amberV1) && !win.isKeyNoteSelected(amberV2));
win.toggleKeyNoteSelection(amberV2.name, amberV2.icon);
check('legacy string note can be re-skinned with V2 artwork',
  win.currentEditKeyNotes.length === 1 && win.currentEditKeyNotes[0].icon === amberV2.icon);

win.currentEditKeyNotes = [];
win.toggleKeyNoteSelection(peachV2.name, peachV2.icon);
check('a V2-only note is added normally', win.currentEditKeyNotes.length === 1 && win.currentEditKeyNotes[0].icon === peachV2.icon);
check('a bare filename still resolves to the original set',
  win.resolveNoteIconPath('Amber.webp') === 'Perfume Note Icons/Amber.webp' &&
  win.resolveNoteIconPath('ingredient Icons V2/amber.jpg') === 'ingredient Icons V2/amber.jpg');

// --- 6. renderNoteLibraryGrid against a stub DOM ---------------------------
const gStart = src.indexOf('window.renderNoteLibraryGrid = function');
const gEnd = src.indexOf('window.updateScentProfileLivePreview = function');
if (gStart < 0 || gEnd < 0) throw new Error('grid block markers not found');
const gridEl = { innerHTML: '', children: [], appendChild(c) { this.children.push(c); } };
const countEl = { textContent: '' };
const stubDoc = {
  getElementById: (id) => (id === 'editNoteLibraryGrid' ? gridEl : (id === 'noteLibraryCountLabel' ? countEl : null)),
  createElement: () => ({ style: {}, innerHTML: '', title: '', onclick: null })
};
new Function('window', 'document', src.slice(gStart, gEnd))(win, stubDoc);
const renderGrid = (q) => { gridEl.children = []; win.renderNoteLibraryGrid(q); return gridEl.children.slice(); };

win.currentEditKeyNotes = [{ name: 'Peach', icon: peachV2.icon }];
const cards = renderGrid('');
check('every library entry renders a card', cards.length === lib.length, `${cards.length} cards`);
check('the available-icon count label follows the library', String(countEl.textContent) === String(lib.length), countEl.textContent);
const v2Card = cards.find((c) => c.innerHTML.includes(peachV2.icon));
const v1Card = cards.find((c) => c.innerHTML.includes(amberV1.icon));
const v3Note = v3.find((n) => n.name === 'Vanilla Caviar');
const v3Card = v3Note ? cards.find((c) => c.innerHTML.includes(v3Note.icon)) : null;
check('V2 card renders its own path, is badged and ticked when in use',
  !!v2Card && v2Card.innerHTML.includes('>V2<') && v2Card.innerHTML.includes('✓'));
check('V1 card keeps the original "Perfume Note Icons/" path with no V2 badge',
  !!v1Card && !v1Card.innerHTML.includes('>V2<') && v1Card.innerHTML.includes('Perfume Note Icons/'));
check('V3 card renders its own path with a V3 badge and folder tooltip',
  !!v3Card && v3Card.innerHTML.includes('>V3<') && v3Card.title === 'Vanilla Caviar - Note icons V3',
  v3Card && v3Card.title);
check('the V3 "Vanill Caviar.jpg" file is labelled with the correct spelling',
  !!v3Note && v3Note.icon === 'Note icons V3/Vanill Caviar.jpg');
check('search "v2" narrows the grid to the V2 set', renderGrid('v2').length === v2.length);
check('search "v3" narrows the grid to the V3 set', renderGrid('v3').length === v3.length);
check('search "toffee" finds the V3 note', renderGrid('toffee').length === 1);
check('search still matches note names', renderGrid('amber').length >= 2);
win.renderNoteLibraryGrid('zzzz');
check('no-match search keeps the empty-state message', gridEl.innerHTML.includes('No fragrance notes found'));

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll note-icon library checks passed.');
process.exit(failures ? 1 : 0);
