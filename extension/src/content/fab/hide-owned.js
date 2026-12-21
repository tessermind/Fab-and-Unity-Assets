// Hides catalog cards that are already saved in the user's library, so the
// visible grid contains only claimable assets.
(function () {
  'use strict';

  const ns = (window.__euGrabber ??= {});
  if (!ns.utils) return;

  const { utils, config } = ns;

  const STYLE_ID = 'eu-hide-owned-style';
  const HIDDEN_CLASS = 'eu-hidden-owned';
  const OWNED_LABEL = 'Saved in My Library';
  const STARTUP_DELAY_MS = 500;

  let observer = null;
  let hiddenCount = 0;
  let processed = new WeakSet();
  let active = false;

  // The "Saved in My Library" label is English-only, so ownership also comes
  // from FAB's listing-states API, which answers the same in every language.
  const ownedIds = new Set();
  const askedIds = new Set();
  const cardsById = new Map();
  let lookupTimer = null;

  function listingIdOf(card) {
    const link = card.querySelector('a[href*="/listings/"]');
    const match = link && link.getAttribute('href').match(/\/listings\/([^/?#]+)/);
    return match ? match[1] : null;
  }

  function hideCard(card) {
    if (card.classList.contains(HIDDEN_CLASS)) return;
    card.classList.add(HIDDEN_CLASS);
    hiddenCount++;
  }

  function scheduleOwnershipLookup() {
    clearTimeout(lookupTimer);
    lookupTimer = setTimeout(lookupOwnership, 400);
  }

  async function lookupOwnership() {
    const fetchStates = ns.assetProcessor && ns.assetProcessor.fetchListingStates;
    const ids = [...cardsById.keys()].filter((id) => !askedIds.has(id));
    if (!fetchStates || ids.length === 0) return;
    ids.forEach((id) => askedIds.add(id));

    const owned = await fetchStates(ids);
    for (const id of owned) ownedIds.add(id);
    if (!active) return;
    for (const id of owned) {
      const card = cardsById.get(id);
      if (card && card.isConnected) hideCard(card);
    }
  }

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `.${HIDDEN_CLASS} { display: none !important; }`;
    (document.head || document.documentElement).appendChild(style);
  }

  function removeStyle() {
    document.getElementById(STYLE_ID)?.remove();
  }

  // Prefer the claimer's authoritative check; fall back to DOM heuristics for
  // pages scanned before the claimer module is ready.
  function isSavedInLibrary(card) {
    if (ns.assetProcessor?.isAlreadyOwned) return ns.assetProcessor.isAlreadyOwned(card);

    const successEls = card.querySelectorAll(
      '.fabkit-Typography-root[class*="intent-success"], [class*="intent-success"]'
    );
    if ([...successEls].some((el) => el.textContent.includes(OWNED_LABEL))) return true;

    const checkIcons = card.querySelectorAll('i.edsicon-check-circle-filled, i[class*="check-circle"]');
    for (const icon of checkIcons) {
      const box = icon.closest('div');
      if (box?.textContent.includes(OWNED_LABEL)) return true;
    }

    const leaves = card.querySelectorAll('div, span, p');
    for (const leaf of leaves) {
      if (leaf.children.length === 0 && leaf.textContent.includes(OWNED_LABEL)) return true;
    }

    return false;
  }

  // Walk up from each listing link until the ancestor holding exactly one
  // thumbnail; that ancestor is the card container.
  function collectCardContainers() {
    const containers = [];
    const seen = new Set();

    for (const link of document.querySelectorAll('a[href*="/listings/"]')) {
      let node = link.parentElement;
      while (node && node !== document.body) {
        if (node.querySelector('.fabkit-Thumbnail-root')) {
          if (!seen.has(node)) {
            seen.add(node);
            containers.push(node);
          }
          break;
        }
        node = node.parentElement;
      }
    }

    return containers;
  }

  function processCard(card) {
    if (processed.has(card)) return;
    processed.add(card);

    if (!utils.isCatalogPage()) return;

    const id = listingIdOf(card);
    if (isSavedInLibrary(card) || (id && ownedIds.has(id))) {
      hideCard(card);
      return;
    }
    if (id && !askedIds.has(id)) {
      cardsById.set(id, card);
      scheduleOwnershipLookup();
    }
  }

  function processAddedNodes(addedNodes) {
    if (!utils.isCatalogPage()) return;
    const hasListingLink = [...addedNodes].some(
      (node) => node.nodeType === 1 && node.querySelector?.('a[href*="/listings/"]')
    );
    if (hasListingLink) {
      for (const card of collectCardContainers()) processCard(card);
    }
  }

  function rescanEverything() {
    if (!utils.isCatalogPage()) return;
    processed = new WeakSet();
    hiddenCount = 0;
    for (const card of collectCardContainers()) processCard(card);
  }

  function attachObserver() {
    if (observer) return;
    observer = new MutationObserver((mutations) => {
      if (!active) return;
      for (const mutation of mutations) {
        if (mutation.addedNodes.length > 0) processAddedNodes(mutation.addedNodes);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  function detachObserver() {
    observer?.disconnect();
    observer = null;
  }

  function revealAllCards() {
    for (const card of document.querySelectorAll(`.${HIDDEN_CLASS}`)) {
      card.classList.remove(HIDDEN_CLASS);
    }
    hiddenCount = 0;
  }

  function activate() {
    if (active) return;
    active = true;
    injectStyle();
    rescanEverything();
    attachObserver();
    utils.log(`[HideOwned] Active. Hidden ${hiddenCount} owned asset(s).`);
  }

  function deactivate() {
    if (!active) return;
    active = false;
    detachObserver();
    revealAllCards();
    removeStyle();
    utils.log('[HideOwned] Stopped. Restored all hidden assets.');
  }

  function toggleFeature() {
    if (active) deactivate();
    else activate();
    return active;
  }

  function scheduleStartup() {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => setTimeout(activate, STARTUP_DELAY_MS));
    } else {
      setTimeout(activate, STARTUP_DELAY_MS);
    }
  }

  ns.loadConfig().then(() => {
    if (config.hideOwnedAssets) scheduleStartup();
  });

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync' || !changes.hideOwnedAssets) return;
      const enabled = !!changes.hideOwnedAssets.newValue;
      if (enabled && !active) activate();
      else if (!enabled && active) deactivate();
    });
  } catch (_) { /* storage may be unavailable in some contexts */ }

  // Registered once; the guard below makes it a no-op while the feature is off,
  // so toggling repeatedly never stacks listeners.
  window.addEventListener('fab:navigation', () => {
    if (active && utils.isCatalogPage()) rescanEverything();
  });

  ns.hideOwned = {
    start: activate,
    stop: deactivate,
    toggle: toggleFeature,
    isActive: () => active,
    getHiddenCount: () => hiddenCount,
    isOwnedId: (id) => ownedIds.has(id),
    scanAll: rescanEverything
  };
})();
