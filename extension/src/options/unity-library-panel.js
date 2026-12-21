/* Unity Asset Store library index panel for the options page.
 *
 * Self-mounting: it injects its own section (and scoped styles) right after
 * the FAB library index. Same design as the FAB panel — IndexedDB stores
 * everything, the working set lives in memory, and a virtualized list renders
 * it. Opt-in: nothing is fetched or stored until the user enables it.
 */

import { getAll, countBySource, clearSource, getMeta } from '../shared/library-db.js';
import {
  startUnityLibrarySync, cancelUnityLibrarySync, getSyncJob, isSyncRunning,
} from '../shared/unity-library-sync.js';

const SETTING_KEY = 'unityLibraryIndexEnabled';
const ROW_HEIGHT = 57; // keep in sync with .eu-ulib-row height below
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

const humanSize = (bytes) => {
  const value = Number(bytes) || 0;
  if (!value) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let level = 0;
  let scaled = value;
  while (scaled >= 1024 && level < units.length - 1) { scaled /= 1024; level++; }
  return (level === 0 || scaled >= 100 ? Math.round(scaled) : scaled.toFixed(1)) + ' ' + units[level];
};

// eu-ulib-* prefix keeps this panel's rules apart from the FAB panel's eu-lib-*.
const SCOPED_CSS = `
.eu-ulib-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:10px 0}
.eu-ulib-status{font-size:12px;opacity:.75;margin:6px 0;min-height:16px}
.eu-ulib-status.error{color:#ff6b6b;opacity:1}
.eu-ulib-sel{background:rgba(128,128,128,.08);border:1px solid rgba(128,128,128,.3);
  color:inherit;border-radius:8px;padding:6px 8px;font-size:12px;max-width:190px;outline:none}
.eu-ulib-chip{display:flex;align-items:center;gap:6px;font-size:12px;opacity:.85;
  border:1px solid rgba(128,128,128,.3);border-radius:8px;padding:5px 9px;cursor:pointer}
.eu-ulib-list{height:520px;overflow-y:auto;overflow-x:hidden;position:relative;
  border:1px solid rgba(128,128,128,.2);border-radius:10px;overscroll-behavior:contain}
.eu-ulib-sizer{position:relative;width:100%}
.eu-ulib-rows{position:absolute;top:0;left:0;right:0}
.eu-ulib-row{display:flex;gap:10px;padding:8px 10px;align-items:center;height:${ROW_HEIGHT}px;
  box-sizing:border-box;border-bottom:1px solid rgba(128,128,128,.12);contain:layout paint}
.eu-ulib-row img{width:72px;height:41px;object-fit:cover;border-radius:4px;
  background:rgba(128,128,128,.15);flex:none}
.eu-ulib-txt{min-width:0;overflow:hidden;flex:1}
.eu-ulib-t{font-weight:600;color:inherit;text-decoration:none;display:block;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.eu-ulib-t:hover{color:#7aa2ff}
.eu-ulib-sub{font-size:11.5px;opacity:.65;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.eu-ulib-tag{display:inline-block;border:1px solid rgba(128,128,128,.3);border-radius:5px;
  padding:1px 6px;font-size:10.5px;margin-left:6px}
.eu-ulib-tag.upd{border-color:rgba(95,211,155,.5);color:#5fd39b}
.eu-ulib-tag.dep{border-color:rgba(255,143,143,.5);color:#ff8f8f}
.eu-ulib-date{font-size:11.5px;opacity:.7;flex:none;text-align:right;white-space:nowrap}
.eu-ulib-msg{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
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
  section.id = 'unity-library-index-section';

  const heading = document.createElement('h2');
  heading.className = 'section-title';
  heading.textContent = 'Library Index (Unity)';
  section.appendChild(heading);

  const switchRow = document.createElement('div');
  switchRow.className = 'option-row';
  switchRow.innerHTML = [
    '<div class="option-info">',
    '  <label class="option-label">Index My Unity Library</label>',
    '  <span class="option-desc">Scan everything you already own on the Unity Asset Store',
    '    (not only what this extension claimed) into a local, searchable index with',
    '    acquisition dates. Stays on your machine. Off by default.</span>',
    '</div>',
    '<div class="option-control">',
    '  <label class="toggle">',
    '    <input type="checkbox" id="opt-unity-library-index">',
    '    <span class="toggle-slider"></span>',
    '  </label>',
    '</div>',
  ].join('');
  section.appendChild(switchRow);

  const body = document.createElement('div');
  body.id = 'eu-ulib-body';
  body.style.display = 'none';
  body.innerHTML = [
    '<div class="eu-ulib-bar">',
    '  <button class="claim-history-btn" id="eu-ulib-sync"',
    '    title="Only fetches items newer than your last sync">Sync new</button>',
    '  <button class="claim-history-btn" id="eu-ulib-full"',
    '    title="Re-walks every page">Full</button>',
    '  <button class="claim-history-btn" id="eu-ulib-cancel" style="display:none">Stop</button>',
    '  <button class="claim-history-btn" id="eu-ulib-json">JSON</button>',
    '  <button class="claim-history-btn" id="eu-ulib-csv">CSV</button>',
    '  <button class="claim-history-btn danger" id="eu-ulib-clear">Clear index</button>',
    '  <a class="claim-history-btn" id="eu-ulib-open" target="_blank" rel="noopener"',
    '    href="https://assetstore.unity.com/account/assets" title="Open your Unity library on assetstore.unity.com">Open Library \u2197</a>',
    '</div>',
    '<div class="eu-ulib-status" id="eu-ulib-status"></div>',
    '<div class="claim-history-search">',
    '  <span class="claim-history-search-icon">\u{1F50D}</span>',
    '  <input type="text" id="eu-ulib-q" placeholder="Search title, seller, category...">',
    '</div>',
    '<div class="eu-ulib-bar">',
    '  <select class="eu-ulib-sel" id="eu-ulib-year"></select>',
    '  <select class="eu-ulib-sel" id="eu-ulib-seller"></select>',
    '  <select class="eu-ulib-sel" id="eu-ulib-category"></select>',
    '  <select class="eu-ulib-sel" id="eu-ulib-sort">',
    '    <option value="new">Newest</option>',
    '    <option value="old">Oldest</option>',
    '    <option value="az">Title A-Z</option>',
    '    <option value="seller">Seller A-Z</option>',
    '    <option value="updated">Recently updated</option>',
    '    <option value="size">Largest size</option>',
    '  </select>',
    '  <label class="eu-ulib-chip"><input type="checkbox" id="eu-ulib-outdated"> only updates</label>',
    '  <label class="eu-ulib-chip"><input type="checkbox" id="eu-ulib-deprecated"> hide deprecated</label>',
    '  <button class="claim-history-btn" id="eu-ulib-reset">Reset</button>',
    '</div>',
    '<div class="eu-ulib-list" id="eu-ulib-list">',
    '  <div class="eu-ulib-sizer" id="eu-ulib-sizer"><div class="eu-ulib-rows" id="eu-ulib-rowswin"></div></div>',
    '  <div class="eu-ulib-msg" id="eu-ulib-msg">Hit <b>Sync new</b> to pull your Unity library.</div>',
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
    const deprecated = item.state && item.state !== 'published';
    const thumb = window.__euSafeImageUrl(item.icon || item.img);
    html += '<div class="eu-ulib-row">' +
      '<img loading="lazy" decoding="async" src="' + esc(thumb) + '" alt="">' +
      '<div class="eu-ulib-txt">' +
        '<a class="eu-ulib-t" href="' + esc(item.url) + '" target="_blank" rel="noopener">' +
          esc(item.title) + '</a>' +
        '<div class="eu-ulib-sub">' + esc(item.seller || 'unknown seller') +
          (item.size ? ' \u00b7 ' + esc(humanSize(item.size)) : '') +
          (item.version ? '<span class="eu-ulib-tag">v' + esc(item.version) + '</span>' : '') +
          (item.outdated ? '<span class="eu-ulib-tag upd">update</span>' : '') +
          (deprecated ? '<span class="eu-ulib-tag dep">' + esc(item.state) + '</span>' : '') +
          (item.stale ? '<span class="eu-ulib-tag">not in library</span>' : '') +
        '</div>' +
      '</div>' +
      '<div class="eu-ulib-date">' + esc(rowDate(item.acquiredAt)) + '</div>' +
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
      : 'Nothing indexed yet. Hit Sync new to pull your Unity library.';
  }
  ui.list.scrollTop = 0;
  firstRendered = -1;
  renderWindow(true);
}

/* ---------------- filters ---------------- */

// One-time lowercase haystack so search never re-joins strings per keystroke.
function attachHaystack(item) {
  item._searchText = [
    item.title, item.seller, item.state,
    (item.labels || []).join(' '),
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

  populateDropdown(ui.seller, 'Seller', catalog.map((i) => i.seller));
  populateDropdown(ui.category, 'Category', catalog.flatMap((i) => i.labels || []));
}

function filterAndSort() {
  const terms = ui.query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const year = ui.year.value ? Number(ui.year.value) : null;
  const seller = ui.seller.value;
  const category = ui.category.value;
  const onlyUpdates = ui.outdated.checked;
  const hideDeprecated = ui.deprecated.checked;

  const picked = [];
  for (const item of catalog) {
    if (year && item.acquiredYear !== year) continue;
    if (seller && item.seller !== seller) continue;
    if (hideDeprecated && item.state && item.state !== 'published') continue;
    if (onlyUpdates && !item.outdated) continue;
    if (category && !(item.labels || []).includes(category)) continue;
    if (terms.length && !terms.every((term) => item._searchText.includes(term))) continue;
    picked.push(item);
  }

  const mode = ui.sort.value;
  picked.sort(
    mode === 'old' ? (a, b) => (a.acquiredAt || Infinity) - (b.acquiredAt || Infinity)
      : mode === 'az' ? (a, b) => a.title.localeCompare(b.title)
        : mode === 'seller'
          ? (a, b) => a.seller.localeCompare(b.seller) || a.title.localeCompare(b.title)
          : mode === 'updated' ? (a, b) => (b.updated || 0) - (a.updated || 0)
            : mode === 'size' ? (a, b) => (b.size || 0) - (a.size || 0)
            : (a, b) => (b.acquiredAt || 0) - (a.acquiredAt || 0),
  );

  ui.counter.textContent = `${picked.length} / ${catalog.length} products`;
  commitWindow(picked);
}

/* ---------------- data loading ---------------- */

async function reloadCatalog() {
  catalog = (await getAll('unity')).map(attachHaystack);
  buildDropdowns();
  filterAndSort();
}

async function refreshSummary() {
  if (isSyncRunning()) return;
  const [totals, lastSync] = await Promise.all([countBySource(), getMeta('unity:lastSyncedAt')]);
  const unityCount = totals.counts.unity || 0;
  ui.status.classList.remove('error');
  ui.status.textContent = unityCount
    ? `${unityCount} Unity items indexed` +
      (lastSync ? ` \u00b7 last synced ${new Date(lastSync).toLocaleString()}` : '')
    : '';
}

/* ---------------- sync ---------------- */

function jobProgressText(job) {
  if (job.note === 'rate_limited') {
    return `Rate limited, backing off ${Math.round(job.waitMs / 1000)}s...`;
  }
  if (job.note === 'page_size_fallback') {
    return `Page size rejected, retrying at ${job.size}...`;
  }
  if (job.status === 'running') {
    return `Fetching... ${job.seen}${job.total ? ' / ' + job.total : ''}` +
      ` items over ${job.page} page(s)`;
  }
  if (job.status === 'cancelled') return `Stopped. ${job.seen} items indexed so far.`;
  if (job.status === 'done') {
    return `Synced ${job.seen} items \u00b7 ${job.inserted} new, ${job.updated} updated` +
      (job.flaggedStale ? ` \u00b7 ${job.flaggedStale} no longer in library` : '');
  }
  if (job.status === 'error') {
    return job.error === 'no_unity_tab'
      ? 'Could not reach the Unity API. Open assetstore.unity.com in a tab (logged in), then hit Resume.'
      : `Sync failed: ${job.error}. Progress kept, hit Resume.`;
  }
  return '';
}

async function runSync({ full, resume }) {
  ui.sync.disabled = true;
  ui.full.disabled = true;
  ui.cancel.style.display = '';
  ui.status.classList.remove('error');

  const outcome = await startUnityLibrarySync({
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
  saveFile('unity-library.json', JSON.stringify(clean, null, 2), 'application/json');
}

function dumpCsv() {
  const cell = (value) => `"${String(value == null ? '' : value).replace(/"/g, '""')}"`;
  const table = [
    ['title', 'seller', 'state', 'version', 'size_bytes', 'categories',
      'acquired', 'year', 'dateSource', 'url'],
  ].concat(catalog.map((item) => [
    item.title,
    item.seller,
    item.state,
    item.version,
    item.size || 0,
    (item.labels || []).join('|'),
    item.acquiredAt ? new Date(item.acquiredAt).toISOString() : '',
    item.acquiredYear || '',
    item.dateSource,
    item.url,
  ]));
  // BOM + CRLF keeps the file readable in spreadsheet apps.
  saveFile('unity-library.csv', '\ufeff' + table.map((r) => r.map(cell).join(',')).join('\r\n'), 'text/csv');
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
  if (job && (job.page || 0) > 0 && job.status !== 'done') {
    ui.sync.textContent = 'Resume';
    ui.status.textContent = `Unfinished sync: ${job.seen} items so far. Hit Resume.`;
  }
}

