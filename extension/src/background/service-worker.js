// Background: badge, alarms, notifications, the Superhive permission and the
// message router for the popup and options page. Library relay fetches are
// answered by the relay content scripts on fab.com and Unity, not here.
import { fetchWeeklyFreeAsset, WEEKLY_CACHE_KEY } from './unity-weekly-asset.js';
import {
  fetchMonthlyFreeAssets,
  runScheduledCheck,
  markClaimed,
  isClaimed,
  listUnclaimed,
  MONTHLY_CACHE_KEY,
  CLAIMED_KEY,
  CLAIM_HISTORY_KEY,
} from './fab-monthly-free.js';

// Tabs with a live processing session.
const siteSessions = new Map();

// ── Superhive: optional host permission + lazily registered script ───
// Granted lazily so an update never disables existing users; the content
// script only exists while the permission is held.
const SUPERHIVE_SCRIPT_ID = 'superhive-content-script';
const SUPERHIVE_ORIGINS = [
  'https://superhivemarket.com/*',
  'https://*.superhivemarket.com/*',
];
const SUPERHIVE_SCRIPT_FILES = [
  'src/shared/i18n.js',
  'src/content/shared/utils.js',
  'src/content/shared/state.js',
  'src/content/shared/config.js',
  'src/content/shared/ui/styles.js',
  'src/content/shared/ui/drag.js',
  'src/content/shared/ui/search.js',
  'src/content/shared/ui/assets-list.js',
  'src/content/shared/ui/expanded-panel.js',
  'src/content/shared/ui/claim-history.js',
  'src/content/shared/ui/dynamic-island.js',
  'src/content/shared/controller.js',
  'src/content/superhive/asset-processor.js',
  'src/content/superhive/index.js',
];

const hasSuperhiveAccess = () => chrome.permissions.contains({ origins: SUPERHIVE_ORIGINS });

const unregisterSuperhiveScript = () =>
  chrome.scripting.unregisterContentScripts({ ids: [SUPERHIVE_SCRIPT_ID] });

async function syncSuperhiveScript(wanted) {
  try {
    const registered = (await chrome.scripting.getRegisteredContentScripts())
      .some((entry) => entry.id === SUPERHIVE_SCRIPT_ID);

    if (wanted) {
      // Re-register fresh so a stale script list can never linger.
      if (registered) await unregisterSuperhiveScript();
      await chrome.scripting.registerContentScripts([{
        id: SUPERHIVE_SCRIPT_ID,
        matches: SUPERHIVE_ORIGINS,
        js: SUPERHIVE_SCRIPT_FILES,
        runAt: 'document_idle',
      }]);
    } else if (registered) {
      await unregisterSuperhiveScript();
    }
  } catch (err) {
    console.warn('[Fab and Unity Assets] Superhive script registration error:', err);
  }
}

// Recover registration state after a service-worker restart.
hasSuperhiveAccess().then((granted) => syncSuperhiveScript(granted)).catch(() => {});

// Chrome UI can change the permission without going through our messages.
chrome.permissions.onAdded.addListener(() => {
  hasSuperhiveAccess().then((granted) => {
    if (granted) syncSuperhiveScript(true);
  });
});

chrome.permissions.onRemoved.addListener(() => {
  hasSuperhiveAccess().then((granted) => {
    if (!granted) syncSuperhiveScript(false);
  });
});

// ── Lifecycle ────────────────────────────────────────────────────────
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    chrome.tabs.create({ url: 'src/options/options.html' });
    const warmCache = runScheduledCheck()
      .then(() => refreshBadge())
      .catch(() => refreshBadge());
    return warmCache;
  }
  return refreshBadge();
});

chrome.runtime.onStartup.addListener(() => refreshBadge());

// ── Badge ────────────────────────────────────────────────────────────
const LAST_SEEN_UNITY_KEY = 'lastSeenUnityAssetId';
const LAST_SEEN_FAB_KEY = 'lastSeenFabAssetIds';

