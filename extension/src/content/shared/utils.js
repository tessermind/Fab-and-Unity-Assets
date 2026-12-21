(function () {
  'use strict';
  const ns = (window.__euGrabber ??= {});
  const LOG = '[Fab and Unity Assets]';

  // Dev-only log switch; storage key stays so existing toggles survive.
  const VERBOSE_KEY = 'euVerboseLogs';

  let verbose = false;
  try {
    verbose = localStorage.getItem(VERBOSE_KEY) === '1';
  } catch {
    /* private browsing blocks localStorage */
  }

  function isVerbose() {
    return verbose;
  }

  function setVerbose(on) {
    verbose = !!on;
    try {
      if (verbose) localStorage.setItem(VERBOSE_KEY, '1');
      else localStorage.removeItem(VERBOSE_KEY);
    } catch {
      /* private browsing blocks localStorage */
    }
    return verbose;
  }

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // Collapse repeated lines: a hot scan loop should print once, not 200 times.
  let lastText = null;
  let lastKind = null;
  let repeats = 0;

  function emit(kind, text) {
    if (kind === 'error') console.error(LOG, text);
    else if (kind === 'warn') console.warn(LOG, text);
    else console.log(LOG, text);
  }

  function flushRepeats() {
    if (repeats > 0 && lastText !== null) {
      emit(lastKind, `${lastText} (x${repeats + 1})`);
    }
    lastText = null;
    lastKind = null;
    repeats = 0;
  }

  function log(msg, type) {
    const text = String(msg);
    const kind = type || 'log';
    if (text === lastText && kind === lastKind) {
      repeats++;
      return;
    }
    flushRepeats();
    lastText = text;
    lastKind = kind;
    emit(kind, text);
  }

  // Diagnostics; silent unless the verbose switch is on.
  function debug(msg, type) {
    if (!verbose) return;
    log(msg, type);
  }

  function safeClick(el, label) {
    if (!el) {
      log('[safeClick] No element provided' + (label ? ' for ' + label : ''), 'warn');
      return false;
    }
    // Instant scroll: smooth animation is pure latency during batch claims.
    el.scrollIntoView({ behavior: 'auto', block: 'center' });
    el.click();
    return true;
  }

  // Waits for one node; rejects on timeout because callers must handle it.
  function waitForElement(selector, timeout = 10000, root = document) {
    return new Promise((resolve, reject) => {
      const scan = () => root.querySelector(selector);
      const hit = scan();
      if (hit) return resolve(hit);

      const observer = new MutationObserver(() => {
        const el = scan();
        if (!el) return;
        observer.disconnect();
        clearTimeout(timer);
        resolve(el);
      });
      observer.observe(root.body || root, { childList: true, subtree: true });

      const timer = setTimeout(() => {
        observer.disconnect();
        reject(new Error(`Element "${selector}" not found within ${timeout}ms`));
      }, timeout);
    });
  }

  // Waits for the first batch of nodes; empty array on timeout is a valid answer.
  function waitForElements(selector, timeout = 10000, root = document) {
    return new Promise((resolve) => {
      const scan = () => Array.from(root.querySelectorAll(selector));
      const hit = scan();
      if (hit.length) return resolve(hit);

      const observer = new MutationObserver(() => {
        const els = scan();
        if (!els.length) return;
        observer.disconnect();
        clearTimeout(timer);
        resolve(els);
      });
      observer.observe(root.body || root, { childList: true, subtree: true });

      const timer = setTimeout(() => {
        observer.disconnect();
        resolve([]);
      }, timeout);
    });
  }

  async function retryWithBackoff(fn, maxRetries = 2, baseDelay = 2000) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        if (attempt >= maxRetries) throw err;
        const delay = baseDelay * 2 ** attempt;
        log(`Retry ${attempt + 1}/${maxRetries} after ${delay}ms: ${err.message}`, 'warn');
        await wait(delay);
      }
    }
  }

  // Polls a predicate; resolves with its truthy return value.
  function waitForCondition(fn, timeoutMs, intervalMs = 100) {
    return new Promise((resolve, reject) => {
      const first = fn();
      if (first) return resolve(first);

      let elapsed = 0;
      const timer = setInterval(() => {
        elapsed += intervalMs;
        const result = fn();
        if (result) {
          clearInterval(timer);
          resolve(result);
        } else if (elapsed >= timeoutMs) {
          clearInterval(timer);
          reject(new Error(`waitForCondition timed out after ${timeoutMs}ms`));
        }
      }, intervalMs);
    });
  }

  // fab.com serves localized paths (/de/library, /tr/search); strip the
  // prefix first so the page-type checks below cannot be bypassed.
  const SITE_LANGS = [
    'en', 'de', 'es', 'fr', 'it', 'ru', 'tr', 'ja', 'ko', 'pl', 'pt', 'nl',
    'ar', 'th', 'zh-CN', 'zh-Hans', 'zh-Hant', 'pt-BR', 'es-MX',
  ];

  // fab.com pages that never carry claimable catalog cards. Seller and
  // publisher profiles stay catalog: their grids do hold claimable cards.
  const NON_CATALOG_PATH =
    /^\/(library|cart|checkout|orders?|downloads?|purchases?|account|settings|profile|messages|notifications|studio|dashboard|legal|help|support|about|careers|blog)(\/|$)/i;
  const PRODUCT_PATH = /^\/listings\/[a-f0-9-]+$/i;

  function catalogPath() {
    const raw = window.location.pathname || '/';
    for (const lang of SITE_LANGS) {
      const prefix = '/' + lang;
      if (raw === prefix) return '/';
      if (raw.startsWith(prefix + '/')) return raw.slice(prefix.length) || '/';
    }
    return raw;
  }

  function isCatalogPage() {
    const path = catalogPath();
    return !PRODUCT_PATH.test(path) && !NON_CATALOG_PATH.test(path);
  }

  function debounce(fn, ms) {
    let timer;
    return function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), ms);
    };
  }

  // FAB prints the price in the UI language, e.g. "Бесплатно*" on a Russian browser.
  const FREE_LABELS = new Set([
    'free', 'бесплатно', 'kostenlos', 'gratis', 'gratuit', 'gratuito', 'grátis',
    'ücretsiz', '無料', '무료', 'bezpłatnie', 'darmowe', 'مجاني', 'ฟรี', '免费', '免費',
  ]);

  function isFreeLabel(text) {
    const word = String(text || '').replace(/[*\s]+$/u, '').trim().toLowerCase();
    return FREE_LABELS.has(word);
  }

  // Content scripts live in an isolated world, so patching history.pushState
  // never sees the site's own calls. Watch the URL instead: the Navigation API
  // where Chrome has it, a one-second poll otherwise.
  function onUrlChange(callback) {
    let last = location.href;
    const check = () => {
      if (location.href === last) return;
      last = location.href;
      callback(last);
    };
    if (window.navigation && window.navigation.addEventListener) {
      window.navigation.addEventListener('navigatesuccess', check);
    } else {
      setInterval(check, 1000);
    }
    window.addEventListener('popstate', check);
  }

  ns.utils = {
    wait,
    onUrlChange,
    isFreeLabel,
    log,
    debug,
    isVerbose,
    setVerbose,
    safeClick,
    waitForElement,
    waitForElements,
    retryWithBackoff,
    waitForCondition,
    isCatalogPage,
    catalogPath,
    debounce,
  };
})();
