// Shared by the background scrapers: scraped-text cleanup and storage caches
// with a freshness window.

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
