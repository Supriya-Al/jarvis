/**
 * JARVIS Website Browser RPA — voice → new browser tab + site search URL.
 */
(function (global) {
  'use strict';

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
    meesho: 'https://www.meesho.com'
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
    for (const k of Object.keys(KNOWN_SITES)) {
      if (key.includes(k) || k.includes(key)) return KNOWN_SITES[k];
    }
    return `https://www.google.com/search?q=${encodeURIComponent(siteName)}`;
  }

  function resolveSiteSearchUrl(siteName, query) {
    const q = encodeURIComponent(String(query || '').trim());
    const key = siteKey(siteName);
    if (SEARCH_TEMPLATES[key]) return SEARCH_TEMPLATES[key](q);
    for (const k of Object.keys(SEARCH_TEMPLATES)) {
      if (key.includes(k) || k.includes(key)) return SEARCH_TEMPLATES[k](q);
    }
    for (const k of Object.keys(KNOWN_SITES)) {
      if (key === k || key.includes(k) || k.includes(key)) {
        try {
          const host = new URL(KNOWN_SITES[k]).host;
          return `https://www.google.com/search?q=${encodeURIComponent(`site:${host} ${query}`)}`;
        } catch {
          break;
        }
      }
    }
    return `https://www.google.com/search?q=${q}`;
  }

  function parseBrowserCommand(phrase) {
    const t = fixTypos(String(phrase || '').trim());
    if (!t || !/\b(open|launch|start)\b/i.test(t)) return null;
    if (/\bopen\s+.+\s+app\b/i.test(t)) return null;
    if (/^(?:open|launch|start)\s+(?:google\s+)?chrome\s+and\s+/i.test(t)) return null;
    if (isRfqPhrase(t)) return null;

    const patterns = [
      [/^(?:open|launch|start)\s+(.+?)\s+(?:website|site|web)\s+in\s+(?:google\s+)?chrome\s+and\s+search(?:\s+for)?\s+(.+)$/i, true],
      [/^(?:open|launch|start)\s+(.+?)\s+in\s+(?:google\s+)?chrome\s+and\s+search(?:\s+for)?\s+(.+)$/i, true],
      [/^(?:open|launch|start)\s+(.+?)\s+(?:website|site|web)\s+and\s+search(?:\s+for)?\s+(.+)$/i, true],
      [/^(?:open|launch|start)\s+(.+?)\s+and\s+search(?:\s+for)?\s+(.+?)\s+in\s+(?:google\s+)?chrome\s*$/i, true],
      [/^(?:open|launch|start)\s+(.+?)\s+in\s+(?:google\s+)?chrome\s*$/i, false],
      [/^(?:open|launch|start)\s+(.+?)\s+(?:website|site|web)\s*$/i, false]
    ];

    for (const [re, isSearch] of patterns) {
      const m = t.match(re);
      if (!m) continue;
      const site = cleanSite(m[1]);
      if (!site || isBrowserName(site)) continue;
      const query = isSearch ? cleanSite(m[2]) : '';
      if (isSearch && !query) continue;
      return { site, query, isSearch: !!isSearch };
    }
    return null;
  }

  function buildPlan(parsed) {
    const url = parsed.isSearch
      ? resolveSiteSearchUrl(parsed.site, parsed.query)
      : resolveSiteHome(parsed.site);
    const message = parsed.isSearch
      ? `RPA: Opening ${parsed.site} in a new tab and searching for ${parsed.query}, sir.`
      : `RPA: Opening ${parsed.site} in a new tab, sir.`;
    return { handled: true, url, site: parsed.site, query: parsed.query, message };
  }

  async function tryExecute(text) {
    const phrase = String(text || '').trim();
    let plan = null;
    const parsed = parseBrowserCommand(phrase) || parseBrowserCommandLoose(phrase);
    if (parsed) plan = buildPlan(parsed);
    if (!plan) {
      try {
        const r = await fetch('/api/jarvis/browser-rpa', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command: phrase })
        });
        if (r.ok) plan = await r.json();
      } catch {
        /* ignore */
      }
    }
    if (!plan || !plan.handled || !plan.url) return { handled: false };

    let popupBlocked = false;
    try {
      const win = global.open(plan.url, '_blank', 'noopener,noreferrer');
      if (!win) popupBlocked = true;
    } catch {
      popupBlocked = true;
    }
    if (popupBlocked) {
      const a = document.createElement('a');
      a.href = plan.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      a.remove();
    }

    const message = popupBlocked
      ? `${plan.message} Allow pop-ups for JARVIS to open Chrome in a new tab, sir.`
      : plan.message;

    return { handled: true, message, url: plan.url, site: plan.site, query: plan.query };
  }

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

  function isWebsiteChromeSearchCommand(text) {
    const p = parseBrowserCommand(text) || parseBrowserCommandLoose(text);
    if (p && p.isSearch) return true;
    return looksLikeBrowserSiteSearch(text);
  }

  global.JarvisBrowserRpa = {
    tryExecute,
    isWebsiteChromeSearchCommand,
    parseBrowserCommand,
    resolveSiteSearchUrl
  };
})(typeof window !== 'undefined' ? window : global);
