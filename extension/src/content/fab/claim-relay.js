// Answers the background's FAB_CLAIM_LISTINGS request from inside fab.com, so
// the claim runs with the user's own session and CSRF cookie.
(function () {
  'use strict';

  if (window.__euClaimRelay) return;
  window.__euClaimRelay = true;

  const ns = window.__euGrabber;
  const LISTING_ID = /^[\w-]{1,64}$/;
  const MAX_ITEMS = 20;

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== 'FAB_CLAIM_LISTINGS') return false;

    const listings = (Array.isArray(msg.listings) ? msg.listings : [])
      .filter((item) => item && LISTING_ID.test(item.id))
      .slice(0, MAX_ITEMS)
      .map((item) => ({ id: item.id, name: String(item.name || '').slice(0, 200) }));

    if (!ns || !ns.assetProcessor || !ns.assetProcessor.claimListingsById) {
      sendResponse({ error: 'not_ready' });
      return false;
    }

    ns.assetProcessor.claimListingsById(listings)
      .then(sendResponse)
      .catch((err) => sendResponse({ error: (err && err.message) || 'claim_failed' }));
    return true;
  });
})();
