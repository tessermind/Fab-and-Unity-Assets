/* FAB library index panel for the options page.
 *
 * Self-mounting: it injects its own section (and scoped styles) right after
 * the claim-history block. IndexedDB is the durable store; the full working
 * set is held in memory and filtered there, rendered through a virtualized
 * list. The feature is opt-in — nothing is fetched or stored until the user
 * enables it.
 */

import { getAll, countBySource, clearSource, getMeta } from '../shared/library-db.js';
import {
  startFabLibrarySync, cancelFabLibrarySync, getSyncJob, isSyncRunning,
} from '../shared/fab-library-sync.js';

const SETTING_KEY = 'libraryIndexEnabled';
const ROW_HEIGHT = 57; // keep in sync with .eu-lib-row height below
const OVERSCAN_ROWS = 6;

let catalog = [];      // all owned items, in memory
let visible = [];      // filtered + sorted projection
let firstRendered = -1;
let ui = {};
let queryTimer = null;
let installed = false;

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const esc = (value) =>
  String(value == null ? '' : value).replace(/[&<>"]/g, (ch) => HTML_ESCAPES[ch]);

const SCOPED_CSS = `
.eu-lib-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:10px 0}
.eu-lib-status{font-size:12px;opacity:.75;margin:6px 0;min-height:16px}
.eu-lib-status.error{color:#ff6b6b;opacity:1}
.eu-lib-sel{background:rgba(128,128,128,.08);border:1px solid rgba(128,128,128,.3);
  color:inherit;border-radius:8px;padding:6px 8px;font-size:12px;max-width:190px;outline:none}
.eu-lib-chip{display:flex;align-items:center;gap:6px;font-size:12px;opacity:.85;
  border:1px solid rgba(128,128,128,.3);border-radius:8px;padding:5px 9px;cursor:pointer}
.eu-lib-list{height:520px;overflow-y:auto;overflow-x:hidden;position:relative;
  border:1px solid rgba(128,128,128,.2);border-radius:10px;overscroll-behavior:contain}
.eu-lib-sizer{position:relative;width:100%}
.eu-lib-rows{position:absolute;top:0;left:0;right:0}
.eu-lib-row{display:flex;gap:10px;padding:8px 10px;align-items:center;height:${ROW_HEIGHT}px;
  box-sizing:border-box;border-bottom:1px solid rgba(128,128,128,.12);contain:layout paint}
.eu-lib-row img{width:72px;height:41px;object-fit:cover;border-radius:4px;
  background:rgba(128,128,128,.15);flex:none}
.eu-lib-txt{min-width:0;overflow:hidden;flex:1}
.eu-lib-t{font-weight:600;color:inherit;text-decoration:none;display:block;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.eu-lib-t:hover{color:#7aa2ff}
.eu-lib-sub{font-size:11.5px;opacity:.65;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.eu-lib-tag{display:inline-block;border:1px solid rgba(128,128,128,.3);border-radius:5px;
  padding:1px 6px;font-size:10.5px;margin-left:6px}
.eu-lib-date{font-size:11.5px;opacity:.7;flex:none;text-align:right;white-space:nowrap}
.eu-lib-msg{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
  text-align:center;padding:24px;opacity:.6;font-size:13px;pointer-events:none}
`;

const rowDate = (ts) => (
  ts
    ? new Date(ts).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: '2-digit' })
    : 'no date'
);

