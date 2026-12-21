// Unity Asset Store listing scanner and claim engine. Free cards are claimed
// through the storefront's own AddToDownload GraphQL mutation, no navigation.
(function () {
  'use strict';

  const ns = window.__euGrabber;
  if (!ns) return;

  const { utils, state, config } = ns;
  const t = (...args) => (ns.i18n?.t ? ns.i18n.t(...args) : args[0]);

  const CLAIM_API = 'https://assetstore.unity.com/api/graphql';
  const CLAIM_MUTATION = 'mutation AddToDownload($id: String!) { addToDownload(id: $id) { id userOverview { lastDownloadAt: last_downloaded_at __typename } userEntitlement { id orderId grantTime __typename } __typename } }';

  // Current /listing cards expose stable data-test hooks; the class-based
  // selectors stay as fallbacks while the new storefront rolls out.
  const CARD_SELECTORS = {
    currentProductLink: 'a[data-test="product-card-name"][href*="/packages/"]',
    legacyProductCard: ['div._3YDeD', '[class*="packageCard"]', '[class*="PackageCard"]'],
    productLink: 'a[data-test="product-card-name"][href*="/packages/"], a[href*="/packages/"]',
    productTitle: ['a[data-test="product-card-name"]', 'div[data-test="package-title"]', '[class*="packageName"]', '[class*="title"]'],
    nextButton: 'button[aria-label="Next"]:not(:disabled), button[label="Next"]:not(:disabled)',
  };

  const readCsrfCookie = () => {
    const parts = `; ${document.cookie}`.split('; _csrf=');
    return parts.length === 2 ? parts.pop().split(';').shift() : null;
  };

  const squashedText = (node) =>
    String(node?.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

  // Leaf-node text equality avoids substring traps: a product titled
  // "Importer Pro" must not read as the legacy "import" owned-state.
  const hasLeafLabel = (root, expected) => {
    if (!root) return false;
    const wanted = String(expected ?? '').toLowerCase();
    for (const el of root.querySelectorAll('*')) {
      if (el.children.length === 0 && squashedText(el) === wanted) return true;
    }
    return false;
  };

  const collectListingCards = () => {
    const currentLinks = document.querySelectorAll(CARD_SELECTORS.currentProductLink);
    if (currentLinks.length > 0) {
      const hosts = new Set();
      for (const link of currentLinks) {
        const host = link.closest('li');
        if (host) hosts.add(host);
      }
      if (hosts.size > 0) return [...hosts];
    }

    for (const legacySelector of CARD_SELECTORS.legacyProductCard) {
      const legacyCards = document.querySelectorAll(legacySelector);
      if (legacyCards.length > 0) return [...legacyCards];
    }
    return [];
  };

  const isClaimableFreeCard = (card) => {
    const flatText = squashedText(card);
    const isCurrentCard = !!card.querySelector(CARD_SELECTORS.currentProductLink);
    const looksFree = hasLeafLabel(card, 'free');

    let alreadyOwned;
    if (isCurrentCard) {
      // Match current storefront status labels exactly.
      alreadyOwned = hasLeafLabel(card, 'you own this asset')
        || hasLeafLabel(card, 'purchased')
        || hasLeafLabel(card, 'purchased seat(s)');
    } else {
      alreadyOwned = flatText.includes('you own this asset')
        || flatText.includes('open in unity')
        || flatText.includes('import');
    }

    // Old cards shipped an explicit Add to My Assets action; the new listing
    // cards have no claim button at all, so free-price is the trigger there.
    const hadClaimButton = flatText.includes('add to my assets');
    return (looksFree || hadClaimButton) && !alreadyOwned;
  };

  function getFreeUnownedProducts() {
    return collectListingCards().filter(isClaimableFreeCard);
  }

  function extractProductId(card) {
    for (const link of card.querySelectorAll(CARD_SELECTORS.productLink)) {
      const href = link.getAttribute('href') || link.href;
      if (!href) continue;
      const packagePath = href.match(/\/packages\/package\/(\d+)(?:[/?#]|$)/);
      if (packagePath) return packagePath[1];
      const slugTail = href.match(/-(\d+)(?:[/?#]|$)/);
      if (slugTail) return slugTail[1];
    }
    return null;
  }

  function extractProductName(card) {
    for (const titleSelector of CARD_SELECTORS.productTitle) {
      const titleNode = card.querySelector(titleSelector);
      if (titleNode && titleNode.innerText.trim()) return titleNode.innerText.trim();
    }
    const link = card.querySelector(CARD_SELECTORS.productLink);
    if (link) {
      const ariaLabel = link.getAttribute('aria-label');
      if (ariaLabel) return ariaLabel.trim();
      if (link.textContent.trim()) return link.textContent.trim();
    }
    return 'Unknown Product';
  }

  async function claimViaGraphql(id) {
    const csrfToken = readCsrfCookie();
    if (!csrfToken) throw new Error('CSRF token not found. User might not be logged in.');

    const response = await fetch(CLAIM_API, {
      method: 'POST',
      credentials: 'include',
      headers: {
        operations: 'AddToDownload',
        'x-csrf-token': csrfToken,
        'x-requested-with': 'XMLHttpRequest',
        'x-source': 'storefront, storefront',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        query: CLAIM_MUTATION,
        variables: { id },
        operationName: 'AddToDownload',
      }),
    });

    if (!response.ok) throw new Error(`HTTP Error: ${response.status}`);

    const data = await response.json();
    if (data?.data?.addToDownload) return true;
    throw new Error('Invalid GraphQL response or asset already owned.');
  }

  // Discount cards strike through the old price: <span class="price"> with a
  // <del>/<s>, data-test price slots, or "was"/RRP copy. Best-effort: a card
  // that shows no parseable amount simply claims without a price.
  function extractOriginalPrice(card) {
    if (!card || !ns.claimHistory || !ns.claimHistory.parsePrice) return null;
    for (const el of card.querySelectorAll(
      'del, s, [class*="strike" i], [data-test*="price" i], ' +
      '[data-testid*="price" i], .price, span.price'
    )) {
      const text = el.getAttribute('aria-label') || el.textContent || '';
      if (!/\d/.test(text)) continue;
      const price = ns.claimHistory.parsePrice(text);
      if (price && price.amount > 0) return price;
    }
    const was = card.textContent.match(/(?:was|rrp|list\s*price)\s*[^\d]{0,3}[\d][\d.,]*/i);
    if (was) {
      const price = ns.claimHistory.parsePrice(was[0]);
      if (price && price.amount > 0) return price;
    }
    return null;
  }

  const logClaimToHistory = (id, name, price) => {
    ns.claimHistory?.addClaim({
      id,
      name,
      source: 'unity',
      url: id ? `https://assetstore.unity.com/packages/package/${id}` : null,
      license: null,
      price: price || null,
    });
  };

  async function processProduct(card, index) {
    const id = extractProductId(card);
    const name = extractProductName(card);
    const price = extractOriginalPrice(card); // read before the claim re-renders
    const asset = state.assetsFound[index];
    if (asset) asset.status = 'processing';
    utils.log(`[Unity] Processing: ${name} (ID: ${id || 'N/A'})`);

    if (!id) {
      utils.log(`[Unity] Could not extract ID for: ${name}`, 'warn');
      if (asset) asset.status = 'failed';
      state.assetsFailed++;
      return false;
    }

    try {
      await utils.retryWithBackoff(() => claimViaGraphql(id), config.maxRetries || 2, 1000);
      if (asset) asset.status = 'claimed';
      state.assetsClaimed++;
      logClaimToHistory(id, name, price);
      utils.log(`[Unity] Claimed: ${name}`);
      return true;
    } catch (err) {
      utils.log(`[Unity] Failed: ${name} - ${err.message}`, 'error');
      if (asset) asset.status = 'failed';
      state.assetsFailed++;
      return false;
    }
  }

  function getFreeAssetCards() {
    const cards = getFreeUnownedProducts().map((element) => ({
      element,
      name: extractProductName(element),
      id: extractProductId(element),
      status: 'pending',
      claimButton: null,
      actionType: null,
    }));
    utils.log(`[Unity] Found ${cards.length} free unowned asset(s).`);
    return cards;
  }

  // Pagination is client-side, so there is no load event to wait for: poll
  // until the card fingerprint changes from what was on the previous page.
  const waitForRenderedPage = async (previousIds) => {
    let attempts = 15;
    while (!state.shouldStop && attempts > 0) {
      await utils.wait(1000);
      const products = getFreeUnownedProducts();
      const currentIds = products.map(extractProductId).join(',');
      if (products.length > 0 && currentIds !== previousIds) return;
      attempts--;
    }
  };

  async function goToNextPage() {
    const nextButton = document.querySelector(CARD_SELECTORS.nextButton);
    if (!nextButton) {
      utils.log('[Unity] No more pages.');
      return;
    }

    const pageDelay = config.unityDelayBeforeNextPage || 10000;
    utils.log(`[Unity] Next page in ${pageDelay}ms...`);
    state.statusText = t('controller_waiting_page');
    await utils.wait(pageDelay);
    if (state.shouldStop) return;

    const previousIds = getFreeUnownedProducts().map(extractProductId).join(',');
    nextButton.click();
    await waitForRenderedPage(previousIds);

    if (!state.shouldStop && getFreeUnownedProducts().length > 0) await processAllAssets();
  }

  async function processAllAssets() {
    state.statusText = t('controller_scanning');
    utils.log('[Unity] Scanning for free assets...');
    state.assetsFound = getFreeAssetCards();
    state.assetsTotal = state.assetsFound.length;

    if (state.assetsFound.length === 0) {
      state.statusText = t('assets_none_found');
      utils.log('[Unity] No free assets on this page.');
      return;
    }

    utils.log(`[Unity] Processing ${state.assetsFound.length} asset(s)...`);
    state.statusText = t('controller_claiming_n', '0', String(state.assetsTotal));
    const products = getFreeUnownedProducts();

    for (let i = 0; i < state.assetsFound.length; i++) {
      if (state.shouldStop) {
        utils.log('[Unity] Stopped by user.');
        state.statusText = t('controller_stopped');
        break;
      }
      state.statusText = t('controller_claiming_n', String(i + 1), String(state.assetsTotal));
      await processProduct(products[i], i);

      if (i < state.assetsFound.length - 1 && !state.shouldStop) {
        const baseGap = config.unityDelayBetweenProducts || 500;
        await utils.wait(baseGap + baseGap * 0.2 * (Math.random() - 0.5));
      }
    }

    const summary = t('controller_summary_simple', String(state.assetsClaimed), String(state.assetsFailed));
    state.statusText = summary;
    utils.log(`[Unity] ${summary}`);
    if (config.unityAutoPaginate !== false && !state.shouldStop) await goToNextPage();
  }

  // ── Signed-in account probe (DOM only, never throws) ────────────────
  // The store header shows the signed-in name in the account-menu avatar alt
  // text or a user-info label. Detection is throttled and misses keep the
  // previously cached name; no identity means no write.
  let unityAccountProbeAt = 0;
  const UNITY_ACCOUNT_PROBE_THROTTLE_MS = 5 * 60 * 1000;
  const UNITY_ACCOUNT_SELECTORS = [
    "button[aria-label*='profile' i] img",
    "header button[aria-label*='ccount'] img",
    "button[aria-label*='ccount'] img",
    '.user-info',
    '#unity-menu-login span',
    '[data-testid*="user"] span',
    '[data-test*="user"] span',
  ];
  const UNITY_ACCOUNT_NOISE = /^(sign\s*in|log\s*in|account|profile)$/i;

  async function askGraphqlForAccount() {
    const csrfToken = readCsrfCookie();
    if (!csrfToken) return undefined;
    const res = await fetch(CLAIM_API, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'x-csrf-token': csrfToken,
        'x-requested-with': 'XMLHttpRequest',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ query: 'query CurrentUser { currentUser { id name username } }', variables: {} }),
    });
    if (!res.ok) return undefined;
    const body = await res.json();
    if (!body || !body.data || !('currentUser' in body.data)) return undefined;
    const user = body.data.currentUser;
    if (!user) return null;
    return String(user.name || user.username || '').trim() || undefined;
  }

  async function probeUnityAccount() {
    try {
      if (Date.now() - unityAccountProbeAt < UNITY_ACCOUNT_PROBE_THROTTLE_MS) return;
      unityAccountProbeAt = Date.now();
      // undefined: the API did not say; null: it said nobody is signed in.
      const fromApi = await askGraphqlForAccount().catch(() => undefined);
      if (fromApi !== undefined) {
        ns.claimHistory?.setAccount('unity', fromApi);
        return;
      }
      for (const selector of UNITY_ACCOUNT_SELECTORS) {
        for (const el of document.querySelectorAll(selector)) {
          const text = String(el.getAttribute('alt') || el.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
          if (!text || text.length > 80) continue;
          if (UNITY_ACCOUNT_NOISE.test(text)) continue;
          ns.claimHistory?.setAccount('unity', text);
          return;
        }
      }
      // Header not rendered yet: allow a later pass to try again.
      unityAccountProbeAt = 0;
    } catch (_) {
      /* identity detection is optional; never surface an error */
    }
  }

  window.setTimeout(() => { probeUnityAccount(); }, 3000);

  ns.assetProcessor = {
    getFreeAssetCards,
    processAllAssets,
    processProduct,
    getFreeUnownedProducts,
    extractProductId,
    extractProductName,
    redeemProduct: claimViaGraphql,
  };
})();
