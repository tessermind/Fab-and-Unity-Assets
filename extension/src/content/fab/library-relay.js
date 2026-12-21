// Authenticated same-origin fetch relay for library sync.
//
// The options page talks to the FAB API directly, but when the session cookie
// is not attached to extension-origin requests we need a caller that genuinely
// runs on fab.com — this content script is that caller, nothing more.
//
// Hard-scoped to /i/library/ paths so it can never degrade into a generic
// authenticated request proxy.
(function () {
  'use strict';

  if (window.__euLibraryRelay) return;
  window.__euLibraryRelay = true;

  const LIBRARY_API_PATH = /^\/i\/library\//;

  async function relayFetch(rawPath) {
    const path = String(rawPath || '');
    if (!LIBRARY_API_PATH.test(path)) {
      return { ok: false, error: 'blocked_path' };
    }

    const res = await fetch(path, {
      credentials: 'include',
      headers: { Accept: 'application/json' }
    });

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        retryAfter: res.headers.get('Retry-After')
      };
    }
    return { ok: true, json: await res.json() };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== 'FAB_LIBRARY_RELAY_FETCH') return false;

    relayFetch(msg.path)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err.message || 'relay_error' }));

    return true; // keep the message port open for the async response
  });
})();
