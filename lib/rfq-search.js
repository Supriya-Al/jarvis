/**
 * RFQ supplier web search — no Custom Search API required.
 * Order: Google CSE (optional) → SerpAPI Google → Gemini grounding → DuckDuckGo → direct platform URLs.
 */
const axios = require('axios');
const { getGoogleSearchConfig, hydrateSearchEnvFromDotenv } = require('./search-env');
const { getSerpApiConfig, serpApiGoogleSearch } = require('./serpapi-search');
const {
  isPlatformDirectoryUrl,
  isB2BCategoryListingUrl,
  expandFromPlatformSearchPages
} = require('./supplier-scrape');
const {
  isRelevantListing,
  isBlockedSupplierUrl,
  productSlug
} = require('./rfq-relevance');

let lastSearchApiError = null;
let lastSearchProvider = null;

function getGeminiKey() {
  hydrateSearchEnvFromDotenv();
  return (process.env.GEMINI_API_KEY || '').trim();
}

function normalizeItem(title, link, snippet = '') {
  if (!link || !/^https?:\/\//i.test(link)) return null;
  return {
    title: String(title || link).slice(0, 200),
    link,
    snippet: String(snippet || '').replace(/\s+/g, ' ').trim()
  };
}

async function serpApiGoogleSearchItems(query, num = 8) {
  const { items, error } = await serpApiGoogleSearch(query, num);
  if (error) {
    lastSearchApiError = error;
    console.error('[rfq-search] serpapi returned error (see [serpapi] above):', error);
  } else if (items.length) {
    lastSearchApiError = null;
  }
  return items;
}

async function googleCustomSearchItems(query, num = 8) {
  const { key, cx, configured } = getGoogleSearchConfig();
  if (!configured) return [];
  const q = String(query || '').trim().slice(0, 240);
  if (!q) return [];
  try {
    const { data } = await axios.get('https://www.googleapis.com/customsearch/v1', {
      params: { key, cx, q, num: Math.min(Math.max(num, 1), 10) },
      timeout: 15000
    });
    if (data.error) {
      lastSearchApiError = data.error.message;
      return [];
    }
    lastSearchApiError = null;
    return (data.items || [])
      .map((it) => normalizeItem(it.title, it.link, it.snippet))
      .filter(Boolean);
  } catch (e) {
    lastSearchApiError = e.response?.data?.error?.message || e.message;
    return [];
  }
}

function isB2BPlatformUrl(link) {
  return /indiamart|alibaba|made-in-china|dir\.indiamart/i.test(String(link || ''));
}

function itemsFromGeminiGrounding(data) {
  const out = [];
  const seen = new Set();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';

  const push = (title, link, snippet = '') => {
    if (!link || seen.has(link) || !isB2BPlatformUrl(link)) return;
    if (/vertexaisearch|google\.com\/url/i.test(link)) return;
    seen.add(link);
    const item = normalizeItem(title || link, link, snippet);
    if (item) out.push(item);
  };

  const chunks = data?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
  for (const c of chunks) {
    const web = c.web;
    if (!web?.uri) continue;
    if (isB2BPlatformUrl(web.uri)) push(web.title || web.uri, web.uri, '');
  }

  const urlRe = /https?:\/\/[^\s)\]"'<>]+/g;
  let m;
  while ((m = urlRe.exec(text)) !== null) {
    let link = m[0].replace(/[.,;]+$/, '');
    push(link, link, '');
  }
  return out;
}

