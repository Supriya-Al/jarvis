/**
 * Browser RPA — parse voice/text commands and build site search URLs (JARVIS website).
 * Opens in a new browser tab (Chrome when JARVIS runs in Chrome).
 */

const KNOWN_SITES = {
  alibaba: 'https://www.alibaba.com',
  amazon: 'https://www.amazon.in',
  flipkart: 'https://www.flipkart.com',
  google: 'https://www.google.com',
  youtube: 'https://www.youtube.com',
  indiamart: 'https://www.indiamart.com',
  'made in china': 'https://www.made-in-china.com',
  'made-in-china': 'https://www.made-in-china.com',
  myntra: 'https://www.myntra.com',
  meesho: 'https://www.meesho.com',
  facebook: 'https://www.facebook.com',
  instagram: 'https://www.instagram.com',
  linkedin: 'https://www.linkedin.com',
  netflix: 'https://www.netflix.com',
  spotify: 'https://open.spotify.com',
  paytm: 'https://paytm.com',
  swiggy: 'https://www.swiggy.com',
  zomato: 'https://www.zomato.com'
};

const SEARCH_TEMPLATES = {
  alibaba: (q) => `https://www.alibaba.com/trade/search?SearchText=${q}`,
  amazon: (q) => `https://www.amazon.in/s?k=${q}`,
  flipkart: (q) => `https://www.flipkart.com/search?q=${q}`,
  indiamart: (q) => `https://dir.indiamart.com/search.mp?ss=${q}`,
  'made in china': (q) => `https://www.made-in-china.com/productdirectory.do?word=${q}`,
  'made-in-china': (q) => `https://www.made-in-china.com/productdirectory.do?word=${q}`,
  myntra: (q) => `https://www.myntra.com/search?q=${q}`,
  meesho: (q) => `https://www.meesho.com/search?q=${q}`,
  ebay: (q) => `https://www.ebay.com/sch/i.html?_nkw=${q}`,
  walmart: (q) => `https://www.walmart.com/search?q=${q}`,
  youtube: (q) => `https://www.youtube.com/results?search_query=${q}`,
  google: (q) => `https://www.google.com/search?q=${q}`
};

function fixTypos(s) {
  return String(s || '')
    .replace(/\boepn\b/gi, 'open')
    .replace(/\bwebsie\b/gi, 'website')
    .replace(/\bgoogel\b/gi, 'google');
}

