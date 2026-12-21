// Popup: shows whether the active tab is a supported marketplace and offers
// one-click access to each storefront plus the options page.
(() => {
  'use strict';

  const statusDot = document.getElementById('eu-status-dot');
  const statusLabel = document.getElementById('eu-status-label');

  // Substring match on purpose: subdomains and deep links should also count.
  const MARKETPLACES = [
    { needle: 'fab.com', labelKey: 'popup_status_active_fab' },
    { needle: 'assetstore.unity.com', labelKey: 'popup_status_active_unity' },
    { needle: 'superhivemarket.com', labelKey: 'popup_status_active_superhive' }
  ];

  const STOREFRONT_URLS = {
    fab: 'https://www.fab.com/channels/unreal-engine?is_free=1&sort_by=-firstPublishedAt',
    unity: 'https://assetstore.unity.com/?free=true&exclude=true&orderBy=1&rows=96',
    superhive: 'https://superhivemarket.com/categories/addons/browse?sort_date=desc&sort_range=0,20'
  };

  const SUPERHIVE_ORIGINS = [
    'https://superhivemarket.com/*',
    'https://*.superhivemarket.com/*'
  ];

  // Prefer the shared i18n runtime (async locale switch); chrome.i18n is the
  // synchronous fallback used before the locale file finishes loading.
  const t = (key) => {
    const shared = window.__euGrabber && window.__euGrabber.i18n;
    const message = shared ? shared.getMessage(key) : chrome.i18n.getMessage(key);
    return message || key;
  };

  const paintStatus = (kind, text) => {
    statusDot.className = 'eu-dot ' + kind;
    statusLabel.textContent = text;
  };

  // ── Lifetime stats tiles ───────────────────────────────────────
  const statClaimed = document.getElementById('eu-stat-claimed');
  const statSaved = document.getElementById('eu-stat-saved');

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

  // "≈ $120 · €45" — always labelled ≈, raw amounts kept for other currencies.
  const moneyText = (savings) => {
    const entries = Object.entries(savings || {}).filter(([, a]) => Number.isFinite(a) && a !== 0);
    if (!entries.length) return '≈ $0';
    const parts = ['≈ $' + fmtNum(convertToUsd(savings))];
    for (const [cur, amount] of entries) {
      if (cur === 'USD') continue;
      const glyph = FX_GLYPHS[cur];
      parts.push(glyph ? glyph + fmtNum(amount) : fmtNum(amount) + ' ' + cur);
    }
    return parts.join(' · ');
  };

  const renderStats = (stats) => {
    const total = (stats && stats.total) || {};
    statClaimed.textContent = (total.count || 0).toLocaleString('en-US');
    statSaved.textContent = moneyText(total.savings);
  };

  chrome.storage.local.get({ euStats: null }, (stored) => {
    if (chrome.runtime.lastError) return;
    renderStats(stored.euStats);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.euStats) renderStats(changes.euStats.newValue);
  });

  // Which account each store would claim to, as last seen on that store.
  const renderAccounts = (accounts) => {
    for (const site of ['fab', 'unity']) {
      const el = document.getElementById('eu-account-' + site);
      if (!el) continue;
      const entry = accounts && accounts[site];
      const name = entry && entry.name;
      el.textContent = name || t(entry && entry.checkedAt ? 'accounts_signed_out' : 'accounts_none');
      el.classList.toggle('eu-account-name--none', !name);
    }
  };

  chrome.storage.local.get({ euAccounts: null }, (stored) => {
    if (chrome.runtime.lastError) return;
    renderAccounts(stored.euAccounts);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.euAccounts) renderAccounts(changes.euAccounts.newValue);
  });

  document.getElementById('eu-build').textContent = 'v' + chrome.runtime.getManifest().version;

  const detectActiveTab = async () => {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab) {
        paintStatus('idle', t('popup_status_no_tab'));
        return;
      }
      // The URL is only exposed for sites we have host access to.
      if (!tab.url) {
        paintStatus('idle', t('popup_status_unsupported'));
        return;
      }

      const match = MARKETPLACES.find((market) => tab.url.includes(market.needle));
      if (match) {
        paintStatus('live', t(match.labelKey));
      } else {
        paintStatus('idle', t('popup_status_unsupported'));
      }
    } catch (error) {
      console.warn('[Fab and Unity Assets] popup status check failed:', error);
      paintStatus('idle', t('popup_status_error'));
    }
  };

  // Viewing the weekly asset in-app clears the badge, so record it as seen.
  const markWeeklyAssetSeen = async () => {
    try {
      const stored = await chrome.storage.local.get('unityWeeklyAssetCache');
      const cached = stored.unityWeeklyAssetCache;
      if (cached) {
        const canonicalUrl = (cached.url || '')
          .split('?')[0]
          .split('#')[0]
          .replace(/\/+$/, '')
          .toLowerCase();
        const identity = canonicalUrl || (cached.name ? cached.name.trim().toLowerCase() : null);
        if (identity) {
          await chrome.storage.local.set({ lastSeenUnityAssetId: identity });
        }
      }
      chrome.runtime.sendMessage({ type: 'UPDATE_BADGE' }).catch(() => {});
    } catch (error) {
      console.warn('[Fab and Unity Assets] failed to record weekly asset as seen:', error);
    }
  };

  document.getElementById('eu-open-fab').addEventListener('click', () => {
    chrome.tabs.create({ url: STOREFRONT_URLS.fab });
  });

  document.getElementById('eu-open-unity').addEventListener('click', () => {
    markWeeklyAssetSeen();
    chrome.tabs.create({ url: STOREFRONT_URLS.unity });
  });

  // Superhive is an optional permission; asking inside the click gesture is the
  // only way Chrome will show the prompt without a generic warning.
  document.getElementById('eu-open-superhive').addEventListener('click', () => {
    chrome.permissions.request({ origins: SUPERHIVE_ORIGINS }, (granted) => {
      if (chrome.runtime.lastError || !granted) return;
      chrome.runtime.sendMessage({ type: 'SUPERHIVE_PERMISSION_GRANTED' }, () => {
        chrome.tabs.create({ url: STOREFRONT_URLS.superhive });
      });
    });
  });

  document.getElementById('eu-settings').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  // Keep the dynamic labels in sync with the locale once it loads or changes.
  document.addEventListener('i18n-ready', () => detectActiveTab());
  document.addEventListener('i18n-locale-changed', () => detectActiveTab());

  detectActiveTab();
  chrome.runtime.sendMessage({ type: 'UPDATE_BADGE' }).catch(() => {});
})();