async function geminiGroundingSearch(query, num = 8) {
  const key = getGeminiKey();
  if (!key) {
    lastSearchApiError = 'GEMINI_API_KEY not set';
    return [];
  }
  const { geminiModelsToTry } = require('./gemini-models');
  const models = geminiModelsToTry(process.env.GEMINI_MODEL);
  const userText =
    `Search the web for B2B suppliers: ${query}. ` +
    'Prefer IndiaMART, Alibaba, Made-in-China, or wholesale distributor listing pages.';

  for (const model of models) {
    const url =
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}` +
      `:generateContent?key=${encodeURIComponent(key)}`;
    try {
      const res = await axios.post(
        url,
        {
          contents: [{ role: 'user', parts: [{ text: userText }] }],
          tools: [{ google_search: {} }],
          generationConfig: { temperature: 0.2, maxOutputTokens: 1024 }
        },
        { headers: { 'Content-Type': 'application/json' }, validateStatus: () => true, timeout: 45000 }
      );
      if (res.status === 401 || res.status === 403) {
        lastSearchApiError = 'GEMINI_API_KEY invalid for search grounding';
        return [];
      }
      if (res.status === 404) continue;
      if (res.status !== 200) {
        lastSearchApiError = res.data?.error?.message || `HTTP ${res.status}`;
        continue;
      }
      const items = itemsFromGeminiGrounding(res.data).slice(0, num);
      if (items.length) {
        lastSearchApiError = null;
        return items;
      }
    } catch (e) {
      lastSearchApiError = e.message;
    }
  }
  return [];
}

function decodeDuckUrl(href) {
  if (!href) return '';
  if (href.includes('uddg=')) {
    try {
      const u = new URL(href, 'https://duckduckgo.com');
      const d = u.searchParams.get('uddg');
      if (d) return decodeURIComponent(d);
    } catch { /* ignore */ }
  }
  if (href.startsWith('http')) return href;
  return '';
}

async function duckDuckGoSearch(query, num = 8) {
  const q = String(query || '').trim().slice(0, 200);
  if (!q) return [];
  try {
    const res = await axios.get('https://html.duckduckgo.com/html/', {
      params: { q },
      timeout: 15000,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      },
      maxRedirects: 5
    });
    const html = String(res.data || '');
    const items = [];
    const seen = new Set();

    const uddgRe = /uddg=([^&"']+)/gi;
    let um;
    while ((um = uddgRe.exec(html)) !== null && items.length < num) {
      let link = '';
      try {
        link = decodeURIComponent(um[1]);
      } catch {
        link = um[1];
      }
      if (!link || seen.has(link) || /duckduckgo\.com/i.test(link)) continue;
      if (!/indiamart|alibaba|made-in-china/i.test(link)) continue;
      seen.add(link);
      const item = normalizeItem(link, link, '');
      if (item) items.push(item);
    }

    const linkRe = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = linkRe.exec(html)) !== null && items.length < num) {
      const link = decodeDuckUrl(m[1]);
      const title = m[2].replace(/<[^>]+>/g, '').trim();
      if (!link || seen.has(link)) continue;
      seen.add(link);
      const item = normalizeItem(title, link, '');
      if (item) items.push(item);
    }

    if (!items.length) {
      const hrefRe = /href="(https?:\/\/[^"]+)"/gi;
      while ((m = hrefRe.exec(html)) !== null && items.length < num) {
        const link = decodeDuckUrl(m[1]);
        if (!link || seen.has(link) || /duckduckgo\.com/i.test(link)) continue;
        seen.add(link);
        const item = normalizeItem(link, link, '');
        if (item) items.push(item);
      }
    }

    if (items.length) lastSearchApiError = null;
    return items.slice(0, num);
  } catch (e) {
    lastSearchApiError = e.message;
    return [];
  }
}

/** Direct B2B platform search URLs — IndiaMART, Alibaba, Made-in-China only. */
function platformSearchUrls(intent) {
  const name = String(intent?.product || 'water bottles').trim();
  const product = encodeURIComponent(name);
  const slug = productSlug(name);
  const seeds = [
    normalizeItem(
      `IndiaMART — ${name} suppliers`,
      `https://dir.indiamart.com/search.mp?ss=${product}`,
      'IndiaMART B2B directory search'
    ),
    normalizeItem(
      `IndiaMART — ${name} catalog`,
      `https://dir.indiamart.com/impcat/${encodeURIComponent(slug)}.html`,
      'IndiaMART product category'
    ),
    normalizeItem(
      `Alibaba — ${name} suppliers`,
      `https://www.alibaba.com/trade/search?SearchText=${product}`,
      'Alibaba wholesale search'
    ),
    normalizeItem(
      `Made-in-China — ${name} suppliers`,
      `https://www.made-in-china.com/productdirectory.do?word=${product}`,
      'Made-in-China manufacturers'
    )
  ].filter(Boolean);
  return seeds;
}