function buildPanel() {
  const section = document.createElement('section');
  section.className = 'options-section';
  section.id = 'library-index-section';

  const heading = document.createElement('h2');
  heading.className = 'section-title';
  heading.textContent = 'Library Index (FAB)';
  section.appendChild(heading);

  const switchRow = document.createElement('div');
  switchRow.className = 'option-row';
  switchRow.innerHTML = [
    '<div class="option-info">',
    '  <label class="option-label">Index My Library</label>',
    '  <span class="option-desc">Scan everything you already own on FAB (not only what',
    '    this extension claimed) into a local, searchable index with acquisition dates.',
    '    Stays on your machine. Off by default.</span>',
    '</div>',
    '<div class="option-control">',
    '  <label class="toggle">',
    '    <input type="checkbox" id="opt-library-index">',
    '    <span class="toggle-slider"></span>',
    '  </label>',
    '</div>',
  ].join('');
  section.appendChild(switchRow);

  const body = document.createElement('div');
  body.id = 'eu-lib-body';
  body.style.display = 'none';
  body.innerHTML = [
    '<div class="eu-lib-bar">',
    '  <button class="claim-history-btn" id="eu-lib-sync"',
    '    title="Only fetches items newer than your last sync">Sync new</button>',
    '  <button class="claim-history-btn" id="eu-lib-full"',
    '    title="Re-walks every page">Full</button>',
    '  <button class="claim-history-btn" id="eu-lib-cancel" style="display:none">Stop</button>',
    '  <button class="claim-history-btn" id="eu-lib-json">JSON</button>',
    '  <button class="claim-history-btn" id="eu-lib-csv">CSV</button>',
    '  <button class="claim-history-btn danger" id="eu-lib-clear">Clear index</button>',
    '  <a class="claim-history-btn" id="eu-lib-open" target="_blank" rel="noopener"',
    '    href="https://www.fab.com/library" title="Open your FAB library on fab.com">Open Library \u2197</a>',
    '</div>',
    '<div class="eu-lib-status" id="eu-lib-status"></div>',
    '<div class="claim-history-search">',
    '  <span class="claim-history-search-icon">\u{1F50D}</span>',
    '  <input type="text" id="eu-lib-q" placeholder="Search title, seller, type, format...">',
    '</div>',
    '<div class="eu-lib-bar">',
    '  <select class="eu-lib-sel" id="eu-lib-year"></select>',
    '  <select class="eu-lib-sel" id="eu-lib-type"></select>',
    '  <select class="eu-lib-sel" id="eu-lib-format"></select>',
    '  <select class="eu-lib-sel" id="eu-lib-engine"></select>',
    '  <select class="eu-lib-sel" id="eu-lib-seller"></select>',
    '  <select class="eu-lib-sel" id="eu-lib-sort">',
    '    <option value="new">Newest</option>',
    '    <option value="old">Oldest</option>',
    '    <option value="az">Title A-Z</option>',
    '    <option value="seller">Seller A-Z</option>',
    '  </select>',
    '  <label class="eu-lib-chip"><input type="checkbox" id="eu-lib-mature"> hide 18+</label>',
    '  <button class="claim-history-btn" id="eu-lib-reset">Reset</button>',
    '</div>',
    '<div class="eu-lib-list" id="eu-lib-list">',
    '  <div class="eu-lib-sizer" id="eu-lib-sizer"><div class="eu-lib-rows" id="eu-lib-rowswin"></div></div>',
    '  <div class="eu-lib-msg" id="eu-lib-msg">Hit <b>Sync new</b> to pull your library.</div>',
    '</div>',
  ].join('');
  section.appendChild(body);

  return section;
}

/* ---------------- virtual list ---------------- */

function renderWindow(force) {
  const scrollTop = ui.list.scrollTop;
  const visibleCount = Math.ceil(ui.list.clientHeight / ROW_HEIGHT);
  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN_ROWS);
  const end = Math.min(visible.length, start + visibleCount + OVERSCAN_ROWS * 2);
  if (!force && start === firstRendered) return;
  firstRendered = start;

  let html = '';
  for (let n = start; n < end; n++) {
    const item = visible[n];
    html += '<div class="eu-lib-row">' +
      '<img loading="lazy" decoding="async" src="' + esc(window.__euSafeImageUrl(item.img)) + '" alt="">' +
      '<div class="eu-lib-txt">' +
        '<a class="eu-lib-t" href="' + esc(item.url) + '" target="_blank" rel="noopener">' +
          esc(item.title) + '</a>' +
        '<div class="eu-lib-sub">' + esc(item.seller || 'unknown seller') +
          (item.type ? '<span class="eu-lib-tag">' + esc(item.type) + '</span>' : '') +
          (item.formats && item.formats.length
            ? '<span class="eu-lib-tag">' + esc(item.formats[0]) + '</span>' : '') +
          (item.stale ? '<span class="eu-lib-tag">not in library</span>' : '') +
          (item.mature ? '<span class="eu-lib-tag">18+</span>' : '') +
        '</div>' +
      '</div>' +
      '<div class="eu-lib-date">' + esc(rowDate(item.acquiredAt)) + '</div>' +
    '</div>';
  }

  ui.rows.style.transform = `translateY(${start * ROW_HEIGHT}px)`;
  ui.rows.innerHTML = html;
}