// Stable identity for the weekly Unity offer: canonical URL, else name.
function weeklyUnityIdentity(asset) {
  if (!asset) return null;
  const url = asset.url || '';
  if (url) {
    const canonical = url.split('?')[0].split('#')[0].replace(/\/+$/, '').toLowerCase();
    if (canonical) return canonical;
  }
  return asset.name ? asset.name.trim().toLowerCase() : null;
}

async function countPendingFabAssets(cache, lastSeenIds) {
  if (!cache || !Array.isArray(cache.assets)) return 0;
  const unclaimed = await listUnclaimed(cache.assets);
  const alreadySeen = new Set(Array.isArray(lastSeenIds) ? lastSeenIds : []);
  return unclaimed.filter((asset) => !alreadySeen.has(asset.uid)).length;
}

function countPendingUnityAsset(cache, lastSeenId) {
  if (!cache) return 0;
  const current = weeklyUnityIdentity(cache);
  return current && current !== lastSeenId ? 1 : 0;
}

function badgeLabel(total) {
  if (total > 9) return '9+';
  return total > 0 ? String(total) : '';
}

function badgeTooltip(fabPending, unityPending) {
  if (fabPending > 0 && unityPending > 0) {
    return chrome.i18n.getMessage('badge_title_both', [String(fabPending)])
      || `${fabPending} unclaimed FAB free asset(s), 1 new Unity weekly asset`;
  }
  if (fabPending > 0) {
    return chrome.i18n.getMessage('badge_title_fab', [String(fabPending)])
      || `${fabPending} unclaimed FAB free asset(s)`;
  }
  if (unityPending > 0) {
    return chrome.i18n.getMessage('badge_title_unity') || '1 new Unity weekly asset';
  }
  return chrome.i18n.getMessage('manifest_name') || 'Fab and Unity Assets';
}

async function refreshBadge() {
  try {
    const stored = await chrome.storage.local.get([
      MONTHLY_CACHE_KEY,
      WEEKLY_CACHE_KEY,
      LAST_SEEN_UNITY_KEY,
      LAST_SEEN_FAB_KEY,
    ]);

    const fabPending = await countPendingFabAssets(stored[MONTHLY_CACHE_KEY], stored[LAST_SEEN_FAB_KEY]);
    const unityPending = countPendingUnityAsset(stored[WEEKLY_CACHE_KEY], stored[LAST_SEEN_UNITY_KEY]);
    const total = fabPending + unityPending;

    await chrome.action.setBadgeText({ text: badgeLabel(total) });
    await chrome.action.setBadgeBackgroundColor({ color: '#E53935' });
    try {
      await chrome.action.setBadgeTextColor({ color: '#FFFFFF' });
    } catch {
      /* older Chrome lacks the API */
    }
    await chrome.action.setTitle({ title: badgeTooltip(fabPending, unityPending) });
  } catch (err) {
    console.warn('[Fab and Unity Assets] Badge update error:', err);
  }
}

// Storage-driven badge recomputation; last-seen writes and removals must land
// immediately, everything else is debounced to avoid stampedes.
const WATCHED_BADGE_KEYS = [
  CLAIMED_KEY,
  CLAIM_HISTORY_KEY,
  MONTHLY_CACHE_KEY,
  WEEKLY_CACHE_KEY,
  LAST_SEEN_FAB_KEY,
  LAST_SEEN_UNITY_KEY,
];

let badgeTimer = null;

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;

  let recompute = false;
  let immediate = false;
  for (const key of WATCHED_BADGE_KEYS) {
    if (!(key in changes)) continue;
    recompute = true;
    if (key === LAST_SEEN_FAB_KEY || key === LAST_SEEN_UNITY_KEY || changes[key].newValue === undefined) {
      immediate = true;
    }
  }
  if (!recompute) return;

  if (badgeTimer) {
    clearTimeout(badgeTimer);
    badgeTimer = null;
  }
  if (immediate) {
    refreshBadge();
  } else {
    badgeTimer = setTimeout(() => {
      badgeTimer = null;
      refreshBadge();
    }, 250);
  }
});

// ── Notifications ────────────────────────────────────────────────────
const NOTIF_ICON = () => chrome.runtime.getURL('icons/icon-128.png');

