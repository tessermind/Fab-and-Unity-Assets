/* Options page: General / Fab / Unity / SuperHive zone switcher with
   per-zone sub-navigation and hash-persisted routing, settings form,
   Superhive permission gate, welcome tour, per-source claim history,
   FAB monthly free and Unity weekly free widgets. */
(() => {
  'use strict';

  const LOG = '[Fab and Unity Assets]';

  const translate = (key, ...subs) => {
    const ns = window.__euGrabber?.i18n;
    const text = ns ? ns.getMessage(key, subs) : chrome.i18n.getMessage(key, subs);
    return text || key;
  };

  const byId = (id) => document.getElementById(id);
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

  // Defaults are shared with content scripts through chrome.storage.sync.
  const SETTINGS = {
    preferredLicense: 'professional',
    maxRetries: 2,
    autoStart: false,
    hideOwnedAssets: true,
    claimHistoryEnabled: true,
    fabAutoClaim: false,
    unityDelayBetweenProducts: 500,
    unityAutoPaginate: true,
    unityDelayBeforeNextPage: 10000,
    superhiveEnabled: true,
    superhiveEndlessPagination: false,
    superhiveHideNonFree: false,
    superhiveDelayBetweenAssets: 1200,
    superhivePageDelay: 700,
    superhiveMaxRetries: 4,
    superhivePageBudget: 5,
    superhiveMaxRateLimitStreak: 3,
    selectedLanguage: 'auto',
  };

  // Values also land inside quoted attributes, so quotes are escaped too.
  const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const escapeHtml = (value) =>
    String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);

  // ---- Zone router -----------------------------------------------------
  // Top tabs and per-zone sub-tabs persist in location.hash
  // (for example "#fab/claims"). The route sets body[data-zone], which
  // swaps the whole page's color theme, and shows one zone panel with one
  // sub-view. Old section anchors arriving from history entries or deep
  // links redirect to the zone + sub-view that now hosts them.
  const ZONES = ['general', 'fab', 'unity', 'superhive'];
  const ZONE_SUBS = {
    general: [],
    fab: ['settings', 'monthly', 'claims', 'library'],
    unity: ['settings', 'weekly', 'claims', 'library'],
    superhive: ['settings', 'claims'],
  };
  const LEGACY_HASHES = {
    'monthly-free-section': 'fab/monthly',
    'weekly-asset-section': 'unity/weekly',
    'claim-history-section': 'fab/claims',
    'library-index-section': 'fab/library',
    'unity-library-index-section': 'unity/library',
  };

  // Tracks whether claim history is turned off in settings; the router
  // hides the "My claims" sub-tabs while it is.
  let claimsDisabled = false;

  const routeFromHash = () => {
    const raw = location.hash.replace(/^#/, '');
    if (LEGACY_HASHES[raw]) {
      location.replace(`#${LEGACY_HASHES[raw]}`);
      return null;
    }
    const [zoneRaw, subRaw] = raw.split('/');
    const zone = ZONES.includes(zoneRaw) ? zoneRaw : 'general';
    const subs = ZONE_SUBS[zone];
    let sub = subs.includes(subRaw) ? subRaw : (subs[0] || null);
    if (claimsDisabled && sub === 'claims') sub = subs[0] || null;
    return { zone, sub };
  };

  const applyRoute = () => {
    const route = routeFromHash();
    // A legacy redirect already re-queued the route via hashchange.
    if (!route) return;
    const { zone, sub } = route;

    document.body.dataset.zone = zone;

    const zoneTabs = Array.from(document.querySelectorAll('.zone-tabs [role="tab"]'));
    for (const tab of zoneTabs) {
      const active = tab.dataset.zone === zone;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    for (const panel of document.querySelectorAll('.zone-panel')) {
      panel.hidden = panel.dataset.panel !== zone;
    }

    const subTabs = Array.from(document.querySelectorAll(`#panel-${zone} .subnav [role="tab"]`));
    for (const tab of subTabs) {
      const active = tab.dataset.sub === sub;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      if (tab.dataset.sub === 'claims') tab.hidden = claimsDisabled;
    }
    for (const view of document.querySelectorAll(`#panel-${zone} .zone-view`)) {
      view.hidden = view.dataset.view !== sub;
    }

    // Library views virtualize their lists by viewport height; nudge the
    // panels to re-measure once their view becomes visible.
    if (sub === 'library') window.dispatchEvent(new Event('resize'));
  };

  const setClaimsControlsVisible = (visible) => {
    claimsDisabled = !visible;
    applyRoute();
  };

  const wireTablist = (nav, onSelect) => {
    for (const tab of nav.querySelectorAll('[role="tab"]')) {
      tab.addEventListener('click', () => onSelect(tab));
    }
    nav.addEventListener('keydown', (event) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
      const dir = step[event.key];
      if (!dir && event.key !== 'Home' && event.key !== 'End') return;
      event.preventDefault();
      const tabs = Array.from(nav.querySelectorAll('[role="tab"]')).filter((t) => !t.hidden);
      if (!tabs.length) return;
      const at = tabs.indexOf(document.activeElement);
      let next;
      if (event.key === 'Home') next = tabs[0];
      else if (event.key === 'End') next = tabs[tabs.length - 1];
      else next = tabs[(at + dir + tabs.length) % tabs.length];
      onSelect(next);
      next.focus();
    });
  };

  for (const nav of document.querySelectorAll('.zone-tabs')) {
    wireTablist(nav, (tab) => { location.hash = `#${tab.dataset.zone}`; });
  }
  for (const nav of document.querySelectorAll('.subnav')) {
    const zone = nav.closest('.zone-panel')?.dataset.panel;
    wireTablist(nav, (tab) => { location.hash = `#${zone}/${tab.dataset.sub}`; });
  }
  window.addEventListener('hashchange', applyRoute);

  // ---- Settings form ---------------------------------------------------
  const licenseInputs = document.querySelectorAll('input[name="license"]');
  const retriesInput = byId('opt-retries');
  const autoStartToggle = byId('opt-autostart');
  const hideOwnedToggle = byId('opt-hide-owned');
  const historyToggle = byId('opt-claim-history');
  const fabAutoClaimToggle = byId('opt-fab-auto-claim');
  const unityDelayInput = byId('opt-unity-delay');
  const unityPaginateToggle = byId('opt-unity-auto-paginate');
  const unityPageDelayInput = byId('opt-unity-page-delay');
  const shEnableToggle = byId('opt-superhive-enable');
  const shEndlessToggle = byId('opt-superhive-endless');
  const shHidePaidToggle = byId('opt-superhive-hide-non-free');
  const shDelayInput = byId('opt-superhive-delay');
  const shPageDelayInput = byId('opt-superhive-page-delay');
  const shRetriesInput = byId('opt-superhive-retries');
  const shBudgetInput = byId('opt-superhive-page-budget');
  const shStreakInput = byId('opt-superhive-rate-limit-streak');
  const languageSelect = byId('opt-language');
  const saveButton = byId('btn-save');
  const saveFlash = byId('save-status');

  // Null-coalesce / falsy-fallback / default-on readers mirror how each key
  // is interpreted when stored values are missing or zero.
  const given = (value, fallback) => (value != null ? value : fallback);
  const truthy = (value, fallback) => value || fallback;
  const onByDefault = (value) => value !== false;
  const intOf = (input, fallback) => parseInt(input?.value, 10) || fallback;

  const fillForm = (stored) => {
    const license = stored.preferredLicense || SETTINGS.preferredLicense;
    licenseInputs.forEach((input) => { input.checked = input.value === license; });

    retriesInput.value = given(stored.maxRetries, SETTINGS.maxRetries);
    autoStartToggle.checked = !!stored.autoStart;
    hideOwnedToggle.checked = onByDefault(stored.hideOwnedAssets);
    historyToggle.checked = onByDefault(stored.claimHistoryEnabled);
    if (fabAutoClaimToggle) fabAutoClaimToggle.checked = !!stored.fabAutoClaim;

    unityDelayInput.value = truthy(stored.unityDelayBetweenProducts, SETTINGS.unityDelayBetweenProducts);
    unityPaginateToggle.checked = onByDefault(stored.unityAutoPaginate);
    unityPageDelayInput.value = truthy(stored.unityDelayBeforeNextPage, SETTINGS.unityDelayBeforeNextPage);
    if (shEnableToggle) shEnableToggle.checked = onByDefault(stored.superhiveEnabled);
    if (shEndlessToggle) shEndlessToggle.checked = !!stored.superhiveEndlessPagination;
    if (shHidePaidToggle) shHidePaidToggle.checked = !!stored.superhiveHideNonFree;
    if (shDelayInput) shDelayInput.value = truthy(stored.superhiveDelayBetweenAssets, SETTINGS.superhiveDelayBetweenAssets);
    if (shPageDelayInput) shPageDelayInput.value = truthy(stored.superhivePageDelay, SETTINGS.superhivePageDelay);
    if (shRetriesInput) shRetriesInput.value = given(stored.superhiveMaxRetries, SETTINGS.superhiveMaxRetries);
    if (shBudgetInput) shBudgetInput.value = given(stored.superhivePageBudget, SETTINGS.superhivePageBudget);
    if (shStreakInput) shStreakInput.value = given(stored.superhiveMaxRateLimitStreak, SETTINGS.superhiveMaxRateLimitStreak);
    if (languageSelect) languageSelect.value = stored.selectedLanguage || SETTINGS.selectedLanguage;
  };

  const readForm = () => {
    const chosenLicense =
      Array.from(licenseInputs).find((input) => input.checked)?.value ?? SETTINGS.preferredLicense;

    const shRetries = parseInt(shRetriesInput?.value, 10);

    return {
      preferredLicense: chosenLicense,
      maxRetries: clamp(intOf(retriesInput, SETTINGS.maxRetries), 0, 5),
      autoStart: autoStartToggle.checked,
      hideOwnedAssets: hideOwnedToggle.checked,
      claimHistoryEnabled: historyToggle.checked,
      fabAutoClaim: fabAutoClaimToggle ? fabAutoClaimToggle.checked : false,
      unityDelayBetweenProducts: clamp(intOf(unityDelayInput, SETTINGS.unityDelayBetweenProducts), 200, 10000),
      unityAutoPaginate: unityPaginateToggle.checked,
      unityDelayBeforeNextPage: clamp(intOf(unityPageDelayInput, SETTINGS.unityDelayBeforeNextPage), 3000, 60000),
      superhiveEnabled: shEnableToggle ? shEnableToggle.checked : true,
      superhiveEndlessPagination: shEndlessToggle ? shEndlessToggle.checked : false,
      superhiveHideNonFree: shHidePaidToggle ? shHidePaidToggle.checked : false,
      superhiveDelayBetweenAssets: clamp(intOf(shDelayInput, SETTINGS.superhiveDelayBetweenAssets), 500, 10000),
      superhivePageDelay: clamp(intOf(shPageDelayInput, SETTINGS.superhivePageDelay), 200, 10000),
      superhiveMaxRetries: clamp(shRetries >= 0 ? shRetries : SETTINGS.superhiveMaxRetries, 0, 5),
      superhivePageBudget: clamp(intOf(shBudgetInput, SETTINGS.superhivePageBudget), 1, 20),
      superhiveMaxRateLimitStreak: clamp(intOf(shStreakInput, SETTINGS.superhiveMaxRateLimitStreak), 1, 10),
      selectedLanguage: languageSelect ? languageSelect.value : SETTINGS.selectedLanguage,
    };
  };

  const flashSaved = () => {
    saveFlash.classList.add('visible');
    setTimeout(() => saveFlash.classList.remove('visible'), 2000);
  };

  const persistSettings = async () => {
    const cfg = readForm();
    try {
      await chrome.storage.sync.set(cfg);
      flashSaved();
    } catch (err) {
      console.error(`${LOG} failed to save config`, err);
    }
  };

  saveButton.addEventListener('click', persistSettings);

  // Keep the form aligned when another tab or site changes the same keys.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    if ('preferredLicense' in changes) {
      const value = changes.preferredLicense.newValue || SETTINGS.preferredLicense;
      licenseInputs.forEach((input) => { input.checked = input.value === value; });
    }
    if ('maxRetries' in changes) {
      retriesInput.value = given(changes.maxRetries.newValue, SETTINGS.maxRetries);
    }
    if ('autoStart' in changes) autoStartToggle.checked = !!changes.autoStart.newValue;
    if ('hideOwnedAssets' in changes) hideOwnedToggle.checked = onByDefault(changes.hideOwnedAssets.newValue);
    if ('claimHistoryEnabled' in changes) historyToggle.checked = onByDefault(changes.claimHistoryEnabled.newValue);
    if ('fabAutoClaim' in changes && fabAutoClaimToggle) {
      fabAutoClaimToggle.checked = !!changes.fabAutoClaim.newValue;
    }
    if ('unityDelayBetweenProducts' in changes) {
      unityDelayInput.value = truthy(changes.unityDelayBetweenProducts.newValue, SETTINGS.unityDelayBetweenProducts);
    }
    if ('unityAutoPaginate' in changes) {
      unityPaginateToggle.checked = onByDefault(changes.unityAutoPaginate.newValue);
    }
    if ('unityDelayBeforeNextPage' in changes) {
      unityPageDelayInput.value = truthy(changes.unityDelayBeforeNextPage.newValue, SETTINGS.unityDelayBeforeNextPage);
    }
    if ('superhiveEnabled' in changes && shEnableToggle) {
      shEnableToggle.checked = onByDefault(changes.superhiveEnabled.newValue);
    }
    if ('superhiveEndlessPagination' in changes && shEndlessToggle) {
      shEndlessToggle.checked = !!changes.superhiveEndlessPagination.newValue;
    }
    if ('superhiveHideNonFree' in changes && shHidePaidToggle) {
      shHidePaidToggle.checked = !!changes.superhiveHideNonFree.newValue;
    }
    if ('superhiveDelayBetweenAssets' in changes && shDelayInput) {
      shDelayInput.value = truthy(changes.superhiveDelayBetweenAssets.newValue, SETTINGS.superhiveDelayBetweenAssets);
    }
    if ('superhivePageDelay' in changes && shPageDelayInput) {
      shPageDelayInput.value = truthy(changes.superhivePageDelay.newValue, SETTINGS.superhivePageDelay);
    }
    if ('superhiveMaxRetries' in changes && shRetriesInput) {
      shRetriesInput.value = given(changes.superhiveMaxRetries.newValue, SETTINGS.superhiveMaxRetries);
    }
    if ('selectedLanguage' in changes && languageSelect) {
      languageSelect.value = changes.selectedLanguage.newValue || SETTINGS.selectedLanguage;
    }
  });

  chrome.storage.sync.get(SETTINGS)
    .then(fillForm)
    .catch((err) => console.error(`${LOG} failed to load config`, err));

  const versionTag = byId('app-version');
  if (versionTag) versionTag.textContent = `v${chrome.runtime.getManifest().version}`;

  // ---- Lifetime stats + detected accounts ------------------------------
  // Static reference FX -> USD. Unknown currencies are skipped from the
  // USD approximation but still shown at their raw amount.
  const FX_TO_USD = {
    USD: 1, EUR: 1.08, GBP: 1.27, JPY: 0.0067, CAD: 0.73, AUD: 0.66,
    RUB: 0.011, UAH: 0.024, TRY: 0.029, PLN: 0.25, CNY: 0.14, KRW: 0.00072,
    BRL: 0.18, CZK: 0.043, HUF: 0.0027, SEK: 0.095, NOK: 0.093, DKK: 0.145,
    CHF: 1.12, INR: 0.012,
  };
  const FX_GLYPHS = {
    USD: '$', EUR: '€', GBP: '£', JPY: '¥', RUB: '₽', UAH: '₴', TRY: '₺',
    CNY: '¥', KRW: '₩', BRL: 'R$', CZK: 'Kč', HUF: 'Ft', INR: '₹',
    CAD: 'C$', AUD: 'A$', PLN: 'zł', SEK: 'kr', NOK: 'kr', DKK: 'kr', CHF: 'CHF ',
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
  const amountText = (cur, amount) => {
    const glyph = FX_GLYPHS[cur];
    return glyph ? glyph + fmtNum(amount) : `${fmtNum(amount)} ${cur}`;
  };
  // Always labelled with an approximation sign; raw amounts kept per currency.
  const moneyText = (savings) => {
    const entries = Object.entries(savings || {}).filter(([, a]) => Number.isFinite(a) && a !== 0);
    if (!entries.length) return '≈ $0';
    const parts = ['≈ $' + fmtNum(convertToUsd(savings))];
    for (const [cur, amount] of entries) {
      if (cur === 'USD') continue;
      parts.push(amountText(cur, amount));
    }
    return parts.join(' · ');
  };

  const statsViews = {
    count: byId('stats-total-count'),
    savings: byId('stats-total-savings'),
    fab: byId('stats-count-fab'),
    unity: byId('stats-count-unity'),
    superhive: byId('stats-count-superhive'),
    savingsLines: byId('stats-savings-lines'),
  };
  const accountViews = {
    fab: byId('accounts-name-fab'),
    unity: byId('accounts-name-unity'),
    superhive: byId('accounts-name-superhive'),
  };
  let lastStats = null;
  let lastAccounts = null;

  const renderStatsCard = (stats) => {
    lastStats = stats;
    const total = (stats && stats.total) || {};
    const bySource = (stats && stats.bySource) || {};
    if (statsViews.count) {
      statsViews.count.textContent = (total.count || 0).toLocaleString('en-US');
    }
    if (statsViews.savings) statsViews.savings.textContent = moneyText(total.savings);
    for (const site of ['fab', 'unity', 'superhive']) {
      const el = statsViews[site];
      if (el) el.textContent = ((bySource[site] || {}).count || 0).toLocaleString('en-US');
    }
    if (statsViews.savingsLines) {
      statsViews.savingsLines.innerHTML = '';
      const entries = Object.entries(total.savings || {})
        .filter(([, amount]) => Number.isFinite(amount) && amount !== 0)
        .sort((a, b) => (b[1] * (FX_TO_USD[b[0]] || 1)) - (a[1] * (FX_TO_USD[a[0]] || 1)));
      if (!entries.length) {
        statsViews.savingsLines.innerHTML = '<div class="stats-savings-line">—</div>';
      } else {
        for (const [cur, amount] of entries) {
          const line = document.createElement('div');
          line.className = 'stats-savings-line';
          line.textContent = `${cur}: ${amountText(cur, amount)}`;
          statsViews.savingsLines.appendChild(line);
        }
      }
    }
  };

  const renderAccountsCard = (accounts) => {
    lastAccounts = accounts;
    for (const site of ['fab', 'unity', 'superhive']) {
      const el = accountViews[site];
      if (!el) continue;
      const entry = accounts && accounts[site];
      const name = entry && entry.name;
      const signedOut = !name && entry && entry.checkedAt;
      el.textContent = name || translate(signedOut ? 'accounts_signed_out' : 'accounts_none');
      el.classList.toggle('accounts-name--none', !name);
    }
    const target = byId('monthly-free-account');
    if (target) {
      const fab = accounts && accounts.fab;
      if (fab && fab.name) target.textContent = translate('monthly_account_to', fab.name);
      else if (fab && fab.checkedAt) target.textContent = translate('monthly_account_signed_out');
      else target.textContent = translate('monthly_account_unknown');
      target.classList.toggle('monthly-free-account--out', !(fab && fab.name));
    }
  };

  // Locale can flip live; JS-set strings (history rows, accounts
  // placeholder, stats labels) must follow the new language.
  document.addEventListener('i18n-locale-changed', () => {
    renderAccountsCard(lastAccounts);
    renderStatsCard(lastStats);
    renderAllClaims();
  });

  chrome.storage.local.get({ euStats: null, euAccounts: null }, (stored) => {
    if (chrome.runtime.lastError) return;
    renderStatsCard(stored.euStats);
    renderAccountsCard(stored.euAccounts);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if ('euStats' in changes) renderStatsCard(changes.euStats.newValue);
    if ('euAccounts' in changes) renderAccountsCard(changes.euAccounts.newValue);
  });

  // ---- Superhive optional-permission gate ------------------------------
  // Superhive ships as optional_host_permissions. The settings block only
  // appears after the runtime grant. Chrome shows the prompt only inside a
  // click, so the request lives here and not in the service worker.
  const SUPERHIVE_ORIGINS = ['https://superhivemarket.com/*', 'https://*.superhivemarket.com/*'];
  const shGate = byId('sh-permission-gate');
  const shSettings = byId('sh-settings-wrap');
  const shGrantBtn = byId('sh-permission-cta');
  const shRevokeBtn = byId('sh-permission-revoke');

  const renderSuperhiveGate = (granted) => {
    if (shGate) shGate.style.display = granted ? 'none' : '';
    if (shSettings) shSettings.style.display = granted ? '' : 'none';
  };

  const refreshSuperhiveGate = () => {
    if (!chrome.runtime?.sendMessage) return;
    chrome.runtime.sendMessage({ type: 'SUPERHIVE_PERMISSION_STATUS' }, (res) => {
      renderSuperhiveGate(!!(res && res.granted));
    });
  };

  if (shGrantBtn) {
    shGrantBtn.addEventListener('click', () => {
      chrome.permissions.request({ origins: SUPERHIVE_ORIGINS }, (granted) => {
        if (chrome.runtime.lastError || !granted) {
          renderSuperhiveGate(false);
          return;
        }
        chrome.runtime.sendMessage({ type: 'SUPERHIVE_PERMISSION_GRANTED' }, (res) => {
          renderSuperhiveGate(!!(res && res.granted));
        });
      });
    });
  }
  if (shRevokeBtn) {
    shRevokeBtn.addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'SUPERHIVE_REVOKE_PERMISSION' }, (res) => {
        renderSuperhiveGate(!!(res && res.granted));
      });
    });
  }
  refreshSuperhiveGate();

  // ---- Welcome tour ----------------------------------------------------
  const tourOverlay = byId('onboarding-overlay');

  const openTour = () => {
    if (!tourOverlay) return;
    tourOverlay.style.display = 'flex';
    requestAnimationFrame(() => requestAnimationFrame(() => {
      tourOverlay.classList.add('visible');
    }));
  };

  const closeTour = () => {
    if (!tourOverlay) return;
    tourOverlay.classList.remove('visible');
    setTimeout(() => { tourOverlay.style.display = 'none'; }, 320);
    try {
      chrome.storage.local.set({ onboardingShown: true });
    } catch (_) {}
  };

  window.addEventListener('message', (event) => {
    if (event.origin !== location.origin) return;
    const data = event.data;
    if (!data || !data.type) return;
    if (data.type === 'ONBOARDING_COMPLETE' || data.type === 'ONBOARDING_SKIP') closeTour();
  });

  try {
    chrome.storage.local.get(['onboardingShown'], (result) => {
      if (!result.onboardingShown) openTour();
    });
  } catch (_) {
    openTour();
  }

  byId('show-onboarding-btn')?.addEventListener('click', openTour);
  window.__euShowOnboarding = openTour;

  // ---- Claim history, one list per source ------------------------------
  // A single renderer feeds every zone's "My claims" view; each zone only
  // ever shows records whose source matches, so there is no mixed-source
  // table anymore.
  const HISTORY_KEY = 'euClaimHistory';
  const CLAIM_SOURCES = ['fab', 'unity', 'superhive'];

  const claimViews = {};
  for (const source of CLAIM_SOURCES) {
    claimViews[source] = {
      list: byId(`ch-list-${source}`),
      search: byId(`ch-search-${source}`),
      count: byId(`ch-count-${source}`),
      clear: byId(`ch-clear-${source}`),
      exportBtn: byId(`ch-export-${source}`),
      query: '',
    };
  }

  let history = [];

  const pad2 = (n) => String(n).padStart(2, '0');
  const formatStamp = (timestamp) => {
    const d = new Date(timestamp);
    return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  };

  const listingUrl = (entry) => {
    if (entry.url) return entry.url;
    if (entry.source === 'fab' && entry.id) return `https://www.fab.com/listings/${entry.id}`;
    if (entry.source === 'unity' && entry.id) return `https://assetstore.unity.com/packages/${entry.id}`;
    if (entry.source === 'superhive' && entry.id) {
      return `https://superhivemarket.com${entry.id.startsWith('/') ? '' : '/'}${entry.id}`;
    }
    return null;
  };

  const loadHistory = async () => {
    try {
      const stored = await chrome.storage.local.get({ [HISTORY_KEY]: [] });
      history = stored[HISTORY_KEY] || [];
    } catch (_) {
      history = [];
    }
    return history;
  };

  const renderClaims = (source) => {
    const view = claimViews[source];
    if (!view || !view.list) return;
    view.list.innerHTML = '';

    const query = (view.query || '').toLowerCase().trim();
    const matched = history
      .filter((entry) => entry.source === source)
      .filter((entry) => !query || (entry.name || '').toLowerCase().includes(query));

    if (!matched.length) {
      const message = query
        ? translate('zone_no_results', escapeHtml(view.search ? view.search.value : ''))
        : translate('options_history_empty');
      view.list.innerHTML = `<div class="claim-history-empty">${message}</div>`;
    } else {
      for (const entry of matched) {
        const url = listingUrl(entry);
        const row = document.createElement(url ? 'a' : 'div');
        row.className = 'claim-history-item';
        if (url) {
          row.href = url;
          row.target = '_blank';
          row.rel = 'noopener';
        }
        row.innerHTML =
          `<span class="claim-history-item-name">${escapeHtml(entry.name || '')}</span>` +
          `<span class="claim-history-item-date">${formatStamp(entry.claimedAt)}</span>`;
        view.list.appendChild(row);
      }
    }

    if (view.count) {
      let total = 0;
      for (const entry of history) {
        if (entry.source === source) total += 1;
      }
      view.count.textContent = String(total);
    }
  };

  const renderAllClaims = () => {
    for (const source of CLAIM_SOURCES) renderClaims(source);
  };

  for (const source of CLAIM_SOURCES) {
    const view = claimViews[source];

    if (view.search) {
      let searchTimer;
      view.search.addEventListener('input', () => {
        clearTimeout(searchTimer);
        view.query = view.search.value;
        searchTimer = setTimeout(() => renderClaims(source), 200);
      });
      view.search.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          view.search.value = '';
          view.query = '';
          renderClaims(source);
        }
      });
    }

    if (view.clear) {
      view.clear.addEventListener('click', async () => {
        const count = history.filter((entry) => entry.source === source).length;
        if (!count) return;
        const storeName = { fab: 'FAB', unity: 'Unity', superhive: 'Superhive' }[source] || source;
        if (!confirm(translate('options_history_clear_confirm', storeName, count))) return;
        const kept = history.filter((entry) => entry.source !== source);
        try {
          await chrome.storage.local.set({ [HISTORY_KEY]: kept });
          history = kept;
        } catch (err) {
          console.error(LOG, 'Clearing claim history failed:', err);
        }
        renderAllClaims();
      });
    }

    if (view.exportBtn) {
      view.exportBtn.addEventListener('click', () => {
        const rows = history.filter((entry) => entry.source === source);
        const blob = new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = Object.assign(document.createElement('a'), {
          href: url,
          download: `${source}-claim-history.json`,
        });
        link.click();
        URL.revokeObjectURL(url);
      });
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && HISTORY_KEY in changes) {
      history = changes[HISTORY_KEY].newValue || [];
      renderAllClaims();
    }
    if (area === 'sync' && 'claimHistoryEnabled' in changes) {
      setClaimsControlsVisible(changes.claimHistoryEnabled.newValue !== false);
    }
  });

  loadHistory().then(() => {
    renderAllClaims();
    chrome.storage.sync.get({ claimHistoryEnabled: true }).then((stored) => {
      setClaimsControlsVisible(stored.claimHistoryEnabled !== false);
    });
  });

  // ---- Unity weekly free asset -----------------------------------------
  const weeklyParts = {
    loading: byId('weekly-asset-loading'),
    content: byId('weekly-asset-content'),
    error: byId('weekly-asset-error'),
    errorMsg: byId('weekly-asset-error-msg'),
    image: byId('weekly-asset-image'),
    subheading: byId('weekly-asset-subheading'),
    name: byId('weekly-asset-name'),
    desc: byId('weekly-asset-desc'),
    codeRow: byId('weekly-asset-code-row'),
    code: byId('weekly-asset-code'),
    copyBtn: byId('weekly-asset-copy-btn'),
    disclaimer: byId('weekly-asset-disclaimer'),
    link: byId('weekly-asset-link'),
    refresh: byId('weekly-asset-refresh'),
    retry: byId('weekly-asset-retry'),
  };

  const showWeeklyView = (state) => {
    if (weeklyParts.loading) weeklyParts.loading.style.display = state === 'loading' ? '' : 'none';
    if (weeklyParts.content) weeklyParts.content.style.display = state === 'content' ? '' : 'none';
    if (weeklyParts.error) weeklyParts.error.style.display = state === 'error' ? '' : 'none';
  };

  const renderWeekly = (asset) => {
    const weeklyImage = window.__euSafeImageUrl(asset.image);
    if (weeklyParts.image && weeklyImage) weeklyParts.image.src = weeklyImage;
    if (weeklyParts.subheading) weeklyParts.subheading.textContent = asset.subheading || '';
    if (weeklyParts.name) weeklyParts.name.textContent = asset.name || translate('assets_unknown');
    if (weeklyParts.desc) weeklyParts.desc.textContent = asset.description || '';
    if (weeklyParts.disclaimer) weeklyParts.disclaimer.textContent = asset.disclaimer || '';

    if (asset.couponCode && weeklyParts.codeRow && weeklyParts.code) {
      weeklyParts.codeRow.style.display = '';
      weeklyParts.code.textContent = asset.couponCode;
    } else if (weeklyParts.codeRow) {
      weeklyParts.codeRow.style.display = 'none';
    }

    if (weeklyParts.link && asset.url) weeklyParts.link.href = asset.url;
    showWeeklyView('content');
  };

  const weeklyFail = (messageKey) => {
    if (weeklyParts.errorMsg) weeklyParts.errorMsg.textContent = translate(messageKey);
    showWeeklyView('error');
  };

  const requestWeeklyAsset = (forceRefresh) => {
    showWeeklyView('loading');
    chrome.runtime.sendMessage(
      { type: 'FETCH_WEEKLY_ASSET', forceRefresh: !!forceRefresh },
      (result) => {
        if (chrome.runtime.lastError) return weeklyFail('error_communication');
        if (!result) return weeklyFail('error_no_response');
        if (result.success && result.data) {
          renderWeekly(result.data);
        } else {
          if (weeklyParts.errorMsg) {
            weeklyParts.errorMsg.textContent = result.error || translate('error_fetch_weekly');
          }
          showWeeklyView('error');
        }
      },
    );
  };

  if (weeklyParts.copyBtn) {
    weeklyParts.copyBtn.addEventListener('click', () => {
      const code = weeklyParts.code ? weeklyParts.code.textContent : '';
      if (!code) return;
      navigator.clipboard.writeText(code).then(() => {
        const button = weeklyParts.copyBtn;
        button.textContent = translate('options_weekly_copied');
        button.classList.add('copied');
        setTimeout(() => {
          button.textContent = translate('options_weekly_copy');
          button.classList.remove('copied');
        }, 1500);
      });
    });
  }
  weeklyParts.refresh?.addEventListener('click', () => requestWeeklyAsset(true));
  weeklyParts.retry?.addEventListener('click', () => requestWeeklyAsset(true));
  requestWeeklyAsset(false);

  // ---- FAB monthly free assets -----------------------------------------
  const monthlyParts = {
    loading: byId('monthly-free-loading'),
    content: byId('monthly-free-content'),
    error: byId('monthly-free-error'),
    errorMsg: byId('monthly-free-error-msg'),
    title: byId('monthly-free-title'),
    badge: byId('monthly-free-badge'),
    grid: byId('monthly-free-grid'),
    refresh: byId('monthly-free-refresh'),
    retry: byId('monthly-free-retry'),
  };

  const showMonthlyView = (state) => {
    if (monthlyParts.loading) monthlyParts.loading.style.display = state === 'loading' ? '' : 'none';
    if (monthlyParts.content) monthlyParts.content.style.display = state === 'content' ? '' : 'none';
    if (monthlyParts.error) monthlyParts.error.style.display = state === 'error' ? '' : 'none';
  };

  const expiryText = (dateString) => {
    if (!dateString) return '';
    try {
      const remaining = new Date(dateString).getTime() - Date.now();
      if (remaining <= 0) return translate('monthly_expired');
      const days = Math.floor(remaining / 86400000);
      if (days > 0) return translate('monthly_days_left', String(days));
      return translate('monthly_hours_left', String(Math.floor(remaining / 3600000)));
    } catch (_) {
      return '';
    }
  };

  const buildAssetCard = (asset, isClaimed) => {
    const card = document.createElement('div');
    card.className = `monthly-free-item${isClaimed ? ' monthly-free-item--claimed' : ''}`;
    card.setAttribute('data-uid', asset.uid);

    const formats = (asset.assetFormats || [])
      .map((f) => `<span class="monthly-free-item-format">${escapeHtml(f)}</span>`)
      .join('');
    const formatsHtml = formats
      ? `<div class="monthly-free-item-formats">${formats}</div>` : '';

    const expiry = expiryText(asset.discountEndDate);
    const expiryHtml = expiry
      ? `<span class="monthly-free-item-expiry">${escapeHtml(expiry)}</span>` : '';

    const ownedHtml = isClaimed
      ? `<span class="monthly-free-item-owned">${translate('monthly_saved_library')}</span>` : '';

    const claimHtml = isClaimed
      ? `<button class="monthly-free-claim-btn claimed" disabled>${translate('monthly_claimed')}</button>`
      : `<button class="monthly-free-claim-btn" data-uid="${escapeHtml(asset.uid)}" data-url="${escapeHtml(asset.url)}" data-name="${escapeHtml(asset.title)}">${translate('monthly_claim_free')}</button>`;

    card.innerHTML =
      `<a class="monthly-free-item-link" href="${escapeHtml(asset.url)}" target="_blank" rel="noopener">` +
        `<div class="monthly-free-item-image-wrap">` +
          (window.__euSafeImageUrl(asset.image)
            ? `<img src="${escapeHtml(window.__euSafeImageUrl(asset.image))}" alt="${escapeHtml(asset.title)}" loading="lazy">`
            : '') +
        `</div>` +
        `<div class="monthly-free-item-info">` +
          (asset.sellerName
            ? `<span class="monthly-free-item-seller">${escapeHtml(asset.sellerName)}</span>` : '') +
          `<span class="monthly-free-item-name">${escapeHtml(asset.title)}</span>` +
          `<span class="monthly-free-item-desc">${escapeHtml(asset.description)}</span>` +
          `<div class="monthly-free-item-meta">` +
            (asset.listingType
              ? `<span class="monthly-free-item-tag">${escapeHtml(asset.listingType)}</span>` : '') +
            formatsHtml + expiryHtml + ownedHtml +
          `</div>` +
        `</div>` +
      `</a>` +
      `<div class="monthly-free-item-actions">${claimHtml}</div>`;

    monthlyParts.grid.appendChild(card);

    if (!isClaimed) {
      card.querySelector('.monthly-free-claim-btn')?.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        claimMonthlyAsset(event.currentTarget);
      });
    }
  };

  const markCardClaimed = (button) => {
    button.textContent = translate('monthly_claimed');
    button.disabled = true;
    button.classList.remove('claiming');
    button.classList.add('claimed');
    const card = button.closest('.monthly-free-item');
    const meta = card?.querySelector('.monthly-free-item-meta');
    if (meta && !meta.querySelector('.monthly-free-item-owned')) {
      const owned = document.createElement('span');
      owned.className = 'monthly-free-item-owned';
      owned.textContent = translate('monthly_saved_library');
      meta.appendChild(owned);
    }
  };

  // The card turns "Claimed" only after FAB confirmed it; the background runs
  // the claim in a fab.com tab, so this can take a few seconds.
  const claimMonthlyAsset = (button) => {
    const uid = button.getAttribute('data-uid');
    const name = button.getAttribute('data-name');
    button.disabled = true;
    button.textContent = translate('monthly_claiming');
    button.classList.add('claiming');

    chrome.runtime.sendMessage({ type: 'CLAIM_MONTHLY_FREE', assetUid: uid, assetName: name }, (result) => {
      if (!chrome.runtime.lastError && result && result.success) {
        markCardClaimed(button);
        return;
      }
      const signedOut = result && result.error === 'signed_out';
      button.classList.remove('claiming');
      button.textContent = translate(signedOut ? 'monthly_claim_signed_out' : 'monthly_claim_failed');
      setTimeout(() => {
        button.disabled = false;
        button.textContent = translate('monthly_claim_free');
      }, 4000);
    });
  };

  const renderMonthly = (data) => {
    if (monthlyParts.title) {
      monthlyParts.title.textContent = data.title || translate('monthly_default_title');
    }
    const count = data.assets.length;
    if (monthlyParts.badge) {
      monthlyParts.badge.textContent = count === 1
        ? translate('monthly_asset_count', String(count))
        : translate('monthly_assets_count', String(count));
    }

    if (monthlyParts.grid) {
      monthlyParts.grid.innerHTML = '';
      const uids = data.assets.map((asset) => asset.uid);
      chrome.runtime.sendMessage({ type: 'GET_CLAIMED_STATUS', assetUids: uids }, (claimedMap) => {
        if (chrome.runtime.lastError || !claimedMap) claimedMap = {};
        for (const asset of data.assets) {
          buildAssetCard(asset, !!claimedMap[asset.uid]);
        }
      });
    }
    showMonthlyView('content');
  };

  const monthlyFail = (messageKey) => {
    if (monthlyParts.errorMsg) monthlyParts.errorMsg.textContent = translate(messageKey);
    showMonthlyView('error');
  };

  const requestMonthlyAssets = (forceRefresh) => {
    showMonthlyView('loading');
    chrome.runtime.sendMessage(
      { type: 'FETCH_MONTHLY_FREE', forceRefresh: !!forceRefresh },
      (result) => {
        if (chrome.runtime.lastError) return monthlyFail('error_communication');
        if (!result) return monthlyFail('error_no_response');
        if (result.success && result.data) {
          renderMonthly(result.data);
        } else {
          if (monthlyParts.errorMsg) {
            monthlyParts.errorMsg.textContent = result.error || translate('error_fetch_monthly');
          }
          showMonthlyView('error');
        }
      },
    );
  };

  monthlyParts.refresh?.addEventListener('click', () => requestMonthlyAssets(true));
  monthlyParts.retry?.addEventListener('click', () => requestMonthlyAssets(true));

  // Opening options counts as "seen": it stops the toolbar badge from
  // nagging about the offers currently on screen.
  const markOffersSeen = async () => {
    try {
      const stored = await chrome.storage.local.get(['fabMonthlyFreeCache', 'unityWeeklyAssetCache']);
      const updates = {};

      if (stored.fabMonthlyFreeCache && Array.isArray(stored.fabMonthlyFreeCache.assets)) {
        updates.lastSeenFabAssetIds =
          stored.fabMonthlyFreeCache.assets.map((asset) => asset.uid).filter(Boolean);
      }

      const weeklyCache = stored.unityWeeklyAssetCache;
      if (weeklyCache) {
        const cleanUrl = (weeklyCache.url || '')
          .split('?')[0].split('#')[0].replace(/\/+$/, '').toLowerCase();
        const weeklyId = cleanUrl || (weeklyCache.name ? weeklyCache.name.trim().toLowerCase() : null);
        if (weeklyId) updates.lastSeenUnityAssetId = weeklyId;
      }

      if (Object.keys(updates).length > 0) await chrome.storage.local.set(updates);
      chrome.runtime.sendMessage({ type: 'UPDATE_BADGE' }).catch(() => {});
    } catch (_) {}
  };

  // Land on the persisted route (default General) after everything is wired.
  if (!location.hash) location.replace('#general');
  applyRoute();

  requestMonthlyAssets(false);
  markOffersSeen();
})();