function commitWindow(rows) {
  visible = rows;
  ui.sizer.style.height = `${rows.length * ROW_HEIGHT}px`;
  ui.hint.style.display = rows.length ? 'none' : '';
  if (!rows.length) {
    ui.hint.textContent = catalog.length
      ? 'Nothing matches.'
      : 'Nothing indexed yet. Hit Sync new to pull your library.';
  }
  ui.list.scrollTop = 0;
  firstRendered = -1;
  renderWindow(true);
}

/* ---------------- filters ---------------- */

// One-time lowercase haystack so search never re-joins strings per keystroke.
function attachHaystack(item) {
  item._searchText = [
    item.title, item.seller, item.type,
    (item.formats || []).join(' '),
    (item.engines || []).join(' '),
    item.acquiredYear || '',
  ].join(' ').toLowerCase();
  return item;
}

function populateDropdown(select, label, values) {
  const previous = select.value;
  const tallies = new Map();
  values.forEach((value) => {
    if (value || value === 0) tallies.set(value, (tallies.get(value) || 0) + 1);
  });

  const options = Array.from(tallies.entries())
    .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));

  select.innerHTML = `<option value="">${esc(label)} (all)</option>` +
    options.map(([value, n]) =>
      `<option value="${esc(value)}">${esc(value)} \u00b7 ${n}</option>`).join('');

  if (Array.from(select.options).some((o) => o.value === previous)) select.value = previous;
}

function buildDropdowns() {
  const years = catalog.map((i) => i.acquiredYear).filter(Boolean).sort((a, b) => b - a);
  populateDropdown(ui.year, 'Year', years);
  // Chronological beats by-count for year pickers.
  const yearOptions = Array.from(ui.year.options).slice(1)
    .sort((a, b) => Number(b.value) - Number(a.value));
  const keepYear = ui.year.value;
  yearOptions.forEach((option) => ui.year.appendChild(option));
  ui.year.value = keepYear;

  populateDropdown(ui.type, 'Type', catalog.map((i) => i.type));
  populateDropdown(ui.format, 'Format', catalog.flatMap((i) => i.formats || []));
  populateDropdown(ui.engine, 'UE version', catalog.flatMap((i) => i.engines || []));
  populateDropdown(ui.seller, 'Seller', catalog.map((i) => i.seller));
}

function filterAndSort() {
  const terms = ui.query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const year = ui.year.value ? Number(ui.year.value) : null;
  const type = ui.type.value;
  const format = ui.format.value;
  const engine = ui.engine.value;
  const seller = ui.seller.value;
  const hideMature = ui.mature.checked;

  const picked = [];
  for (const item of catalog) {
    if (year && item.acquiredYear !== year) continue;
    if (type && item.type !== type) continue;
    if (seller && item.seller !== seller) continue;
    if (hideMature && item.mature) continue;
    if (format && !(item.formats || []).includes(format)) continue;
    if (engine && !(item.engines || []).includes(engine)) continue;
    if (terms.length && !terms.every((term) => item._searchText.includes(term))) continue;
    picked.push(item);
  }

  const mode = ui.sort.value;
  picked.sort(
    mode === 'old' ? (a, b) => (a.acquiredAt || Infinity) - (b.acquiredAt || Infinity)
      : mode === 'az' ? (a, b) => a.title.localeCompare(b.title)
        : mode === 'seller'
          ? (a, b) => a.seller.localeCompare(b.seller) || a.title.localeCompare(b.title)
          : (a, b) => (b.acquiredAt || 0) - (a.acquiredAt || 0),
  );

  ui.counter.textContent = `${picked.length} / ${catalog.length} products`;
  commitWindow(picked);
}

