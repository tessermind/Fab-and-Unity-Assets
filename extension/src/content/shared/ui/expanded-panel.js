(function () {
  'use strict';
  const ns = window.__euGrabber;
  if (!ns) return;

  const config = ns.config;
  const state = ns.state;
  const t = (...args) => (ns.i18n && ns.i18n.t ? ns.i18n.t(...args) : args[0]);

  let panelRef = null;
  let startBtn = null;
  let stopBtn = null;

  // Header prefix per marketplace; also reused by the island and footer.
  const TITLE_KEYS = {
    fab: 'panel_fab_auto_redeem',
    unity: 'panel_unity_auto_redeem',
    superhive: 'panel_superhive_auto_redeem',
  };
  const titleText = () => t(TITLE_KEYS[state.currentSite] || 'panel_fab_auto_redeem');
  const SUPERHIVE_CART_URL = 'https://superhivemarket.com/cart';

  // ── Footer lifetime stats line (euStats mirror) ────────────────
  // Static reference FX -> USD. Unknown currencies are skipped from the
  // USD approximation but still shown at their raw amount.
  const FX_TO_USD = {
    USD: 1, EUR: 1.08, GBP: 1.27, JPY: 0.0067, CAD: 0.73, AUD: 0.66,
    RUB: 0.011, UAH: 0.024, TRY: 0.029, PLN: 0.25, CNY: 0.14, KRW: 0.00072,
    BRL: 0.18, CZK: 0.043, HUF: 0.0027, SEK: 0.095, NOK: 0.093, DKK: 0.145,
    CHF: 1.12, INR: 0.012,
  };
  const convertToUsd = (savings) => {
    let total = 0;
    for (const [cur, amount] of Object.entries(savings || {})) {
      if (FX_TO_USD[cur] == null || !Number.isFinite(amount)) continue;
      total += amount * FX_TO_USD[cur];
    }
    return total;
  };

  const fmtNum = (n) => n.toLocaleString('en-US', {
    maximumFractionDigits: Math.abs(n) < 1000 ? 2 : 0,
  });

  let statsData = null;

  // Compact line: "Claimed: N · Saved ≈ $X" (≈ baked into the message).
  function renderStatsLine() {
    const el = panelRef ? panelRef.querySelector('#fab-grab-foot-stats') : null;
    if (!el) return;
    const total = (statsData && statsData.total) || {};
    const count = (total.count || 0).toLocaleString('en-US');
    el.textContent = t('island_stats_line', count, '$' + fmtNum(convertToUsd(total.savings)));
  }

  // Which account the claims go to. Superhive only fills a cart, so no line.
  let accountsData = null;

  function renderAccountLine() {
    const el = panelRef ? panelRef.querySelector('#fab-grab-account') : null;
    if (!el) return;
    const site = state.currentSite;
    const entry = accountsData && accountsData[site];
    if (site !== 'fab' && site !== 'unity') {
      el.style.display = 'none';
      return;
    }
    el.style.display = '';
    el.classList.remove('eu-account-out');
    if (entry && entry.name) {
      el.textContent = t('panel_account_to', entry.name);
    } else if (entry && entry.checkedAt) {
      el.textContent = t('panel_account_signed_out');
      el.classList.add('eu-account-out');
    } else {
      el.textContent = t('panel_account_unknown');
    }
  }

  function setupAccountLine() {
    chrome.storage.local.get({ euAccounts: null }, (stored) => {
      if (chrome.runtime.lastError) return;
      accountsData = stored.euAccounts;
      renderAccountLine();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.euAccounts) {
        accountsData = changes.euAccounts.newValue;
        renderAccountLine();
      }
    });
  }

  function setupStatsLine() {
    chrome.storage.local.get({ euStats: null }, (stored) => {
      if (chrome.runtime.lastError) return;
      statsData = stored.euStats;
      renderStatsLine();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.euStats) {
        statsData = changes.euStats.newValue;
        renderStatsLine();
      }
    });
  }

  // Positional fallback for labels missing their data-i18n-key attribute.
  const LABEL_KEY_FALLBACK = [
    'panel_autostart', 'panel_max_retries',
    'panel_license_pref',
    'panel_hide_owned', 'panel_claim_history',
    'panel_product_delay', 'panel_auto_paginate', 'panel_page_delay',
    'panel_superhive_endless',
    'panel_superhive_hide_non_free', 'panel_superhive_asset_delay',
    'panel_superhive_page_delay', 'panel_superhive_page_budget',
  ];

  const toggleRow = (labelKey, inputId, extraClass = '', checked = false) =>
    `<div class="eu-config-row ${extraClass}">
      <span class="eu-config-label" data-i18n-key="${labelKey}">${t(labelKey)}</span>
      <div class="eu-config-value">
        <label class="eu-toggle">
          <input type="checkbox" id="${inputId}"${checked ? ' checked' : ''}>
          <span class="eu-toggle-slider"></span>
        </label>
      </div>
    </div>`;

  const numberRow = (labelKey, inputId, attrs, extraClass = '', hidden = false) =>
    `<div class="eu-config-row ${extraClass}"${hidden ? ' style="display:none"' : ''}>
      <span class="eu-config-label" data-i18n-key="${labelKey}">${t(labelKey)}</span>
      <div class="eu-config-value">
        <input type="number" class="eu-input" id="${inputId}" ${attrs}>
      </div>
    </div>`;

  function createPanel() {
    const panel = document.createElement('div');
    panel.id = 'fab-grab-panel';
    panelRef = panel;

    panel.innerHTML = `
      <div class="eu-panel-head">
        <div class="eu-panel-title">
          <span class="eu-foot-dot">●</span> <span id="fab-grab-site-label">${t('panel_auto_redeem')}</span>
        </div>
        <button class="eu-panel-close" id="fab-grab-panel-close">✕</button>
      </div>
      <div class="eu-panel-account" id="fab-grab-account"></div>

      <div class="eu-panel-body">

        <div class="eu-controls">
          <button class="eu-btn eu-btn-primary" id="fab-grab-start">${t('panel_start')}</button>
          <button class="eu-btn eu-btn-danger" id="fab-grab-stop" disabled>${t('panel_stop')}</button>
          <button class="eu-btn eu-btn-secondary" id="fab-grab-refresh">${t('panel_refresh')}</button>
        </div>

        <div class="eu-controls eu-superhive-only" id="fab-grab-superhive-postcart" style="display:none;">
          <a class="eu-btn eu-btn-primary" id="fab-grab-superhive-cart" href="${SUPERHIVE_CART_URL}" target="_blank" rel="noopener">${t('panel_superhive_go_to_cart')}</a>
          <button class="eu-btn eu-btn-primary" id="fab-grab-superhive-cart-loaded" style="display:none;">${t('panel_superhive_cart_loaded')}</button>
          <button class="eu-btn eu-btn-secondary" id="fab-grab-superhive-load-more" style="display:none;">${t('panel_superhive_load_more')}</button>
        </div>

        <div class="eu-config">
          ${toggleRow('panel_autostart', 'fab-grab-auto-start', '')}
          ${numberRow('panel_max_retries', 'fab-grab-max-retries', 'min="0" max="5" step="1" value="2"')}
          <div class="eu-config-row eu-fab-only">
            <span class="eu-config-label" data-i18n-key="panel_license_pref">${t('panel_license_pref')}</span>
            <div class="eu-config-value">
              <select class="eu-select" id="fab-grab-license">
                <option value="personal">${t('options_personal')}</option>
                <option value="professional" selected>${t('options_professional')}</option>
              </select>
            </div>
          </div>
          ${toggleRow('panel_hide_owned', 'fab-grab-hide-owned', 'eu-fab-only', true)}
          ${toggleRow('panel_claim_history', 'fab-grab-claim-history', '', true)}
          ${numberRow('panel_product_delay', 'fab-grab-unity-delay', 'min="200" max="10000" step="100" value="500"', 'eu-unity-only', true)}
          ${toggleRow('panel_auto_paginate', 'fab-grab-auto-paginate', 'eu-unity-only', true)}
          ${numberRow('panel_page_delay', 'fab-grab-page-delay', 'min="3000" max="60000" step="1000" value="10000"', 'eu-unity-only', true)}
          ${toggleRow('panel_superhive_endless', 'fab-grab-superhive-endless', 'eu-superhive-only', false)}
          ${toggleRow('panel_superhive_hide_non_free', 'fab-grab-superhive-hide-non-free', 'eu-superhive-only', false)}
          ${numberRow('panel_superhive_asset_delay', 'fab-grab-superhive-delay', 'min="500" max="10000" step="100" value="1200"', 'eu-superhive-only', true)}
          ${numberRow('panel_superhive_page_delay', 'fab-grab-superhive-page-delay', 'min="200" max="10000" step="100" value="700"', 'eu-superhive-only', true)}
          ${numberRow('panel_superhive_page_budget', 'fab-grab-superhive-page-budget', 'min="1" max="20" step="1" value="5"', 'eu-superhive-only', true)}
        </div>

        <div class="eu-search">
          <span class="eu-search-icon">🔍</span>
          <input type="text" placeholder="${t('panel_search_placeholder')}" id="fab-grab-search-input">
        </div>

        <div class="eu-assets-head">
          <span class="eu-assets-title">${t('panel_free_assets')}</span>
          <span class="eu-assets-count" id="fab-grab-assets-count">0/0</span>
        </div>
        <div class="eu-assets-list" id="fab-grab-assets-list">
          <div class="eu-empty">${t('panel_scanning')}</div>
        </div>

        <div class="eu-tip">${t('panel_tip_drag')}</div>

      </div>

      <div class="eu-panel-foot">
        <span class="eu-version" id="fab-grab-footer-version">${t('panel_auto_redeem')}</span>
        <span class="eu-foot-stats" id="fab-grab-foot-stats"></span>
      </div>`;

    return panel;
  }

  function wirePanelEvents(panel) {
    const $ = (sel) => panel.querySelector(sel);
    const $$ = (sel) => panel.querySelectorAll(sel);
    const site = state.currentSite || 'fab';

    startBtn = $('#fab-grab-start');
    stopBtn = $('#fab-grab-stop');

    const siteLabelEl = $('#fab-grab-site-label');
    if (siteLabelEl) siteLabelEl.textContent = titleText();
    const footerVersion = $('#fab-grab-footer-version');
    if (footerVersion) footerVersion.textContent = titleText() + ' v' + chrome.runtime.getManifest().version;
    setupStatsLine();
    setupAccountLine();

    // The start button is phrased per marketplace (Superhive = "Add to cart").
    if (startBtn) {
      startBtn.textContent = site === 'superhive' ? t('panel_superhive_start') : t('panel_start');
    }

    // Rows are rendered for every site once, then shown per current marketplace.
    const showRows = (selector, visible) => {
      for (const el of $$(selector)) el.style.display = visible ? '' : 'none';
    };
    showRows('.eu-fab-only', site === 'fab');
    showRows('.eu-unity-only', site === 'unity');
    showRows('.eu-superhive-only', site === 'superhive');

    const closeBtn = $('#fab-grab-panel-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => ns.ui.dynamicIsland.collapse());
    }

    if (startBtn) {
      startBtn.addEventListener('click', () => {
        if (ns.controller && ns.assetProcessor) {
          ns.controller.start(state.currentSite, ns.assetProcessor.processAllAssets);
        }
        updateButtonStates();
      });
    }

    if (stopBtn) {
      stopBtn.addEventListener('click', () => {
        if (ns.controller) ns.controller.stop();
        updateButtonStates();
      });
    }

    const refreshBtn = $('#fab-grab-refresh');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => {
        if (ns.assetProcessor) {
          state.assetsFound = ns.assetProcessor.getFreeAssetCards();
          state.assetsTotal = state.assetsFound.length;
          if (ns.ui.assetsList) {
            ns.ui.assetsList.update($('#fab-grab-assets-list'));
            ns.ui.assetsList.updateCount($('#fab-grab-assets-count'));
          }
        }
        if (ns.hideOwned && ns.hideOwned.isActive()) ns.hideOwned.scanAll();
      });
    }

    // Declarative binding: every control reflects current config on creation
    // and again whenever storage pushes an update (options page, sync).
    const syncers = [];

    function bindToggle(el, read, write, after) {
      if (!el) return;
      const apply = (cfg) => { el.checked = read(cfg); };
      apply(config);
      syncers.push(apply);
      el.addEventListener('change', () => {
        write(el.checked);
        if (after) after(el.checked);
      });
    }

    function bindNumber(el, read, write, min, max) {
      if (!el) return;
      const apply = (cfg) => { el.value = read(cfg); };
      apply(config);
      syncers.push(apply);
      el.addEventListener('change', () => {
        const val = parseInt(el.value, 10);
        if (val >= min && val <= max) write(val);
      });
    }

    const set = (key) => (value) => ns.saveConfig({ [key]: value });
    const num = (key, fallback) => (cfg) =>
      cfg[key] != null ? cfg[key] : (typeof fallback === 'function' ? fallback() : fallback);

    bindToggle($('#fab-grab-auto-start'), (cfg) => !!cfg.autoStart, set('autoStart'));
    bindNumber($('#fab-grab-max-retries'), num('maxRetries', 2), set('maxRetries'), 0, 5);

    const licenseSelect = $('#fab-grab-license');
    if (licenseSelect) {
      const apply = (cfg) => { licenseSelect.value = cfg.preferredLicense || 'professional'; };
      apply(config);
      syncers.push(apply);
      licenseSelect.addEventListener('change', () => {
        ns.saveConfig({ preferredLicense: licenseSelect.value });
      });
    }

    const hideOwnedCheckbox = $('#fab-grab-hide-owned');
    if (hideOwnedCheckbox) {
      const apply = (cfg) => { hideOwnedCheckbox.checked = cfg.hideOwnedAssets !== false; };
      apply(config);
      syncers.push(apply);
      hideOwnedCheckbox.addEventListener('change', () => {
        const enabled = hideOwnedCheckbox.checked;
        ns.saveConfig({ hideOwnedAssets: enabled });
        if (ns.hideOwned) {
          if (enabled) ns.hideOwned.start();
          else ns.hideOwned.stop();
        }
      });
    }

    bindToggle($('#fab-grab-claim-history'), (cfg) => cfg.claimHistoryEnabled !== false, set('claimHistoryEnabled'));

    bindNumber($('#fab-grab-unity-delay'), num('unityDelayBetweenProducts', 500), set('unityDelayBetweenProducts'), 200, 10000);
    bindToggle($('#fab-grab-auto-paginate'), (cfg) => cfg.unityAutoPaginate !== false, set('unityAutoPaginate'));
    bindNumber($('#fab-grab-page-delay'), num('unityDelayBeforeNextPage', 10000), set('unityDelayBeforeNextPage'), 3000, 60000);

    const applySuperhiveFilter = () => {
      if (ns.assetProcessor && ns.assetProcessor.applyHideNonFree) {
        ns.assetProcessor.applyHideNonFree();
      }
    };


    const shEndlessCheckbox = $('#fab-grab-superhive-endless');
    if (shEndlessCheckbox) {
      const apply = (cfg) => { shEndlessCheckbox.checked = !!cfg.superhiveEndlessPagination; };
      apply(config);
      syncers.push(apply);
      shEndlessCheckbox.addEventListener('change', () => {
        ns.saveConfig({ superhiveEndlessPagination: shEndlessCheckbox.checked });
        // Enabling the toggle immediately starts the background page loader.
        if (shEndlessCheckbox.checked && ns.assetProcessor && ns.assetProcessor.loadAllPages) {
          ns.assetProcessor.loadAllPages();
        }
      });
    }

    bindToggle($('#fab-grab-superhive-hide-non-free'), (cfg) => !!cfg.superhiveHideNonFree, set('superhiveHideNonFree'), applySuperhiveFilter);

    bindNumber($('#fab-grab-superhive-delay'), num('superhiveDelayBetweenAssets', 1200), set('superhiveDelayBetweenAssets'), 500, 10000);
    bindNumber($('#fab-grab-superhive-page-delay'), num('superhivePageDelay', 700), set('superhivePageDelay'), 200, 10000);
    bindNumber($('#fab-grab-superhive-page-budget'), num('superhivePageBudget', 5), set('superhivePageBudget'), 1, 20);

    const loadMoreBtn = $('#fab-grab-superhive-load-more');
    if (loadMoreBtn) {
      loadMoreBtn.addEventListener('click', () => {
        if (ns.assetProcessor && ns.assetProcessor.loadAllPages) ns.assetProcessor.loadAllPages(true);
      });
    }

    const cartLoadedBtn = $('#fab-grab-superhive-cart-loaded');
    if (cartLoadedBtn) {
      cartLoadedBtn.addEventListener('click', () => {
        if (ns.assetProcessor && ns.assetProcessor.cartLoadedAssets) ns.assetProcessor.cartLoadedAssets();
      });
    }

    if (ns.ui.search) ns.ui.search.setup($('#fab-grab-search-input'), $('#fab-grab-assets-list'));

    // Re-push every control value when config changes elsewhere.
    ns.onConfigChange = (cfg) => {
      for (const apply of syncers) apply(cfg);
    };
  }

  function updateButtonStates() {
    if (startBtn) startBtn.disabled = state.isRunning;
    if (stopBtn) stopBtn.disabled = !state.isRunning;

    // "Go to cart" appears only after a finished Superhive run added items;
    // the eu-superhive-only visibility gate is applied in wirePanelEvents.
    const postCart = panelRef ? panelRef.querySelector('#fab-grab-superhive-postcart') : null;
    if (postCart) {
      const show = state.currentSite === 'superhive' && !state.isRunning && state.assetsClaimed > 0;
      postCart.style.display = show ? '' : 'none';
    }
  }

  // Rebuild all translated strings without recreating the panel.
  function reRenderPanel() {
    if (!panelRef) return;

    const siteLabelEl = panelRef.querySelector('#fab-grab-site-label');
    if (siteLabelEl) siteLabelEl.textContent = titleText();

    const footerVersion = panelRef.querySelector('#fab-grab-footer-version');
    if (footerVersion) footerVersion.textContent = titleText() + ' v' + chrome.runtime.getManifest().version;
    renderStatsLine();

    const start = panelRef.querySelector('#fab-grab-start');
    if (start) {
      start.textContent = (state.currentSite === 'superhive')
        ? t('panel_superhive_start')
        : t('panel_start');
    }
    const stop = panelRef.querySelector('#fab-grab-stop');
    if (stop) stop.textContent = t('panel_stop');
    const refresh = panelRef.querySelector('#fab-grab-refresh');
    if (refresh) refresh.textContent = t('panel_refresh');

    // Prefer the data-i18n-key stamped on each label; positional list is fallback.
    const labels = panelRef.querySelectorAll('.eu-config-label');
    labels.forEach((el, i) => {
      const key = el.getAttribute('data-i18n-key') || LABEL_KEY_FALLBACK[i];
      if (key) el.textContent = t(key);
    });

    const license = panelRef.querySelector('#fab-grab-license');
    if (license) {
      for (const opt of license.options) opt.textContent = t('options_' + opt.value);
    }
    const searchInput = panelRef.querySelector('#fab-grab-search-input');
    if (searchInput) searchInput.placeholder = t('panel_search_placeholder');

    const assetsTitle = panelRef.querySelector('.eu-assets-title');
    if (assetsTitle) assetsTitle.textContent = t('panel_free_assets');

    const tipEl = panelRef.querySelector('.eu-tip');
    if (tipEl) tipEl.textContent = t('panel_tip_drag');

    const listEl = panelRef.querySelector('#fab-grab-assets-list');
    if (ns.ui.assetsList && listEl) ns.ui.assetsList.update(listEl);

    updateButtonStates();
  }

  // Locale can change while the panel is open; relabel in place.
  document.addEventListener('i18n-locale-changed', reRenderPanel);
  document.addEventListener('i18n-ready', reRenderPanel);

  ns.ui = ns.ui || {};
  ns.ui.expandedPanel = {
    create: createPanel,
    wireEvents: wirePanelEvents,
    updateButtons: updateButtonStates,
  };
})();
