// Store pictures come from JSON the extension does not control. Only https
// pictures from the stores' own hosts are shown, so a changed or hostile
// response cannot make the extension load from anywhere else.
(function () {
  'use strict';

  const IMAGE_HOSTS = ['fab.com', 'unity.com', 'unity3d.com'];

  window.__euSafeImageUrl = (raw) => {
    try {
      const url = new URL(String(raw || ''));
      if (url.protocol !== 'https:') return '';
      const host = url.hostname.toLowerCase();
      const allowed = IMAGE_HOSTS.some((base) => host === base || host.endsWith('.' + base));
      return allowed ? url.href : '';
    } catch {
      return '';
    }
  };
})();
