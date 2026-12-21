/**
 * FAB owned-library sync.
 *
 * Walks /i/library/search?sort_by=-createdAt&source=acquired page by page and
 * upserts every owned listing into the library index.
 *
 * Transport: the extension origin holds host permission for www.fab.com, so a
 * direct credentialed fetch usually works. If FAB's session cookie is not
 * attached (SameSite), the API answers with a login redirect / non-JSON body;
 * we then relay the same request through the content script on an open fab.com
 * tab, which is unambiguously same-origin.
 */

import { bulkUpsert, markMissingStale, hasUids, setMeta } from './library-db.js';

const FAB_ORIGIN = 'https://www.fab.com';
const FIRST_PAGE_PATH = '/i/library/search?sort_by=-createdAt&source=acquired';
const JOB_KEY = 'fabLibrarySyncJob';

const PAGE_DELAY_MS = 120;
const MAX_RETRIES = 4;
const MAX_PAGES = 3000;
// Incremental mode: consecutive fully-known pages before we stop walking.
const KNOWN_PAGE_STOP = 2;

let inFlight = false;
let cancelRequested = false;

const nap = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function isSyncRunning() { return inFlight; }
export function cancelFabLibrarySync() { cancelRequested = true; }

export async function getSyncJob() {
  const stored = await chrome.storage.local.get(JOB_KEY);
  return stored[JOB_KEY] || null;
}

async function persistJob(job) {
  await chrome.storage.local.set({ [JOB_KEY]: job });
  return job;
}

