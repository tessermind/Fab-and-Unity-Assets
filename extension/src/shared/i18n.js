(function () {
  'use strict';
  const ns = (window.__euGrabber ??= {});
  const LOG = '[Fab and Unity Assets]';

  // Locale bundle fetched from _locales; null keeps every lookup on chrome.i18n.
  let messages = null;

  const hasContext = () =>
    typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id;

  // $1..$n placeholders, the same convention _locales message files use.
  function fill(template, subs) {
    if (!subs || !subs.length) return template;
    let out = template;
    subs.forEach((sub, i) => {
      out = out.replace('$' + (i + 1), () => String(sub ?? ''));
    });
    return out;
  }

  function getMessage(key, subs) {
    if (messages && messages[key]) return fill(messages[key].message || '', subs);
    try {
      if (hasContext()) return chrome.i18n.getMessage(key, subs);
    } catch (err) {
      console.warn(LOG, 'Extension context invalidated, using fallback key:', key);
    }
    return key;
  }

  function t(key, ...subs) {
    if (!key) return '';
    return getMessage(key, subs) || key;
  }

  // Apply translations to every marked node currently in the light DOM.
  function localizeDocument() {
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const msg = getMessage(el.getAttribute('data-i18n'));
      if (!msg) return;
      if (el.hasAttribute('data-i18n-html')) el.innerHTML = msg;
      else el.textContent = msg;
    });

    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      const msg = getMessage(el.getAttribute('data-i18n-placeholder'));
      if (msg) el.placeholder = msg;
    });

    document.querySelectorAll('[data-i18n-title]').forEach((el) => {
      const msg = getMessage(el.getAttribute('data-i18n-title'));
      if (msg) el.title = msg;
    });
  }

  function messagesUrl(lang) {
    try {
      if (hasContext()) return chrome.runtime.getURL(`_locales/${lang}/messages.json`);
    } catch (err) {
      console.warn(LOG, `Could not resolve locale URL for "${lang}" (context invalidated):`, err);
    }
    return '';
  }

  const SHIPPED_LOCALES = ['en', 'ru'];

  // One locale bundle attempt; null means "not available, keep trying".
  async function tryFetchLocale(lang) {
    const url = messagesUrl(lang);
    if (!url) return null;
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } catch {
      return null;
    }
  }

  // Auto mode: walk language candidates until one bundle exists.
  async function loadAutoLocale() {
    let uiLang = 'en';
    try {
      if (typeof chrome !== 'undefined' && chrome.i18n && chrome.i18n.getUILanguage) {
        uiLang = chrome.i18n.getUILanguage() || 'en';
      }
    } catch (err) {
      console.warn(LOG, 'Could not read UI language (context invalidated):', err);
    }

    // Only probe folders that ship in _locales, so a missing en_US never logs a 404.
    const normalized = uiLang.replace('-', '_');
    const candidates = [normalized, normalized.split('_')[0]]
      .filter((lang, i, all) => SHIPPED_LOCALES.includes(lang) && all.indexOf(lang) === i);
    console.log(LOG, 'Auto mode — browser language:', uiLang, '→ candidates:', candidates);

    for (const lang of candidates) {
      const data = await tryFetchLocale(lang);
      if (data) {
        messages = data;
        console.log(LOG, `Auto mode loaded locale "${lang}":`, Object.keys(data).length, 'keys');
        return;
      }
    }
    messages = null;
    console.log(LOG, 'No locale candidates matched — using chrome.i18n fallback');
  }

  async function loadPinnedLocale(lang) {
    const url = messagesUrl(lang);
    if (!url) {
      messages = null;
      return;
    }
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status} loading locale ${lang}`);
      messages = await res.json();
    } catch (err) {
      console.error(LOG, `loadLocale failed for "${lang}":`, err);
      messages = null;
    }
  }

  function loadLocale(lang, callback) {
    const settle = () => {
      if (callback) callback();
    };
    const work = (!lang || lang === 'auto') ? loadAutoLocale() : loadPinnedLocale(lang);
    work.then(settle, settle);
  }

  ns.i18n = { t, localizeDocument, loadLocale, getMessage, _ready: false };

  // The options page can flip the language at runtime; re-translate live.
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync' || !changes.selectedLanguage) return;
      const nextLang = changes.selectedLanguage.newValue || 'auto';
      console.log(LOG, 'Language changed to:', nextLang);
      loadLocale(nextLang, () => {
        localizeDocument();
        document.dispatchEvent(new CustomEvent('i18n-locale-changed'));
      });
    });
  } catch (err) {
    console.error(LOG, 'storage.onChanged listener failed:', err);
  }

  function init() {
    const finish = () => {
      localizeDocument();
      ns.i18n._ready = true;
      document.dispatchEvent(new CustomEvent('i18n-ready'));
    };
    try {
      chrome.storage.sync.get({ selectedLanguage: 'auto' }, (stored) => {
        const lang = stored.selectedLanguage || 'auto';
        console.log(LOG, 'init — selectedLanguage:', lang);
        loadLocale(lang, () => {
          console.log(
            LOG,
            'loadLocale done — messages:',
            messages ? Object.keys(messages).length + ' keys' : 'null (chrome.i18n fallback)',
          );
          finish();
        });
      });
    } catch (err) {
      console.error(LOG, 'init failed:', err);
      finish();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
