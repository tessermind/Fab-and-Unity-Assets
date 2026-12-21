/**
 * Unity Asset Store owned-library sync.
 *
 * Walks the My Assets GraphQL endpoint page by page and upserts every owned
 * listing into the library index.
 *
 * Transport: relay-only. The Unity GraphQL endpoint is gated by a _csrf
 * cookie domain-locked to assetstore.unity.com, so the extension origin
 * cannot mint a valid request itself. Every fetch goes through the content
 * script on an open assetstore.unity.com tab, which is unambiguously
 * same-origin and cookie'd.
 *
 * Companion of fab-library-sync.js, but Unity's page/pageSize pagination
 * replaces the cursor model, with a page-size fallback (100 → 50 → 25)
 * because the upstream occasionally rejects large pages.
 */

import { bulkUpsert, markMissingStale, hasUids, setMeta } from './library-db.js';

const UNITY_ORIGIN = 'https://assetstore.unity.com';
const JOB_KEY = 'unityLibrarySyncJob';

const PAGE_SIZE_DEFAULT = 100;
const PAGE_SIZE_FALLBACK = [50, 25];
const SORT_PURCHASED_DESC = 7; // Unity My Assets sort enum
const PAGE_DELAY_MS = 120;
const MAX_RETRIES = 4;
const MAX_PAGES = 3000;
// Incremental mode: consecutive fully-known pages before we stop walking.
const KNOWN_PAGE_STOP = 2;

let inFlight = false;
let cancelRequested = false;

const nap = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function isSyncRunning() { return inFlight; }
export function cancelUnityLibrarySync() { cancelRequested = true; }

export async function getSyncJob() {
  const stored = await chrome.storage.local.get(JOB_KEY);
  return stored[JOB_KEY] || null;
}

async function persistJob(job) {
  await chrome.storage.local.set({ [JOB_KEY]: job });
  return job;
}

/** GraphQL document for one My Assets page. */
function buildQuery(page, size) {
  return 'query { searchMyAssets(page: ' + page +
    ', pageSize: ' + size +
    ', q: [], tagging: [], assignFrom: [], ids: [], sortBy: ' + SORT_PURCHASED_DESC + ')' +
    ' { total results { id grantTime tagging assignFrom' +
    ' product { id name state downloadSize' +
    ' mainImage { icon75 icon }' +
    ' publisher { id name }' +
    ' currentVersion { name publishedDate }' +
    ' } } } }';
}

/** Flat library row from one raw GraphQL result, plus index fields. */
export function normalizeRow(row) {
  const product = row.product || {};
  const grantTime = row.grantTime || '';
  const currentVersion = product.currentVersion || {};
  const publishedDate = currentVersion.publishedDate || '';
  const mainImage = product.mainImage || {};
  const publisher = product.publisher || {};

  const rawId = product.id || row.id || null;
  const parsedGrant = grantTime ? Date.parse(grantTime) : NaN;
  const acquiredAt = Number.isFinite(parsedGrant) ? parsedGrant : null;
  const parsedUpdate = publishedDate ? Date.parse(publishedDate) : NaN;

  return {
    uid: 'unity:' + rawId,
    id: String(rawId == null ? '' : rawId),
    source: 'unity',
    title: product.name || '(untitled)',
    seller: publisher.name || '',
    state: product.state || '',
    size: Number(product.downloadSize) || 0,
    icon: mainImage.icon75 || mainImage.icon || '',
    version: currentVersion.name || '',
    updated: Number.isFinite(parsedUpdate) ? parsedUpdate : null,
    labels: Array.isArray(row.tagging) ? row.tagging.slice() : [],
    // A real update (publisher shipped newer than your purchase) is a
    // filterable fact. We never fake it; missing dates simply don't qualify.
    outdated: !!(publishedDate && grantTime &&
      Number.isFinite(parsedUpdate) && Number.isFinite(parsedGrant) && parsedUpdate > parsedGrant),
    url: rawId ? UNITY_ORIGIN + '/packages/slug/' + rawId : '',
    img: mainImage.icon75 || mainImage.icon || '',
    acquiredAt,
    acquiredYear: acquiredAt ? new Date(acquiredAt).getFullYear() : null,
    // Never invent a date: an unknown date is a filterable fact, a fake one is a bug.
    dateSource: acquiredAt ? 'platform' : 'unknown'
  };
}

function httpFailure(status, retryAfterHeader) {
  const error = new Error('http_' + status);
  error.status = status;
  error.retryAfter = retryAfterHeader ? Number(retryAfterHeader) : null;
  return error;
}

async function locateUnityTab() {
  try {
    const tabs = await chrome.tabs.query({ url: 'https://assetstore.unity.com/*' });
    return tabs && tabs.length ? tabs[0] : null;
  } catch {
    return null;
  }
}

/**
 * Fetch one page through the assetstore.unity.com content script.
 *
 * The content script owns the _csrf cookie and the same-origin POST; we only
 * hand it the page index and current page size.
 */
