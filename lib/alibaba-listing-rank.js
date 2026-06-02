/**
 * Score Alibaba search-result cards by rating, reviews, and affordable price.
 * Used by RPA to pick top N suppliers (not first DOM order).
 */

function parsePriceUsd(text) {
  const t = String(text || '');
  const range = t.match(
    /(?:US\s*)?\$\s*([\d,]+(?:\.\d+)?)\s*[-–—]\s*(?:US\s*)?\$\s*([\d,]+(?:\.\d+)?)/i
  );
  if (range) {
    const a = parseFloat(range[1].replace(/,/g, ''));
    const b = parseFloat(range[2].replace(/,/g, ''));
    if (Number.isFinite(a) && Number.isFinite(b)) return Math.min(a, b);
  }
  const single = t.match(/(?:US\s*)?\$\s*([\d,]+(?:\.\d+)?)/i) || t.match(/([\d,]+(?:\.\d+)?)\s*USD/i);
  if (single) {
    const n = parseFloat(single[1].replace(/,/g, ''));
    if (Number.isFinite(n) && n > 0 && n < 1e7) return n;
  }
  const cny = t.match(/(?:CNY|¥|RMB)\s*([\d,]+(?:\.\d+)?)/i);
  if (cny) {
    const n = parseFloat(cny[1].replace(/,/g, ''));
    if (Number.isFinite(n) && n > 0) return n / 7.2;
  }
  return null;
}

function parseRating(text) {
  const t = String(text || '');
  const m =
    t.match(/(\d(?:\.\d)?)\s*\/\s*5/i) ||
    t.match(/(?:rating|stars?)[:\s]*(\d(?:\.\d)?)/i) ||
    t.match(/\b([45](?:\.\d)?)\s*(?:stars?|★)/i) ||
    t.match(/\b(\d\.\d)\b(?=[^\d]{0,40}(?:review|feedback|rating))/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (Number.isFinite(n) && n >= 0 && n <= 5) return n;
  return null;
}

function parseMoq(text) {
  const t = String(text || '');
  const patterns = [
    /min(?:imum)?\.?\s*order\s*[:\s]\s*([\d,]+)/i,
    /moq\s*[:\s]\s*([\d,]+)/i,
    /([\d,]+)\s*(?:pieces?|pcs?|units?|sets?|pairs?)\s*\(?\s*min/i,
    /min\.?\s*([\d,]+)\s*(?:pieces?|pcs?|units?)/i
  ];
  for (const re of patterns) {
    const m = t.match(re);
    if (m) {
      const n = parseInt(m[1].replace(/,/g, ''), 10);
      if (Number.isFinite(n) && n > 0 && n < 1e6) return n;
    }
  }
  return null;
}

function parseReviewCount(text) {
  const t = String(text || '');
  const patterns = [
    /\((\d{1,6})\)\s*(?:reviews?|ratings?|feedback)/i,
    /(\d{1,6})\s+(?:reviews?|ratings?|feedbacks?)\b/i,
    /(\d{1,6})\s+transactions?\b/i,
    /(\d{1,6})\s+orders?\b/i
  ];
  for (const re of patterns) {
    const m = t.match(re);
    if (m) {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n) && n >= 0) return n;
    }
  }
  return null;
}

function parseCompanyHint(text) {
  const t = String(text || '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const line of t.slice(0, 8)) {
    if (/Co\.,?\s*Ltd|Company|Factory|Trading|Industrial/i.test(line) && line.length < 100) {
      return line.slice(0, 80);
    }
  }
  return '';
}

/**
 * Composite score 0–1: higher = better (rating + reviews + lower price).
 */
function scoreListing(listing, pool) {
  const wRating = 0.4;
  const wReviews = 0.3;
  const wPrice = 0.3;

  const rating = listing.rating;
  const ratingScore =
    rating != null && rating > 0 ? Math.min(1, rating / 5) : 0.35;

  const reviews = listing.reviewCount ?? 0;
  const reviewScore = Math.min(1, Math.log10(reviews + 1) / Math.log10(501));

  const priced = pool.filter((l) => l.priceUsd != null && l.priceUsd > 0);
  let priceScore = 0.5;
  if (listing.priceUsd != null && listing.priceUsd > 0 && priced.length) {
    const prices = priced.map((l) => l.priceUsd);
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    if (max > min) {
      priceScore = 1 - (listing.priceUsd - min) / (max - min);
    } else {
      priceScore = 1;
    }
  }

  const total = wRating * ratingScore + wReviews * reviewScore + wPrice * priceScore;
  return {
    total,
    ratingScore,
    reviewScore,
    priceScore
  };
}

function rankListings(listings, topN) {
  const n = Math.min(Math.max(topN, 1), 8);
  const byUrl = new Map();
  for (const row of listings) {
    if (!row?.url) continue;
    const prev = byUrl.get(row.url);
    if (!prev || (row.score?.total ?? 0) > (prev.score?.total ?? 0)) {
      byUrl.set(row.url, row);
    }
  }
  const pool = [...byUrl.values()];
  for (const row of pool) {
    row.score = scoreListing(row, pool);
  }
  pool.sort((a, b) => (b.score?.total ?? 0) - (a.score?.total ?? 0));
  return pool.slice(0, n);
}

