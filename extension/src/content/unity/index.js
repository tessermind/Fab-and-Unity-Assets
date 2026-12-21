// Unity Asset Store entry point: waits for the shared namespace, then mounts
// the Dynamic Island once the listing has painted its first free card.
(function () {
  'use strict';

  const ns = window.__euGrabber;
  if (!ns) {
    console.error('[Fab and Unity Assets] Unity content script loaded before its shared modules.');
    return;
  }

  const { utils, state } = ns;

  let islandMounted = false;
  let translationsReady = false;
  document.addEventListener('i18n-ready', () => {
    translationsReady = true;
  });

  const mountIsland = () => {
    ns.ui.dynamicIsland.create();
    utils.log('[Unity] Dynamic Island UI created.');
  };

  // The island chrome is translated, so defer it until i18n is available.
  const mountIslandOnce = () => {
    if (islandMounted) return;
    islandMounted = true;
    if (translationsReady || ns.i18n?._ready) {
      mountIsland();
    } else {
      document.addEventListener('i18n-ready', mountIsland, { once: true });
    }
  };

  // Unity listings render late (login redirects, lazy hydration), so watch for
  // the first free card with a slow poll; a 60s backstop mounts the island
  // even on pages that never show a free asset.
  const watchForFreeAssets = () => {
    const watcher = setInterval(() => {
      const cards = ns.assetProcessor.getFreeAssetCards();
      if (cards.length === 0) return;
      clearInterval(watcher);
      state.assetsFound = cards;
      state.assetsTotal = cards.length;
      mountIslandOnce();
      ns.controller?.autoStart();
      utils.log(`[Unity] Found ${cards.length} free asset(s).`);
    }, 1000);

    setTimeout(() => {
      clearInterval(watcher);
      mountIslandOnce();
      if (state.assetsFound.length === 0) {
        utils.log('[Unity] No free assets detected on initial scan.');
      }
    }, 60000);
  };

  const bootstrap = async () => {
    await ns.loadConfig();
    state.currentSite = 'unity';
    watchForFreeAssets();
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})();
