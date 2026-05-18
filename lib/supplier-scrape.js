/**
 * Extract individual supplier profile links from B2B platform pages (not search directories).
 */
const axios = require('axios');

function cleanLink(url) {
  try {
    const u = new URL(String(url).replace(/&amp;/g, '&'));
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch {
    return String(url).split('?')[0];
  }
}

function slugFromCompanyUrl(url) {
  try {
    const m = new URL(cleanLink(url)).pathname.match(/\/company\/([^/]+)/i);
    return m ? decodeURIComponent(m[1]) : '';
  } catch {
    return '';
  }
}

function humanizeSlug(slug) {
  const s = String(slug || '').trim();
  if (!s || /^\d{5,}$/.test(s)) return '';
  return s
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

function isPlatformDirectoryUrl(url) {
  const u = String(url || '').toLowerCase();
  return (
    /dir\.indiamart\.com\/search/i.test(u) ||
    /indiamart\.com\/search\.mp/i.test(u) ||
    /alibaba\.com\/trade\/search/i.test(u) ||
    /made-in-china\.com\/productdirectory/i.test(u) ||
    /tradeindia\.com\/search/i.test(u) ||
    /\/search\.html/i.test(u)
  );
}

/** Category / blog pages — not one supplier (wrong phones). */
function isB2BCategoryListingUrl(url) {
  const u = String(url || '').toLowerCase();
  if (/dir\.indiamart\.com\/impcat\//i.test(u)) return true;
  if (/indiamart\.com\/impcat\//i.test(u)) return true;
  if (/dir\.indiamart\.com\/[a-z0-9-]+\/[a-z0-9-]+\.html/i.test(u) && !/\/company\//i.test(u)) return true;
  if (/seller\.alibaba\.com\/blogs?\//i.test(u)) return true;
  if (/alibaba\.com\/blogs?\//i.test(u)) return true;
  return false;
}

/** One company or product profile — OK for RFQ contact scrape. */
function isRealSupplierProfileUrl(url) {
  const u = String(url || '').toLowerCase();
  if (!u.startsWith('http')) return false;
  if (isPlatformDirectoryUrl(u) || isB2BCategoryListingUrl(u)) return false;
  if (/dir\.indiamart\.com\/company\//i.test(u)) return true;
  if (/indiamart\.com\/proddetail/i.test(u)) return true;
  if (/m\.indiamart\.com\/proddetail/i.test(u)) return true;
  if (/alibaba\.com\/(product-detail|company_profile|trustpass|supplier\/)/i.test(u)) return true;
  if (/made-in-china\.com\/(product\/|co_|company|showroom|manufacturer)/i.test(u)) return true;
  if (/\.en\.made-in-china\.com\/product\//i.test(u)) return true;
  return false;
}

function isLikelySupplierProfileUrl(url) {
  const u = String(url || '').toLowerCase();
  if (!u.startsWith('http') || isPlatformDirectoryUrl(u)) return false;
  if (isRealSupplierProfileUrl(url)) return true;
  if (/indiamart\.com\/(catalog)/i.test(u)) return true;
  if (/dir\.indiamart\.com\/company\//i.test(u)) return true;
  if (/alibaba\.com\/(product-detail|company|supplier|product\/|company_profile|trustpass)/i.test(u)) return true;
  if (/made-in-china\.com\/(showroom|company|product|manufacturer|co_|supplier)/i.test(u)) return true;
  if (/tradeindia\.com\/manufacturers\//i.test(u)) return false;
  if (/tradeindia\.com\/(seller|supplier)\//i.test(u)) return true;
  if (/exportersindia\.com/i.test(u) && !/search/i.test(u)) return true;
  return false;
}

function titleFromUrl(url) {
  try {
    const path = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
    return decodeURIComponent(path.replace(/\.html?$/i, '').replace(/[-_+]/g, ' '))
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
  } catch {
    return '';
  }
}

function extractSupplierLinksFromHtml(html, baseUrl) {
  const found = new Map();
  let base;
  try {
    base = new URL(baseUrl);
  } catch {
    return [];
  }

  const hrefRe = /href\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = hrefRe.exec(String(html || ''))) !== null) {
    let href = m[1].trim();
    if (!href || href.startsWith('#') || href.startsWith('javascript:')) continue;
    if (href.startsWith('//')) href = `https:${href}`;
    else if (href.startsWith('/')) href = `${base.origin}${href}`;
    else if (!/^https?:\/\//i.test(href)) continue;

    try {
      const u = new URL(href);
      if (u.hostname !== base.hostname && !/indiamart|alibaba|made-in-china|tradeindia/i.test(u.hostname)) {
        continue;
      }
    } catch {
      continue;
    }

    const link = cleanLink(href);
    if (!isLikelySupplierProfileUrl(link) || found.has(link)) continue;

    const anchorStart = Math.max(0, m.index - 80);
    const anchorEnd = Math.min(html.length, m.index + 280);
    const chunk = html.slice(anchorStart, anchorEnd);
    const textM = chunk.match(/>([^<]{4,120})</);
    let title = textM ? textM[1].replace(/\s+/g, ' ').trim() : '';
    if (/javascript\s+is\s+disabled|popular\s+products|sign\s+in/i.test(title)) title = '';
    const slug = slugFromCompanyUrl(link);
    if (!title || title.length < 4 || /^\d+$/.test(title)) title = humanizeSlug(slug) || titleFromUrl(link);
    if (/^\d+$/.test(title)) title = humanizeSlug(slug) || (slug ? `Supplier (${slug})` : 'Supplier');

    found.set(link, {
      title: title.slice(0, 200) || humanizeSlug(slug) || 'Supplier listing',
      link,
      snippet: 'B2B listing from platform search'
    });
  }

  const list = [...found.values()];
  list.sort((a, b) => {
    const slugA = (a.link.match(/\/company\/([^/]+)/i) || [])[1] || '';
    const slugB = (b.link.match(/\/company\/([^/]+)/i) || [])[1] || '';
    const numA = /^\d+$/.test(slugA) ? 1 : 0;
    const numB = /^\d+$/.test(slugB) ? 1 : 0;
    return numA - numB;
  });
  return list;
}

async function fetchPageHtml(url) {
  try {
    const res = await axios.get(url, {
      timeout: 7000,
      maxRedirects: 4,
      maxContentLength: 800000,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml'
      },
      validateStatus: (s) => s >= 200 && s < 400
    });
    return typeof res.data === 'string' ? res.data : '';
  } catch {
    return '';
  }
}

async function expandFromPlatformSearchPages(platformUrls, limit = 24) {
  const out = [];
  const seen = new Set();
  const seeds = (platformUrls || [])
    .filter((u) => {
      const link = (u.link || u || '').toLowerCase();
      if (!isPlatformDirectoryUrl(u.link || u)) return false;
      return /indiamart|alibaba|made-in-china/i.test(link);
    })
    .slice(0, 3);

  await Promise.all(
    seeds.map(async (seed) => {
      const pageUrl = seed.link || seed;
      const html = await fetchPageHtml(pageUrl);
      if (!html) return;
      for (const it of extractSupplierLinksFromHtml(html, pageUrl)) {
        if (seen.has(it.link) || out.length >= limit) continue;
        seen.add(it.link);
        out.push(it);
      }
    })
  );

  return out;
}

module.exports = {
  isPlatformDirectoryUrl,
  isB2BCategoryListingUrl,
  isRealSupplierProfileUrl,
  isLikelySupplierProfileUrl,
  extractSupplierLinksFromHtml,
  expandFromPlatformSearchPages,
  fetchPageHtml,
  titleFromUrl
};
