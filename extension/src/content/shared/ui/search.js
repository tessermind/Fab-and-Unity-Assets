(function () {
  'use strict';
  const ns = window.__euGrabber;
  if (!ns) return;

  const ITEM_SELECTOR = '.eu-asset';
  const NAME_SELECTOR = '.eu-asset-name';

  // Hide rows whose asset name does not contain the query (case-insensitive).
  function filterAssets(input, listContainer) {
    const needle = (input.value || '').toLowerCase().trim();
    listContainer.querySelectorAll(ITEM_SELECTOR).forEach((item) => {
      const nameEl = item.querySelector(NAME_SELECTOR);
      if (!nameEl) return;
      const hit = !needle || nameEl.textContent.toLowerCase().includes(needle);
      item.style.display = hit ? '' : 'none';
    });
  }

  // Debounce typing so long catalogs filter once per pause, not per keystroke.
  function setupSearch(input, listContainer) {
    if (!input || !listContainer) return;

    input.addEventListener(
      'input',
      ns.utils.debounce(() => filterAssets(input, listContainer), 200),
    );

    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      input.value = '';
      filterAssets(input, listContainer);
    });
  }

  ns.ui = ns.ui || {};
  ns.ui.search = { setup: setupSearch, filter: filterAssets };
})();