/* ---------------- data loading ---------------- */

async function reloadCatalog() {
  catalog = (await getAll('fab')).map(attachHaystack);
  buildDropdowns();
  filterAndSort();
}

async function refreshSummary() {
  if (isSyncRunning()) return;
  const [totals, lastSync] = await Promise.all([countBySource(), getMeta('fab:lastSyncedAt')]);
  const fabCount = totals.counts.fab || 0;
  ui.status.classList.remove('error');
  ui.status.textContent = fabCount
    ? `${fabCount} FAB items indexed` +
      (lastSync ? ` \u00b7 last synced ${new Date(lastSync).toLocaleString()}` : '')
    : '';
}

/* ---------------- sync ---------------- */

function jobProgressText(job) {
  if (job.note === 'rate_limited') {
    return `Rate limited, backing off ${Math.round(job.waitMs / 1000)}s...`;
  }
  if (job.status === 'running') {
    return `Fetching... ${job.seen} items over ${job.pages} page(s)` +
      (job.mode === 'relay' ? ' (via fab.com tab)' : '');
  }
  if (job.status === 'cancelled') return `Stopped. ${job.seen} items indexed so far.`;
  if (job.status === 'done') {
    return `Synced ${job.seen} items \u00b7 ${job.inserted} new, ${job.updated} updated` +
      (job.flaggedStale ? ` \u00b7 ${job.flaggedStale} no longer in library` : '');
  }
  if (job.status === 'error') {
    return job.error === 'no_fab_tab'
      ? 'Could not reach the FAB API from the extension. Open fab.com in a tab (logged in), then hit Resume.'
      : `Sync failed: ${job.error}. Progress kept, hit Resume.`;
  }
  return '';
}

async function runSync({ full, resume }) {
  ui.sync.disabled = true;
  ui.full.disabled = true;
  ui.cancel.style.display = '';
  ui.status.classList.remove('error');

  const outcome = await startFabLibrarySync({
    full,
    resume,
    onProgress: (job) => {
      ui.status.textContent = jobProgressText(job);
      ui.status.classList.toggle('error', job.status === 'error');
    },
  });

  ui.cancel.style.display = 'none';
  ui.sync.disabled = false;
  ui.full.disabled = false;
  ui.sync.textContent = outcome.ok ? 'Sync new' : 'Resume';

  await reloadCatalog();
}

/* ---------------- export ---------------- */

function saveFile(name, text, mime) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  URL.revokeObjectURL(url);
}

function dumpJson() {
  const clean = catalog.map((item) => {
    const copy = { ...item };
    delete copy._searchText;
    return copy;
  });
  saveFile('fab-library.json', JSON.stringify(clean, null, 2), 'application/json');
}

function dumpCsv() {
  const cell = (value) => `"${String(value == null ? '' : value).replace(/"/g, '""')}"`;
  const table = [
    ['title', 'seller', 'type', 'formats', 'engines', 'acquired', 'year', 'dateSource', 'url'],
  ].concat(catalog.map((item) => [
    item.title,
    item.seller,
    item.type,
    (item.formats || []).join('|'),
    (item.engines || []).join('|'),
    item.acquiredAt ? new Date(item.acquiredAt).toISOString() : '',
    item.acquiredYear || '',
    item.dateSource,
    item.url,
  ]));
  saveFile('fab-library.csv', table.map((r) => r.map(cell).join(',')).join('\n'), 'text/csv');
}

/* ---------------- boot ---------------- */

