// FAB free-asset claimer. Three escalating tiers:
//   1. same-origin JSON API fast-claim (paced concurrent worker pool)
//   2. batch "Add to library" DOM buttons with one shared confirmation sweep
//   3. sequential modal (cart / compact-card) flow with license handling
// Anything a faster tier cannot claim falls through to the next one.
(function () {
  'use strict';

  const ns = (window.__euGrabber ??= {});
  if (!ns.utils) return;

  const { utils, state, config } = ns;
  const t = (...args) => (ns.i18n?.t ? ns.i18n.t(...args) : args[0]);

  // ── Shared DOM claim markers ──────────────────────────────────────────
  const CLAIMED_ATTR = 'data-eu-claimed';
  const HIDDEN_CLASS = 'eu-hidden-owned'; // kept in sync with hide-owned.js
  const OWNED_LABEL = 'Saved in My Library';
  const LISTING_LINK_SELECTOR = 'a[href*="/listings/"]';
  const THUMB_SELECTOR = '.fabkit-Thumbnail-root';
  const OVERLAY_SELECTOR = '.fabkit-Thumbnail-item.fabkit-Thumbnail--top-right';
  const MODAL_SELECTOR = '[role="dialog"][aria-modal="true"]';

  const claimedIdsThisSession = new Set();

  function stampClaimedCard(asset) {
    if (!asset) return;
    if (asset.id) claimedIdsThisSession.add(asset.id);
    if (asset.element?.isConnected) {
      asset.element.setAttribute(CLAIMED_ATTR, '1');
      if (ns.hideOwned?.isActive?.()) {
        asset.element.classList.add(HIDDEN_CLASS);
      }
    }
  }

  // The strikethrough "was" price sits next to the "Free" label on discount
  // cards: a data-testid price slot, a strikethrough <s>/<del>, or a class
  // named after the deleted price. Best-effort: no match → no price field.
  function readOriginalPrice(card) {
    if (!card || !ns.claimHistory || !ns.claimHistory.parsePrice) return null;
    const candidates = card.querySelectorAll(
      '[data-testid*="price" i], [data-test*="price" i], [class*="strike" i], ' +
      '[class*="deleted" i], [class*="was" i], del, s'
    );
    for (const el of candidates) {
      const text = el.getAttribute('aria-label') || el.textContent || '';
      if (!/\d/.test(text)) continue;
      const price = ns.claimHistory.parsePrice(text);
      if (price && price.amount > 0) return price;
    }
    const was = card.textContent.match(/(?:was|list\s*price)\s*[^\d]{0,3}[\d][\d.,]*/i);
    if (was) {
      const price = ns.claimHistory.parsePrice(was[0]);
      if (price && price.amount > 0) return price;
    }
    return null;
  }

  function logToClaimHistory(asset, licenseUsed, priceHint) {
    if (!ns.claimHistory) return;
    const link = asset.element ? asset.element.querySelector(LISTING_LINK_SELECTOR) : null;
    const url = link
      ? link.href
      : (asset.id ? 'https://www.fab.com/listings/' + asset.id : null);
    ns.claimHistory.addClaim({
      id: asset.id,
      name: asset.name,
      source: 'fab',
      url,
      license: licenseUsed || asset.license || config.preferredLicense || null,
      price: readOriginalPrice(asset.element) || priceHint || null
    });
  }

  // ── Reading card data ─────────────────────────────────────────────────
  function readAssetName(card) {
    const title = card.querySelector('.fabkit-Typography-ellipsisWrapper');
    if (title?.textContent.trim()) return title.textContent.trim();

    const link = card.querySelector(LISTING_LINK_SELECTOR);
    const label = link?.getAttribute('aria-label');
    if (label) return label.replace(/\s+by\s+.+$/, '').trim();

    return 'Unknown Asset';
  }

  function readAssetId(card) {
    const href = card.querySelector(LISTING_LINK_SELECTOR)?.getAttribute('href');
    if (!href) return null;
    const match = href.match(/\/listings\/([^/?#]+)/i);
    return match ? match[1] : href.split('/').pop();
  }

  // Walk up from a listing link to the ancestor that is this card's root:
  // the nearest one holding a thumbnail plus its own action affordance.
  function cardRootFor(link) {
    let node = link.parentElement;
    let compactRoot = null;

    while (node && node !== document.body) {
      if (!node.querySelector(THUMB_SELECTOR)) {
        node = node.parentElement;
        continue;
      }

      // Nearest thumbnail ancestor doubles as fallback for seller/publisher
      // profile grids whose quick-action buttons never enter the DOM.
      compactRoot ??= node;

      // An ancestor holding several thumbnails is the grid, not the card: a
      // sibling's button must not hijack this card's root.
      if (node.querySelectorAll(THUMB_SELECTOR).length > 1) break;

      if (node.querySelector('button[aria-label*="cart" i], button[aria-label*="library" i]')) {
        return node;
      }
      if (node.querySelector(OVERLAY_SELECTOR)) return node;

      node = node.parentElement;
    }
    return compactRoot;
  }

  function cardShowsOwned(card) {
    const successEls = card.querySelectorAll(
      '.fabkit-Typography-root[class*="intent-success"], [class*="intent-success"]'
    );
    if ([...successEls].some((el) => el.textContent.includes(OWNED_LABEL))) return true;

    for (const icon of card.querySelectorAll('i.edsicon-check-circle-filled, i[class*="check-circle"]')) {
      if (icon.closest('div')?.textContent.includes(OWNED_LABEL)) return true;
    }

    for (const leaf of card.querySelectorAll('div, span, p')) {
      if (leaf.children.length === 0 && leaf.textContent.includes(OWNED_LABEL)) return true;
    }

    return false;
  }

  function cardShowsFreePrice(card) {
    for (const el of card.querySelectorAll('.fabkit-Typography--intent-primary')) {
      if (el.tagName === 'A') continue;
      if (utils.isFreeLabel(el.textContent)) return true;
    }
    return false;
  }

  // ── Action-button resolution (tiered, most specific first) ───────────
  function logButtonTier(tier, type, extra = '') {
    utils.debug(`[Selector:Button] Tier "${tier}" matched type=${type}${extra}`);
  }

  function scanButtonsByAriaKeyword(card) {
    for (const btn of card.querySelectorAll('button[aria-label]')) {
      const label = btn.getAttribute('aria-label').toLowerCase();
      if (label.includes('library')) {
        logButtonTier('aria-label-keyword', 'library');
        return { button: btn, type: 'library' };
      }
      if (label.includes('cart')) {
        logButtonTier('aria-label-keyword', 'cart');
        return { button: btn, type: 'cart' };
      }
    }
    return null;
  }

  // Listing detail pages render their CTA without an aria-label (a plain
  // "Add to cart" button), so fall back to the visible text.
  function scanButtonsByVisibleText(card) {
    for (const btn of card.querySelectorAll('button')) {
      const text = btn.textContent.trim().toLowerCase();
      if (!text || text.includes('wishlist') || !text.includes('add')) continue;
      if (text.includes('library')) {
        logButtonTier('button-text', 'library');
        return { button: btn, type: 'library' };
      }
      if (text.includes('cart')) {
        logButtonTier('button-text', 'cart');
        return { button: btn, type: 'cart' };
      }
    }
    return null;
  }

  function scanThumbnailOverlay(card) {
    const overlay = card.querySelector(OVERLAY_SELECTOR);
    if (!overlay) return null;

    const overlayButtons = [...overlay.querySelectorAll('button')];

    for (const btn of overlayButtons) {
      const label = (btn.getAttribute('aria-label') || '').toLowerCase();
      const text = btn.textContent.trim().toLowerCase();
      if (label.includes('library') || text.includes('library')) {
        logButtonTier('overlay-container', 'library');
        return { button: btn, type: 'library' };
      }
      if (label.includes('cart') || text.includes('cart')) {
        logButtonTier('overlay-container', 'cart');
        return { button: btn, type: 'cart' };
      }
    }

    if (overlayButtons.length === 1) {
      const lone = overlayButtons[0];
      const label = (lone.getAttribute('aria-label') || '').toLowerCase();
      const text = lone.textContent.trim().toLowerCase();
      const asLibrary = label.includes('library') || label.includes('add') || text.includes('library');
      const type = asLibrary ? 'library' : 'cart';
      logButtonTier('overlay-singleton', type, ' (only button in overlay)');
      return { button: lone, type };
    }

    return null;
  }

  const DIRECT_BUTTON_RULES = [
    { selector: 'button[aria-label="Add to library"]', type: 'library', tier: 'aria-label-exact' },
    { selector: 'button[aria-label="Add listing to cart"]', type: 'cart', tier: 'aria-label-exact' },
    { selector: 'button:has(i.edsicon-shopping-cart-plus)', type: 'cart', tier: 'icon-class' },
    { selector: 'button:has(i[class*="library"]), button:has(i[class*="plus"])', type: 'library', tier: 'icon-class' }
  ];

  function locateActionButton(card) {
    for (const rule of DIRECT_BUTTON_RULES) {
      const btn = card.querySelector(rule.selector);
      if (btn) {
        logButtonTier(rule.tier, rule.type);
        return { button: btn, type: rule.type };
      }
    }
    return scanButtonsByAriaKeyword(card)
      || scanButtonsByVisibleText(card)
      || scanThumbnailOverlay(card);
  }

  // ── Hover choreography (some layouts mount buttons on hover only) ────
  function emitHoverEvents(card) {
    const rect = card.getBoundingClientRect();
    const opts = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2
    };
    for (const [Ctor, type] of [
      [PointerEvent, 'pointerover'], [PointerEvent, 'pointerenter'],
      [MouseEvent, 'mouseover'], [MouseEvent, 'mouseenter'], [MouseEvent, 'mousemove']
    ]) {
      card.dispatchEvent(new Ctor(type, opts));
    }
  }

  async function revealButtonsForCard(card) {
    emitHoverEvents(card);
    await utils.wait(250);
  }

  // Hover every card once, then wait a single shared beat for React to mount
  // hover-lazy quick-action buttons, letting them join the batch fast path
  // instead of the slow sequential queue.
  async function revealAllButtons(assets) {
    let anyRevealed = false;
    for (const asset of assets) {
      if (asset.actionType === 'library' && asset.claimButton) continue;
      anyRevealed = true;
      if (asset.element?.isConnected) emitHoverEvents(asset.element);
    }
    if (anyRevealed) await utils.wait(600);
    return anyRevealed;
  }

  async function waitForActionOn(root, timeoutMs) {
    const step = 200;
    let elapsed = 0;
    while (elapsed < timeoutMs) {
      const action = locateActionButton(root);
      if (action) return action;
      await utils.wait(step);
      elapsed += step;
    }
    return null;
  }

  // ── SPA re-render recovery ────────────────────────────────────────────
  // Grid rebuilds (e.g. returning from a listing detail page) detach stale
  // element references; re-resolve the card by its listing id.
  function rebindAssetElement(asset) {
    if (!asset.id) return;
    const link =
      document.querySelector(`a[href$="/listings/${asset.id}"]`)
      || document.querySelector(`a[href*="/listings/${asset.id}"]`);
    if (!link) return;
    const root = cardRootFor(link);
    if (!root) return;
    asset.element = root;
    utils.debug(`[Asset] Rehydrated element for: ${asset.name}`);
  }

  // ── Card discovery ────────────────────────────────────────────────────
  function isClaimTextExcluded(btnText) {
    return ['owned', 'in library', 'purchased', 'in cart'].some((w) => btnText.includes(w));
  }

  function isHandledThisSession(card, assetId) {
    return card.getAttribute(CLAIMED_ATTR) === '1'
      || (!!assetId && claimedIdsThisSession.has(assetId));
  }

  function scanFreeCards() {
    if (!utils.isCatalogPage()) return [];

    const seen = new Set();
    const cards = [];

    for (const link of document.querySelectorAll(LISTING_LINK_SELECTOR)) {
      const card = cardRootFor(link);
      if (!card || seen.has(card)) continue;
      seen.add(card);

      if (!cardShowsFreePrice(card)) continue;

      const assetId = readAssetId(card);
      if (cardShowsOwned(card) || (assetId && ns.hideOwned?.isOwnedId?.(assetId))) {
        utils.debug(`[Selector:CardDetect] Skipping owned asset: ${readAssetName(card)}`);
        continue;
      }

      if (isHandledThisSession(card, assetId)) {
        utils.debug(`[Selector:CardDetect] Skipping session-claimed asset: ${readAssetName(card)}`);
        continue;
      }

      const action = locateActionButton(card);
      if (action && action.button.disabled) continue;

      if (action && isClaimTextExcluded(action.button.textContent.trim().toLowerCase())) continue;

      cards.push({
        element: card,
        name: readAssetName(card),
        id: assetId,
        status: 'pending',
        claimButton: action ? action.button : null,
        actionType: action ? action.type : null
      });
    }

    utils.debug(`[Selector:CardDetect] Tier "links+price-text" matched ${cards.length} card(s).`);

    if (cards.length === 0) {
      const stackCount = document.querySelectorAll('.fabkit-Stack-root').length;
      utils.debug(
        `[Selector:CardDetect] No cards found. URL: ${window.location.href}` +
        ` | fabkit-Stack-root count: ${stackCount}`,
        'warn'
      );
    }

    return cards;
  }

  // ── Claim confirmation ────────────────────────────────────────────────
  const TOAST_TIERS = [
    { name: 'role-status', selector: '[role="status"]' },
    {
      name: 'class-based',
      selector: '[class*="toast"], [class*="Toast"], [class*="notification"], ' +
        '[class*="Notification"], [class*="snackbar"]'
    }
  ];

  function findByTiers(root, tiers) {
    for (const tier of tiers) {
      if (!tier.selector) return { elements: [], tier: tier.name };
      const els = root.querySelectorAll(tier.selector);
      if (els.length > 0) {
        utils.debug(`[Selector] Tier "${tier.name}" matched ${els.length} element(s).`);
        return { elements: [...els], tier: tier.name };
      }
    }
    return { elements: [], tier: null };
  }

  const SUCCESS_TOAST_WORDS = ['added', 'claimed', 'success', 'cart'];

  function toastSaysSuccess(words) {
    const toast = findByTiers(document, TOAST_TIERS).elements[0];
    if (!toast) return false;
    const toastText = toast.textContent.toLowerCase();
    return words.some((w) => toastText.includes(w));
  }

  function buttonSaysClaimed(button, labelWords, textWords) {
    const label = (button.getAttribute('aria-label') || '').toLowerCase();
    const text = button.textContent.trim().toLowerCase();
    return labelWords.some((w) => label.includes(w)) || textWords.some((w) => text.includes(w));
  }

  // Resolves once the card's button flipped to owned/removed, got disabled,
  // or a success toast appeared.
  function waitForLibraryConfirmation(button, timeoutMs = 5000) {
    const intervalMs = 200;
    return new Promise((resolve) => {
      let elapsed = 0;
      const timer = setInterval(() => {
        elapsed += intervalMs;

        const label = (button.getAttribute('aria-label') || '').toLowerCase();
        if (label.includes('owned') || label.includes('in library') || label.includes('remove')
          || button.disabled) {
          clearInterval(timer);
          resolve(true);
          return;
        }

        if (toastSaysSuccess(['added', 'library', 'success'])) {
          clearInterval(timer);
          resolve(true);
          return;
        }

        if (elapsed >= timeoutMs) {
          clearInterval(timer);
          resolve(false);
        }
      }, intervalMs);
    });
  }

  function libraryAddConfirmed(asset) {
    if (!asset?.element) return false;
    const action = locateActionButton(asset.element);
    if (action?.button
      && (action.button.disabled
        || buttonSaysClaimed(action.button,
          ['owned', 'remove', 'in library'],
          ['owned', 'in library', 'added']))) {
      return true;
    }
    return cardShowsOwned(asset.element);
  }

  function claimSucceeded(asset) {
    const action = asset.element ? locateActionButton(asset.element) : null;
    if (action?.button
      && buttonSaysClaimed(action.button,
        ['owned', 'in library', 'remove'],
        ['owned', 'in library', 'purchased', 'added', 'in cart'])) {
      return true;
    }

    if (toastSaysSuccess(SUCCESS_TOAST_WORDS)) return true;

    // A vanished modal counts as success.
    return !document.querySelector(MODAL_SELECTOR);
  }

  // Poll claimSucceeded instead of sleeping a fixed time after a click.
  async function pollClaimSuccess(asset, timeoutMs) {
    const step = 50;
    let elapsed = 0;
    while (elapsed < timeoutMs) {
      if (claimSucceeded(asset)) return true;
      await utils.wait(step);
      elapsed += step;
    }
    return claimSucceeded(asset);
  }

  // Shared confirmation sweep for batch-clicked library adds: poll each
  // card's own button/badge state until all resolve or the budget expires.
  async function confirmLibraryAdds(assets, timeoutMs) {
    if (assets.length === 0) return;
    let pending = assets.slice();
    let budget = typeof timeoutMs === 'number'
      ? timeoutMs
      : Math.min(30000, 5000 + pending.length * 400);
    let elapsed = 0;

    while (pending.length > 0 && elapsed < budget && !state.shouldStop) {
      pending = pending.filter((asset) => {
        if (!libraryAddConfirmed(asset)) return true;
        asset.status = 'claimed';
        state.assetsClaimed++;
        stampClaimedCard(asset);
        logToClaimHistory(asset);
        utils.log(`Successfully added to library: ${asset.name}`);
        return false;
      });
      if (pending.length > 0) {
        await utils.wait(150);
        elapsed += 150;
      }
    }

    for (const asset of pending) {
      asset.status = 'failed';
      state.assetsFailed++;
      utils.log(`Library add not confirmed for: ${asset.name}`, 'warn');
    }
  }

  // ── Direct same-origin FAB API fast path ──────────────────────────────
  // Claims free listings via GET /i/listings/<uid> followed by
  // POST /i/listings/<uid>/add-to-library in a bounded, paced worker pool —
  // bypassing card hovers, license modals, detail-page roundtrips and
  // inter-click delays. Anything the API cannot claim (or when auth/CSRF is
  // unavailable) falls back cleanly to the DOM claimer.

  const API_MAX_PACE_MS = 4000;
  const API_RATE_LIMIT_RETRIES = 4;
  const API_RECOVERY_STREAK = 8;
  const LISTING_STATES_CHUNK = 24;

  const SPEED_PRESETS = {
    safe: { apiConcurrency: 1, apiClaimDelayMs: 1000, delayBetweenActions: 2500, dialogTimeout: 12000 }
  };

  function effectiveSpeedSettings() {
    if (ns.getFabSpeedSettings) return ns.getFabSpeedSettings(config);
    return Object.assign({ mode: 'safe' }, SPEED_PRESETS.safe);
  }

  function readCsrfToken() {
    for (const cookie of (document.cookie || '').split(';')) {
      const pair = cookie.trim();
      if (!pair.startsWith('fab_csrftoken=')) continue;
      const raw = pair.slice('fab_csrftoken='.length);
      try {
        return decodeURIComponent(raw) || null;
      } catch (_) {
        return raw || null;
      }
    }
    return null;
  }

  function isOfferFree(lic) {
    if (!lic) return false;
    if (!(lic.offerId || lic.offer_id)) return false;
    const tier = lic.priceTier;
    if (!tier) return false;
    if (tier.isFree === true) return true;
    if (typeof tier.discountedPrice === 'number') return tier.discountedPrice === 0;
    if (tier.discountPercentage === 100) return true;
    if (typeof tier.price === 'number') return tier.price === 0;
    return false;
  }

  function normalizeTierPreference(preferred) {
    const raw = String(preferred || config.preferredLicense || 'professional').toLowerCase();
    if (raw.includes('personal')) return 'personal';
    if (raw.includes('professional')) return 'professional';
    return 'professional';
  }

  function offerMatchesTier(offer, tierName) {
    return (offer.slug || '').toLowerCase().includes(tierName);
  }

  // Choose the best FREE license offerId honoring preferredLicense.
  // Fail-closed: never returns an offerId for a paid license.
  function chooseFreeOffer(listing, preferred) {
    if (!Array.isArray(listing?.licenses) || listing.licenses.length === 0) {
      return { fallback: true, reason: 'no_licenses' };
    }

    const freeOffers = [];
    let schemaLooksIncomplete = false;

    for (const lic of listing.licenses) {
      if (!lic || !(lic.offerId || lic.offer_id) || !lic.priceTier) {
        schemaLooksIncomplete = true;
      }
      if (isOfferFree(lic)) freeOffers.push(lic);
    }

    if (freeOffers.length === 0) {
      if (schemaLooksIncomplete) return { fallback: true, reason: 'incomplete_license_schema' };
      return { paidOnly: true };
    }

    const preferredTier = normalizeTierPreference(preferred);
    const altTier = preferredTier === 'personal' ? 'professional' : 'personal';

    const chosen =
      freeOffers.find((o) => offerMatchesTier(o, preferredTier))
      || freeOffers.find((o) => offerMatchesTier(o, altTier))
      || freeOffers[0];

    // A free-by-discount tier still reports its undiscounted price: that is
    // the savings figure when the card itself shows no strikethrough.
    const tier = chosen.priceTier || {};
    const original = [tier.price, tier.originalPrice]
      .find((value) => typeof value === 'number' && value > 0) || null;
    const rawCurrency = [tier.currency, tier.priceCurrency]
      .find((value) => typeof value === 'string' && /^[A-Za-z]{3}$/.test(value));

    return {
      offerId: chosen.offerId || chosen.offer_id,
      slug: chosen.slug || null,
      originalPrice: original,
      originalPriceCurrency: rawCurrency ? rawCurrency.toUpperCase() : 'USD'
    };
  }

  // ── Pacing, cooldown and retry plumbing ──────────────────────────────
  function apiMaxRetries() {
    return Math.max(typeof config.maxRetries === 'number' ? config.maxRetries : 2, API_RATE_LIMIT_RETRIES);
  }

  async function waitWithStop(ms) {
    let remaining = ms;
    while (remaining > 0 && !state.shouldStop) {
      const step = Math.min(remaining, 200);
      await utils.wait(step);
      remaining -= step;
    }
  }

  async function waitThroughCooldown(untilTs) {
    while (!state.shouldStop) {
      const remaining = untilTs - Date.now();
      if (remaining <= 0) break;
      const secs = Math.max(1, Math.ceil(remaining / 1000));
      state.statusText = t('controller_rate_limited', String(secs));
      await waitWithStop(Math.min(remaining, 500));
    }
  }

  function parseRetryAfterMs(res, attempt) {
    const header = res?.headers?.get ? res.headers.get('Retry-After') : null;
    if (header) {
      const secs = Number(header);
      if (Number.isFinite(secs) && secs > 0) {
        return Math.min(65000, Math.ceil(secs * 1000) + 250);
      }
    }
    // Sliding-window backoff when no Retry-After header is returned:
    // 4s -> 8s -> 16s -> 30s (covers typical 30-60s rate-limit buckets).
    return Math.min(30000, 4000 * 2 ** attempt);
  }

  // Serialize request starts with jittered pacing plus a shared 429 cooldown
  // so workers never burst simultaneously or thundering-herd after a backoff.
  async function acquireRequestSlot(shared) {
    while (!state.shouldStop) {
      const now = Date.now();
      if (shared.rateLimitUntil > now) {
        await waitThroughCooldown(shared.rateLimitUntil);
        continue;
      }
      const jitter = shared.paceMs * 0.2 * Math.random();
      const target = Math.max(now, shared.nextSlotAt);
      shared.nextSlotAt = target + shared.paceMs + jitter;
      if (target > now) {
        await waitWithStop(target - now);
        if (shared.rateLimitUntil > Date.now()) continue;
      }
      return;
    }
  }

  function applyRateLimitPenalty(shared, res, attempt) {
    const waitMs = parseRetryAfterMs(res, attempt);
    shared.concurrency = 1;
    shared.cleanStreak = 0;
    shared.rateLimitHits++;
    shared.paceMs = Math.min(API_MAX_PACE_MS, Math.max(1000, Math.round(shared.paceMs * 2)));

    const until = Date.now() + waitMs;
    shared.rateLimitUntil = Math.max(shared.rateLimitUntil, until);
    shared.nextSlotAt = Math.max(shared.nextSlotAt, shared.rateLimitUntil);

    utils.log(
      `[API] Rate limited (${res.status}), cooling down ${Math.ceil(waitMs / 1000)}s ` +
      `(concurrency=1, pace=${shared.paceMs}ms).`,
      'warn'
    );
    return shared.rateLimitUntil;
  }

  function noteCleanSuccess(shared) {
    shared.cleanStreak++;
    if (shared.rateLimitHits === 0) return;

    shared.nextSlotAt = Math.max(shared.nextSlotAt, Date.now() + shared.paceMs);
    if (shared.cleanStreak < API_RECOVERY_STREAK) return;

    const floor = Math.max(shared.basePaceMs, 450);
    if (shared.paceMs > floor) {
      shared.paceMs = Math.max(floor, Math.round(shared.paceMs * 0.8));
      shared.cleanStreak = 0;
      utils.debug(`[API] Clean streak reached; easing pace to ${shared.paceMs}ms.`);
    }
  }

  const GET_JSON_INIT = {
    credentials: 'include',
    headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
  };

  // Batch pre-check of already-owned listings so claiming can skip them.
  async function prefetchOwnedIds(ids) {
    const owned = new Set();
    if (!ids?.length) return owned;

    for (let i = 0; i < ids.length; i += LISTING_STATES_CHUNK) {
      // Stop only aborts a running claim; hide-owned lookups run outside one.
      if (state.isRunning && state.shouldStop) break;
      const chunk = ids.slice(i, i + LISTING_STATES_CHUNK);
      const query = chunk.map((id) => `listing_ids=${encodeURIComponent(id)}`).join('&');

      try {
        const res = await fetch(`/i/users/me/listings-states?${query}`, GET_JSON_INIT);
        if (!res.ok) continue;

        const contentType = (res.headers?.get?.('content-type')) || '';
        if (contentType && !contentType.includes('json')) continue;

        const data = await res.json();
        const rows = Array.isArray(data)
          ? data
          : (Array.isArray(data?.results) ? data.results : null);

        if (rows) {
          for (const row of rows) {
            if (row?.uid && (row.acquired === true || row.isAcquired === true)) {
              owned.add(row.uid);
            }
          }
        } else if (data && typeof data === 'object') {
          for (const [id, entry] of Object.entries(data)) {
            if (entry && (entry.acquired === true || entry.isAcquired === true)) {
              owned.add(id);
            }
          }
        }
      } catch (err) {
        utils.debug(`[API] Listing states pre-check skipped: ${err.message}`);
      }
    }
    return owned;
  }

  async function fetchJsonResilient(url, shared) {
    const maxRetries = apiMaxRetries();

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (state.shouldStop) return { stopped: true };
      if (shared.rateLimitUntil > Date.now()) {
        await waitThroughCooldown(shared.rateLimitUntil);
        if (state.shouldStop) return { stopped: true };
      }

      let res;
      try {
        res = await fetch(url, GET_JSON_INIT);
      } catch (_) {
        return { fallback: true, reason: 'network_error' };
      }

      if (res.status === 401 || res.status === 403) {
        return { blocked: true, status: res.status };
      }

      if (res.status === 429 || (res.status >= 500 && res.status < 600)) {
        if (attempt < maxRetries) {
          await waitThroughCooldown(applyRateLimitPenalty(shared, res, attempt));
          continue;
        }
        return res.status === 429
          ? { rateLimited: true, reason: 'http_429' }
          : { fallback: true, reason: `http_${res.status}` };
      }

      if (!res.ok) return { fallback: true, reason: `http_${res.status}` };

      try {
        return { ok: true, json: await res.json() };
      } catch (_) {
        return { fallback: true, reason: 'invalid_json' };
      }
    }
    return { fallback: true, reason: 'retries_exhausted' };
  }

  function looksAlreadyOwned(bodyText) {
    return ['already', 'owned', 'acquired', 'duplicate'].some((w) => bodyText.includes(w));
  }

  async function claimOneViaApi(asset, csrf, shared) {
    if (!asset?.id) return { outcome: 'fallback', reason: 'missing_id' };

    await acquireRequestSlot(shared);
    if (state.shouldStop) return { outcome: 'stopped' };

    const detail = await fetchJsonResilient(`/i/listings/${encodeURIComponent(asset.id)}`, shared);
    if (detail.stopped) return { outcome: 'stopped' };
    if (detail.blocked) return { outcome: 'blocked' };
    if (detail.rateLimited) return { outcome: 'rate_limited', reason: detail.reason };
    if (!detail.ok) return { outcome: 'fallback', reason: detail.reason };

    const listing = detail.json;
    if (listing && (listing.isAcquired === true || listing.acquired === true)) {
      return { outcome: 'skipped', reason: 'already_owned' };
    }

    const offer = chooseFreeOffer(listing, config.preferredLicense);
    if (offer.paidOnly) return { outcome: 'skipped', reason: 'paid_only' };
    if (offer.fallback || !offer.offerId) {
      return { outcome: 'fallback', reason: offer.reason || 'no_offer_id' };
    }

    const maxRetries = apiMaxRetries();
    const path = `/i/listings/${encodeURIComponent(asset.id)}/add-to-library`;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (state.shouldStop) return { outcome: 'stopped' };
      if (shared.rateLimitUntil > Date.now()) {
        await waitThroughCooldown(shared.rateLimitUntil);
        if (state.shouldStop) return { outcome: 'stopped' };
      }

      const body = new FormData();
      body.append('offer_id', offer.offerId);

      let res;
      try {
        res = await fetch(path, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'X-CsrfToken': csrf,
            'X-Requested-With': 'XMLHttpRequest',
            Accept: 'application/json'
          },
          body
        });
      } catch (_) {
        return { outcome: 'fallback', reason: 'post_network_error' };
      }

      if (res.ok) {
        noteCleanSuccess(shared);
        const price = offer.originalPrice
          ? { amount: offer.originalPrice, currency: offer.originalPriceCurrency }
          : null;
        return { outcome: 'claimed', license: offer.slug, price };
      }

      if (res.status === 401 || res.status === 403) return { outcome: 'blocked' };

      if (res.status === 429 || (res.status >= 500 && res.status < 600)) {
        if (attempt < maxRetries) {
          await waitThroughCooldown(applyRateLimitPenalty(shared, res, attempt));
          continue;
        }
        return res.status === 429
          ? { outcome: 'rate_limited', reason: 'post_http_429' }
          : { outcome: 'fallback', reason: `post_http_${res.status}` };
      }

      if (res.status === 400 || res.status === 409) {
        let text = '';
        try { text = ((await res.text()) || '').toLowerCase(); } catch (_) {}
        if (looksAlreadyOwned(text)) return { outcome: 'skipped', reason: 'already_owned' };
      }

      return { outcome: 'fallback', reason: `post_http_${res.status}` };
    }

    return { outcome: 'fallback', reason: 'post_retries_exhausted' };
  }

  // Apply one worker result to page state; returns true when the worker must
  // exit its loop (blocked auth, or user stop).
  function applyApiOutcome(asset, result, ctx) {
    const { shared, fallbackQueue, progress, total } = ctx;
    const reportProgress = () => {
      progress.completed++;
      state.statusText = t('controller_claiming_n', String(progress.completed), String(total));
    };

    switch (result.outcome) {
      case 'claimed':
        asset.status = 'claimed';
        asset.license = result.license || null;
        state.assetsClaimed++;
        stampClaimedCard(asset);
        logToClaimHistory(asset, result.license, result.price || null);
        reportProgress();
        utils.log(`[API] Claimed: ${asset.name}${result.license ? ` (${result.license})` : ''}`);
        return false;

      case 'skipped':
        asset.status = 'skipped';
        state.assetsSkipped = (state.assetsSkipped || 0) + 1;
        if (result.reason === 'already_owned') stampClaimedCard(asset);
        reportProgress();
        utils.log(`[API] Skipped (${result.reason}): ${asset.name}`);
        return false;

      case 'rate_limited':
        asset.status = 'failed';
        state.assetsFailed++;
        reportProgress();
        utils.log(`[API] Rate limit persisted after retries for: ${asset.name}`, 'warn');
        return false;

      case 'blocked':
        if (!shared.blocked) {
          shared.blocked = true;
          utils.log('[API] Auth/CSRF rejected; switching remaining assets to DOM flow.', 'warn');
        }
        asset.status = 'pending';
        fallbackQueue.push(asset);
        return true;

      case 'fallback':
        utils.debug(`[API] Falling back to DOM for ${asset.name} (${result.reason})`);
        asset.status = 'pending';
        fallbackQueue.push(asset);
        return false;

      case 'stopped':
        asset.status = 'pending';
        return true;

      default:
        return false;
    }
  }

  // Fast path: claim all free listings via the same-origin API in a bounded,
  // paced worker pool with AIMD 429 backoff. Unsupported or auth-rejected
  // listings are pushed to fallbackQueue for the DOM claimer.
  async function claimViaApiPool(assets, fallbackQueue) {
    const csrf = readCsrfToken();
    if (!csrf) {
      utils.debug('[API] No fab_csrftoken cookie found; using DOM claimer.');
      fallbackQueue.push(...assets);
      return false;
    }

    const total = state.assetsTotal || assets.length;
    const speed = effectiveSpeedSettings();

    utils.log(
      `[API] Fast-claiming ${assets.length} free asset(s) (mode=${speed.mode}, ` +
      `concurrency=${speed.apiConcurrency}, pace=${speed.apiClaimDelayMs}ms)...`
    );

    const preOwned = await prefetchOwnedIds(
      assets.filter((a) => a.id).map((a) => a.id)
    );

    const progress = { completed: 0 };
    const work = [];

    for (const asset of assets) {
      if (!asset.id) {
        fallbackQueue.push(asset);
      } else if (preOwned.has(asset.id)) {
        asset.status = 'skipped';
        state.assetsSkipped = (state.assetsSkipped || 0) + 1;
        stampClaimedCard(asset);
        progress.completed++;
        utils.debug(`[API] Already owned (pre-check): ${asset.name}`);
      } else {
        work.push(asset);
      }
    }

    if (work.length === 0) return true;

    const shared = {
      concurrency: Math.min(speed.apiConcurrency, work.length),
      basePaceMs: speed.apiClaimDelayMs,
      paceMs: speed.apiClaimDelayMs,
      nextSlotAt: 0,
      rateLimitUntil: 0,
      rateLimitHits: 0,
      cleanStreak: 0,
      blocked: false
    };
    let cursor = 0;

    const runWorker = async (workerId) => {
      while (!state.shouldStop && !shared.blocked) {
        if (workerId >= shared.concurrency) break;
        const idx = cursor++;
        if (idx >= work.length) break;

        const asset = work[idx];
        asset.status = 'processing';
        const result = await claimOneViaApi(asset, csrf, shared);
        if (applyApiOutcome(asset, result, { shared, fallbackQueue, progress, total })) break;
      }
    };

    await Promise.all(
      Array.from({ length: shared.concurrency }, (_, id) => runWorker(id))
    );

    if (shared.blocked && !state.shouldStop) {
      while (cursor < work.length) {
        const leftover = work[cursor++];
        leftover.status = 'pending';
        fallbackQueue.push(leftover);
      }
    }

    return true;
  }

  // ── Tier 2: batch DOM library adds ───────────────────────────────────
  const LIBRARY_BATCH_GAP = 200;

  function jitteredGap(base) {
    return base + base * 0.3 * (Math.random() - 0.5);
  }

  // Click every library button in a tight loop, then confirm them all in one
  // shared sweep. Per-asset confirmation windows are what made big batches
  // crawl.
  async function batchLibraryAdds(assets, sequentialQueue) {
    utils.log(`Batch-adding ${assets.length} asset(s) directly to library...`);
    const clicked = [];

    for (let i = 0; i < assets.length; i++) {
      if (state.shouldStop) break;
      const asset = assets[i];
      asset.status = 'processing';
      state.statusText = t('controller_claiming_n', String(i + 1), String(assets.length));

      if (!asset.element.isConnected) rebindAssetElement(asset);

      let action = locateActionButton(asset.element);
      if (!action) {
        await revealButtonsForCard(asset.element);
        action = await waitForActionOn(asset.element, 1200);
      }

      // Button lost or not a direct add — let the sequential path handle it.
      if (!action || action.type !== 'library') {
        sequentialQueue.push(asset);
        continue;
      }

      await utils.safeClick(action.button, 'library button');

      // Some "Add to library" buttons still open a license modal; handle it
      // immediately so it does not block subsequent batch clicks.
      const surpriseModal = document.querySelector(MODAL_SELECTOR);
      if (surpriseModal && ns.licenseProcessor) {
        const modalResult = await ns.licenseProcessor.selectLicenseAndAdd(config.preferredLicense);
        if (modalResult?.success) {
          asset.status = 'claimed';
          state.assetsClaimed++;
          stampClaimedCard(asset);
          logToClaimHistory(asset);
        } else if (modalResult?.skip) {
          await ns.licenseProcessor.closeDialog();
          asset.status = 'skipped';
          state.assetsSkipped = (state.assetsSkipped || 0) + 1;
        } else {
          await ns.licenseProcessor.closeDialog();
          sequentialQueue.push(asset);
        }
        continue;
      }

      clicked.push(asset);

      if (i < assets.length - 1 && !state.shouldStop) {
        await utils.wait(jitteredGap(LIBRARY_BATCH_GAP));
      }
    }

    await confirmLibraryAdds(clicked);
  }

  // ── Tier 3: sequential modal flow ────────────────────────────────────
  async function resolveActionForAsset(asset) {
    // Fast path: most logged-in cards keep their buttons in the DOM, so try
    // without the hover choreography and only reveal when missing.
    let action = locateActionButton(asset.element);
    if (!action) {
      await revealButtonsForCard(asset.element);
      action = await waitForActionOn(asset.element, 1500);
    }
    return action;
  }

  function markAssetClaimed(asset, license, message) {
    asset.status = 'claimed';
    state.assetsClaimed++;
    stampClaimedCard(asset);
    logToClaimHistory(asset, license);
    utils.log(message);
  }

  function markAssetFailed(asset, message) {
    asset.status = 'failed';
    state.assetsFailed++;
    utils.log(message, 'warn');
  }

  async function processSingleAsset(asset) {
    if (!asset?.element) return false;

    utils.log(`Processing: ${asset.name}`);
    asset.status = 'processing';
    let navigatedToDetail = false;

    try {
      if (!asset.element.isConnected) rebindAssetElement(asset);

      let action = await resolveActionForAsset(asset);

      if (!action) {
        // Last resort: open the listing detail page and claim from there.
        const link = asset.element.querySelector(LISTING_LINK_SELECTOR);
        if (link) {
          link.click();
          navigatedToDetail = true;
          action = await waitForActionOn(document, 8000);
        }
      }

      if (!action) {
        markAssetFailed(asset, `No claim button found for: ${asset.name}`);
        return false;
      }

      asset.actionType = action.type;

      const style = window.getComputedStyle(action.button);
      if (style.visibility === 'hidden' || style.display === 'none') {
        utils.debug(
          `[Selector:Button] Button not visible (visibility=${style.visibility}, ` +
          `display=${style.display}), attempting click anyway.`,
          'warn'
        );
      }

      await utils.safeClick(action.button, `${action.type} button`);

      if (action.type === 'library') {
        utils.debug(`[Asset] Direct library add for: ${asset.name}`);
        const confirmed = await waitForLibraryConfirmation(action.button, 5000);
        if (confirmed) {
          markAssetClaimed(asset, null, `Successfully added to library: ${asset.name}`);
          return true;
        }
        markAssetFailed(asset, `Library add not confirmed for: ${asset.name}`);
        return false;
      }

      const speed = effectiveSpeedSettings();
      const dialog = await utils.waitForElement(MODAL_SELECTOR, speed.dialogTimeout || 8000).catch(() => null);

      if (dialog) {
        utils.debug(`License dialog detected for: ${asset.name}`);
        utils.debug(`[Debug] Dialog HTML (first 500 chars): ${dialog.outerHTML.substring(0, 500)}`);

        if (ns.licenseProcessor) {
          const modalResult = await ns.licenseProcessor.selectLicenseAndAdd(config.preferredLicense);

          if (modalResult?.skip) {
            await ns.licenseProcessor.closeDialog?.();
            asset.status = 'skipped';
            state.assetsSkipped = (state.assetsSkipped || 0) + 1;
            utils.log(`Skipped (no free license): ${asset.name}`);
            return false;
          }

          if (modalResult && !modalResult.success) {
            await ns.licenseProcessor.closeDialog?.();
            markAssetFailed(asset,
              `License selection failed for ${asset.name}: ${modalResult.error || 'unknown'}`);
            return false;
          }

          await ns.licenseProcessor.clickAddToCartButton();
        }

        // Poll instead of sleeping: resolves as soon as the dialog closes
        // and/or the success toast lands.
        if (await pollClaimSuccess(asset, 3000)) {
          markAssetClaimed(asset, null, `Successfully claimed: ${asset.name}`);
          return true;
        }
      } else if (await pollClaimSuccess(asset, 2500)) {
        markAssetClaimed(asset, null, `Successfully claimed: ${asset.name}`);
        return true;
      }

      markAssetFailed(asset, `Could not confirm claim for: ${asset.name}`);
      return false;

    } catch (err) {
      utils.log(`Error processing ${asset.name}: ${err.message}`, 'error');
      asset.status = 'failed';
      state.assetsFailed++;
      return false;
    } finally {
      // Remaining assets still reference cards on the page we navigated away
      // from (e.g. a seller grid); restore it so the batch can continue.
      if (navigatedToDetail && !utils.isCatalogPage()) {
        history.back();
        await utils.waitForElements(LISTING_LINK_SELECTOR, 8000);
        await utils.wait(500);
      }
    }
  }

  async function drainSequentialQueue(assets) {
    for (let i = 0; i < assets.length; i++) {
      if (state.shouldStop) {
        utils.log('Stopped by user.');
        state.statusText = t('controller_stopped');
        break;
      }

      state.statusText = t('controller_claiming_n', String(i + 1), String(assets.length));
      await processSingleAsset(assets[i]);

      if (i < assets.length - 1 && !state.shouldStop) {
        await waitWithStop(jitteredGap(effectiveSpeedSettings().delayBetweenActions || 2000));
      }
    }
  }

  // ── Full run: API pool first, DOM fallback behind it ─────────────────
  async function claimAllFreeAssets() {
    state.statusText = t('controller_scanning');
    utils.log('Scanning for free assets...');

    state.assetsFound = scanFreeCards();
    state.assetsTotal = state.assetsFound.length;

    if (state.assetsFound.length === 0) {
      state.statusText = t('assets_none_found');
      utils.log('No free assets found on this page.');
      return;
    }

    utils.log(`Found ${state.assetsFound.length} free asset(s).`);

    const domQueue = [];
    await claimViaApiPool(state.assetsFound, domQueue);

    if (domQueue.length > 0 && !state.shouldStop) {
      // Some layouts mount quick-action buttons only on hover. One shared
      // reveal pass lets those assets join the batch fast path instead of
      // the sequential modal queue, without losing API-claimed progress.
      if (await revealAllButtons(domQueue)) {
        for (const asset of domQueue) {
          if (asset.element && !asset.element.isConnected) rebindAssetElement(asset);
          const revealed = asset.element ? locateActionButton(asset.element) : null;
          if (revealed) {
            asset.claimButton = revealed.button;
            asset.actionType = revealed.type;
          }
        }
      }

      const batch = [];
      const sequential = [];
      for (const asset of domQueue) {
        if (asset.actionType === 'library' && asset.claimButton) batch.push(asset);
        else sequential.push(asset);
      }

      if (batch.length > 0) await batchLibraryAdds(batch, sequential);

      if (sequential.length > 0 && !state.shouldStop) {
        if (batch.length > 0) await utils.wait(500);
        await drainSequentialQueue(sequential);
      }
    }

    state.statusText = t(
      'controller_summary_simple',
      String(state.assetsClaimed),
      String(state.assetsFailed)
    );
    utils.log(state.statusText);
  }

  // ── Signed-in account probe (best-effort, never throws) ─────────────
  // One fetch of the same-origin profile endpoint per page load, refreshed on
  // SPA navigation at most every five minutes. 401/403 records "signed out";
  // other failures keep whatever identity was known.
  let accountProbeRunning = false;
  let accountProbeAt = 0;
  const ACCOUNT_PROBE_THROTTLE_MS = 5 * 60 * 1000;

  async function probeSignedInAccount() {
    if (accountProbeRunning) return;
    if (Date.now() - accountProbeAt < ACCOUNT_PROBE_THROTTLE_MS) return;
    accountProbeRunning = true;
    accountProbeAt = Date.now();
    try {
      const res = await fetch('https://www.fab.com/i/users/me', {
        credentials: 'include',
        headers: { Accept: 'application/json' }
      });
      if (res.status === 401 || res.status === 403) {
        ns.claimHistory?.setAccount('fab', null);
        return;
      }
      if (!res.ok) return; // transient: keep the cached name
      const data = await res.json();
      const user = data && typeof data.user === 'object' && data.user ? data.user : data;
      const name = (user && (user.username || user.display_name || user.displayName || user.name)) || null;
      ns.claimHistory?.setAccount('fab', name ? String(name) : null);
    } catch (_) {
      /* identity detection is optional; never surface an error */
    } finally {
      accountProbeRunning = false;
    }
  }

  window.setTimeout(() => { probeSignedInAccount(); }, 3000);
  window.addEventListener('fab:navigation', () => { probeSignedInAccount(); });

  // ── Console diagnostics ───────────────────────────────────────────────
  window.__euFabDebug = {
    /** One-off scan report, regardless of the verbose setting. */
    scan() {
      const cards = scanFreeCards();
      console.log(`[Fab and Unity Assets] Catalog page: ${utils.isCatalogPage()} | path: ${utils.catalogPath()}`);
      console.log(`[Fab and Unity Assets] Found ${cards.length} free card(s).`);
      if (cards.length > 0) {
        console.log(`[Fab and Unity Assets] First card outerHTML (500 chars): ${cards[0].element.outerHTML.substring(0, 500)}`);
      }
      return cards;
    },
    /** Persistent selector diagnostics. __euFabDebug.verbose(true) to enable. */
    verbose(on) {
      const next = utils.setVerbose(on !== false);
      console.log(`[Fab and Unity Assets] Verbose logging ${next ? 'ON' : 'OFF'}`);
      return next;
    }
  };

  // Claims requested by the background (giveaway "Claim" button, auto-claim).
  // Same API path as the panel; the answer per id is what FAB reported:
  // 'claimed', 'owned', or the failure reason.
  async function claimListingsById(listings) {
    if (state.isRunning) return { error: 'busy' };
    accountProbeAt = 0;
    await probeSignedInAccount();
    const csrf = readCsrfToken();
    if (!csrf) return { error: 'signed_out' };

    state.shouldStop = false;
    const wanted = listings.filter((item) => item && typeof item.id === 'string' && item.id);
    const owned = await prefetchOwnedIds(wanted.map((item) => item.id));
    const speed = effectiveSpeedSettings();
    const shared = {
      concurrency: 1,
      basePaceMs: speed.apiClaimDelayMs,
      paceMs: speed.apiClaimDelayMs,
      nextSlotAt: 0,
      rateLimitUntil: 0,
      rateLimitHits: 0,
      cleanStreak: 0,
      blocked: false
    };

    const results = {};
    for (const item of wanted) {
      if (owned.has(item.id)) {
        results[item.id] = 'owned';
        continue;
      }
      const asset = { id: item.id, name: item.name || 'Unknown Asset', element: null };
      const result = await claimOneViaApi(asset, csrf, shared);
      if (result.outcome === 'claimed') {
        logToClaimHistory(asset, result.license, result.price || null);
        results[item.id] = 'claimed';
      } else if (result.outcome === 'skipped' && result.reason === 'already_owned') {
        results[item.id] = 'owned';
      } else if (result.outcome === 'blocked') {
        return { error: 'signed_out', results };
      } else {
        results[item.id] = result.reason || result.outcome;
      }
    }
    return { results };
  }

  ns.assetProcessor = {
    claimListingsById,
    getFreeAssetCards: scanFreeCards,
    processCard: processSingleAsset,
    processAllAssets: claimAllFreeAssets,
    processApiBatch: claimViaApiPool,
    claimAssetViaApi: claimOneViaApi,
    pickFreeLicense: chooseFreeOffer,
    isLicenseFree: isOfferFree,
    getCsrfToken: readCsrfToken,
    fetchListingStates: prefetchOwnedIds,
    resolveSpeedSettings: effectiveSpeedSettings,
    processLibraryBatch: batchLibraryAdds,
    verifyLibraryAdds: confirmLibraryAdds,
    bulkRevealButtons: revealAllButtons,
    findCardActionButton: locateActionButton,
    findCartButton: locateActionButton,
    getAssetName: readAssetName,
    getAssetId: readAssetId,
    isAlreadyOwned: cardShowsOwned,
    revealCardButtons: revealButtonsForCard,
    waitForLibraryAddConfirmation: waitForLibraryConfirmation,
    rehydrateAsset: rebindAssetElement
  };
})();
