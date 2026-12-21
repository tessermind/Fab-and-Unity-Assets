(function () {
  'use strict';
  const ns = window.__euGrabber;
  if (!ns) return;
  const LOG = '[Fab and Unity Assets]';

  // Storage keys and cap are user-visible continuity — keep exactly.
  const STORAGE_KEY = 'euClaimHistory';
  const STATS_KEY = 'euStats';
  const ACCOUNTS_KEY = 'euAccounts';
  const MAX_ENTRIES = 500;
  const ACCOUNT_STALE_MS = 24 * 60 * 60 * 1000;

  // Unknown sources still get counted, just not in a named bucket.
  const KNOWN_SOURCES = ['fab', 'unity', 'superhive'];

  let history = [];
  let loaded = false;

  const contextGone = (err) =>
    Boolean(err && err.message && err.message.includes('Extension context invalidated'));

  async function loadHistory() {
    if (loaded) return history;
    try {
      if (!chrome.runtime || !chrome.runtime.id) return history;
      const stored = await chrome.storage.local.get({ [STORAGE_KEY]: [] });
      history = stored[STORAGE_KEY] || [];
    } catch (err) {
      if (contextGone(err)) return history;
      console.warn(LOG, 'Could not load claim history:', err.message);
      history = [];
    }
    loaded = true;
    return history;
  }

  async function saveHistory() {
    try {
      if (!chrome.runtime || !chrome.runtime.id) return;
      await chrome.storage.local.set({ [STORAGE_KEY]: history });
    } catch (err) {
      if (contextGone(err)) return;
      console.warn(LOG, 'Could not save claim history:', err.message);
    }
  }

  // ── Lifetime counters ────────────────────────────────────────────────
  // The visible history is capped, so totals must be written as increments
  // next to each record. Read-modify-write is serialized through a promise
  // chain: concurrent claims would otherwise drop increments.
  const emptySourceStats = () => ({ count: 0, savings: {} });

  function emptyStats() {
    const stats = {
      v: 1,
      total: { count: 0, savings: { USD: 0 } },
      bySource: {},
      updatedAt: Date.now(),
    };
    for (const source of KNOWN_SOURCES) stats.bySource[source] = emptySourceStats();
    return stats;
  }

  const isCurrencyCode = (code) =>
    typeof code === 'string' && code.length === 3 && code === code.toUpperCase();

  function normalizeStats(stored) {
    const stats = emptyStats();
    if (!stored || typeof stored !== 'object') return stats;

    const total = stored.total;
    if (total && typeof total === 'object' && Number.isFinite(total.count)) {
      stats.total.count = Math.max(0, Math.floor(total.count));
    }
    if (total && total.savings && typeof total.savings === 'object') {
      for (const [code, amount] of Object.entries(total.savings)) {
        if (isCurrencyCode(code) && Number.isFinite(amount)) {
          stats.total.savings[code] = amount;
        }
      }
    }
    if (!Number.isFinite(stats.total.savings.USD)) stats.total.savings.USD = 0;

    if (stored.bySource && typeof stored.bySource === 'object') {
      for (const source of Object.keys(stored.bySource)) {
        const entry = stored.bySource[source];
        if (!entry || typeof entry !== 'object') continue;
        const bucket = stats.bySource[source] || emptySourceStats();
        if (Number.isFinite(entry.count)) bucket.count = Math.max(0, Math.floor(entry.count));
        if (entry.savings && typeof entry.savings === 'object') {
          for (const [code, amount] of Object.entries(entry.savings)) {
            if (isCurrencyCode(code) && Number.isFinite(amount)) {
              bucket.savings[code] = amount;
            }
          }
        }
        stats.bySource[source] = bucket;
      }
    }

    if (Number.isFinite(stored.updatedAt)) stats.updatedAt = stored.updatedAt;
    return stats;
  }

  let statsChain = Promise.resolve();

  function applyClaimToStats(stats, source, price) {
    stats.total.count += 1;
    const bucket = stats.bySource[source] || emptySourceStats();
    bucket.count += 1;
    stats.bySource[source] = bucket;

    if (price && Number.isFinite(price.amount) && price.amount > 0) {
      const code = isCurrencyCode(price.currency) ? price.currency : 'USD';
      stats.total.savings[code] = (stats.total.savings[code] || 0) + price.amount;
      bucket.savings[code] = (bucket.savings[code] || 0) + price.amount;
    }

    stats.updatedAt = Date.now();
    return stats;
  }

  function writeStatsDelta(source, price) {
    const run = async () => {
      try {
        if (!chrome.runtime || !chrome.runtime.id) return;
        const stored = (await chrome.storage.local.get(STATS_KEY))[STATS_KEY];
        const stats = applyClaimToStats(normalizeStats(stored), source, price);
        await chrome.storage.local.set({ [STATS_KEY]: stats });
      } catch (err) {
        if (contextGone(err)) return;
        console.warn(LOG, 'Could not update lifetime stats:', err.message);
      }
    };
    statsChain = statsChain.then(run, run);
    return statsChain;
  }

  // ── Signed-in identity per site ─────────────────────────────────────
  let accounts = null;

  function emptyAccounts() {
    const identities = {};
    for (const source of KNOWN_SOURCES) identities[source] = { name: null, checkedAt: 0 };
    return identities;
  }

  async function loadAccounts() {
    if (accounts) return accounts;
    try {
      if (!chrome.runtime || !chrome.runtime.id) return emptyAccounts();
      const stored = (await chrome.storage.local.get(ACCOUNTS_KEY))[ACCOUNTS_KEY];
      accounts = emptyAccounts();
      if (stored && typeof stored === 'object') {
        for (const source of KNOWN_SOURCES) {
          const entry = stored[source];
          if (!entry || typeof entry !== 'object') continue;
          accounts[source] = {
            name: typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : null,
            checkedAt: Number.isFinite(entry.checkedAt) ? entry.checkedAt : 0,
          };
        }
      }
      return accounts;
    } catch (err) {
      if (!contextGone(err)) {
        console.warn(LOG, 'Could not load account identities:', err.message);
      }
      return emptyAccounts();
    }
  }

  // Sites report what they detected; storage is only rewritten when the name
  // actually changed or the cached check is older than a day.
  async function setAccount(source, name) {
    if (!KNOWN_SOURCES.includes(source)) return;
    if (name != null && (typeof name !== 'string' || !name.trim())) return;

    const current = await loadAccounts();
    const entry = current[source];
    const changed = entry.name !== (name || null);
    const stale = Date.now() - entry.checkedAt >= ACCOUNT_STALE_MS;
    if (!changed && !stale) return;

    current[source] = { name: name || null, checkedAt: Date.now() };
    try {
      if (!chrome.runtime || !chrome.runtime.id) return;
      await chrome.storage.local.set({ [ACCOUNTS_KEY]: current });
    } catch (err) {
      if (!contextGone(err)) {
        console.warn(LOG, 'Could not save account identities:', err.message);
      }
    }
  }

  function normalizePrice(price) {
    if (!price || typeof price !== 'object') return null;
    if (!Number.isFinite(price.amount) || price.amount <= 0) return null;
    return {
      amount: Math.round(price.amount * 100) / 100,
      currency: isCurrencyCode(price.currency) ? price.currency : 'USD',
    };
  }

  // ── Price text → { amount, currency } ───────────────────────────────
  // Shared by the site scanners so a strikethrough "was" price is read the
  // same way everywhere: symbol or ISO code decides the currency, plain
  // digits default to USD.
  const CURRENCY_SYMBOLS = [
    ['$', 'USD'], ['€', 'EUR'], ['£', 'GBP'], ['¥', 'JPY'], ['₽', 'RUB'],
    ['₹', 'INR'], ['₩', 'KRW'], ['kr', 'SEK'], ['zł', 'PLN'], ['₴', 'UAH'],
  ];
  const CURRENCY_CODES = [
    ['USD', 'USD'], ['EUR', 'EUR'], ['GBP', 'GBP'], ['JPY', 'JPY'],
    ['RUB', 'RUB'], ['INR', 'INR'], ['KRW', 'KRW'], ['UAH', 'UAH'],
    ['SEK', 'SEK'], ['PLN', 'PLN'], ['CAD', 'CAD'], ['AUD', 'AUD'],
    ['CHF', 'CHF'],
  ];

  function currencyFromText(text) {
    const upper = text.toUpperCase();
    for (const [token, code] of CURRENCY_CODES) {
      if (upper.includes(token)) return code;
    }
    for (const [symbol, code] of CURRENCY_SYMBOLS) {
      if (text.includes(symbol)) return code;
    }
    return 'USD';
  }

  function parsePrice(text) {
    if (!text) return null;
    const raw = String(text);

    // "1.234,56" (European) and "1,234.56" (US) both carry two separators;
    // whichever comes last is the decimal one.
    const grouped = raw.match(/(\d{1,3}(?:[.,\u00a0]\d{3})+)(?:([.,])(\d{1,2}))?/);
    const decimal = raw.match(/(\d+)([.,])(\d{1,2})\b/);

    let amount = null;
    if (grouped) {
      const digits = grouped[1].replace(/[.,\u00a0]/g, '');
      const frac = grouped[2] ? `.${grouped[3] || ''}` : '';
      amount = Number(`${digits}${frac}`);
    } else if (decimal) {
      amount = Number(`${decimal[1]}.${decimal[3]}`);
    } else {
      const whole = raw.match(/\d+/);
      if (whole) amount = Number(whole[0]);
    }

    if (!Number.isFinite(amount) || amount <= 0) return null;
    return { amount: Math.round(amount * 100) / 100, currency: currencyFromText(raw) };
  }

  // Newest first. The lifetime counters always move; the stored list is
  // silently skipped while the history setting is off.
  //
  // entry: { id, name, source, url, license, price: {amount, currency},
  //          account: {site, name} } — price and account optional.
  async function addClaim(entry) {
    await loadHistory();

    const source = entry.source || (ns.state.currentSite || 'unknown');
    const price = normalizePrice(entry.price);

    let account = null;
    if (entry.account && typeof entry.account.name === 'string' && entry.account.name.trim()) {
      account = { site: entry.account.site || source, name: entry.account.name.trim() };
    } else {
      const identities = await loadAccounts();
      const known = identities[source];
      if (known && known.name) account = { site: source, name: known.name };
    }

    const record = {
      id: entry.id || null,
      name: entry.name || 'Unknown Asset',
      source,
      url: entry.url || null,
      claimedAt: Date.now(),
      license: entry.license || null,
      price,
      account,
    };

    // Single stats writer for every content-side claim.
    await writeStatsDelta(source, price);

    if (!ns.config.claimHistoryEnabled) return record;

    history.unshift(record);
    if (history.length > MAX_ENTRIES) {
      history = history.slice(0, MAX_ENTRIES);
    }

    await saveHistory();
    return record;
  }

  async function clearHistory() {
    history = [];
    await saveHistory();
  }

  async function getHistory() {
    await loadHistory();
    return history;
  }

  async function getCumulativeStats() {
    try {
      if (!chrome.runtime || !chrome.runtime.id) return emptyStats();
      const stored = (await chrome.storage.local.get(STATS_KEY))[STATS_KEY];
      return normalizeStats(stored);
    } catch (err) {
      if (!contextGone(err)) {
        console.warn(LOG, 'Could not read lifetime stats:', err.message);
      }
      return emptyStats();
    }
  }

  async function getAccounts() {
    return loadAccounts();
  }

  function getStats(entries) {
    const stats = { total: 0, fab: 0, unity: 0 };
    for (const entry of entries) {
      stats.total++;
      if (entry.source === 'fab') stats.fab++;
      else if (entry.source === 'unity') stats.unity++;
    }
    return stats;
  }

  ns.claimHistory = {
    addClaim,
    clearHistory,
    getHistory,
    getStats,
    getCumulativeStats,
    getAccounts,
    setAccount,
    parsePrice,
  };
})();