/** Flat library row from one raw API listing, plus index fields. */
export function normalizeRow(row) {
  const listing = row.listing || {};
  const thumbnail = (listing.thumbnails && listing.thumbnails[0]) || {};
  const imageVariants = thumbnail.images || [];
  const chosenImage = imageVariants.find((img) => img.width >= 320) || imageVariants[0] || {};
  const formats = listing.assetFormats || [];
  const uid = listing.uid || row.uid || null;
  const parsedGrant = row.createdAt ? Date.parse(row.createdAt) : NaN;
  const acquiredAt = Number.isFinite(parsedGrant) ? parsedGrant : null;

  return {
    uid: 'fab:' + uid,
    id: uid,
    source: 'fab',
    title: listing.title || '(untitled)',
    seller: (listing.publisher && listing.publisher.sellerName) || '',
    type: listing.listingType || '',
    formats: formats
      .map((format) => format.assetFormatType && format.assetFormatType.name)
      .filter(Boolean),
    engines: [...new Set(
      formats.flatMap(
        (format) =>
          (format.technicalSpecs && format.technicalSpecs.unrealEngineEngineVersions) || []
      )
    )],
    mature: !!listing.isMature,
    url: uid ? FAB_ORIGIN + '/listings/' + uid : '',
    img: chosenImage.url || thumbnail.mediaUrl || '',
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

async function grabDirect(path) {
  const response = await fetch(FAB_ORIGIN + path, {
    credentials: 'include',
    headers: { Accept: 'application/json' }
  });
  if (!response.ok) throw httpFailure(response.status, response.headers.get('Retry-After'));

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('json')) {
    const error = new Error('not_authenticated');
    error.auth = true;
    throw error;
  }
  return response.json();
}

async function locateFabTab() {
  try {
    const tabs = await chrome.tabs.query({ url: 'https://www.fab.com/*' });
    return tabs && tabs.length ? tabs[0] : null;
  } catch {
    return null;
  }
}

async function grabViaTab(path) {
  const tab = await locateFabTab();
  if (!tab) {
    const error = new Error('no_fab_tab');
    error.needsTab = true;
    throw error;
  }

  let relayed;
  try {
    relayed = await chrome.tabs.sendMessage(tab.id, {
      type: 'FAB_LIBRARY_RELAY_FETCH',
      path
    });
  } catch {
    const error = new Error('no_fab_tab');
    error.needsTab = true;
    throw error;
  }

  if (!relayed || !relayed.ok) {
    if (relayed && relayed.status) throw httpFailure(relayed.status, relayed.retryAfter);
    throw new Error((relayed && relayed.error) || 'relay_failed');
  }
  return relayed.json;
}

/** One page: transport fallback (direct → relay) plus bounded 429/5xx backoff. */
async function loadPage(path, ctx) {
  let attempt = 0;

  for (;;) {
    try {
      return ctx.mode === 'relay' ? await grabViaTab(path) : await grabDirect(path);
    } catch (error) {
      const rejectedAuth = error.auth || error.status === 401 || error.status === 403;
      if (rejectedAuth && ctx.mode === 'direct') {
        ctx.mode = 'relay';
        continue; // same page, better transport
      }
      if (error.needsTab) throw error;

      const worthRetrying = error.status === 429 || (error.status >= 500 && error.status < 600);
      if (!worthRetrying || attempt >= MAX_RETRIES) throw error;

      const backoffMs = error.retryAfter
        ? error.retryAfter * 1000
        : Math.min(30000, 1000 * 2 ** attempt);
      attempt++;
      ctx.onProgress({ note: 'rate_limited', waitMs: backoffMs });
      await nap(backoffMs);
    }
  }
}

/** Absolute next-page URL from the API → path on our own origin constant. */
function toLocalPath(nextUrl) {
  if (!nextUrl) return null;
  return nextUrl.replace(/^https?:\/\/[^/]+/, '');
}

/**
 * @param {object}   opts
 * @param {boolean}  opts.full     full walk; otherwise stop early once pages are all known
 * @param {boolean}  opts.resume   continue from the stored cursor
 * @param {function} opts.onProgress
 */
export async function startFabLibrarySync(opts = {}) {
  if (inFlight) return { ok: false, error: 'already_running' };

  inFlight = true;
  cancelRequested = false;

  const onProgress = opts.onProgress || (() => {});
  const carried = await getSyncJob();
  const resuming = !!(opts.resume && carried && carried.cursorPath);

  const job = {
    status: 'running',
    mode: 'direct',
    full: !!opts.full,
    startedAt: resuming ? carried.startedAt : Date.now(),
    syncId: resuming ? carried.syncId : String(Date.now()),
    cursorPath: resuming ? carried.cursorPath : FIRST_PAGE_PATH,
    pages: resuming ? carried.pages || 0 : 0,
    seen: resuming ? carried.seen || 0 : 0,
    inserted: resuming ? carried.inserted || 0 : 0,
    updated: resuming ? carried.updated || 0 : 0,
    error: null
  };

  const ctx = { mode: job.mode, onProgress };
  let knownStreak = 0;
  let stoppedEarly = false;

  try {
    await persistJob(job);
    onProgress(job);

    while (job.cursorPath && job.pages < MAX_PAGES) {
      if (cancelRequested) {
        job.status = 'cancelled';
        break;
      }

      const payload = await loadPage(job.cursorPath, ctx);
      job.mode = ctx.mode;

      const listings = (payload && payload.results) || [];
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

      job.pages++;
      job.cursorPath = toLocalPath(payload && payload.next);
      await persistJob(job);
      onProgress(job);

      if (!job.full && knownStreak >= KNOWN_PAGE_STOP) {
        stoppedEarly = true;
        break;
      }
      if (job.cursorPath) await nap(PAGE_DELAY_MS);
    }

    if (job.status !== 'cancelled') {
      // Only a completed full walk may declare what disappeared from the library.
      if (job.full && !job.cursorPath && !stoppedEarly) {
        job.flaggedStale = await markMissingStale('fab', job.syncId);
      }
      job.status = 'done';
      job.cursorPath = null;
      job.finishedAt = Date.now();
      await setMeta('fab:lastSyncedAt', job.finishedAt);
      console.info('[Fab and Unity Assets] FAB library sync done:', job.pages, 'pages,', job.inserted, 'new,', job.updated, 'updated');
    }

    await persistJob(job);
    onProgress(job);
    return { ok: true, job };
  } catch (error) {
    job.status = 'error';
    job.error = error.needsTab ? 'no_fab_tab' : (error.message || 'sync_failed');
    console.warn('[Fab and Unity Assets] FAB library sync failed:', job.error);
    await persistJob(job); // cursorPath survives, so Resume picks up here
    onProgress(job);
    return { ok: false, error: job.error, job };
  } finally {
    inFlight = false;
  }
}
