// Superhive entry point. These scripts are registered by background only
// after the optional host permission is granted (SUPERHIVE_PERMISSION_GRANTED
// from popup/options), so reaching this file means access is already active;
// there is no in-page permission handshake to wait for.
(function () {
  'use strict';

  const ns = window.__euGrabber;
  if (!ns) {
    console.error('[Fab and Unity Assets] Superhive content script loaded before its shared modules.');
    return;
  }

  const { utils, state, config } = ns;
  const t = (...args) => (ns.i18n?.t ? ns.i18n.t(...args) : args[0]);

  let islandMounted = false;
  let translationsReady = false;
  document.addEventListener('i18n-ready', () => {
    translationsReady = true;
  });

  // Default-on: only an explicit opt-out in options suppresses UI injection.
  const featureEnabled = () => config.superhiveEnabled !== false;

  // A live listing card is the strongest signal; the path match keeps us
  // functional on catalog pages whose grid came back empty.
  const isListingView = () => {
    if (document.querySelector('.js-card-wrapper')) return true;
    return /\/(products|search|catalog|categories|collections)\b/i.test(location.pathname);
  };

  const mountIsland = () => {
    ns.ui.dynamicIsland.create();
    watchInPageNavigation();
    if (config.superhiveEndlessPagination) {
      ns.assetProcessor.loadAllPages();
    }
  };

  const mountIslandOnce = () => {
    if (islandMounted) return;
    islandMounted = true;
    if (translationsReady || ns.i18n?._ready) {
      mountIsland();
    } else {
      document.addEventListener('i18n-ready', mountIsland, { once: true });
    }
  };

  const scanAndMount = () => {
    if (islandMounted) return true;
    if (!isListingView()) return false;
    const cards = ns.assetProcessor.getFreeAssetCards();
    if (cards.length === 0) return false;
    state.assetsFound = cards;
    state.assetsTotal = cards.length;
    ns.assetProcessor.applyHideNonFree();
    mountIslandOnce();
    ns.controller?.autoStart();
    utils.log(`[Superhive] Found ${cards.length} listing card(s).`);
    return true;
  };

  // Superhive is server-rendered paginated, but search/category views can use
  // history navigation; treat any URL change as a rescan trigger.
  function watchInPageNavigation() {
    const nativePush = history.pushState;
    const nativeReplace = history.replaceState;
    const emitNavigation = () => window.dispatchEvent(new Event('superhive:navigation'));

    history.pushState = function pushState(...args) {
      nativePush.apply(this, args);
      emitNavigation();
    };
    history.replaceState = function replaceState(...args) {
      nativeReplace.apply(this, args);
      emitNavigation();
    };
    window.addEventListener('popstate', emitNavigation);

    const debouncedRescan = utils.debounce(() => rescanAssets(), 800);
    window.addEventListener('superhive:navigation', () => {
      utils.log('[Superhive] Navigation detected.');
      debouncedRescan();
    });

    // Client-side view swaps do not always touch history; also watch the main
    // content region for freshly added nodes.
    const mainRegion = document.querySelector(
      'main, [role="main"], #root, #__next, [id*="app"], [id*="App"]'
    );
    if (mainRegion) {
      const regionWatcher = new MutationObserver((mutations) => {
        if (mutations.some((m) => m.addedNodes.length > 0)) debouncedRescan();
      });
      regionWatcher.observe(mainRegion, { childList: true, subtree: true });
      utils.log('[Superhive] MutationObserver attached.');
    }
  }

  function rescanAssets() {
    if (state.isRunning) return;
    if (!isListingView()) return;

    const cards = ns.assetProcessor.getFreeAssetCards();
    state.assetsFound = cards;
    state.assetsTotal = cards.length;
    state.assetsClaimed = 0;
    state.assetsFailed = 0;
    ns.assetProcessor.applyHideNonFree();

    utils.log(`[Superhive] Re-scan: ${cards.length} listing card(s).`);
    state.statusText = cards.length > 0
      ? t('controller_assets_found', String(cards.length))
      : t('controller_no_assets_page');
  }

  const bootstrap = async () => {
    await ns.loadConfig();
    if (!featureEnabled()) {
      utils.log('[Superhive] Support disabled in options.');
      return;
    }

    state.currentSite = 'superhive';

    // Try an immediate scan; if the grid has not painted yet, watch the
    // document for the first card (cheaper than a 1s poll that runs forever
    // on every listing page). 60s safety timeout still mounts the island.
    if (scanAndMount()) return;

    const firstCardWatcher = new MutationObserver(() => {
      if (scanAndMount()) firstCardWatcher.disconnect();
    });
    firstCardWatcher.observe(document.documentElement, { childList: true, subtree: true });

    setTimeout(() => {
      firstCardWatcher.disconnect();
      if (!islandMounted && isListingView()) {
        mountIslandOnce();
        if (state.assetsFound.length === 0) {
          utils.log('[Superhive] No listing cards detected on initial scan.');
        }
      }
    }, 60000);
  };

  // Keep free-only / hide-non-free toggles live across tabs (panel or options
  // page changed elsewhere).
  ns.onConfigChangePrev = ns.onConfigChange;
  if (config) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync') return;
      if ('superhiveFreeOnly' in changes || 'superhiveHideNonFree' in changes) {
        ns.assetProcessor.applyHideNonFree();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})();
