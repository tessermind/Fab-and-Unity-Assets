(function () {
  'use strict';
  const ns = window.__euGrabber;
  if (!ns) return;

  const { state, utils } = ns;
  const t = (...args) => (ns.i18n && ns.i18n.t ? ns.i18n.t(...args) : args[0]);

  let hostEl = null;
  let shadow = null;
  let islandEl = null;
  let panelEl = null;
  let statusEl = null;
  let dotEl = null;
  let countEl = null;

  // Idle status prefix per marketplace, keyed by state.currentSite.
  const IDLE_PREFIX_KEYS = {
    fab: 'panel_fab_auto_redeem',
    unity: 'panel_unity_auto_redeem',
    superhive: 'panel_superhive_auto_redeem',
  };
  const idlePrefix = () => t(IDLE_PREFIX_KEYS[state.currentSite] || 'panel_fab_auto_redeem');

  const GRIP_ICON =
    '<svg viewBox="0 0 12 12"><circle cx="3" cy="2" r="1.2"/><circle cx="9" cy="2" r="1.2"/>' +
    '<circle cx="3" cy="6" r="1.2"/><circle cx="9" cy="6" r="1.2"/>' +
    '<circle cx="3" cy="10" r="1.2"/><circle cx="9" cy="10" r="1.2"/></svg>';

  const CHEVRON_ICON =
    '<svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M4 2L8 6L4 10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  // A zero-size fixed host with all site styles neutralized; everything
  // visual lives inside the shadow tree so the page cannot bleed in.
  function ensureShadowHost() {
    if (hostEl) return shadow;

    hostEl = document.createElement('div');
    hostEl.id = 'fab-grab-host';
    // Per-site accent tokens resolve off this attribute (see styles.js :host).
    hostEl.setAttribute('data-site', state.currentSite || 'fab');
    const RESET = {
      all: 'initial',
      position: 'fixed',
      top: '0',
      left: '0',
      width: '0',
      height: '0',
      'z-index': '2147483647',
      'pointer-events': 'none',
      border: 'none',
      margin: '0',
      padding: '0',
      overflow: 'visible',
    };
    for (const [prop, value] of Object.entries(RESET)) {
      hostEl.style.setProperty(prop, value, 'important');
    }

    shadow = hostEl.attachShadow({ mode: 'open' });
    document.body.appendChild(hostEl);

    ns.shadowRoot = shadow; // other modules inject site-specific styles here
    return shadow;
  }

  function createIsland() {
    if (islandEl) return;

    const root = ensureShadowHost();
    if (ns.ui && ns.ui.styles) ns.ui.styles.inject(root);

    islandEl = document.createElement('div');
    islandEl.id = 'fab-grab-island';
    islandEl.innerHTML =
      '<div id="fab-grab-drag-handle">' + GRIP_ICON + '</div>' +
      '<div id="fab-grab-dot"></div>' +
      '<span id="fab-grab-status">' + t('panel_auto_redeem') + '</span>' +
      '<span id="fab-grab-count">0/0</span>' +
      '<button id="fab-grab-expand">' + CHEVRON_ICON + '</button>';
    root.appendChild(islandEl);

    statusEl = islandEl.querySelector('#fab-grab-status');
    dotEl = islandEl.querySelector('#fab-grab-dot');
    countEl = islandEl.querySelector('#fab-grab-count');

    panelEl = ns.ui.expandedPanel.create();
    root.appendChild(panelEl);
    ns.ui.expandedPanel.wireEvents(panelEl);

    const handle = islandEl.querySelector('#fab-grab-drag-handle');
    if (ns.ui.drag) {
      ns.ui.drag.makeDraggable(islandEl, handle);
      ns.ui.drag.makeDraggable(panelEl, panelEl);
    }

    const expandBtn = islandEl.querySelector('#fab-grab-expand');
    expandBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      expand();
    });

    // Tapping anywhere on the pill opens the panel; the handle stays drag-only.
    islandEl.addEventListener('click', (e) => {
      if (e.target === handle || handle.contains(e.target)) return;
      if (e.target === expandBtn || expandBtn.contains(e.target)) return;
      expand();
    });

    // Cheap state→view sync instead of threading updates through every module.
    setInterval(refreshView, 500);

    utils.log('Dynamic Island UI created (Shadow DOM isolated).');
  }

  function expand() {
    if (state.expanded) return;
    state.expanded = true;
    islandEl.style.display = 'none';
    panelEl.classList.add('visible');

    const listEl = panelEl.querySelector('#fab-grab-assets-list');
    if (ns.ui.assetsList && listEl) ns.ui.assetsList.update(listEl);
    const countBadge = panelEl.querySelector('#fab-grab-assets-count');
    if (ns.ui.assetsList && countBadge) ns.ui.assetsList.updateCount(countBadge);
    ns.ui.expandedPanel.updateButtons();
  }

  function collapse() {
    if (!state.expanded) return;
    state.expanded = false;
    panelEl.classList.remove('visible');
    islandEl.style.display = '';
  }

  function refreshView() {
    // Keep the accent theme aligned if the active marketplace ever changes.
    if (hostEl && hostEl.dataset.site !== (state.currentSite || 'fab')) {
      hostEl.dataset.site = state.currentSite || 'fab';
    }

    if (statusEl) statusEl.textContent = state.statusText || idlePrefix();

    if (dotEl) {
      dotEl.className = '';
      if (state.isRunning) dotEl.classList.add('running');
      else if (state.hasError) dotEl.classList.add('error');
    }

    if (countEl) {
      const total = state.assetsTotal || state.assetsFound.length;
      countEl.textContent = state.assetsClaimed + '/' + total;
    }

    if (state.expanded) {
      ns.ui.expandedPanel.updateButtons();
      syncOpenList();
    }
  }

  // While the panel is open, rebuild the list when the assets or their
  // statuses change (rescan after navigation, progress during a run), and
  // keep the search filter applied.
  let listSignature = '';

  function syncOpenList() {
    const assets = state.assetsFound || [];
    const signature = assets.length + ':' + assets.map((a) => a.status + (a.license || '')).join(',');
    if (signature === listSignature) return;
    listSignature = signature;

    const listEl = panelEl.querySelector('#fab-grab-assets-list');
    if (!listEl || !ns.ui.assetsList) return;
    ns.ui.assetsList.update(listEl);
    ns.ui.assetsList.updateCount(panelEl.querySelector('#fab-grab-assets-count'));
    const searchInput = panelEl.querySelector('#fab-grab-search-input');
    if (searchInput && searchInput.value && ns.ui.search) ns.ui.search.filter(searchInput, listEl);
  }

  function setStatus(text) {
    state.statusText = text;
    if (statusEl) statusEl.textContent = text;
  }

  // Drop status text translated in the previous locale.
  function restampIdleStatus() {
    if (!state.isRunning) state.statusText = '';
    if (statusEl) statusEl.textContent = state.statusText || idlePrefix();
  }

  document.addEventListener('i18n-locale-changed', () => {
    if (!islandEl) return;
    restampIdleStatus();
    refreshView();
  });

  document.addEventListener('i18n-ready', () => {
    if (!islandEl) return;
    if (!state.isRunning) state.statusText = '';
    refreshView();
  });

  ns.ui = ns.ui || {};
  ns.ui.dynamicIsland = {
    create: createIsland,
    expand: expand,
    collapse: collapse,
    setStatus: setStatus,
    updateUI: refreshView,
  };
})();