function notifyClaimed(assetName) {
  const name = assetName || 'Asset';
  try {
    chrome.notifications.create(`fab-claimed-${Date.now()}`, {
      type: 'basic',
      iconUrl: NOTIF_ICON(),
      title: chrome.i18n.getMessage('notif_claimed_title') || 'FAB Asset Claimed',
      message: chrome.i18n.getMessage('notif_claimed_message', [name]) || `${name} added to your library!`,
      priority: 1,
    }).catch(() => {});
  } catch {
    /* notifications are best-effort */
  }
}

function siteDisplayName(site) {
  if (site === 'unity') return 'Unity';
  if (site === 'superhive') return 'Superhive';
  return 'FAB';
}

function notifyProcessingDone(tabId, site, summary) {
  const name = siteDisplayName(site);
  try {
    chrome.notifications.create(`grab-complete-${tabId}`, {
      type: 'basic',
      iconUrl: NOTIF_ICON(),
      title: chrome.i18n.getMessage('notif_complete_title', [name]) || `${name} Auto Redeem Complete`,
      message: summary || 'Processing finished.',
      priority: 2,
      requireInteraction: true,
    }).catch(() => {});
  } catch (err) {
    console.error('[Fab and Unity Assets] Notification error:', err);
  }
}

function notifyProcessingError(tabId, site, errorText) {
  const name = siteDisplayName(site);
  try {
    chrome.notifications.create(`grab-error-${tabId}`, {
      type: 'basic',
      iconUrl: NOTIF_ICON(),
      title: chrome.i18n.getMessage('notif_error_title', [name]) || `${name} Auto Redeem Error`,
      message: errorText || chrome.i18n.getMessage('notif_error_default') || 'An error occurred during processing.',
      priority: 2,
      requireInteraction: true,
    }).catch(() => {});
  } catch (err) {
    console.error('[Fab and Unity Assets] Notification error:', err);
  }
}

// ── Message routing ──────────────────────────────────────────────────
const SUPPORTED_SITES = ['fab.com', 'assetstore.unity.com', 'superhivemarket.com'];

// ── Claiming FAB giveaway assets ─────────────────────────────────────
// The claim has to run on fab.com with the user's session and CSRF cookie,
// so it goes through a fab.com tab: an open one, or a background tab opened
// for the job and closed afterwards. Only what FAB confirms is marked claimed.
const FAB_CLAIM_PAGE = 'https://www.fab.com/limited-time-free';
const FAB_TAB_READY_MS = 45000;
const LISTING_ID = /^[\w-]{1,64}$/;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function askFabTab(tabId, listings) {
  const deadline = Date.now() + FAB_TAB_READY_MS;
  while (Date.now() < deadline) {
    try {
      const reply = await chrome.tabs.sendMessage(tabId, { type: 'FAB_CLAIM_LISTINGS', listings });
      if (reply && reply.error !== 'not_ready') return reply;
    } catch {
      /* content script not injected yet */
    }
    await sleep(1500);
  }
  return { error: 'no_fab_tab' };
}

async function claimFabListings(listings) {
  const open = await chrome.tabs.query({ url: 'https://www.fab.com/*' }).catch(() => []);
  let tab = open.find((t) => t.status === 'complete') || open[0];
  let openedByUs = false;
  if (!tab) {
    tab = await chrome.tabs.create({ url: FAB_CLAIM_PAGE, active: false });
    openedByUs = true;
  }
  try {
    const reply = await askFabTab(tab.id, listings);
    for (const [uid, outcome] of Object.entries(reply.results || {})) {
      if (outcome === 'claimed' || outcome === 'owned') await markClaimed(uid);
    }
    return reply;
  } finally {
    if (openedByUs) chrome.tabs.remove(tab.id).catch(() => {});
    refreshBadge();
  }
}

