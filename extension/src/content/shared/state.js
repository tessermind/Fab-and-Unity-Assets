(function () {
  'use strict';
  const ns = (window.__euGrabber ??= {});

  // Single mutable run-state shared by every content-script module.
  ns.state = {
    isRunning: false,
    shouldStop: false,
    currentSite: null,
    assetsFound: [],
    assetsClaimed: 0,
    assetsFailed: 0,
    assetsSkipped: 0,
    assetsTotal: 0,
    statusText: '',
    hasError: false,
    expanded: false,
    logs: [],

    // Clears per-run counters; site choice, panel state and logs persist.
    reset() {
      this.isRunning = false;
      this.shouldStop = false;
      this.assetsFound = [];
      this.assetsClaimed = 0;
      this.assetsFailed = 0;
      this.assetsSkipped = 0;
      this.assetsTotal = 0;
      this.statusText = '';
      this.hasError = false;
    },

    addLog(message, type = 'info') {
      this.logs.push({ message, type, timestamp: Date.now() });
      if (this.logs.length > 100) this.logs.shift();
    },
  };
})();