function cleanSite(raw) {
  return String(raw || '')
    .trim()
    .replace(/\s+(?:website|site|web)$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isBrowserName(target) {
  const k = String(target || '').toLowerCase().trim();
  return k === 'chrome' || k === 'google chrome' || k === 'browser';
}

function isRfqPhrase(t) {
  return /\b(quotation|quatation|rfq|budget|\d+\s*(?:quantit|units|pieces|pcs))\b/i.test(t);
}

function siteKey(siteName) {
  let key = cleanSite(siteName).toLowerCase();
  key = key.replace(/\.(com|in|org|net)$/i, '').trim();
  return key;
}

function resolveSiteHome(siteName) {
  const key = siteKey(siteName);
  if (KNOWN_SITES[key]) return KNOWN_SITES[key];
  for (const [k, url] of Object.entries(KNOWN_SITES)) {
    if (key.includes(k) || k.includes(key)) return url;
  }
  if (/^[a-z0-9][-a-z0-9.]*\.[a-z]{2,}$/i.test(key)) {
    return key.startsWith('http') ? key : `https://${key}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(siteName)}`;
}

function resolveSiteSearchUrl(siteName, query) {
  const q = encodeURIComponent(String(query || '').trim());
  const key = siteKey(siteName);
  if (SEARCH_TEMPLATES[key]) return SEARCH_TEMPLATES[key](q);
  for (const [k, fn] of Object.entries(SEARCH_TEMPLATES)) {
    if (key.includes(k) || k.includes(key)) return fn(q);
  }
  for (const [k, base] of Object.entries(KNOWN_SITES)) {
    if (key === k || key.includes(k) || k.includes(key)) {
      try {
        const host = new URL(base).host;
        return `https://www.google.com/search?q=${encodeURIComponent(`site:${host} ${query}`)}`;
      } catch {
        break;
      }
    }
  }
  return `https://www.google.com/search?q=${q}`;
}

/**
 * @returns {{ site: string, query: string, isSearch: boolean } | null}
 */
function parseBrowserCommand(phrase) {
  const t = fixTypos(String(phrase || '').trim());
  if (!t || !/\b(open|launch|start)\b/i.test(t)) return null;
  if (/\bopen\s+.+\s+app\b/i.test(t)) return null;
  if (/^(?:open|launch|start)\s+(?:google\s+)?chrome\s+and\s+/i.test(t)) return null;
  if (isRfqPhrase(t)) return null;

  const patterns = [
    {
      re: /^(?:open|launch|start)\s+(.+?)\s+(?:website|site|web)\s+in\s+(?:google\s+)?chrome\s+and\s+search(?:\s+for)?\s+(.+)$/i,
      site: 1,
      query: 2
    },
    {
      re: /^(?:open|launch|start)\s+(.+?)\s+in\s+(?:google\s+)?chrome\s+and\s+search(?:\s+for)?\s+(.+)$/i,
      site: 1,
      query: 2
    },
    {
      re: /^(?:open|launch|start)\s+(.+?)\s+(?:website|site|web)\s+and\s+search(?:\s+for)?\s+(.+)$/i,
      site: 1,
      query: 2
    },
    {
      re: /^(?:open|launch|start)\s+(.+?)\s+and\s+search(?:\s+for)?\s+(.+?)\s+in\s+(?:google\s+)?chrome\s*$/i,
      site: 1,
      query: 2
    },
    {
      re: /^(?:open|launch|start)\s+(.+?)\s+in\s+(?:google\s+)?chrome\s*$/i,
      site: 1,
      query: null
    },
    {
      re: /^(?:open|launch|start)\s+(.+?)\s+(?:website|site|web)\s*$/i,
      site: 1,
      query: null
    }
  ];

  for (const p of patterns) {
    const m = t.match(p.re);
    if (!m) continue;
    const site = cleanSite(m[p.site]);
    if (!site || isBrowserName(site)) continue;
    const query = p.query != null ? cleanSite(m[p.query]) : '';
    if (p.query != null && !query) continue;
    return {
      site,
      query: query || '',
      isSearch: !!query
    };
  }
  return null;
}

function buildBrowserRpaResult(parsed) {
  const url = parsed.isSearch
    ? resolveSiteSearchUrl(parsed.site, parsed.query)
    : resolveSiteHome(parsed.site);
  const message = parsed.isSearch
    ? `Opening ${parsed.site} in a new browser tab and searching for ${parsed.query}, sir.`
    : `Opening ${parsed.site} in a new browser tab, sir.`;
  return {
    handled: true,
    url,
    site: parsed.site,
    query: parsed.query,
    isSearch: parsed.isSearch,
    message
  };
}

/** Loose match when STT drops words or adds punctuation (still not RFQ). */
function looksLikeBrowserSiteSearch(phrase) {
  const t = fixTypos(String(phrase || '').trim().toLowerCase());
  if (!t || !/\b(open|launch|start)\b/i.test(t)) return false;
  if (!/\b(search|find)\b/i.test(t)) return false;
  if (isRfqPhrase(t)) return false;
  if (/\b(send|sending)\b[\s\S]{0,40}\b(quotation|quatation|quote|rfq)\b/i.test(t)) return false;
  return /\b(chrome|browser|website|site|web)\b/i.test(t) ||
    /\b(alibaba|flipkart|amazon|indiamart|made.in.china|youtube|google|myntra|meesho)\b/i.test(t);
}

function parseBrowserCommandLoose(phrase) {
  const t = fixTypos(String(phrase || '').trim());
  if (!looksLikeBrowserSiteSearch(t)) return null;

  const tries = [
    /^(?:open|launch|start)\s+(?:the\s+)?(.+?)\s+(?:website|site|web)\s+in\s+(?:google\s+)?chrome\s+and\s+search(?:\s+for)?\s+(.+)$/i,
    /^(?:open|launch|start)\s+(?:the\s+)?(.+?)\s+in\s+(?:google\s+)?chrome\s+and\s+search(?:\s+for)?\s+(.+)$/i,
    /^(?:open|launch|start)\s+(?:the\s+)?(.+?)\s+(?:website|site|web)\s+and\s+search(?:\s+for)?\s+(.+)$/i,
    /^(?:open|launch|start)\s+(?:the\s+)?(.+?)\s+and\s+search(?:\s+for)?\s+(.+?)\s+in\s+(?:google\s+)?chrome\s*$/i,
    /\bopen\s+(?:the\s+)?(.+?)\s+(?:website|site|web)?\s*(?:in\s+(?:google\s+)?chrome\s*)?(?:and\s+)?search(?:\s+for)?\s+(.+)$/i
  ];
  for (const re of tries) {
    const m = t.match(re);
    if (!m) continue;
    const site = cleanSite(m[1]);
    const query = cleanSite(m[2]);
    if (!site || isBrowserName(site) || !query) continue;
    return { site, query, isSearch: true };
  }
  return null;
}

function executeBrowserCommand(phrase) {
  const parsed = parseBrowserCommand(phrase) || parseBrowserCommandLoose(phrase);
  if (!parsed) return { handled: false };
  return buildBrowserRpaResult(parsed);
}

function isWebsiteChromeSearchCommand(phrase) {
  const parsed = parseBrowserCommand(phrase) || parseBrowserCommandLoose(phrase);
  if (parsed && parsed.isSearch) return true;
  return looksLikeBrowserSiteSearch(phrase);
}

module.exports = {
  parseBrowserCommand,
  parseBrowserCommandLoose,
  resolveSiteSearchUrl,
  resolveSiteHome,
  executeBrowserCommand,
  isWebsiteChromeSearchCommand,
  looksLikeBrowserSiteSearch,
  fixTypos
};