/** In-browser scrape (Playwright page.evaluate). */
function scrapeListingsInPage() {
  const CARD_SEL =
    '.organic-list-offer, .J-offer-wrapper, [class*="search-card"], [class*="offer-wrapper"], [data-content="product"], li[class*="list-item"]';
  const LINK_SEL = 'a[href*="/product-detail/"], a[href*="/offer/"], a[href*="/p-detail/"]';

  function normHref(href) {
    if (!href || /^javascript:/i.test(href) || href.startsWith('#')) return null;
    try {
      const u = new URL(href, 'https://www.alibaba.com');
      if (!/alibaba\.com/i.test(u.hostname)) return null;
      const path = u.pathname || '';
      if (!/\/(product-detail|offer|p-detail|product)\//i.test(path)) return null;
      u.hash = '';
      return u.href.split('?')[0];
    } catch (_) {
      return null;
    }
  }

  function parsePriceUsdLocal(text) {
    const range = text.match(
      /(?:US\s*)?\$\s*([\d,]+(?:\.\d+)?)\s*[-–—]\s*(?:US\s*)?\$\s*([\d,]+(?:\.\d+)?)/i
    );
    if (range) {
      const a = parseFloat(range[1].replace(/,/g, ''));
      const b = parseFloat(range[2].replace(/,/g, ''));
      if (!isNaN(a) && !isNaN(b)) return Math.min(a, b);
    }
    const single = text.match(/(?:US\s*)?\$\s*([\d,]+(?:\.\d+)?)/i);
    if (single) {
      const n = parseFloat(single[1].replace(/,/g, ''));
      if (!isNaN(n) && n > 0 && n < 1e7) return n;
    }
    return null;
  }

  function parseRatingLocal(text) {
    const m =
      text.match(/(\d(?:\.\d)?)\s*\/\s*5/i) ||
      text.match(/\b([45](?:\.\d)?)\s*(?:stars?|★)/i) ||
      text.match(/\b(\d\.\d)\b(?=[^\d]{0,40}(?:review|feedback|rating))/i);
    if (!m) return null;
    const n = parseFloat(m[1]);
    return !isNaN(n) && n >= 0 && n <= 5 ? n : null;
  }

  function parseReviewLocal(text) {
    const patterns = [
      /\((\d{1,6})\)\s*(?:reviews?|ratings?)/i,
      /(\d{1,6})\s+reviews?\b/i,
      /(\d{1,6})\s+transactions?\b/i
    ];
    for (const re of patterns) {
      const m = text.match(re);
      if (m) return parseInt(m[1], 10);
    }
    return null;
  }

  function parseMoqLocal(text) {
    const patterns = [
      /min(?:imum)?\.?\s*order\s*[:\s]\s*([\d,]+)/i,
      /moq\s*[:\s]\s*([\d,]+)/i,
      /([\d,]+)\s*(?:pieces?|pcs?|units?|sets?|pairs?)\s*\(?\s*min/i,
      /min\.?\s*([\d,]+)\s*(?:pieces?|pcs?|units?)/i
    ];
    for (const re of patterns) {
      const m = text.match(re);
      if (m) {
        const n = parseInt(m[1].replace(/,/g, ''), 10);
        if (!isNaN(n) && n > 0 && n < 1e6) return n;
      }
    }
    return null;
  }

  const out = [];
  const seen = new Set();
  const links = document.querySelectorAll(LINK_SEL);
  for (const a of links) {
    const url = normHref(a.href || a.getAttribute('href'));
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const card = a.closest(CARD_SEL) || a.parentElement?.parentElement?.parentElement;
    const text = (card || a).innerText || '';
    const title = (a.innerText || a.getAttribute('title') || '').trim().slice(0, 120);
    out.push({
      url,
      title,
      priceUsd: parsePriceUsdLocal(text),
      rating: parseRatingLocal(text),
      reviewCount: parseReviewLocal(text),
      moq: parseMoqLocal(text),
      companyHint: ''
    });
  }
  return out.slice(0, 40);
}

async function scrapeAlibabaSearchListings(page, scanLimit = 25) {
  const limit = Math.min(Math.max(scanLimit, 5), 40);
  let raw = [];
  try {
    raw = await page.evaluate(scrapeListingsInPage);
  } catch (_) {
    raw = [];
  }
  const listings = [];
  const seen = new Set();
  for (const row of raw.slice(0, limit)) {
    if (!row?.url || seen.has(row.url)) continue;
    seen.add(row.url);
    const text = `${row.title || ''}\n`;
    listings.push({
      url: row.url,
      title: row.title || '',
      priceUsd: row.priceUsd ?? parsePriceUsd(text),
      rating: row.rating ?? parseRating(text),
      reviewCount: row.reviewCount ?? parseReviewCount(text),
      moq: row.moq ?? parseMoq(text),
      companyHint: row.companyHint || parseCompanyHint(text)
    });
  }
  return listings;
}

module.exports = {
  parsePriceUsd,
  parseMoq,
  parseRating,
  parseReviewCount,
  scoreListing,
  rankListings,
  scrapeAlibabaSearchListings,
  scrapeListingsInPage
};
