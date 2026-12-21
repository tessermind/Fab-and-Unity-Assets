(function () {
  'use strict';
  const ns = (window.__euGrabber ??= {});
  const LOG = '[Fab and Unity Assets]';

  // Single fixed timing profile for FAB claim batches: strictly one claim at a
  // time with generous pauses. There are only a handful of free assets a week,
  // so throughput tuning only raised rate-limit risk without any real gain.
  const FAB_SPEED_PRESETS = {
    safe: {
      apiConcurrency: 1,
      apiClaimDelayMs: 1000,
      delayBetweenActions: 2500,
      dialogTimeout: 12000,
    },
  };

  // Stored in chrome.storage.sync under these exact keys.
  const DEFAULTS = {
    preferredLicense: 'professional',
    fabClaimSpeed: 'safe',
    apiConcurrency: 1,
    apiClaimDelayMs: 1000,
    delayBetweenActions: 2500,
    maxRetries: 2,
    dialogTimeout: 12000,
    autoStart: false,
    hideOwnedAssets: true,
    claimHistoryEnabled: true,
    unityDelayBetweenProducts: 500,
    unityAutoPaginate: true,
    unityDelayBeforeNextPage: 10000,
    // Superhive (Blender Market) — add-to-cart only, never purchases.
    superhiveEnabled: true,
    superhiveFreeOnly: true,
    superhiveEndlessPagination: false,
    superhiveHideNonFree: false,
    superhiveDelayBetweenAssets: 1200,
    superhivePageDelay: 700,
    superhiveMaxRetries: 4,
    superhivePageBudget: 5,
    superhiveMaxRateLimitStreak: 3,
  };

  ns.FAB_SPEED_PRESETS = FAB_SPEED_PRESETS;

  // FAB timing is always the safe profile, whatever mode an old config stored.
  ns.getFabSpeedSettings = () => Object.assign({ mode: 'safe' }, FAB_SPEED_PRESETS.safe);

  ns.config = Object.assign({}, DEFAULTS);

  const contextGone = (err) =>
    Boolean(err && err.message && err.message.includes('Extension context invalidated'));

  ns.loadConfig = async () => {
    try {
      if (!chrome.runtime || !chrome.runtime.id) return;
      const stored = await chrome.storage.sync.get(DEFAULTS);
      Object.assign(ns.config, stored);
    } catch (err) {
      if (contextGone(err)) return;
      console.warn(LOG, 'Could not load config from storage:', err.message);
    }
  };

  // Mirrors the patch into memory immediately so the UI reacts without a reload.
  ns.saveConfig = async (patch) => {
    Object.assign(ns.config, patch);
    try {
      if (!chrome.runtime || !chrome.runtime.id) return;
      await chrome.storage.sync.set(patch);
    } catch (err) {
      if (contextGone(err)) return;
      console.warn(LOG, 'Could not save config:', err.message);
    }
  };

  // Set by the panel to re-sync its inputs after remote storage writes.
  ns.onConfigChange = null;

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    let touched = false;
    for (const key of Object.keys(changes)) {
      if (key in DEFAULTS) {
        ns.config[key] = changes[key].newValue;
        touched = true;
      }
    }
    if (touched && ns.onConfigChange) ns.onConfigChange(ns.config);
  });

  ns.DEFAULTS = DEFAULTS;
})();