async function setPanelVisible(on, persist) {
  ui.body.style.display = on ? '' : 'none';
  if (persist) await chrome.storage.sync.set({ [SETTING_KEY]: on });
  if (!on) return;

  await reloadCatalog();
  await refreshSummary();
  renderWindow(true); // the list has zero height while hidden

  const job = await getSyncJob();
  if (job && job.cursorPath && job.status !== 'done') {
    ui.sync.textContent = 'Resume';
    ui.status.textContent = `Unfinished sync: ${job.seen} items so far. Hit Resume.`;
  }
}

function install() {
  if (installed) return;
  const anchor = document.getElementById('claim-history-section');
  if (!anchor || !anchor.parentNode) return;
  installed = true;

  const style = document.createElement('style');
  style.textContent = SCOPED_CSS;
  document.head.appendChild(style);

  const section = buildPanel();
  anchor.parentNode.insertBefore(section, anchor.nextSibling);

  const find = (selector) => section.querySelector(selector);
  ui = {
    toggle: find('#opt-library-index'),
    body: find('#eu-lib-body'),
    sync: find('#eu-lib-sync'),
    full: find('#eu-lib-full'),
    cancel: find('#eu-lib-cancel'),
    json: find('#eu-lib-json'),
    csv: find('#eu-lib-csv'),
    clear: find('#eu-lib-clear'),
    status: find('#eu-lib-status'),
    query: find('#eu-lib-q'),
    year: find('#eu-lib-year'),
    type: find('#eu-lib-type'),
    format: find('#eu-lib-format'),
    engine: find('#eu-lib-engine'),
    seller: find('#eu-lib-seller'),
    sort: find('#eu-lib-sort'),
    mature: find('#eu-lib-mature'),
    reset: find('#eu-lib-reset'),
    list: find('#eu-lib-list'),
    sizer: find('#eu-lib-sizer'),
    rows: find('#eu-lib-rowswin'),
    hint: find('#eu-lib-msg'),
  };

  // The status line doubles as the result counter.
  ui.counter = document.createElement('span');
  ui.counter.style.cssText = 'float:right;opacity:.8';
  ui.status.parentNode.insertBefore(ui.counter, ui.status.nextSibling);

  ui.toggle.addEventListener('change', () => setPanelVisible(ui.toggle.checked, true));
  ui.sync.addEventListener('click', () => runSync({ full: false, resume: true }));
  ui.full.addEventListener('click', () => runSync({ full: true, resume: false }));

  ui.cancel.addEventListener('click', () => {
    cancelFabLibrarySync();
    ui.cancel.disabled = true;
    setTimeout(() => { ui.cancel.disabled = false; }, 1500);
  });

  ui.json.addEventListener('click', dumpJson);
  ui.csv.addEventListener('click', dumpCsv);

  ui.clear.addEventListener('click', async () => {
    if (!confirm('Delete the local FAB library index? Your FAB account is untouched.')) return;
    await clearSource('fab');
    await chrome.storage.local.remove('fabLibrarySyncJob');
    ui.sync.textContent = 'Sync new';
    await reloadCatalog();
    await refreshSummary();
  });

  ui.reset.addEventListener('click', () => {
    ui.query.value = '';
    ui.year.value = ui.type.value = ui.format.value = '';
    ui.engine.value = ui.seller.value = '';
    ui.sort.value = 'new';
    ui.mature.checked = false;
    filterAndSort();
  });

  ui.query.addEventListener('input', () => {
    clearTimeout(queryTimer);
    queryTimer = setTimeout(filterAndSort, 120);
  });

  [ui.year, ui.type, ui.format, ui.engine, ui.seller, ui.sort, ui.mature]
    .forEach((el) => el.addEventListener('change', filterAndSort));

  let frameQueued = false;
  ui.list.addEventListener('scroll', () => {
    if (frameQueued) return;
    frameQueued = true;
    requestAnimationFrame(() => { frameQueued = false; renderWindow(false); });
  }, { passive: true });

  window.addEventListener('resize', () => renderWindow(true));

  chrome.storage.sync.get({ [SETTING_KEY]: false }).then((cfg) => {
    ui.toggle.checked = !!cfg[SETTING_KEY];
    setPanelVisible(!!cfg[SETTING_KEY], false);
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', install);
} else {
  install();
}
