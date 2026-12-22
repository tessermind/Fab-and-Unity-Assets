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

const t = (key, ...subs) => {
  const i18n = window.__euGrabber?.i18n;
  return (i18n ? i18n.getMessage(key, subs) : chrome.i18n.getMessage(key, subs)) || key;
};

const STORE = 'Unity Asset Store';

const rowDate = (ts) => (
  ts
    ? new Date(ts).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: '2-digit' })
    : t('lib_no_date')
);

// The sync button flips between "Sync new" and "Resume"; keep its key current so
// a live language switch re-translates the right label.
function setSyncLabel(resume) {
  const key = resume ? 'lib_resume' : 'lib_sync_new';
  ui.sync.dataset.i18n = key;
  ui.sync.textContent = t(key);
}

// Some listings come without a seller or title; sort them last instead of throwing.
const byText = (a, b) => String(a || '\uffff').localeCompare(String(b || '\uffff'));

function buildPanel() {
  const section = document.createElement('section');
  section.className = 'options-section';
  section.id = 'unity-library-index-section';

  const heading = document.createElement('h2');
  heading.className = 'section-title';
  heading.textContent = t('lib_title', 'Unity');
  section.appendChild(heading);

  const switchRow = document.createElement('div');
  switchRow.className = 'option-row';
  switchRow.innerHTML = [
    '<div class="option-info">',
    `  <label class="option-label">${esc(t('lib_toggle', 'Unity'))}</label>`,
    `  <span class="option-desc">${esc(t('lib_toggle_desc', STORE))}</span>`,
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
    '  <button class="claim-history-btn" id="eu-ulib-sync" data-i18n="lib_sync_new"',
    `    data-i18n-title="lib_sync_new_title" title="${esc(t('lib_sync_new_title'))}">${esc(t('lib_sync_new'))}</button>`,
    '  <button class="claim-history-btn" id="eu-ulib-full" data-i18n="lib_full"',
    `    data-i18n-title="lib_full_title" title="${esc(t('lib_full_title'))}">${esc(t('lib_full'))}</button>`,
    `  <button class="claim-history-btn" id="eu-ulib-cancel" style="display:none" data-i18n="lib_stop">${esc(t('lib_stop'))}</button>`,
    '  <button class="claim-history-btn" id="eu-ulib-json">JSON</button>',
    '  <button class="claim-history-btn" id="eu-ulib-csv">CSV</button>',
    `  <button class="claim-history-btn danger" id="eu-ulib-clear" data-i18n="lib_clear">${esc(t('lib_clear'))}</button>`,
    '  <a class="claim-history-btn" id="eu-ulib-open" target="_blank" rel="noopener"',
    `    href="https://assetstore.unity.com/account/assets" title="${esc(t('lib_open_title', 'assetstore.unity.com'))}"`,
    `    data-i18n="lib_open">${esc(t('lib_open'))}</a>`,
    '</div>',
    '<div class="eu-ulib-status" id="eu-ulib-status"></div>',
    '<div class="claim-history-search">',
    '  <span class="claim-history-search-icon">\u{1F50D}</span>',
    '  <input type="text" id="eu-ulib-q" data-i18n-placeholder="lib_search_unity"',
    `    placeholder="${esc(t('lib_search_unity'))}">`,
    '</div>',
    '<div class="eu-ulib-bar">',
    '  <select class="eu-ulib-sel" id="eu-ulib-year"></select>',
    '  <select class="eu-ulib-sel" id="eu-ulib-seller"></select>',
    '  <select class="eu-ulib-sel" id="eu-ulib-category"></select>',
    '  <select class="eu-ulib-sel" id="eu-ulib-sort">',
    `    <option value="new" data-i18n="lib_sort_new">${esc(t('lib_sort_new'))}</option>`,
    `    <option value="old" data-i18n="lib_sort_old">${esc(t('lib_sort_old'))}</option>`,
    `    <option value="az" data-i18n="lib_sort_az">${esc(t('lib_sort_az'))}</option>`,
    `    <option value="seller" data-i18n="lib_sort_seller">${esc(t('lib_sort_seller'))}</option>`,
    `    <option value="updated" data-i18n="lib_sort_updated">${esc(t('lib_sort_updated'))}</option>`,
    `    <option value="size" data-i18n="lib_sort_size">${esc(t('lib_sort_size'))}</option>`,
    '  </select>',
    '  <label class="eu-ulib-chip"><input type="checkbox" id="eu-ulib-outdated">',
    `    <span data-i18n="lib_only_updates">${esc(t('lib_only_updates'))}</span></label>`,
    '  <label class="eu-ulib-chip"><input type="checkbox" id="eu-ulib-deprecated">',
    `    <span data-i18n="lib_hide_deprecated">${esc(t('lib_hide_deprecated'))}</span></label>`,
    `  <button class="claim-history-btn" id="eu-ulib-reset" data-i18n="lib_reset">${esc(t('lib_reset'))}</button>`,
    '</div>',
    '<div class="eu-ulib-list" id="eu-ulib-list">',
    '  <div class="eu-ulib-sizer" id="eu-ulib-sizer"><div class="eu-ulib-rows" id="eu-ulib-rowswin"></div></div>',
    '  <div class="eu-ulib-msg" id="eu-ulib-msg"></div>',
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
        '<div class="eu-ulib-sub">' + esc(item.seller || t('lib_unknown_seller')) +
          (item.size ? ' \u00b7 ' + esc(humanSize(item.size)) : '') +
          (item.version ? '<span class="eu-ulib-tag">v' + esc(item.version) + '</span>' : '') +
          (item.outdated ? '<span class="eu-ulib-tag upd">' + esc(t('lib_has_update')) + '</span>' : '') +
          (deprecated ? '<span class="eu-ulib-tag dep">' + esc(item.state) + '</span>' : '') +
          (item.stale ? '<span class="eu-ulib-tag">' + esc(t('lib_not_in_library')) + '</span>' : '') +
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
    ui.hint.textContent = t(catalog.length ? 'lib_no_match' : 'lib_empty');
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

  select.innerHTML = `<option value="">${esc(t('lib_filter_all', label))}</option>` +
    options.map(([value, n]) =>
      `<option value="${esc(value)}">${esc(value)} \u00b7 ${n}</option>`).join('');

  if (Array.from(select.options).some((o) => o.value === previous)) select.value = previous;
}

function buildDropdowns() {
  const years = catalog.map((i) => i.acquiredYear).filter(Boolean).sort((a, b) => b - a);
  populateDropdown(ui.year, t('lib_filter_year'), years);
  // Chronological beats by-count for year pickers.
  const yearOptions = Array.from(ui.year.options).slice(1)
    .sort((a, b) => Number(b.value) - Number(a.value));
  const keepYear = ui.year.value;
  yearOptions.forEach((option) => ui.year.appendChild(option));
  ui.year.value = keepYear;

  populateDropdown(ui.seller, t('lib_filter_seller'), catalog.map((i) => i.seller));
  populateDropdown(ui.category, t('lib_filter_category'), catalog.flatMap((i) => i.labels || []));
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
      : mode === 'az' ? (a, b) => byText(a.title, b.title)
        : mode === 'seller'
          ? (a, b) => byText(a.seller, b.seller) || byText(a.title, b.title)
          : mode === 'updated' ? (a, b) => (b.updated || 0) - (a.updated || 0)
            : mode === 'size' ? (a, b) => (b.size || 0) - (a.size || 0)
            : (a, b) => (b.acquiredAt || 0) - (a.acquiredAt || 0),
  );

  ui.counter.textContent = t('lib_counter', picked.length, catalog.length);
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
  ui.status.textContent = !unityCount ? ''
    : lastSync ? t('lib_summary_synced', unityCount, new Date(lastSync).toLocaleString())
      : t('lib_summary', unityCount);
}

