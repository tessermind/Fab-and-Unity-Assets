(function () {
  'use strict';
  const ns = window.__euGrabber ??= {};

  // Full UI stylesheet. Values mirror the island/panel visuals: top-centered
  // floating pill over a flat dark base that swaps with a 420px settings
  // panel. The accent follows the current marketplace: the island creator
  // stamps data-site on the shadow host and the :host token block below
  // resolves --eu-accent / --eu-accent-ink / --eu-btn-radius per site.
  // Element ids are DOM contracts; only class names use the eu- prefix.
  const CSS_TEXT = `

#fab-grab-filter { position: absolute; width: 0; height: 0; }

/* Design tokens. :host matches the shadow host (data-site set by the island
   creator); :root keeps the defaults alive when the sheet is injected into a
   plain document instead of a shadow tree. */
:host, :root {
  --eu-accent: #AAE755;
  --eu-accent-rgb: 170, 231, 85;
  --eu-accent-ink: rgb(34, 46, 17);
  --eu-btn-radius: 6px;
  --eu-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
  --eu-font: "Inter", -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, sans-serif;
}

:host([data-site="unity"]) {
  --eu-accent: #3A5BC7;
  --eu-accent-rgb: 58, 91, 199;
  --eu-accent-ink: #FFFFFF;
  --eu-btn-radius: 9999px;
}

:host([data-site="superhive"]) {
  --eu-accent: #4DB6AC;
  --eu-accent-rgb: 77, 182, 172;
  --eu-accent-ink: rgb(10, 45, 42);
  --eu-btn-radius: 8px;
}

/* Keyboard focus ring follows the site accent everywhere. */
button:focus-visible, input:focus-visible, select:focus-visible, a:focus-visible,
.eu-toggle input:focus-visible + .eu-toggle-slider {
  outline: 2px solid var(--eu-accent);
  outline-offset: 2px;
}

/* Dynamic Island (collapsed) */
#fab-grab-island {
  position: fixed;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2147483647;
  display: flex;
  align-items: center;
  gap: 8px;
  background: rgba(16, 17, 23, 0.92);
  backdrop-filter: blur(12px) saturate(1.3);
  -webkit-backdrop-filter: blur(12px) saturate(1.3);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 999px;
  padding: 6px 14px;
  font-family: var(--eu-font);
  font-size: 13px;
  color: #e0e0e0;
  box-shadow: var(--eu-shadow);
  cursor: default;
  user-select: none;
  transition-property: background-color, border-color, box-shadow;
  transition-duration: 200ms;
  transition-timing-function: ease-out;
  min-width: 180px;
  pointer-events: auto;
}

#fab-grab-island:hover {
  background: rgba(16, 17, 23, 0.97);
  border-color: rgba(var(--eu-accent-rgb), 0.4);
}

/* Status indicator dot (idle takes the site accent; run/error stay semantic) */
#fab-grab-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--eu-accent);
  flex-shrink: 0;
  transition-property: background-color, box-shadow;
  transition-duration: 200ms;
  transition-timing-function: ease-out;
}

#fab-grab-dot.running {
  background: #ff9f0a;
  animation: eu-pulse 1.2s ease-in-out infinite;
}

#fab-grab-dot.error {
  background: #ff453a;
}

@keyframes eu-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.5; transform: scale(0.8); }
}

/* Status text */
#fab-grab-status {
  font-size: 12px;
  font-weight: 500;
  color: rgba(255, 255, 255, 0.72);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 200px;
}

/* Asset count badge */
#fab-grab-count {
  background: rgba(var(--eu-accent-rgb), 0.14);
  color: var(--eu-accent);
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

/* Expand button */
#fab-grab-expand {
  background: none;
  border: none;
  color: rgba(255, 255, 255, 0.5);
  cursor: pointer;
  font-size: 14px;
  padding: 2px 4px;
  min-width: 24px;
  min-height: 24px;
  border-radius: 6px;
  transition-property: color, background-color;
  transition-duration: 150ms;
  transition-timing-function: ease-out;
  display: flex;
  align-items: center;
  justify-content: center;
}

#fab-grab-expand:hover {
  color: var(--eu-accent);
  background: rgba(var(--eu-accent-rgb), 0.12);
}

/* Expanded Panel */
#fab-grab-panel {
  position: fixed;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2147483647;
  width: 420px;
  max-height: 80vh;
  background: rgba(16, 17, 23, 0.95);
  backdrop-filter: blur(16px) saturate(1.3);
  -webkit-backdrop-filter: blur(16px) saturate(1.3);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 16px;
  padding: 0;
  font-family: var(--eu-font);
  font-size: 13px;
  color: #e0e0e0;
  box-shadow: var(--eu-shadow);
  overflow: hidden;
  display: none;
  flex-direction: column;
  transition-property: opacity, transform;
  transition-duration: 250ms;
  transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1);
  pointer-events: auto;
}

#fab-grab-panel.visible {
  display: flex;
}

/* Account the claims go to */
.eu-panel-account {
  padding: 8px 18px;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.7);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  overflow-wrap: anywhere;
}

.eu-panel-account.eu-account-out { color: #ffb4a8; }

/* Panel header */
.eu-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 18px 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  cursor: grab;
}

.eu-panel-head:active { cursor: grabbing; }

.eu-panel-title {
  font-size: 14px;
  font-weight: 600;
  color: #fff;
  display: flex;
  align-items: center;
  gap: 8px;
  text-wrap: balance;
}

.eu-panel-close {
  background: none;
  border: none;
  color: rgba(255, 255, 255, 0.4);
  cursor: pointer;
  font-size: 18px;
  padding: 4px 10px;
  min-width: 28px;
  min-height: 28px;
  border-radius: 8px;
  transition-property: color, background-color;
  transition-duration: 150ms;
  transition-timing-function: ease-out;
}

.eu-panel-close:hover {
  color: #fff;
  background: rgba(255, 255, 255, 0.1);
}

/* Panel body; the grab cursor doubles as the drag handle surface */
.eu-panel-body {
  padding: 14px 18px;
  overflow-y: auto;
  flex: 1;
  cursor: grab;
}

.eu-panel-body:active { cursor: grabbing; }

.eu-panel-body button, .eu-panel-body input, .eu-panel-body select, .eu-panel-body textarea, .eu-panel-body a, .eu-panel-body label, .eu-panel-body .eu-assets-list, .eu-panel-body .eu-search input {
  cursor: auto;
}

.eu-panel-body::-webkit-scrollbar { width: 4px; }
.eu-panel-body::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.15); border-radius: 4px; }
.eu-panel-body::-webkit-scrollbar-track { background: transparent; }

/* Controls Section */
.eu-controls {
  display: flex;
  gap: 8px;
  margin-bottom: 14px;
  flex-wrap: wrap;
}

.eu-btn {
  padding: 8px 16px;
  border: 1px solid transparent;
  border-radius: var(--eu-btn-radius);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition-property: background-color, border-color, box-shadow, transform, filter;
  transition-duration: 150ms;
  transition-timing-function: ease-out;
  color: #fff;
  font-family: inherit;
}

.eu-btn:active { transform: scale(0.96); }

.eu-btn-primary {
  background: var(--eu-accent);
  color: var(--eu-accent-ink);
  box-shadow: 0 2px 10px rgba(var(--eu-accent-rgb), 0.28);
}

.eu-btn-primary:hover { filter: brightness(1.08); }

.eu-btn-secondary {
  background: rgba(255, 255, 255, 0.06);
  border-color: rgba(255, 255, 255, 0.12);
}

.eu-btn-secondary:hover {
  background: rgba(255, 255, 255, 0.1);
  border-color: rgba(255, 255, 255, 0.2);
}

.eu-btn-danger {
  background: #e5484d;
  box-shadow: 0 2px 10px rgba(229, 72, 77, 0.25);
}

.eu-btn-danger:hover { filter: brightness(1.08); }

.eu-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
  transform: none !important;
  filter: none;
}

/* Config Section */
.eu-config {
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 12px;
  padding: 10px 14px;
  margin-bottom: 14px;
}

.eu-config-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 7px 0;
  gap: 12px;
}

.eu-config-row + .eu-config-row {
  border-top: 1px solid rgba(255, 255, 255, 0.05);
}

.eu-config-label {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.62);
  text-wrap: pretty;
}

.eu-config-value {
  display: flex;
  align-items: center;
  gap: 4px;
}

.eu-select {
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  color: #e0e0e0;
  font-size: 12px;
  padding: 4px 8px;
  font-family: inherit;
  cursor: pointer;
  outline: none;
  transition-property: border-color, box-shadow;
  transition-duration: 150ms;
  transition-timing-function: ease-out;
}

.eu-select:focus {
  border-color: var(--eu-accent);
  box-shadow: 0 0 0 3px rgba(var(--eu-accent-rgb), 0.15);
}
.eu-select option { background: #14161f; color: #e0e0e0; }

.eu-input {
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  color: #e0e0e0;
  font-size: 12px;
  padding: 4px 8px;
  width: 70px;
  text-align: center;
  font-family: inherit;
  font-variant-numeric: tabular-nums;
  outline: none;
  transition-property: border-color, box-shadow;
  transition-duration: 150ms;
  transition-timing-function: ease-out;
}

.eu-input:focus {
  border-color: var(--eu-accent);
  box-shadow: 0 0 0 3px rgba(var(--eu-accent-rgb), 0.15);
}

/* Search */
.eu-search {
  position: relative;
  margin-bottom: 12px;
}

.eu-search input {
  width: 100%;
  box-sizing: border-box;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 10px;
  color: #e0e0e0;
  font-size: 12px;
  padding: 8px 12px 8px 32px;
  font-family: inherit;
  outline: none;
  transition-property: border-color, box-shadow;
  transition-duration: 150ms;
  transition-timing-function: ease-out;
}

.eu-search input:focus {
  border-color: rgba(var(--eu-accent-rgb), 0.6);
  box-shadow: 0 0 0 3px rgba(var(--eu-accent-rgb), 0.12);
}
.eu-search input::placeholder { color: rgba(255, 255, 255, 0.3); }

.eu-search-icon {
  position: absolute;
  left: 10px;
  top: 50%;
  transform: translateY(-50%);
  color: rgba(255, 255, 255, 0.3);
  font-size: 13px;
  pointer-events: none;
}

/* Assets List */
.eu-assets-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}

.eu-assets-title {
  font-size: 13px;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.8);
  text-wrap: balance;
}

.eu-assets-count {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.4);
  font-variant-numeric: tabular-nums;
}

.eu-assets-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 200px;
  overflow-y: auto;
  margin-bottom: 14px;
}

.eu-assets-list::-webkit-scrollbar { width: 3px; }
.eu-assets-list::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.1); border-radius: 3px; }

.eu-asset {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.05);
  border-radius: 8px;
  transition-property: background-color, border-color;
  transition-duration: 150ms;
  transition-timing-function: ease-out;
}

.eu-asset:hover {
  background: rgba(255, 255, 255, 0.06);
  border-color: rgba(255, 255, 255, 0.1);
}

.eu-asset-status {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  background: rgba(255, 255, 255, 0.2);
}

.eu-asset-status.claimed { background: #34c759; }
.eu-asset-status.failed { background: #ff453a; }
.eu-asset-status.pending { background: #ff9f0a; }
.eu-asset-status.skipped { background: #ffcc00; }

.eu-asset-name {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.72);
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.eu-asset-license {
  font-size: 10px;
  color: rgba(255, 255, 255, 0.35);
  background: rgba(255, 255, 255, 0.05);
  padding: 2px 6px;
  border-radius: 4px;
  white-space: nowrap;
}

.eu-empty {
  text-align: center;
  padding: 20px;
  color: rgba(255, 255, 255, 0.3);
  font-size: 12px;
  text-wrap: pretty;
}

/* Tip Text */
.eu-tip {
  text-align: center;
  font-size: 11px;
  color: rgba(255, 255, 255, 0.28);
  margin-bottom: 12px;
  font-style: italic;
  text-wrap: pretty;
}

/* Drag Handle */
#fab-grab-drag-handle {
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: grab;
  color: rgba(255, 255, 255, 0.3);
  flex-shrink: 0;
}

#fab-grab-drag-handle:active { cursor: grabbing; }

#fab-grab-drag-handle svg {
  width: 12px;
  height: 12px;
  fill: currentColor;
}

/* Panel Footer */
.eu-panel-foot {
  padding: 10px 18px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  cursor: grab;
}

.eu-panel-foot:active { cursor: grabbing; }

.eu-version {
  font-size: 10px;
  color: rgba(255, 255, 255, 0.22);
}

/* Lifetime stats line in the panel footer (euStats mirror) */
.eu-foot-stats {
  font-size: 10px;
  color: rgba(255, 255, 255, 0.4);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: right;
  min-width: 0;
  font-variant-numeric: tabular-nums;
}

.eu-foot-dot {
  color: var(--eu-accent);
}

/* Toggle Switch */
.eu-toggle {
  position: relative;
  display: inline-block;
  width: 36px;
  height: 20px;
  cursor: pointer;
}

.eu-toggle input {
  opacity: 0;
  width: 0;
  height: 0;
}

.eu-toggle-slider {
  position: absolute;
  top: 0; left: 0; right: 0; bottom: 0;
  background: rgba(255, 255, 255, 0.15);
  border-radius: 20px;
  transition-property: background-color;
  transition-duration: 200ms;
  transition-timing-function: ease-out;
}

.eu-toggle-slider:before {
  content: "";
  position: absolute;
  height: 16px; width: 16px;
  left: 2px; bottom: 2px;
  background: #fff;
  border-radius: 50%;
  transition-property: transform;
  transition-duration: 200ms;
  transition-timing-function: ease-out;
}

.eu-toggle input:checked + .eu-toggle-slider {
  background: var(--eu-accent);
}

.eu-toggle input:checked + .eu-toggle-slider:before {
  transform: translateX(16px);
}
`;

  // One shared SVG blur primitive appended to the document (outside the
  // shadow tree, where backdrop-filter references resolve to the document).
  function injectGlassFilter() {
    if (document.getElementById('fab-grab-filter')) return;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.id = 'fab-grab-filter';
    svg.style.cssText = 'position: absolute; width: 0; height: 0;';
    const filter = document.createElementNS('http://www.w3.org/2000/svg', 'filter');
    filter.id = 'eu-glass-blur';
    const blur = document.createElementNS('http://www.w3.org/2000/svg', 'feGaussianBlur');
    blur.setAttribute('in', 'SourceGraphic');
    blur.setAttribute('stdDeviation', '0.5');
    filter.appendChild(blur);
    svg.appendChild(filter);
    document.body.appendChild(svg);
  }

  // Adoptable stylesheet when available; plain <style> as fallback.
  function injectStyles(shadowRoot) {
    if (shadowRoot) {
      try {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(CSS_TEXT);
        shadowRoot.adoptedStyleSheets = [sheet];
      } catch {
        const style = document.createElement('style');
        style.textContent = CSS_TEXT;
        shadowRoot.appendChild(style);
      }
    } else if (!document.getElementById('fab-grab-styles')) {
      const style = document.createElement('style');
      style.id = 'fab-grab-styles';
      style.textContent = CSS_TEXT;
      document.head.appendChild(style);
    }

    injectGlassFilter();
  }

  ns.ui = ns.ui || {};
  ns.ui.styles = { inject: injectStyles, CSS_TEXT: CSS_TEXT };
})();