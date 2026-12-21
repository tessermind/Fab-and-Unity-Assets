(function () {
  'use strict';
  const ns = window.__euGrabber;
  if (!ns) return;

  const { utils, state } = ns;
  // Translation wrapper with graceful fallback while i18n is still loading.
  const t = (...args) => (ns.i18n && ns.i18n.t ? ns.i18n.t(...args) : args[0]);

  let keepAliveTimer = null;

  // Marketplace → completion summary i18n key. The claim-style summary is
  // the default; Superhive words its result as "added to cart" instead.
  const SUMMARY_KEYS = { superhive: 'controller_superhive_summary' };
  const summaryKey = (site) => SUMMARY_KEYS[site] || 'controller_summary';

  function notifyServiceWorker(type, data) {
    try {
      const message = Object.assign({ type }, data || {});
      chrome.runtime.sendMessage(message, () => {
        void chrome.runtime.lastError; // worker may be asleep; swallow the error
      });
    } catch {
      /* extension context gone */
    }
  }

  // Long claim batches can outlive the service worker's idle window.
  function startKeepAlive() {
    stopKeepAlive();
    keepAliveTimer = setInterval(() => notifyServiceWorker('KEEP_ALIVE'), 25000);
  }

  function stopKeepAlive() {
    if (keepAliveTimer) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }
  }

  // processAssetsFn is the marketplace-specific claim loop; all bookkeeping
  // (status text, counters, service-worker notifications) lives here.
  async function start(site, processAssetsFn) {
    if (state.isRunning) {
      utils.log('Already running.', 'warn');
      return;
    }

    state.isRunning = true;
    state.shouldStop = false;
    state.hasError = false;
    state.currentSite = site;
    state.statusText = t('controller_scanning');
    state.assetsClaimed = 0;
    state.assetsFailed = 0;
    state.assetsSkipped = 0;
    utils.log('Starting auto-grab on ' + site + '...');

    notifyServiceWorker('PROCESSING_STARTED', { site });
    startKeepAlive();

    try {
      await processAssetsFn();

      if (!state.shouldStop) {
        const summary = t(
          summaryKey(site),
          String(state.assetsClaimed),
          String(state.assetsSkipped),
          String(state.assetsFailed),
          String(state.assetsTotal),
        );
        state.statusText = t('controller_done_summary', summary);
        notifyServiceWorker('PROCESSING_COMPLETE', {
          site,
          summary,
          claimed: state.assetsClaimed,
          skipped: state.assetsSkipped,
          failed: state.assetsFailed,
          total: state.assetsTotal,
        });
      } else {
        notifyServiceWorker('PROCESSING_STOPPED', { site });
      }
    } catch (err) {
      utils.log('Auto-grab error: ' + err.message, 'error');
      state.statusText = t('controller_error');
      state.hasError = true;
      state.addLog('Error: ' + err.message, 'error');
      notifyServiceWorker('PROCESSING_ERROR', { site, error: err.message });
    } finally {
      state.isRunning = false;
      stopKeepAlive();
      // A run that ended without touching the status line still deserves closure.
      if (state.statusText === t('controller_scanning')) {
        state.statusText = t('controller_done');
      }
    }
  }

  function stop() {
    if (!state.isRunning) return;
    state.shouldStop = true;
    state.statusText = t('controller_stopping');
    utils.log('Stopping auto-grab...');
  }

  // The "Auto start" setting: one run per page load, once the first free cards show up.
  let autoStarted = false;
  function autoStart() {
    if (autoStarted || !ns.config.autoStart || !ns.assetProcessor) return;
    autoStarted = true;
    setTimeout(() => start(state.currentSite, ns.assetProcessor.processAllAssets), 1500);
  }

  ns.controller = { start, stop, autoStart };
})();