const featureHandlers = {
  UPDATE_BADGE: async () => {
    await refreshBadge();
    return { ok: true };
  },

  FETCH_WEEKLY_ASSET: async (message) => {
    try {
      const result = await fetchWeeklyFreeAsset(!!message.forceRefresh);
      refreshBadge();
      return result;
    } catch (err) {
      return { success: false, error: err.message || 'Unknown error' };
    }
  },

  FETCH_MONTHLY_FREE: async (message) => {
    try {
      const result = await fetchMonthlyFreeAssets(!!message.forceRefresh);
      refreshBadge();
      return result;
    } catch (err) {
      return { success: false, error: err.message || 'Unknown error' };
    }
  },

  CLAIM_MONTHLY_FREE: async (message) => {
    const assetUid = String(message.assetUid || '');
    const assetName = String(message.assetName || 'Unknown').slice(0, 200);
    if (!LISTING_ID.test(assetUid)) return { success: false, error: 'bad_id' };

    const reply = await claimFabListings([{ id: assetUid, name: assetName }]);
    const outcome = reply.results && reply.results[assetUid];
    if (outcome === 'claimed') notifyClaimed(assetName);
    if (outcome === 'claimed' || outcome === 'owned') return { success: true, outcome };
    return { success: false, error: reply.error || outcome || 'claim_failed' };
  },

  GET_CLAIMED_STATUS: async (message) => {
    const uids = message.assetUids || [];
    const entries = await Promise.all(
      uids.map(async (uid) => [uid, await isClaimed(uid).catch(() => false)]),
    );
    return Object.fromEntries(entries);
  },
};

const tabHandlers = {
  PROCESSING_STARTED: (tabId, message, sender) => {
    siteSessions.set(tabId, {
      site: message.site || 'unknown',
      url: sender.tab.url,
      startTime: Date.now(),
    });
    return { ok: true };
  },

  PROCESSING_COMPLETE: (tabId, message) => {
    const session = siteSessions.get(tabId);
    siteSessions.delete(tabId);
    refreshBadge();
    notifyProcessingDone(tabId, session && session.site, message.summary);
    return { ok: true };
  },

  PROCESSING_STOPPED: (tabId) => {
    siteSessions.delete(tabId);
    return { ok: true };
  },

  PROCESSING_ERROR: (tabId, message) => {
    const session = siteSessions.get(tabId);
    siteSessions.delete(tabId);
    notifyProcessingError(tabId, session && session.site, message.error);
    return { ok: true };
  },

  KEEP_ALIVE: (tabId) => ({ ok: true, active: siteSessions.has(tabId) }),
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const type = message && message.type;
  if (!type) return false;

  // Superhive permission flow.
  if (type === 'SUPERHIVE_PERMISSION_GRANTED') {
    syncSuperhiveScript(true).then(() => sendResponse({ granted: true }))
      .catch(() => sendResponse({ granted: false }));
    return true;
  }
  if (type === 'SUPERHIVE_PERMISSION_STATUS') {
    hasSuperhiveAccess().then((granted) => sendResponse({ granted }))
      .catch(() => sendResponse({ granted: false }));
    return true;
  }
  if (type === 'SUPERHIVE_REVOKE_PERMISSION') {
    syncSuperhiveScript(false)
      .then(() => chrome.permissions.remove({ origins: SUPERHIVE_ORIGINS }))
      .then(() => sendResponse({ granted: false }))
      .catch(() => sendResponse({ granted: true, error: 'revoke_failed' }));
    return true;
  }

  // FAB/UNITY_LIBRARY_RELAY_FETCH fall through untouched: the site-scoped
  // relay content scripts own those responses.

  const featureHandler = featureHandlers[type];
  if (featureHandler) {
    Promise.resolve(featureHandler(message, sender))
      .then(sendResponse)
      .catch((err) => sendResponse({ success: false, error: err && err.message }));
    return true;
  }

  const tabId = sender.tab && sender.tab.id;
  const tabHandler = tabId ? tabHandlers[type] : undefined;
  if (tabHandler) {
    sendResponse(tabHandler(tabId, message, sender));
    return false;
  }

  return false;
});

// ── Tab bookkeeping ──────────────────────────────────────────────────
chrome.tabs.onRemoved.addListener((tabId) => {
  siteSessions.delete(tabId);
});

// Without the "tabs" permission the URL is only visible on our own hosts,
// so a loading tab with no URL has left them and its session is over.
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!siteSessions.has(tabId) || changeInfo.status !== 'loading') return;
  const url = changeInfo.url || tab.url || '';
  const stillSupported = SUPPORTED_SITES.some((host) => url.includes(host));
  if (!stillSupported) siteSessions.delete(tabId);
});

