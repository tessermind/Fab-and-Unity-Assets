// Superhive (Blender Market) scanner + bulk add-to-cart engine. Cart-only:
// nothing is ever purchased. Pagination imports cards from fetched pages into
// the live grid so one bulk run sees the whole loaded set.
(function () {
  'use strict';

  const ns = window.__euGrabber;
  if (!ns) return;

  const { utils, state, config } = ns;
  const t = (...args) => (ns.i18n?.t ? ns.i18n.t(...args) : args[0]);

  const PAGE_HOOKS = {
    card:          '.js-card-wrapper',
    cardLink:      'a[href^="/products/"]',
    cardPrice:     '.card-price',
    gridFallback:  'main, [role="main"], .product-list, .catalog, .products',
    pagyNav:       '.js-pagyContainer',
    pagyNextA:     '.js-pagyContainer li.page-item.next:not(.disabled) a[href]',
    pagyNextRel:   '.js-pagyContainer a[rel="next"]',
    productForm:   'form.button_to[action*="/cart_items"]',
    productBtn:    '.js-item-addToCart, .btn-add-to-cart',
    productPrice:  '.js-price-cart',
    cartBadge:     '.shopping-cart-badge',
  };

  const PANEL_BUTTONS = {
    loadMore: '#fab-grab-superhive-load-more',
    cartLoaded: '#fab-grab-superhive-cart-loaded',
  };

  const PAGE_HARD_LIMIT = 200;      // safety cap on endless pagination
  const THROTTLE_CEILING_MS = 8000; // cap on extra backoff under 429/503
  const PAGE_JITTER_MS = 600;
  const RATE_LIMIT_WAIT_MS = 15000; // max single rate-limit wait

  const UNAVAILABLE_RE = /currently\s+unavailable|no longer available|unpublished|out of stock|not available for purchase/i;
  const LISTING_FREE_RE = /^\$?0(\.0+)?\$?$|^free$/i;   // $0 / $0.00 / Free
  const PRODUCT_FREE_RE = /^\$0(\.0+)?\$?$|^free$/i;    // product-page re-check

  const assetGap = () => config.superhiveDelayBetweenAssets || 1200;
  const pageGap = () => config.superhivePageDelay || 700;
  const retryCeiling = () => (config.superhiveMaxRetries != null ? config.superhiveMaxRetries : 4);

  const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

  let throttlePenalty = 0;  // extra wait injected after throttled responses
  let blockedStreak = 0;    // consecutive 429/503 hits; trips the breaker

  const isPriceSortedAsc = () => {
    if (location.search.toLowerCase().includes('sort_price=asc')) return true;
    const sortSelect = document.querySelector('select[name="sort"], select[id*="sort"], .js-sort-select');
    if (sortSelect) {
      const chosen = sortSelect.options[sortSelect.selectedIndex]
        || sortSelect.querySelector('option[selected], option:checked');
      if (chosen) {
        const kind = chosen.getAttribute('data-type') || chosen.getAttribute('data-sort');
        if (kind === 'sort_price' && chosen.value === 'asc') return true;
      }
    }
    return false;
  };

  // Rate-limit aware fetch: honors Retry-After on 429/503, retries 5xx, and
  // throws once retries are exhausted so callers can mark the item failed.
  // The streak counter trips a circuit breaker to stop hammering the site.
  async function throttledFetch(url, init, attempt = 0) {
    const res = await fetch(url, { credentials: 'include', ...init });

    if (res.status === 429 || res.status === 503) {
      blockedStreak++;
      if (blockedStreak >= (config.superhiveMaxRateLimitStreak || 3)) {
        throw new Error('circuit_breaker');
      }
      if (attempt >= retryCeiling()) throw new Error('rate limited (429/503)');
      const retryAfter = parseFloat(res.headers.get('Retry-After'));
      const waitMs = Number.isFinite(retryAfter)
        ? retryAfter * 1000
        : Math.min(RATE_LIMIT_WAIT_MS, 2000 * 2 ** attempt) + Math.random() * 1000;
      throttlePenalty = Math.min(THROTTLE_CEILING_MS, throttlePenalty + 800);
      state.statusText = t('superhive_status_rate_limited', String(Math.round(waitMs / 1000)));
      await pause(waitMs);
      return throttledFetch(url, init, attempt + 1);
    }

    if (res.status >= 500) {
      if (attempt >= retryCeiling()) throw new Error(`server ${res.status}`);
      throttlePenalty = Math.min(THROTTLE_CEILING_MS, throttlePenalty + 400);
      await pause(1500 * (attempt + 1));
      return throttledFetch(url, init, attempt + 1);
    }

    blockedStreak = 0;
    throttlePenalty = Math.max(0, throttlePenalty - 100);
    return res;
  }

  /* ── Card parsing ─────────────────────────────────────────────────── */
  const priceTextOf = (card) => {
    const el = card.querySelector(PAGE_HOOKS.cardPrice);
    if (!el) return '';
    const spans = el.querySelectorAll('span');
    return (spans.length ? spans[spans.length - 1] : el).textContent.trim();
  };

  function isFree(card) {
    return LISTING_FREE_RE.test(priceTextOf(card).replace(/\s+/g, ''));
  }

  const productHrefOf = (card) => {
    const link = card.querySelector(PAGE_HOOKS.cardLink);
    return (link && link.getAttribute('href')) || `#${Math.random()}`;
  };

  const cardTitleOf = (card) => {
    const link = card.querySelector(PAGE_HOOKS.cardLink);
    if (link) {
      const ariaLabel = link.getAttribute('aria-label');
      if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();
      const text = link.textContent.trim();
      if (text) return text;
    }
    const heading = card.querySelector('[class*="title"], [class*="name"], h2, h3');
    if (heading && heading.textContent.trim()) return heading.textContent.trim();
    const href = productHrefOf(card);
    return href.startsWith('/products/') ? href.split('/').pop() : 'Superhive Product';
  };

  // Product URLs already imported during endless loading, for cross-page dedupe.
  let traveledSlugs = new Set();

  function resetSeen() {
    traveledSlugs = new Set();
  }

  const cardHost = () => {
    const first = document.querySelector(PAGE_HOOKS.card);
    if (first && first.parentElement) return first.parentElement;
    return document.querySelector(PAGE_HOOKS.gridFallback) || document.body;
  };

  function getFreeAssetCards() {
    const cards = [];
    for (const element of document.querySelectorAll(PAGE_HOOKS.card)) {
      // All cards are surfaced (non-free ones exist to be hidden when the
      // free-only filter is on); the bulk run re-filters by price on the page.
      traveledSlugs.add(productHrefOf(element));
      cards.push({
        element,
        name: cardTitleOf(element),
        id: productHrefOf(element),
        status: 'pending',
        claimButton: null,
        actionType: null,
      });
    }
    const freeCount = cards.filter((c) => isFree(c.element)).length;
    utils.log(`[Superhive] Detected ${cards.length} listing card(s) (${freeCount} free).`);
    return cards;
  }

  /* ── Availability re-check on the fetched product page ────────────── */
  const looksUnavailable = (doc) => {
    for (const el of doc.querySelectorAll(
      '.product-sidebar, .price-box, .action-wish, .product-info-header, .alert'
    )) {
      if (UNAVAILABLE_RE.test(el.textContent || '')) return true;
    }
    return false;
  };

  const bodyTextOf = (doc) => (doc.body ? doc.body.textContent : '');

  const NOT_SIGNED_IN_RE = /log\s*in|sign\s*in|create\s*account/i;
  const IN_CART_RE = /in\s+cart|added\s+to\s+cart|already\s+in\s+cart/i;
  const OWNED_RE = /you\s+own\s+this|already\s+owned|download\s+files?|purchased/i;

  /* ── Add one free product to cart ─────────────────────────────────── */
  // Returns true on success, { skip: '<reason>' } for a benign skip, or
  // throws on a hard failure.
  async function addItemToCart(href) {
    const page = await throttledFetch(href);
    if (!page.ok) throw new Error(`product page ${page.status}`);
    const doc = new DOMParser().parseFromString(await page.text(), 'text/html');

    if (looksUnavailable(doc)) return { skip: 'unavailable' };

    // The listing price can be stale; re-verify free on the product page.
    const priceEl = doc.querySelector(PAGE_HOOKS.productPrice);
    if (priceEl) {
      const compact = priceEl.textContent.trim().replace(/\s+/g, '');
      if (compact && !PRODUCT_FREE_RE.test(compact)) return { skip: 'not free' };
    }

    const form = doc.querySelector(PAGE_HOOKS.productForm);
    const button = form
      ? (form.querySelector('button[type="submit"], input[type="submit"], button, .js-item-addToCart, .btn-add-to-cart')
        || doc.querySelector(PAGE_HOOKS.productBtn))
      : doc.querySelector(PAGE_HOOKS.productBtn);

    if (!form || !button || button.disabled) {
      const bodyText = bodyTextOf(doc);
      if (!form && NOT_SIGNED_IN_RE.test(bodyText)) return { skip: 'not_signed_in' };
      if (IN_CART_RE.test(bodyText)) return { skip: 'already_in_cart' };
      if (OWNED_RE.test(bodyText) || (button && button.disabled)) return { skip: 'owned' };
      return { skip: 'no_cart_form' };
    }

    const actionUrl = new URL(form.getAttribute('action'), location.origin).href;
    const tokenInput = form.querySelector('input[name="authenticity_token"]');
    const csrfToken = (tokenInput && tokenInput.value) || '';

    const res = await throttledFetch(actionUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Accept: 'text/javascript, application/javascript, */*',
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-Token': csrfToken,
      },
      body: new URLSearchParams({ authenticity_token: csrfToken }).toString(),
    });
    if (!res.ok) throw new Error(`cart ${res.status}`);
    if (UNAVAILABLE_RE.test(await res.text())) return { skip: 'unavailable (server)' };

    // The product page carries the regular price next to the $0 add-to-cart
    // form; prefer it over the (possibly stale) card price.
    let price = null;
    for (const el of doc.querySelectorAll(
      '.price-box del, .price-box s, .regular-price, [class*="strike" i], del, s'
    )) {
      const text = el.textContent || '';
      if (!/\d/.test(text) || LISTING_FREE_RE.test(text.trim().replace(/\s+/g, ''))) continue;
      price = (ns.claimHistory && ns.claimHistory.parsePrice(text)) || price;
      if (price) break;
    }
    return { price };
  }

  // Free cards keep the regular price struck through next to $0/Free: a
  // <del>/<s>, a strike-styled node, or the first span of .card-price when
  // the current price is the last one. Best-effort: many free listings show
  // no regular price at all, and those simply claim without one.
  function extractRegularPrice(card) {
    if (!card || !ns.claimHistory || !ns.claimHistory.parsePrice) return null;
    for (const el of card.querySelectorAll(
      'del, s, [class*="strike" i], [class*="regular" i], [class*="was" i]'
    )) {
      const text = el.getAttribute('aria-label') || el.textContent || '';
      if (!/\d/.test(text)) continue;
      const price = ns.claimHistory.parsePrice(text);
      if (price && price.amount > 0) return price;
    }
    const priceEl = card.querySelector(PAGE_HOOKS.cardPrice);
    if (priceEl) {
      for (const span of priceEl.querySelectorAll('span')) {
        const text = span.textContent.trim();
        if (!/\d/.test(text) || LISTING_FREE_RE.test(text.replace(/\s+/g, ''))) continue;
        const price = ns.claimHistory.parsePrice(text);
        if (price && price.amount > 0) return price;
      }
    }
    return null;
  }

  const logClaimToHistory = (id, name, price) => {
    ns.claimHistory?.addClaim({
      id,
      name,
      source: 'superhive',
      url: id && id.startsWith('/products/')
        ? new URL(id, location.origin).href
        : (id || null),
      license: null,
      price: price || null,
    });
  };

  /* ── Endless pagination state ─────────────────────────────────────── */
  const paging = {
    running: false,
    stop: false,
    done: false,
    paused: false,
    stoppedEarly: false,
    bypassGate: false,
    promise: null,
    nextUrl: undefined,
    pages: 1,
    pagesInBurst: 0,
    total: null,
  };

  const findNextPageUrl = (doc) => {
    const anchor = doc.querySelector(PAGE_HOOKS.pagyNextA)
      || doc.querySelector(PAGE_HOOKS.pagyNextRel);
    const href = anchor && anchor.getAttribute('href');
    return (href && href !== '#') ? new URL(href, location.origin).href : null;
  };

  const readTotalCount = (doc) => {
    const nav = doc.querySelector(PAGE_HOOKS.pagyNav);
    const match = ((nav && nav.textContent) || '').match(/of\s+([\d,]+)\s+in total/i);
    return match ? parseInt(match[1].replace(/,/g, ''), 10) : null;
  };

  const setPagyVisible = (visible) => {
    for (const node of document.querySelectorAll(`${PAGE_HOOKS.pagyNav} .pagy-bootstrap-nav`)) {
      node.style.display = visible ? '' : 'none';
    }
  };

  // The panel gate ("Load More Pages" / "Cart Loaded Products") only shows
  // while pagination is paused with more pages available.
  const syncPanelGateButtons = () => {
    try {
      const gateVisible = !!(paging.paused && !paging.done && paging.nextUrl);
      const loadMoreBtn = document.querySelector(PANEL_BUTTONS.loadMore);
      if (loadMoreBtn) loadMoreBtn.style.display = gateVisible ? '' : 'none';
      const cartBtn = document.querySelector(PANEL_BUTTONS.cartLoaded);
      if (cartBtn) cartBtn.style.display = gateVisible ? '' : 'none';
    } catch (_) {}
  };

  async function runPagination(isResume) {
    paging.running = true;
    paging.stop = false;
    paging.paused = false;
    if (!isResume) paging.pagesInBurst = 0;
    if (paging.total == null) paging.total = readTotalCount(document);
    setPagyVisible(false);
    if (paging.nextUrl === undefined) paging.nextUrl = findNextPageUrl(document);

    const visited = new Set([location.href]);
    const host = cardHost();
    let fetched = 0;
    const sortedAsc = isPriceSortedAsc();
    const pageBudget = config.superhivePageBudget || 5;

    if (!sortedAsc) {
      state.statusText = t('superhive_status_unsorted_notice', String(pageBudget));
      utils.log(`[Superhive] Listing is not price-ascending sorted. Relying on page budget (${pageBudget}).`);
    }

    try {
      while (paging.nextUrl && !paging.stop && fetched < PAGE_HARD_LIMIT) {
        if (visited.has(paging.nextUrl)) break;
        visited.add(paging.nextUrl);
        state.statusText = t('superhive_status_loading_page', String(paging.pages + 1));

        const res = await throttledFetch(paging.nextUrl);
        if (!res.ok) throw new Error(`page ${res.status}`);
        const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
        if (paging.total == null) paging.total = readTotalCount(doc);

        const batch = document.createDocumentFragment();
        let added = 0;
        let hitPaidWhileAsc = false;

        for (const card of doc.querySelectorAll(PAGE_HOOKS.card)) {
          if (sortedAsc && !isFree(card)) {
            hitPaidWhileAsc = true;
            utils.log('[Superhive] Price-ascending early stop: reached first non-free card.');
            break;
          }
          const key = productHrefOf(card);
          if (traveledSlugs.has(key)) continue;
          traveledSlugs.add(key);
          batch.appendChild(document.importNode(card, true));
          added++;
        }

        if (added > 0) host.appendChild(batch);
        paging.pages++;
        paging.pagesInBurst++;
        fetched++;

        state.assetsFound = getFreeAssetCards();
        state.assetsTotal = state.assetsFound.length;
        applyHideNonFree();

        if (sortedAsc && hitPaidWhileAsc) {
          paging.done = true;
          paging.stoppedEarly = true;
          paging.nextUrl = null;
          state.statusText = t('superhive_status_stopped_past_free', String(state.assetsFound.length));
          utils.log(`[Superhive] Early stop triggered — found ${state.assetsFound.length} free products.`);
          break;
        }

        paging.nextUrl = findNextPageUrl(doc);
        if (!added && !paging.nextUrl) break;

        if (paging.pagesInBurst >= pageBudget && paging.nextUrl) {
          paging.paused = true;
          state.statusText = t('superhive_status_budget_reached',
            String(paging.pages), String(state.assetsFound.length));
          utils.log(`[Superhive] Page budget reached (${pageBudget} pages). Pausing pagination.`);
          break;
        }

        if (paging.nextUrl && !paging.stop) {
          await pause(pageGap() + throttlePenalty + Math.random() * PAGE_JITTER_MS);
        }
      }
      if (!paging.paused) {
        paging.done = !paging.nextUrl || paging.stoppedEarly;
      }
    } catch (err) {
      if (err.message === 'circuit_breaker') {
        paging.paused = true;
        state.statusText = t('superhive_status_circuit_breaker',
          String(config.superhiveMaxRateLimitStreak || 3));
        utils.log('[Superhive] Circuit breaker triggered after rate limit streak.', 'warn');
      } else {
        utils.log(`[Superhive] pagination error: ${err.message}`, 'warn');
        state.statusText = t('superhive_status_page_failed', err.message);
      }
    } finally {
      paging.running = false;
      paging.promise = null;
      if (paging.done) {
        if (!paging.stoppedEarly) {
          state.statusText = t('superhive_status_pages_done', String(state.assetsFound.length));
        }
        utils.log('[Superhive] Endless pagination complete.');
      }
      syncPanelGateButtons();
      applyHideNonFree();
    }
  }

  function loadAllPages(isResume) {
    if (paging.promise) return paging.promise;
    paging.promise = runPagination(isResume);
    return paging.promise;
  }

  // "Cart Loaded Products": cart what is already loaded even though the
  // pagination gate would otherwise block the run.
  async function cartLoadedAssets() {
    paging.bypassGate = true;
    if (ns.controller) {
      await ns.controller.start('superhive', processAllAssets);
    } else {
      await processAllAssets();
    }
  }

  /* ── Free-only / hide-non-free filter ─────────────────────────────── */
  function applyHideNonFree() {
    if (state.isRunning) return;
    const hideActive = config.superhiveFreeOnly && config.superhiveHideNonFree;
    for (const card of document.querySelectorAll(PAGE_HOOKS.card)) {
      if (!hideActive) {
        card.style.display = '';
        continue;
      }
      card.style.display = isFree(card) ? '' : 'none';
    }
  }

  /* ── Bulk add-to-cart run ─────────────────────────────────────────── */
  async function processAllAssets() {
    state.statusText = t('controller_scanning');
    utils.log('[Superhive] Scanning listing for free products...');

    // Respect pagination: gate when a burst budget stopped it, wait if still on.
    if (config.superhiveEndlessPagination && !paging.done) {
      if (paging.paused && !paging.bypassGate) {
        state.statusText = t('superhive_status_cart_gate', String(state.assetsFound.length));
        utils.log(`[Superhive] Paging paused (${state.assetsFound.length} products loaded). Click "Cart Loaded Products" to proceed or "Load More Pages" to continue pagination.`);
        syncPanelGateButtons();
        return;
      }
      if (!paging.bypassGate) {
        state.statusText = t('superhive_status_waiting_pages');
        await loadAllPages();
      }
      if (!paging.done && !paging.bypassGate) {
        state.statusText = t('superhive_status_cart_gate', String(state.assetsFound.length));
        utils.log('[Superhive] Pagination paused — click "Cart Loaded Products" to proceed or "Load More Pages" to continue pagination.', 'warn');
        syncPanelGateButtons();
        return;
      }
    }
    paging.bypassGate = false;

    // Re-scan the live DOM after pagination so the list reflects reality.
    const allCards = getFreeAssetCards();
    state.assetsFound = allCards;

    const cards = allCards.filter(
      (entry) => isFree(entry.element) && entry.element.style.display !== 'none'
    );
    state.assetsTotal = cards.length;

    if (cards.length === 0) {
      state.statusText = t('assets_none_found');
      utils.log('[Superhive] No free products on this listing.');
      applyHideNonFree();
      return;
    }

    // Login guard: check the first card's product page before the bulk loop so
    // a signed-out session aborts instead of skipping everything.
    try {
      const probe = await throttledFetch(productHrefOf(cards[0].element));
      if (probe.ok) {
        const probeDoc = new DOMParser().parseFromString(await probe.text(), 'text/html');
        const probeBody = bodyTextOf(probeDoc);
        const signedOut = !probeDoc.querySelector(PAGE_HOOKS.productForm)
          && NOT_SIGNED_IN_RE.test(probeBody);
        const alreadyOwned = OWNED_RE.test(probeBody);
        if (signedOut && !alreadyOwned) {
          state.statusText = t('superhive_status_not_signed_in');
          utils.log('[Superhive] Not signed in to Superhive. Aborting bulk run.', 'warn');
          return;
        }
      }
    } catch (_) {
      // A network hiccup on the single probe should not abort the run.
    }

    utils.log(`[Superhive] Adding ${cards.length} free product(s) to cart...`);
    state.statusText = t('controller_claiming_n', '0', String(cards.length));

    for (let i = 0; i < cards.length; i++) {
      if (state.shouldStop) {
        utils.log('[Superhive] Stopped by user.');
        state.statusText = t('controller_stopped');
        break;
      }

      const asset = cards[i];
      asset.status = 'processing';
      const href = productHrefOf(asset.element);
      const name = asset.name;
      const price = extractRegularPrice(asset.element); // best-effort savings
      state.statusText = t('superhive_status_carting',
        String(i + 1), String(cards.length),
        String(state.assetsClaimed), String(state.assetsSkipped), String(state.assetsFailed));

      try {
        const result = await addItemToCart(href);
        if (result && result.skip) {
          asset.status = 'skipped';
          state.assetsSkipped++;
          utils.log(`[Superhive] Skipped "${name}": ${result.skip}`, 'warn');
        } else {
          asset.status = 'claimed';
          state.assetsClaimed++;
          logClaimToHistory(href, name, (result && result.price) || price);
          utils.log(`[Superhive] Added "${name}" to cart.`);
        }
      } catch (err) {
        asset.status = 'failed';
        state.assetsFailed++;
        utils.log(`[Superhive] Failed "${name}": ${err.message}`, 'error');
      }

      if (i < cards.length - 1 && !state.shouldStop) {
        const gap = assetGap();
        await pause(gap + throttlePenalty + gap * 0.25 * (Math.random() - 0.5));
      }
    }

    const summary = t('controller_summary_simple',
      String(state.assetsClaimed), String(state.assetsFailed));
    state.statusText = summary;
    utils.log(`[Superhive] ${summary}`);

    // Bring the on-page cart badge back in sync after the run.
    syncCartBadge();
  }

  const syncCartBadge = () => {
    try {
      throttledFetch(location.href)
        .then((res) => res.text())
        .then((html) => {
          const doc = new DOMParser().parseFromString(html, 'text/html');
          const fresh = doc.querySelector(PAGE_HOOKS.cartBadge);
          if (!fresh) return;
          const live = document.querySelector(PAGE_HOOKS.cartBadge);
          if (live) live.textContent = fresh.textContent.trim();
        })
        .catch(() => {});
    } catch (_) {}
  };

  // Contract surface shared with the island panel and the controller.
  ns.assetProcessor = {
    getFreeAssetCards,
    processAllAssets,
    cartLoadedAssets,
    isFree,
    applyHideNonFree,
    loadAllPages,
    resetSeen,
    paging,
  };
})();