function install() {
  if (installed) return;
  const anchor = document.getElementById('unity-library-anchor');
  if (!anchor || !anchor.parentNode) return;
  installed = true;

  const style = document.createElement('style');
  style.textContent = SCOPED_CSS;
  document.head.appendChild(style);

  const section = buildPanel();
  anchor.parentNode.insertBefore(section, anchor.nextSibling);

  const find = (selector) => section.querySelector(selector);
  ui = {
    toggle: find('#opt-unity-library-index'),
    body: find('#eu-ulib-body'),
    sync: find('#eu-ulib-sync'),
    full: find('#eu-ulib-full'),
    cancel: find('#eu-ulib-cancel'),
    json: find('#eu-ulib-json'),
    csv: find('#eu-ulib-csv'),
    clear: find('#eu-ulib-clear'),
    status: find('#eu-ulib-status'),
    query: find('#eu-ulib-q'),
    year: find('#eu-ulib-year'),
    seller: find('#eu-ulib-seller'),
    category: find('#eu-ulib-category'),
    sort: find('#eu-ulib-sort'),
    outdated: find('#eu-ulib-outdated'),
    deprecated: find('#eu-ulib-deprecated'),
    reset: find('#eu-ulib-reset'),
    list: find('#eu-ulib-list'),
    sizer: find('#eu-ulib-sizer'),
    rows: find('#eu-ulib-rowswin'),
    hint: find('#eu-ulib-msg'),
  };

  // The status line doubles as the result counter.
  ui.counter = document.createElement('span');
  ui.counter.style.cssText = 'float:right;opacity:.8';
  ui.status.parentNode.insertBefore(ui.counter, ui.status.nextSibling);

  ui.toggle.addEventListener('change', () => setPanelVisible(ui.toggle.checked, true));
  ui.sync.addEventListener('click', () => runSync({ full: false, resume: true }));
  ui.full.addEventListener('click', () => runSync({ full: true, resume: false }));

  ui.cancel.addEventListener('click', () => {
    cancelUnityLibrarySync();
    ui.cancel.disabled = true;
    setTimeout(() => { ui.cancel.disabled = false; }, 1500);
  });

  ui.json.addEventListener('click', dumpJson);
  ui.csv.addEventListener('click', dumpCsv);

  ui.clear.addEventListener('click', async () => {
    if (!confirm('Delete the local Unity library index? Your Unity account is untouched.')) return;
    await clearSource('unity');
    await chrome.storage.local.remove('unityLibrarySyncJob');
    ui.sync.textContent = 'Sync new';
    await reloadCatalog();
    await refreshSummary();
  });

  ui.reset.addEventListener('click', () => {
    ui.query.value = '';
    ui.year.value = '';
    ui.seller.value = '';
    ui.category.value = '';
    ui.sort.value = 'new';
    ui.outdated.checked = false;
    ui.deprecated.checked = false;
    filterAndSort();
  });

  ui.query.addEventListener('input', () => {
    clearTimeout(queryTimer);
    queryTimer = setTimeout(filterAndSort, 120);
  });

  [ui.year, ui.seller, ui.category, ui.sort, ui.outdated, ui.deprecated]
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
