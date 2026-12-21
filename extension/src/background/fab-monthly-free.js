// FAB monthly free content: reads the free-content blade feed, reconciles
// ownership, and gates checks to one pass per third of the month.
import { stripMarkup, readCache, writeCache, recordClaimed } from './helpers.js';

const FREE_BLADE_URL = 'https://www.fab.com/i/blades/free_content_blade';

export const MONTHLY_CACHE_KEY = 'fabMonthlyFreeCache';
export const CHECK_SCHEDULE_KEY = 'fabMonthlyFreeSchedule';
export const CLAIMED_KEY = 'fabMonthlyFreeClaimed';
export const CLAIM_HISTORY_KEY = 'euClaimHistory';

const CACHE_TTL_MS = 12 * 60 * 60 * 1000; // rotation is monthly; half a day is safe

// Prefer the 640px cut, then 320, then whatever the blade returned last.
const pickThumbnail = (images) => {
  if (!images || !images.length) return '';
  const byWidth = (width) => images.find((img) => img.width === width);
  const chosen = byWidth(640) || byWidth(320) || images[images.length - 1];
  return chosen.url;
};

const summarizeListing = (listing) => {
  const licenses = (listing.licenses || []).reduce(
    (acc, lic) => {
      if (lic.slug === 'personal') acc.personal = lic;
      if (lic.slug === 'professional') acc.professional = lic;
      return acc;
    },
    {},
  );
  const priceTier = licenses.personal && licenses.personal.priceTier;
  const thumbImages =
    listing.thumbnails && listing.thumbnails[0] && listing.thumbnails[0].images;

  return {
    uid: listing.uid,
    title: listing.title || 'Unknown Asset',
    description: stripMarkup(listing.description || '', { nbsp: true }).slice(0, 200),
    image: thumbImages ? pickThumbnail(thumbImages) : '',
    url: `https://www.fab.com/listings/${listing.uid}`,
    sellerName: listing.user ? listing.user.sellerName : '',
    listingType: listing.listingType || '',
    averageRating: listing.ratings ? listing.ratings.averageRating : 0,
    totalRatings: listing.ratings ? listing.ratings.total : 0,
    originalPrice: priceTier ? priceTier.price || 0 : 0,
    originalPriceCurrency:
      priceTier && typeof priceTier.currency === 'string' && /^[A-Za-z]{3}$/.test(priceTier.currency)
        ? priceTier.currency.toUpperCase()
        : 'USD',
    discountEndDate: priceTier ? priceTier.discountEndDate || '' : '',
    assetFormats: (listing.assetFormats || []).map((f) =>
      f.assetFormatType ? f.assetFormatType.name : '',
    ),
  };
};

// FAB sometimes ships "Limited-Time Free (Until ... ET" without the ")".
const closeParen = (title) => {
  if (!title) return title;
  const open = (title.match(/\(/g) || []).length;
  const shut = (title.match(/\)/g) || []).length;
  return open > shut ? title + ')' : title;
};

export const parseBladePayload = (json) => {
  if (!json || !json.tiles || !json.tiles.length) return null;

  const assets = json.tiles
    .filter((tile) => tile.listing)
    .map((tile) => summarizeListing(tile.listing));
  if (!assets.length) return null;

  return {
    title: closeParen(json.title) || 'FAB Limited-Time Free',
    isLimitedFreeContent: !!json.isLimitedFreeContent,
    assets,
    fetchedAt: Date.now(),
  };
};

const loadClaimedMap = async () => {
  try {
    return (await chrome.storage.local.get(CLAIMED_KEY))[CLAIMED_KEY] || {};
  } catch {
    return {};
  }
};

const saveClaimedMap = async (map) => {
  try {
    await chrome.storage.local.set({ [CLAIMED_KEY]: map });
  } catch {
    /* ignore */
  }
};

// The claim history panel is written by the UI; treat its entries as
// additional proof a freebie is already in the library.
const loadHistoryIds = async () => {
  try {
    const stored = await chrome.storage.local.get({ [CLAIM_HISTORY_KEY]: [] });
    return stored[CLAIM_HISTORY_KEY] || [];
  } catch {
    return [];
  }
};

const OWNERSHIP_MARKERS = [
  'Saved in My Library',
  'saved-in-my-library',
  '"isOwned":true',
  '"isOwned": true',
];

const probeListingOwnership = async (pageUrl) => {
  try {
    const response = await fetch(pageUrl, { credentials: 'include' });
    if (!response.ok) return false;
    const html = await response.text();
    return OWNERSHIP_MARKERS.some((marker) => html.includes(marker));
  } catch {
    return false;
  }
};

// Anything the site reports as owned also counts as claimed locally, so
// claims made outside the extension still clear the badge.
const reconcileOwnership = async (assets) => {
  const verdicts = await Promise.all(
    assets.map(async (asset) => ({
      uid: asset.uid,
      owned: await probeListingOwnership(asset.url).catch(() => false),
    })),
  );
  const claimed = await loadClaimedMap();
  let touched = false;
  for (const { uid, owned } of verdicts) {
    if (owned && !claimed[uid]) {
      claimed[uid] = Date.now();
      touched = true;
    }
  }
  if (touched) await saveClaimedMap(claimed);
};

