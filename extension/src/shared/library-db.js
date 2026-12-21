/**
 * Owned-asset library index (IndexedDB).
 *
 * This is NOT claim history: history is an append-only log of what the
 * extension claimed. This store mirrors what the account already owns on each
 * marketplace, upserted by stable id, so "what did I grab in 2024" is a real
 * query instead of a guess.
 *
 * Durable store only. The options panel keeps its working set in memory and
 * filters there: at library scale (10k+ rows) that beats an IndexedDB
 * round-trip on every keystroke and keeps the write path cheap.
 *
 * Lives on the extension origin, so the service worker and the options page
 * open the same database.
 */

// Legacy id: renaming it orphans every existing install's data, so the
// identifier stays even though the product name no longer matches it.
const DB_NAME = 'euAssetLibrary';
const DB_VERSION = 2;
const STORE_ITEMS = 'items';
const STORE_META = 'meta';
const UPSERT_CHUNK = 250;

let pendingOpen = null;

/** Resolves when a transaction commits; rejects on error/abort. */
function whenSettled(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('tx_aborted'));
  });
}

export function openDb() {
  if (pendingOpen) return pendingOpen;

  pendingOpen = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = request.result;
      const upgradeTx = request.transaction;

      const items = db.objectStoreNames.contains(STORE_ITEMS)
        ? upgradeTx.objectStore(STORE_ITEMS)
        : db.createObjectStore(STORE_ITEMS, { keyPath: 'uid' });

      for (const field of ['source', 'acquiredAt', 'acquiredYear']) {
        if (!items.indexNames.contains(field)) items.createIndex(field, field);
      }

      // v1 shipped a multiEntry token index for in-DB text search. Filtering
      // now happens in memory, so the index is pure write amplification.
      if (event.oldVersion < 2 && items.indexNames.contains('tokens')) {
        items.deleteIndex('tokens');
      }

      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('db_blocked'));
  });

  return pendingOpen;
}

/**
 * Upsert a batch. Existing rows keep firstSeenAt; everything else is replaced
 * by the fresh platform payload. Idempotent, so a re-sync is always safe.
 */
export async function bulkUpsert(items, syncId) {
  const db = await openDb();
  let inserted = 0;
  let updated = 0;

  for (let offset = 0; offset < items.length; offset += UPSERT_CHUNK) {
    const chunk = items.slice(offset, offset + UPSERT_CHUNK);
    const tx = db.transaction(STORE_ITEMS, 'readwrite');
    const store = tx.objectStore(STORE_ITEMS);

    for (const item of chunk) {
      const lookup = store.get(item.uid);
      lookup.onsuccess = () => {
        const prior = lookup.result;
        if (prior) updated++; else inserted++;
        store.put({
          ...prior,
          ...item,
          firstSeenAt: (prior && prior.firstSeenAt) || Date.now(),
          stale: false,
          syncId: syncId || null
        });
      };
    }

    await whenSettled(tx);
  }

  return { inserted, updated };
}

/**
 * After a completed full sync, rows untouched by this syncId left the user's
 * library. Flag them, never delete: a failed page must not destroy data.
 */
export async function markMissingStale(source, syncId) {
  const db = await openDb();
  const tx = db.transaction(STORE_ITEMS, 'readwrite');
  const cursorRequest = tx.objectStore(STORE_ITEMS)
    .index('source')
    .openCursor(IDBKeyRange.only(source));
  let flagged = 0;

  cursorRequest.onsuccess = (event) => {
    const cursor = event.target.result;
    if (!cursor) return;
    const row = cursor.value;
    if (row.syncId !== syncId && !row.stale) {
      row.stale = true;
      cursor.update(row);
      flagged++;
    }
    cursor.continue();
  };

  await whenSettled(tx);
  return flagged;
}

/** Which of these uids do we already have? Drives incremental sync early-stop. */
export async function hasUids(uids) {
  const db = await openDb();
  const tx = db.transaction(STORE_ITEMS, 'readonly');
  const store = tx.objectStore(STORE_ITEMS);
  const known = new Set();

  for (const uid of uids) {
    const probe = store.getKey(uid);
    probe.onsuccess = () => {
      if (probe.result) known.add(uid);
    };
  }

  await whenSettled(tx);
  return known;
}

/** Full working set for a source, newest acquisition first. */
export async function getAll(source) {
  const db = await openDb();
  const tx = db.transaction(STORE_ITEMS, 'readonly');
  const store = tx.objectStore(STORE_ITEMS);
  const rows = [];

  const cursorRequest = source
    ? store.index('source').openCursor(IDBKeyRange.only(source))
    : store.openCursor();

  cursorRequest.onsuccess = (event) => {
    const cursor = event.target.result;
    if (!cursor) return;
    rows.push(cursor.value);
    cursor.continue();
  };

  await whenSettled(tx);
  rows.sort((a, b) => (b.acquiredAt || 0) - (a.acquiredAt || 0));
  return rows;
}

/** Live (non-stale) row counts per source plus the grand total. */
export async function countBySource() {
  const db = await openDb();
  const tx = db.transaction(STORE_ITEMS, 'readonly');
  const counts = {};
  let total = 0;

  tx.objectStore(STORE_ITEMS).openCursor().onsuccess = (event) => {
    const cursor = event.target.result;
    if (!cursor) return;
    const row = cursor.value;
    if (!row.stale) {
      counts[row.source] = (counts[row.source] || 0) + 1;
      total++;
    }
    cursor.continue();
  };

  await whenSettled(tx);
  return { total, counts };
}

/** Drop one source's rows, or everything when no source is given. */
export async function clearSource(source) {
  const db = await openDb();
  const tx = db.transaction(STORE_ITEMS, 'readwrite');
  const store = tx.objectStore(STORE_ITEMS);

  if (!source) {
    store.clear();
  } else {
    store.index('source').openCursor(IDBKeyRange.only(source)).onsuccess = (event) => {
      const cursor = event.target.result;
      if (!cursor) return;
      cursor.delete();
      cursor.continue();
    };
  }

  await whenSettled(tx);
}

export async function setMeta(key, value) {
  const db = await openDb();
  const tx = db.transaction(STORE_META, 'readwrite');
  tx.objectStore(STORE_META).put({ key, value });
  await whenSettled(tx);
}

export async function getMeta(key) {
  const db = await openDb();
  const tx = db.transaction(STORE_META, 'readonly');
  const request = tx.objectStore(STORE_META).get(key);
  await whenSettled(tx);
  return request.result ? request.result.value : null;
}