/**
 * Search with automatic fallback — Custom Search API optional.
 * Order: CSE → SerpAPI Google → Gemini grounding → DuckDuckGo.
 */
async function searchWebItems(query, num = 8) {
  const want = Math.min(Math.max(num, 1), 10);
  let items = await googleCustomSearchItems(query, want);
  if (items.length) {
    lastSearchProvider = 'google-custom-search';
    return items;
  }

  console.log(`[rfq-search] searchWebItems → serpapi | q="${String(query).slice(0, 80)}"`);
  items = await serpApiGoogleSearchItems(query, want);
  if (items.length) {
    lastSearchProvider = 'serpapi-google';
    return items;
  }

  items = await geminiGroundingSearch(query, want);
  if (items.length) {
    lastSearchProvider = 'gemini-google-search';
    return items;
  }

  items = await duckDuckGoSearch(query, want);
  if (items.length) {
    lastSearchProvider = 'duckduckgo';
    return items;
  }

  lastSearchProvider = null;
  return [];
}

/** Guaranteed listings: platform search pages when web search returns few hits. */
function searchWebItemsWithPlatformFallback(query, intent, num = 8) {
  return searchWebItems(query, num).then((items) => {
    if (items.length >= 3) return items;
    const prevProvider = lastSearchProvider;
    const seeds = platformSearchUrls(intent);
    const seen = new Set(items.map((i) => i.link));
    for (const s of seeds) {
      if (!seen.has(s.link)) {
        items.push(s);
        seen.add(s.link);
      }
    }
    if (items.length && !prevProvider) lastSearchProvider = 'platform-direct';
    return items;
  });
}

function searchConfigHelp() {
  if (lastSearchProvider) return '';
  const parts = [];
  if (!getSerpApiConfig().configured && !getGeminiKey()) {
    parts.push(
      'Set SERPAPI_KEY (SerpAPI Google Search) and/or GEMINI_API_KEY — Custom Search API not required.'
    );
  } else if (!getSerpApiConfig().configured) {
    parts.push('Optional: SERPAPI_KEY on Render for better Google search results.');
  } else if (!getGeminiKey()) {
    parts.push('Set GEMINI_API_KEY (https://aistudio.google.com/apikey) for Gemini web search fallback.');
  }
  if (lastSearchApiError) parts.push(lastSearchApiError);
  if (!parts.length) {
    parts.push('Web search returned no results. Check network or try again in a minute.');
  }
  return parts.join(' ');
}

function getLastSearchProvider() {
  return lastSearchProvider;
}

function detectPlatformFromLink(link) {
  const u = String(link || '').toLowerCase();
  if (/indiamart/.test(u)) return { id: 'indiamart', name: 'IndiaMART' };
  if (/alibaba/.test(u)) return { id: 'alibaba', name: 'Alibaba' };
  if (/made-in-china/.test(u)) return { id: 'made-in-china', name: 'Made-in-China' };
  if (/tradeindia/.test(u)) return { id: 'tradeindia', name: 'TradeIndia' };
  return { id: 'web', name: 'Web' };
}

const { rfqFastMode } = require('./rfq-mode');

/** Fast supplier discovery — no per-query Gemini/DDG loop (avoids 3+ min hangs). */
function rfqFastDiscovery() {
  return rfqFastMode();
}

