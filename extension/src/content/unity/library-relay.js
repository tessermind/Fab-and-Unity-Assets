// Unity library sync relay.
//
// The options page cannot reach the Unity GraphQL endpoint directly: its
// _csrf cookie is domain-locked to assetstore.unity.com. This content script
// is the only extension caller that can mint a same-origin, cookie'd request,
// so the sync engine routes every page through it.
//
// It accepts a pre-built GraphQL document (never a free-form URL) and POSTs it
// to the batch endpoint. Nothing else.
(function () {
  'use strict';

  if (window.__euUnityLibraryRelay) return;
  window.__euUnityLibraryRelay = true;

  const BATCH_ENDPOINT = '/api/graphql/batch';

  const readCookie = (name) => {
    const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
    return match ? decodeURIComponent(match[1]) : '';
  };

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== 'UNITY_LIBRARY_RELAY_FETCH') return false;

    const query = String(msg.query || '');
    if (!query) {
      sendResponse({ ok: false, error: 'empty_query' });
      return false;
    }

    fetch(BATCH_ENDPOINT, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'X-Csrf-Token': readCookie('_csrf'),
      },
      body: JSON.stringify([{ query }]),
    })
      .then(async (res) => {
        if (!res.ok) {
          // A 400 here usually means the server rejected the page size.
          sendResponse({
            ok: false,
            status: res.status,
            badPageSize: res.status === 400,
            retryAfter: res.headers.get('Retry-After'),
          });
          return;
        }
        sendResponse({ ok: true, json: await res.json() });
      })
      .catch((err) => {
        sendResponse({ ok: false, error: err.message || 'relay_error' });
      });

    return true; // response arrives asynchronously
  });
})();
