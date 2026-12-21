(function () {
  'use strict';
  const ns = window.__euGrabber;
  if (!ns) return;

  const t = (...args) => (ns.i18n && ns.i18n.t ? ns.i18n.t(...args) : args[0]);

  // Asset lifecycle status → marker class (in-flight claims render as pending).
  const STATUS_CLASSES = {
    claimed: ' claimed',
    failed: ' failed',
    skipped: ' skipped',
    processing: ' pending',
    pending: ' pending',
  };

  // Values also land inside quoted attributes, so quotes are escaped too.
  const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const escapeHtml = (value) =>
    String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);

  const statusClass = (status) => STATUS_CLASSES[status] || '';

  function renderRow(asset) {
    return (
      '<div class="eu-asset">' +
      '<div class="eu-asset-status' + statusClass(asset.status) + '"></div>' +
      '<div class="eu-asset-name">' + escapeHtml(asset.name || t('assets_unknown')) + '</div>' +
      (asset.license ? '<div class="eu-asset-license">' + escapeHtml(asset.license) + '</div>' : '') +
      '</div>'
    );
  }

  // Rebuilds the whole list from state.assetsFound; cheap for catalog-sized runs.
  function updateAssetsList(container) {
    if (!container) return;
    const assets = ns.state.assetsFound;
    if (!assets || assets.length === 0) {
      container.innerHTML = '<div class="eu-empty">' + t('assets_none_found') + '</div>';
      return;
    }
    container.innerHTML = assets.map(renderRow).join('');
  }

  function updateCount(el) {
    if (!el) return;
    const total = ns.state.assetsTotal || ns.state.assetsFound.length;
    el.textContent = ns.state.assetsClaimed + '/' + total;
  }

  ns.ui = ns.ui || {};
  ns.ui.assetsList = { update: updateAssetsList, updateCount: updateCount };
})();