/** SerpAPI: 3 targeted Google queries (IndiaMART / Alibaba / MIC). Runs in fast AND full (Render) mode. */
async function runSerpApiDiscoveryBatch(product, brand, add, linkCount) {
  if (!getSerpApiConfig().configured) {
    console.log('[rfq-search] serpapi discovery skipped — SERPAPI_KEY not configured');
    return { hits: 0, added: 0 };
  }
  const serpQueries = [
    `${product}${brand} wholesale supplier site:dir.indiamart.com`,
    `${product}${brand} supplier site:alibaba.com`,
    `${product}${brand} manufacturer site:made-in-china.com`,
    `${product}${brand} supplier contact email ("sales@" OR "export@" OR "info@") site:dir.indiamart.com OR site:alibaba.com`
  ];
  console.log(
    `[rfq-search] serpapi discovery batch start | ${serpQueries.length} queries | product="${product}"`
  );
  const before = linkCount();
  const serpBatches = await Promise.all(
    serpQueries.map((q) =>
      Promise.race([
        serpApiGoogleSearchItems(q, 8),
        new Promise((resolve) => setTimeout(() => resolve([]), 15000))
      ])
    )
  );
  let serpHits = 0;
  for (const batch of serpBatches) {
    serpHits += batch?.length || 0;
    for (const it of batch) add(it);
  }
  const added = linkCount() - before;
  console.log(
    `[rfq-search] serpapi discovery batch done | ${serpHits} raw hits | +${added} new profile links`
  );
  if (serpHits) lastSearchProvider = lastSearchProvider || 'serpapi-google';
  return { hits: serpHits, added };
}