// ── Periodic checks ──────────────────────────────────────────────────
const MONTHLY_ALARM_NAME = 'fab-monthly-free-check';

chrome.alarms.get(MONTHLY_ALARM_NAME).then((existing) => {
  if (!existing) {
    chrome.alarms.create(MONTHLY_ALARM_NAME, { periodInMinutes: 6 * 60 });
  }
}).catch(() => {});

// "Auto-Claim Monthly Free": claim whatever in the current giveaway is not
// in the library yet. Signed out, it asks the user to sign in, once per
// giveaway, and tries again on the next check.
const SIGNIN_NOTICE_KEY = 'fabAutoClaimSigninNotice';
let autoClaimRunning = false;

async function autoClaimAssets(assets) {
  if (autoClaimRunning || !assets || !assets.length) return;
  const unclaimed = await listUnclaimed(assets);
  if (!unclaimed.length) return;

  autoClaimRunning = true;
  try {
    const reply = await claimFabListings(unclaimed.map((a) => ({ id: a.uid, name: a.title })));
    for (const asset of unclaimed) {
      if (reply.results && reply.results[asset.uid] === 'claimed') notifyClaimed(asset.title);
    }
    if (reply.error === 'signed_out') await askToSignIn(unclaimed);
  } finally {
    autoClaimRunning = false;
  }
}

async function askToSignIn(assets) {
  const stamp = assets.map((a) => a.uid).sort().join(',');
  const stored = await chrome.storage.local.get({ [SIGNIN_NOTICE_KEY]: '' });
  if (stored[SIGNIN_NOTICE_KEY] === stamp) return;
  await chrome.storage.local.set({ [SIGNIN_NOTICE_KEY]: stamp });
  chrome.notifications.create(`fab-signin-${Date.now()}`, {
    type: 'basic',
    iconUrl: NOTIF_ICON(),
    title: chrome.i18n.getMessage('notif_signin_title') || 'Sign in to FAB',
    message: chrome.i18n.getMessage('notif_signin_message')
      || 'Free FAB assets are waiting. Sign in to fab.com and they will be claimed on the next check.',
    priority: 1,
  }).catch(() => {});
}

async function runFabAutoClaim() {
  const { fabAutoClaim } = await chrome.storage.sync.get({ fabAutoClaim: false });
  if (!fabAutoClaim) return;
  const current = await fetchMonthlyFreeAssets(false);
  if (current && current.success && current.data) await autoClaimAssets(current.data.assets);
}

function announceMonthlyAssets(data) {
  try {
    chrome.notifications.create(`fab-monthly-free-${Date.now()}`, {
      type: 'basic',
      iconUrl: NOTIF_ICON(),
      title: chrome.i18n.getMessage('notif_monthly_title') || 'FAB Free Assets Available',
      message: chrome.i18n.getMessage('notif_monthly_message', [data.title, String(data.assets.length)])
        || `${data.title} — ${data.assets.length} free asset(s) this month!`,
      priority: 1,
    }).catch(() => {});
  } catch {
    /* notifications are best-effort */
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== MONTHLY_ALARM_NAME) return;

  const fabCycle = runScheduledCheck()
    .then((result) => {
      if (result && result.success && result.data) announceMonthlyAssets(result.data);
      return runFabAutoClaim();
    })
    .catch((err) => console.warn('[Fab and Unity Assets] Alarm FAB check error:', err));

  const unityCycle = fetchWeeklyFreeAsset(false)
    .catch((err) => console.warn('[Fab and Unity Assets] Alarm Unity fetch error:', err));

  Promise.allSettled([fabCycle, unityCycle]).then(() => refreshBadge());
});

// Turning auto-claim on claims the current giveaway right away.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes.fabAutoClaim && changes.fabAutoClaim.newValue === true) {
    runFabAutoClaim().catch((err) => console.warn('[Fab and Unity Assets] Auto-claim error:', err));
  }
});

// Paint the badge as soon as the worker boots.
refreshBadge();
