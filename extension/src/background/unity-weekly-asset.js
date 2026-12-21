// Unity Asset Store weekly freebie: reads the publisher-sale landing page and
// extracts the featured free/coupon asset callout.
import { stripMarkup, readCache, writeCache } from './helpers.js';

const SALE_PAGE_URL = 'https://assetstore.unity.com/publisher-sale';
const STORE_ORIGIN = 'https://assetstore.unity.com';

export const WEEKLY_CACHE_KEY = 'unityWeeklyAssetCache';
const CACHE_TTL_MS = 60 * 60 * 1000; // the offer changes weekly; 1h is fresh enough

const COUPON_PATTERNS = [
  /coupon\s+code\s+([A-Z0-9]+)/i,
  /code\s+([A-Z0-9]+)\s+at\s+checkout/i,
  /enter\s+([A-Z0-9]+)\s+at\s+checkout/i,
  /use\s+code\s+([A-Z0-9]+)/i,
];

const findCouponCode = (text) => {
  if (!text) return null;
  for (const pattern of COUPON_PATTERNS) {
    const found = text.match(pattern);
    if (found) return found[1];
  }
  return null;
};

const toStoreUrl = (href) => {
  if (!href) return '';
  if (/^https?:\/\//i.test(href)) return href;
  return `${STORE_ORIGIN}${href.startsWith('/') ? href : `/${href}`}`;
};

// The callout rarely shows a price at all; when it does, it is either a
// struck-through tag or "was …" copy next to the free headline. Best-effort:
// no match simply means the weekly entry carries no price.
const PRICE_TAG_RE = /<(?:del|s)\b[^>]*>([\s\S]*?)<\/(?:del|s)>/i;
const WAS_PRICE_RE = /(?:was|regular\s+price|list\s+price|rrp)\s*[^\d]{0,4}\$?\s*([\d][\d.,]*)/i;
const PRICE_CURRENCY_TOKENS = [
  ['€', 'EUR'], ['£', 'GBP'], ['¥', 'JPY'], ['₽', 'RUB'],
  ['EUR', 'EUR'], ['GBP', 'GBP'], ['USD', 'USD'], ['$', 'USD'],
];

const parseWeeklyPrice = (text) => {
  if (!text) return null;
  const tagged = text.match(PRICE_TAG_RE);
  const said = text.match(WAS_PRICE_RE);
  const raw = (tagged && tagged[1]) || (said && said[0]) || '';
  if (!raw) return null;

  const plain = stripMarkup(raw);

  // "1.234,56" (European) and "1,234.56" (US) both carry two separators;
  // whichever comes last is the decimal one.
  const grouped = plain.match(/(\d{1,3}(?:[.,\u00a0]\d{3})+)(?:([.,])(\d{1,2}))?/);
  const decimal = plain.match(/(\d+)([.,])(\d{1,2})\b/);

  let amount = null;
  if (grouped) {
    const digits = grouped[1].replace(/[.,\u00a0]/g, '');
    const frac = grouped[2] ? `.${grouped[3] || ''}` : '';
    amount = Number(`${digits}${frac}`);
  } else if (decimal) {
    amount = Number(`${decimal[1]}.${decimal[3]}`);
  } else {
    const whole = plain.match(/\d+/);
    if (whole) amount = Number(whole[0]);
  }

  if (!Number.isFinite(amount) || amount <= 0) return null;

  let currency = 'USD';
  for (const [token, code] of PRICE_CURRENCY_TOKENS) {
    if (plain.includes(token)) { currency = code; break; }
  }
  return { amount: Math.round(amount * 100) / 100, currency };
};

// Lifts one complete {...} JSON blob out of a larger string so the page can
// be mined without JSON-parsing the whole document.
const sliceBalancedJson = (text, openIndex) => {
  if (openIndex < 0 || text.charAt(openIndex) !== '{') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(openIndex, i + 1);
    }
  }
  return null;
};

const CALLOUT_MARKER = '"__typename":"CalloutSlim"';
const PUSH_CALL = 'self.__next_f.push(';