async function discoverSuppliersForIntent(intent) {
  const fast = rfqFastDiscovery();
  const seen = new Set();
  const items = [];

  const directorySeeds = platformSearchUrls(intent);

  const add = (it) => {
    if (!it?.link || seen.has(it.link)) return;
    if (isPlatformDirectoryUrl(it.link)) return;
    if (isB2BCategoryListingUrl(it.link)) return;
    if (isBlockedSupplierUrl(it.link)) return;
    const link = it.link.toLowerCase();
    if (!/indiamart|alibaba|made-in-china|dir\.indiamart/i.test(link)) return;
    if (!isRelevantListing(it, intent)) return;
    seen.add(it.link);
    items.push(it);
  };

  const product = String(intent?.product || 'water bottles').trim();
  const brand = intent?.brand ? ` ${intent.brand}` : '';
  const regions = (intent?.regions || ['India', 'China']).join(' ');
  const query = `${product}${brand} supplier wholesale ${regions} indiamart alibaba`;

  if (fast) {
    const coreSeeds = directorySeeds.filter((s) =>
      /indiamart|alibaba|made-in-china/i.test(String(s.link || ''))
    );
    const ddgQueries = [
      `${product}${brand} wholesale supplier site:dir.indiamart.com`,
      `${product}${brand} supplier site:alibaba.com`,
      `${product}${brand} manufacturer site:made-in-china.com`
    ];
    const ddgPromises = ddgQueries.map((q) =>
      Promise.race([
        duckDuckGoSearch(q, 8),
        new Promise((resolve) => setTimeout(() => resolve([]), 12000))
      ])
    );
    const parallelResults = await Promise.all([
      expandFromPlatformSearchPages(coreSeeds, 24),
      ...ddgPromises
    ]);
    const expanded = parallelResults[0];
    const ddgBatches = parallelResults.slice(1);
    for (const it of expanded) add(it);
    for (const batch of ddgBatches) {
      for (const it of batch) add(it);
    }
    if (expanded.length || ddgBatches.some((b) => b.length)) {
      lastSearchProvider = ddgBatches.some((b) => b.length) ? 'duckduckgo+scrape' : 'platform-scrape';
    }

    if (items.length < 5 && getGeminiKey()) {
      try {
        const grounded = await Promise.race([
          geminiGroundingSearch(
            `${product}${brand} B2B supplier company profile site:dir.indiamart.com OR site:alibaba.com OR site:made-in-china.com`,
            10
          ),
          new Promise((resolve) => setTimeout(() => resolve([]), 15000))
        ]);
        const before = items.length;
        for (const it of grounded) add(it);
        if (items.length > before) lastSearchProvider = 'gemini-google-search';
      } catch {
        /* optional boost */
      }
    }

    if (items.length < 3) {
      const broad = await Promise.race([
        duckDuckGoSearch(`${product}${brand} wholesale supplier indiamart alibaba`, 10),
        new Promise((resolve) => setTimeout(() => resolve([]), 12000))
      ]);
      for (const it of broad) add(it);
      if (broad.length) lastSearchProvider = lastSearchProvider || 'duckduckgo';
    }
  }

  await runSerpApiDiscoveryBatch(product, brand, add, () => items.length);

  const cseItems = await googleCustomSearchItems(query, fast ? 6 : 10);
  if (cseItems.length) {
    lastSearchProvider = lastSearchProvider || 'google-custom-search';
    for (const it of cseItems) add(it);
  }

  if (getSerpApiConfig().configured && items.length < (fast ? 8 : 12)) {
    console.log(`[rfq-search] serpapi boost start | product="${product}" | have=${items.length} links`);
    const serpBoost = await Promise.race([
      serpApiGoogleSearchItems(
        `${product}${brand} B2B wholesale supplier site:indiamart.com OR site:alibaba.com OR site:made-in-china.com`,
        fast ? 8 : 10
      ),
      new Promise((resolve) => setTimeout(() => resolve([]), 18000))
    ]);
    const before = items.length;
    for (const it of serpBoost) add(it);
    const added = items.length - before;
    console.log(`[rfq-search] serpapi boost done | +${added} new links | ${serpBoost.length} serp hits`);
    if (items.length > before) lastSearchProvider = lastSearchProvider || 'serpapi-google';
  }

  if (!fast && getGeminiKey() && items.length < 6) {
    const platformQueries = [
      `${product}${brand} wholesale supplier site:alibaba.com`,
      `${product}${brand} manufacturer site:made-in-china.com`,
      `${product}${brand} supplier site:indiamart.com`
    ];
    try {
      const groundedBatches = await Promise.all(
        platformQueries.map((q) =>
          Promise.race([
            geminiGroundingSearch(q, 6),
            new Promise((resolve) => setTimeout(() => resolve([]), 12000))
          ])
        )
      );
      for (const grounded of groundedBatches) {
        if (grounded.length) {
          if (!lastSearchProvider) lastSearchProvider = 'gemini-google-search';
          for (const it of grounded) add(it);
        }
      }
    } catch {
      /* skip slow grounding */
    }
  }

  if (!fast && items.length < 8) {
    const expanded = await expandFromPlatformSearchPages(directorySeeds, 28);
    for (const it of expanded) add(it);
    if (expanded.length && !lastSearchProvider) lastSearchProvider = 'platform-scrape';
  }

  if (!lastSearchProvider && items.length) lastSearchProvider = 'platform-direct';

  if (!items.length && getGeminiKey()) {
    try {
      const lastChance = await Promise.race([
        geminiGroundingSearch(
          `Find 8 ${product} wholesale suppliers with IndiaMART dir.indiamart.com/company or alibaba.com/company profile URLs`,
          10
        ),
        new Promise((resolve) => setTimeout(() => resolve([]), 18000))
      ]);
      for (const it of lastChance) {
        if (!it?.link || seen.has(it.link)) continue;
        if (isPlatformDirectoryUrl(it.link) || isBlockedSupplierUrl(it.link)) continue;
        if (!/indiamart|alibaba|made-in-china/i.test(it.link)) continue;
        seen.add(it.link);
        items.push(it);
      }
      if (items.length) lastSearchProvider = 'gemini-google-search';
    } catch {
      /* last resort */
    }
  }

  console.log(
    `[rfq-search] discovery complete | mode=${fast ? 'fast' : 'full'} | links=${items.length} | provider=${lastSearchProvider || 'none'}`
  );
  return items.slice(0, fast ? 20 : 28);
}

module.exports = {
  searchWebItems,
  searchWebItemsWithPlatformFallback,
  discoverSuppliersForIntent,
  platformSearchUrls,
  detectPlatformFromLink,
  serpApiGoogleSearchItems,
  duckDuckGoSearch,
  geminiGroundingSearch,
  searchConfigHelp,
  getLastSearchProvider,
  getSerpApiConfig,
  get lastSearchApiError() {
    return lastSearchApiError;
  }
};
