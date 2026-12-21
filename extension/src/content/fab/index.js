// FAB content-script bootstrap: loads config, discovers claimable free cards,
// mounts the floating island once, and keeps counts fresh across SPA moves.
(function () {
  'use strict';

  const ns = (window.__euGrabber ??= {});
  if (!ns.utils || !ns.state) {
    console.error('[Fab and Unity Assets] Content namespace not initialized; FAB bootstrap aborted.');
    return;
  }

  const { utils, state } = ns;
  const t = (...args) => (ns.i18n?.t ? ns.i18n.t(...args) : args[0]);

  const DISCOVERY_POLL_MS = 1000;
  const DISCOVERY_DEADLINE_MS = 60000;
  const RESCAN_DEBOUNCE_MS = 800;
  const MAIN_AREA_SELECTOR =
    'main, [role="main"], #root, #__next, [id*="app"], [id*="App"]';

  let islandMounted = false;
  let i18nReady = false;

  document.addEventListener('i18n-ready', () => {
    i18nReady = true;
  });

  function mountIslandOnce() {
    if (islandMounted) return;
    islandMounted = true;

    if (i18nReady || ns.i18n?._ready) {
      ns.ui.dynamicIsland.create();
      hookSpaNavigation();
    } else {
      document.addEventListener('i18n-ready', () => {
        ns.ui.dynamicIsland.create();
        hookSpaNavigation();
      }, { once: true });
    }
  }

  // Poll for the first batch of claimable cards. /library, /cart, /profile and
  // friends never hold claimable cards, so skip them to save cycles and noise.
  function watchForFirstAssets() {
    const poll = setInterval(() => {
      if (!utils.isCatalogPage()) return;

      const cards = ns.assetProcessor.getFreeAssetCards();
      if (cards.length > 0) {
        clearInterval(poll);
        state.assetsFound = cards;
        state.assetsTotal = cards.length;
        mountIslandOnce();
        ns.controller?.autoStart();
        utils.log(`Found ${cards.length} free asset(s).`);
      }
    }, DISCOVERY_POLL_MS);

    setTimeout(() => {
      clearInterval(poll);
      mountIslandOnce();
      if (state.assetsFound.length === 0 && utils.isCatalogPage()) {
        utils.log('No free assets detected on initial scan.');
      }
    }, DISCOVERY_DEADLINE_MS);
  }

  function rescanVisibleAssets() {
    if (state.isRunning) return;
    if (!utils.isCatalogPage()) return;

    const cards = ns.assetProcessor.getFreeAssetCards();
    state.assetsFound = cards;
    state.assetsTotal = cards.length;
    state.assetsClaimed = 0;
    state.assetsFailed = 0;

    utils.debug(`Re-scan complete. Found ${cards.length} free asset(s) on current view.`);
    state.statusText = cards.length > 0
      ? t('controller_assets_found', String(cards.length))
      : t('controller_no_assets_page');
  }

  // Re-publish every history move as one 'fab:navigation' window event so
  // other FAB modules (hide-owned) share a single rescan signal.
  function broadcastNavigation() {
    window.dispatchEvent(new Event('fab:navigation'));
  }

  function hookSpaNavigation() {
    const priorPush = history.pushState;
    const priorReplace = history.replaceState;

    history.pushState = function (...args) {
      priorPush.apply(this, args);
      broadcastNavigation();
    };

    history.replaceState = function (...args) {
      priorReplace.apply(this, args);
      broadcastNavigation();
    };

    window.addEventListener('popstate', broadcastNavigation);

    const debouncedRescan = utils.debounce(rescanVisibleAssets, RESCAN_DEBOUNCE_MS);

    window.addEventListener('fab:navigation', () => {
      utils.debug('SPA navigation detected.');
      debouncedRescan();
    });

    const mainArea = document.querySelector(MAIN_AREA_SELECTOR);
    if (!mainArea) return;

    // Infinite scroll on a non-catalog page (notably /library) fires this
    // constantly, so bail out before even touching the mutation list.
    const observer = new MutationObserver((mutations) => {
      if (!utils.isCatalogPage()) return;
      if (mutations.some((m) => m.addedNodes.length > 0)) {
        debouncedRescan();
      }
    });

    observer.observe(mainArea, { childList: true, subtree: true });
    utils.debug('MutationObserver attached to main content area.');
  }

  async function bootstrap() {
    await ns.loadConfig();
    state.currentSite = 'fab';
    watchForFirstAssets();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})();