const loadMonthlyCache = () => readCache(MONTHLY_CACHE_KEY, { ttlMs: CACHE_TTL_MS });

export const fetchMonthlyFreeAssets = async (forceRefresh) => {
  if (!forceRefresh) {
    const cached = await loadMonthlyCache();
    if (cached) {
      reconcileOwnership(cached.assets).catch(() => {}); // reconcile off the hot path
      return { success: true, data: cached, cached: true };
    }
  }

  try {
    const response = await fetch(FREE_BLADE_URL, {
      headers: { Accept: 'application/json' },
      credentials: 'include',
    });
    if (!response.ok) {
      return {
        success: false,
        error: chrome.i18n.getMessage('error_http', [String(response.status)]) || `HTTP ${response.status}`,
      };
    }

    const data = parseBladePayload(await response.json());
    if (!data) {
      return {
        success: false,
        error: chrome.i18n.getMessage('monthly_no_assets') || 'No limited-time free assets found.',
      };
    }

    await reconcileOwnership(data.assets);
    await writeCache(MONTHLY_CACHE_KEY, data);
    return { success: true, data, cached: false };
  } catch (error) {
    return {
      success: false,
      error: error.message || chrome.i18n.getMessage('error_network') || 'Network error',
    };
  }
};

const monthLabel = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
};

// FAB refreshes freebies roughly twice a month; one check per third of the
// month is enough and keeps requests low.
const currentPeriod = () => {
  const day = new Date().getDate();
  if (day <= 10) return 'beginning';
  if (day <= 20) return 'middle';
  return 'end';
};

const loadSchedule = async () => {
  try {
    return (await chrome.storage.local.get(CHECK_SCHEDULE_KEY))[CHECK_SCHEDULE_KEY] || {};
  } catch {
    return {};
  }
};

const saveSchedule = async (schedule) => {
  try {
    await chrome.storage.local.set({ [CHECK_SCHEDULE_KEY]: schedule });
  } catch {
    /* ignore */
  }
};

export const isCheckDue = async () => {
  const seen = await loadSchedule();
  const stamped = seen[monthLabel()];
  return !(stamped && stamped[currentPeriod()]);
};

export const recordCheckDone = async () => {
  const month = monthLabel();
  const schedule = await loadSchedule();
  schedule[month] = { ...(schedule[month] || {}), [currentPeriod()]: Date.now() };
  for (const key of Object.keys(schedule)) {
    if (key < month) delete schedule[key]; // past months are dead weight
  }
  await saveSchedule(schedule);
};

export const runScheduledCheck = async () => {
  if (!(await isCheckDue())) return { skipped: true };
  const result = await fetchMonthlyFreeAssets(true);
  if (result.success) await recordCheckDone();
  return result;
};

export const claimAsset = async (assetUid) => {
  const claimed = await loadClaimedMap();
  claimed[assetUid] = Date.now();
  await saveClaimedMap(claimed);
  await recordBackgroundClaim(assetUid);
};

// Enrich the background-confirmed claim with the scraped original price and
// the cached signed-in identity, then feed the capped history and the
// lifetime counters. The content script logs the same claim when a FAB tab
// is involved, so an existing entry for this id suppresses the duplicate.
const recordBackgroundClaim = async (assetUid) => {
  try {
    const cache = (await chrome.storage.local.get({ [MONTHLY_CACHE_KEY]: null }))[MONTHLY_CACHE_KEY];
    const listing =
      cache && Array.isArray(cache.assets)
        ? cache.assets.find((asset) => asset.uid === assetUid)
        : null;

    const price =
      listing && Number.isFinite(listing.originalPrice) && listing.originalPrice > 0
        ? {
            amount: Math.round(listing.originalPrice * 100) / 100,
            currency: listing.originalPriceCurrency || 'USD',
          }
        : null;

    const stored = await chrome.storage.local.get({ euAccounts: {} });
    const accounts = stored.euAccounts && typeof stored.euAccounts === 'object' ? stored.euAccounts : {};
    const fabAccount = accounts.fab;
    const account =
      fabAccount && typeof fabAccount.name === 'string' && fabAccount.name.trim()
        ? { site: 'fab', name: fabAccount.name.trim() }
        : null;

    await recordClaimed({
      id: assetUid,
      name: listing ? listing.title : 'Unknown Asset',
      source: 'fab',
      url: listing ? listing.url : `https://www.fab.com/listings/${assetUid}`,
      price,
      account,
    });
  } catch {
    /* accounting is best-effort; the claim itself already succeeded */
  }
};

// The claimed map is authoritative; the visible history backstops it.
export const isClaimed = async (assetUid) => {
  const claimed = await loadClaimedMap();
  if (claimed[assetUid]) return true;
  const history = await loadHistoryIds();
  return history.some((entry) => entry.id === assetUid);
};

export const listUnclaimed = async (assets) => {
  const claimed = await loadClaimedMap();
  const historyIds = new Set(
    (await loadHistoryIds())
      .map((entry) => entry.id)
      .filter(Boolean),
  );
  return assets.filter((asset) => !claimed[asset.uid] && !historyIds.has(asset.uid));
};

export { pickThumbnail };