// The page ships an empty CalloutSlim shell and streams the CMS data through
// self.__next_f.push(...) chunks; read the structured payload rather than
// relying on class names.
const parseRscCallout = (html) => {
  const scriptTag = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = scriptTag.exec(html))) {
    const script = match[1];
    const callIndex = script.indexOf(PUSH_CALL);
    if (callIndex === -1) continue;

    const argsStart = callIndex + PUSH_CALL.length;
    const argsEnd = script.lastIndexOf(')');
    if (argsEnd <= argsStart) continue;

    let streamChunk = '';
    try {
      const args = JSON.parse(script.slice(argsStart, argsEnd));
      if (Array.isArray(args) && typeof args[1] === 'string') streamChunk = args[1];
    } catch {
      continue;
    }

    const markerIndex = streamChunk.indexOf(CALLOUT_MARKER);
    if (markerIndex === -1) continue;
    const dataIndex = streamChunk.lastIndexOf('"data":{', markerIndex);
    if (dataIndex === -1) continue;

    const blob = sliceBalancedJson(streamChunk, dataIndex + '"data":'.length);
    if (!blob) continue;

    let data;
    try {
      data = JSON.parse(blob);
    } catch {
      continue;
    }
    if (!data || data.__typename !== 'CalloutSlim' || !data.heading) continue;

    const description = stripMarkup(data.description || '');
    return {
      name: stripMarkup(data.heading),
      image: data.image && data.image.url ? data.image.url : '',
      url: toStoreUrl(data.cta && data.cta.url),
      description,
      couponCode: findCouponCode(description),
      subheading: stripMarkup(data.subheading || ''),
      disclaimer: stripMarkup(data.legalDisclaimer || ''),
      originalPrice: parseWeeklyPrice(data.description || ''),
      fetchedAt: Date.now(),
    };
  }
  return null;
};

// Server-rendered layout: the callout is visible markup; prefer it when the
// page still provides it.
const parseMarkupCallout = (html) => {
  const section = html.match(/<section[^>]*data-type="CalloutSlim"[^>]*>([\s\S]*?)<\/section>/i)?.[1];
  if (!section) return null;

  const grab = (pattern) => section.match(pattern)?.[1] ?? '';
  const name = stripMarkup(grab(/<h2[^>]*>([\s\S]*?)<\/h2>/i));
  if (!name) return null;

  const description = stripMarkup(grab(/<span[^>]*class="[^"]*body[^"]*"[^>]*>([\s\S]*?)<\/span>/i));
  return {
    name,
    image: grab(/<img[^>]*src="([^"]*)"[^>]*>/i),
    url: toStoreUrl(grab(/<a[^>]*href="([^"]*)"[^>]*>/i)),
    description,
    couponCode: findCouponCode(description),
    subheading: stripMarkup(grab(/<span[^>]*class="[^"]*caption[^"]*"[^>]*>([\s\S]*?)<\/span>/i)),
    disclaimer: stripMarkup(grab(/<p[^>]*>([\s\S]*?)<\/p>/i)),
    originalPrice: parseWeeklyPrice(section),
    fetchedAt: Date.now(),
  };
};

const parseWeeklyPage = (html) => parseMarkupCallout(html) || parseRscCallout(html);

// A placeholder name means the scraper saw an empty shell — treat it as stale.
const isUsableWeekly = (entry) => !!entry.name && entry.name !== 'Unknown Asset';

const loadWeeklyCache = () =>
  readCache(WEEKLY_CACHE_KEY, { ttlMs: CACHE_TTL_MS, isValid: isUsableWeekly });

export const fetchWeeklyFreeAsset = async (forceRefresh) => {
  if (!forceRefresh) {
    const cached = await loadWeeklyCache();
    if (cached) return { success: true, data: cached, cached: true };
  }

  try {
    const response = await fetch(SALE_PAGE_URL, { headers: { Accept: 'text/html' } });
    if (!response.ok) {
      return {
        success: false,
        error: chrome.i18n.getMessage('error_http', [String(response.status)]) || `HTTP ${response.status}`,
      };
    }

    const data = parseWeeklyPage(await response.text());
    if (!data) {
      return {
        success: false,
        error: chrome.i18n.getMessage('weekly_not_found') || 'Could not find free asset section on page.',
      };
    }

    await writeCache(WEEKLY_CACHE_KEY, data);
    return { success: true, data, cached: false };
  } catch (error) {
    return {
      success: false,
      error: error.message || chrome.i18n.getMessage('error_network') || 'Network error',
    };
  }
};

export { parseWeeklyPage, parseRscCallout, findCouponCode };