/* ---------------- sync ---------------- */

function jobProgressText(job) {
  if (job.note === 'rate_limited') {
    return t('lib_rate_limited', Math.round(job.waitMs / 1000));
  }
  if (job.note === 'page_size_fallback') {
    return t('lib_page_size_fallback', job.size);
  }
  if (job.status === 'running') {
    return t('lib_fetching', job.total ? `${job.seen} / ${job.total}` : job.seen, job.page);
  }
  if (job.status === 'cancelled') return t('lib_stopped', job.seen);
  if (job.status === 'done') {
    return job.flaggedStale
      ? t('lib_done_stale', job.seen, job.inserted, job.updated, job.flaggedStale)
      : t('lib_done', job.seen, job.inserted, job.updated);
  }
  if (job.status === 'error') {
    return job.error === 'no_unity_tab'
      ? t('lib_err_no_tab', 'Unity', 'assetstore.unity.com')
      : t('lib_err_generic', job.error);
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
  setSyncLabel(!outcome.ok);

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
    setSyncLabel(true);
    ui.status.textContent = t('lib_unfinished', job.seen);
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
    if (!confirm(t('lib_clear_confirm', 'Unity'))) return;
    await clearSource('unity');
    await chrome.storage.local.remove('unityLibrarySyncJob');
    setSyncLabel(false);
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

  // localizeDocument() covers the data-i18n nodes; the rest is built from code.
  const relocalize = () => {
    section.querySelector('.section-title').textContent = t('lib_title', 'Unity');
    section.querySelector('.option-label').textContent = t('lib_toggle', 'Unity');
    section.querySelector('.option-desc').textContent = t('lib_toggle_desc', STORE);
    find('#eu-ulib-open').title = t('lib_open_title', 'assetstore.unity.com');
    if (ui.body.style.display === 'none') return;
    buildDropdowns();
    filterAndSort();
    refreshSummary();
  };
  document.addEventListener('i18n-ready', relocalize);
  document.addEventListener('i18n-locale-changed', relocalize);
  if (window.__euGrabber?.i18n?._ready) relocalize();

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