async function grabViaTab(page, size) {
  const tab = await locateUnityTab();
  if (!tab) {
    const error = new Error('no_unity_tab');
    error.needsTab = true;
    throw error;
  }

  let relayed;
  try {
    relayed = await chrome.tabs.sendMessage(tab.id, {
      type: 'UNITY_LIBRARY_RELAY_FETCH',
      query: buildQuery(page, size)
    });
  } catch {
    const error = new Error('no_unity_tab');
    error.needsTab = true;
    throw error;
  }

  if (!relayed || !relayed.ok) {
    if (relayed && relayed.badPageSize) {
      const error = new Error('bad_page_size');
      error.badPageSize = true;
      throw error;
    }
    if (relayed && relayed.status) throw httpFailure(relayed.status, relayed.retryAfter);
    throw new Error((relayed && relayed.error) || 'relay_failed');
  }

  const payload = relayed.json;
  const batch = Array.isArray(payload) ? payload[0] : payload;
  if (batch && batch.errors && batch.errors.length) {
    throw new Error((batch.errors[0] && batch.errors[0].message) || 'graphql_error');
  }
  const searched = batch && batch.data && batch.data.searchMyAssets;
  if (!searched) throw new Error('unexpected_shape');
  return searched;
}

/** One page: bounded 429/5xx backoff plus page-size fallback on rejection. */
async function loadPage(page, size, onProgress) {
  let attempt = 0;
  let activeSize = size;

  for (;;) {
    try {
      return await grabViaTab(page, activeSize);
    } catch (error) {
      if (error.badPageSize) {
        const smaller = PAGE_SIZE_FALLBACK.find((candidate) => candidate < activeSize);
        if (!smaller) throw error;
        activeSize = smaller;
        onProgress({ note: 'page_size_fallback', size: activeSize });
        continue;
      }
      if (error.needsTab) throw error;

      const worthRetrying = error.status === 429 || (error.status >= 500 && error.status < 600);
      if (!worthRetrying || attempt >= MAX_RETRIES) throw error;

      const backoffMs = error.retryAfter
        ? error.retryAfter * 1000
        : Math.min(30000, 1000 * 2 ** attempt);
      attempt++;
      onProgress({ note: 'rate_limited', waitMs: backoffMs });
      await nap(backoffMs);
    }
  }
}

/**
 * @param {object}   opts
 * @param {boolean}  opts.full     full walk; otherwise stop early once pages are all known
 * @param {boolean}  opts.resume   continue from the stored page cursor
 * @param {function} opts.onProgress
 */
export async function startUnityLibrarySync(opts = {}) {
  if (inFlight) return { ok: false, error: 'already_running' };

  inFlight = true;
  cancelRequested = false;

  const onProgress = opts.onProgress || (() => {});
  const carried = await getSyncJob();
  const resuming = !!(opts.resume && carried && carried.status !== 'done' && (carried.page || 0) > 0);

  const job = {
    status: 'running',
    full: !!opts.full,
    startedAt: resuming ? carried.startedAt : Date.now(),
    syncId: resuming ? carried.syncId : String(Date.now()),
    page: resuming ? carried.page || 0 : 0,
    pageSize: resuming ? carried.pageSize || PAGE_SIZE_DEFAULT : PAGE_SIZE_DEFAULT,
    total: resuming ? carried.total || null : null,
    seen: resuming ? carried.seen || 0 : 0,
    inserted: resuming ? carried.inserted || 0 : 0,
    updated: resuming ? carried.updated || 0 : 0,
    error: null
  };

  let knownStreak = 0;
  let stoppedEarly = false;

  try {
    await persistJob(job);
    onProgress(job);

    while (job.page < MAX_PAGES) {
      if (cancelRequested) {
        job.status = 'cancelled';
        break;
      }

      const searched = await loadPage(job.page, job.pageSize, onProgress);
      job.total = searched.total != null ? searched.total : job.total;

      const listings = searched.results || [];
      const rows = listings.map(normalizeRow).filter((row) => row.id);

      if (rows.length) {
        if (!job.full) {
          const alreadyKnown = await hasUids(rows.map((row) => row.uid));
          knownStreak = alreadyKnown.size === rows.length ? knownStreak + 1 : 0;
        }
        const delta = await bulkUpsert(rows, job.syncId);
        job.inserted += delta.inserted;
        job.updated += delta.updated;
        job.seen += rows.length;
      }

      job.page++;
      await persistJob(job);
      onProgress(job);

      // Stop conditions: empty page, or we've walked every page the server reports.
      if (!listings.length) break;
      if (job.total != null && job.seen >= job.total) break;
      if (!job.full && knownStreak >= KNOWN_PAGE_STOP) {
        stoppedEarly = true;
        break;
      }
      await nap(PAGE_DELAY_MS);
    }

    if (job.status !== 'cancelled') {
      // Only a completed full walk may declare what disappeared from the library.
      if (job.full && !stoppedEarly) {
        job.flaggedStale = await markMissingStale('unity', job.syncId);
      }
      job.status = 'done';
      job.finishedAt = Date.now();
      await setMeta('unity:lastSyncedAt', job.finishedAt);
      console.info('[Fab and Unity Assets] Unity library sync done:', job.page, 'pages,', job.inserted, 'new,', job.updated, 'updated');
    }

    await persistJob(job);
    onProgress(job);
    return { ok: true, job };
  } catch (error) {
    job.status = 'error';
    job.error = error.needsTab ? 'no_unity_tab' : (error.message || 'sync_failed');
    console.warn('[Fab and Unity Assets] Unity library sync failed:', job.error);
    await persistJob(job); // page survives, so Resume picks up here
    onProgress(job);
    return { ok: false, error: job.error, job };
  } finally {
    inFlight = false;
  }
}
