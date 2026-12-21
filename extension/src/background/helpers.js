// Cross-cutting bits for the background scrapers: scraped-text cleanup and
// storage caches with a freshness window, so each store module stays focused
// on its own site.

const ENTITIES = [
  [/&amp;/g, '&'],
  [/&lt;/g, '<'],
  [/&gt;/g, '>'],
  [/&quot;/g, '"'],
  [/&#39;/g, "'"],
];

// Strip tags and common entities from scraped markup. The `nbsp` option also
// collapses non-breaking spaces — FAB copy wants them gone, Unity copy keeps
// them as-is.
export const stripMarkup = (markup, { nbsp = false } = {}) => {
  let text = (markup || '').replace(/<[^>]+>/g, '');
  for (const [pattern, char] of ENTITIES) {
    text = text.replace(pattern, char);
  }
  text = text.replace(/&#(x[0-9a-f]+|\d+);/gi, (_, code) =>
    String.fromCodePoint(code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : Number(code)));
  if (nbsp) text = text.replace(/&nbsp;/g, ' ');
  return text.trim();
};

// Reads a cached entry; returns null when missing, older than the feature's
// TTL, or rejected by its own validity check.
export const readCache = async (key, { ttlMs, isValid = () => true } = {}) => {
  try {
    const entry = (await chrome.storage.local.get(key))[key];
    if (!entry || !entry.fetchedAt || Date.now() - entry.fetchedAt >= ttlMs) return null;
    return isValid(entry) ? entry : null;
  } catch {
    return null; // storage can fail transiently in a cold service worker
  }
};

// Best-effort cache write; a miss only means the next call re-fetches.
export const writeCache = async (key, value) => {
  try {
    await chrome.storage.local.set({ [key]: value });
  } catch {
    /* ignore */
  }
};

// ── Lifetime counters ──────────────────────────────────────────────────
// The visible claim history is capped, so background claims also bump an
// incremental store. Same shape and key as the content-side writer in
// claim-history.js; read-modify-write calls are serialized through a
// promise chain so concurrent claims cannot drop increments.
export const STATS_KEY = 'euStats';
export const CLAIM_HISTORY_KEY = 'euClaimHistory';
export const MAX_HISTORY_ENTRIES = 500;
export const KNOWN_SOURCES = ['fab', 'unity', 'superhive'];

const isCurrencyCode = (code) =>
  typeof code === 'string' && code.length === 3 && code === code.toUpperCase();

const emptySourceStats = () => ({ count: 0, savings: {} });

const emptyStats = () => {
  const stats = {
    v: 1,
    total: { count: 0, savings: { USD: 0 } },
    bySource: {},
    updatedAt: Date.now(),
  };
  for (const source of KNOWN_SOURCES) stats.bySource[source] = emptySourceStats();
  return stats;
};

const normalizeStats = (stored) => {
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
};

const normalizePrice = (price) => {
  if (!price || typeof price !== 'object') return null;
  if (!Number.isFinite(price.amount) || price.amount <= 0) return null;
  return {
    amount: Math.round(price.amount * 100) / 100,
    currency: isCurrencyCode(price.currency) ? price.currency : 'USD',
  };
};

let statsChain = Promise.resolve();
let recordChain = Promise.resolve();

// Record one claim: appends a capped, newest-first history entry (skipped
// when the same id is already present) and always bumps the lifetime
// counters. Resolves true when a history entry was appended.
export const recordClaimed = async (
  { id, name, source, url, price, license = null, account = null },
  { dedupeById = true } = {},
) => {
  const normalizedAccount =
    account && typeof account.name === 'string' && account.name.trim()
      ? { site: account.site || source || 'unknown', name: account.name.trim() }
      : null;

  const record = {
    id: id || null,
    name: name || 'Unknown Asset',
    source: source || 'unknown',
    url: url || null,
    claimedAt: Date.now(),
    license: license || null,
    price: normalizePrice(price),
    account: normalizedAccount,
  };

  const run = async () => {
    try {
      const stored = await chrome.storage.local.get({ [CLAIM_HISTORY_KEY]: [] });
      const history = Array.isArray(stored[CLAIM_HISTORY_KEY]) ? stored[CLAIM_HISTORY_KEY] : [];
      const duplicate = dedupeById && record.id && history.some((e) => e && e.id === record.id);
      if (duplicate) return false; // a content-side claim already counted this

      history.unshift(record);
      await chrome.storage.local.set({
        [CLAIM_HISTORY_KEY]: history.slice(0, MAX_HISTORY_ENTRIES),
      });

      const statsStored = await chrome.storage.local.get(STATS_KEY);
      const stats = normalizeStats(statsStored[STATS_KEY]);
      stats.total.count += 1;
      const bucket = stats.bySource[record.source] || emptySourceStats();
      bucket.count += 1;
      stats.bySource[record.source] = bucket;
      if (record.price) {
        stats.total.savings[record.price.currency] =
          (stats.total.savings[record.price.currency] || 0) + record.price.amount;
        bucket.savings[record.price.currency] =
          (bucket.savings[record.price.currency] || 0) + record.price.amount;
      }
      stats.updatedAt = Date.now();
      await chrome.storage.local.set({ [STATS_KEY]: stats });
      return true;
    } catch {
      return false; // storage can fail transiently in a cold service worker
    }
  };

  recordChain = recordChain.then(run, run);
  return recordChain;
};

// Standalone stats bump for callers that only need the counters (serialized
// against itself; kept separate from recordClaimed's storage work).
export const bumpClaimStats = async (source, price) => {
  const run = async () => {
    try {
      const stored = await chrome.storage.local.get(STATS_KEY);
      const stats = normalizeStats(stored[STATS_KEY]);
      stats.total.count += 1;
      const bucket = stats.bySource[source] || emptySourceStats();
      bucket.count += 1;
      stats.bySource[source] = bucket;
      const norm = normalizePrice(price);
      if (norm) {
        stats.total.savings[norm.currency] =
          (stats.total.savings[norm.currency] || 0) + norm.amount;
        bucket.savings[norm.currency] =
          (bucket.savings[norm.currency] || 0) + norm.amount;
      }
      stats.updatedAt = Date.now();
      await chrome.storage.local.set({ [STATS_KEY]: stats });
    } catch {
      /* ignore */
    }
  };
  statsChain = statsChain.then(run, run);
  return statsChain;
};
