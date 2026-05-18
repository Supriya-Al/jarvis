/**
 * Product relevance + junk filters for RFQ supplier listings.
 */
const {
  isLikelySupplierProfileUrl,
  isB2BCategoryListingUrl,
  isRealSupplierProfileUrl
} = require('./supplier-scrape');

/** Category pages scraped by mistake — never treat as suppliers. */
const UNRELATED_URL = new RegExp(
  [
    'human-hair',
    'forklift',
    'basmati',
    'backhoe',
    'drum-lifter',
    'scissor-lift',
    'servo-voltage',
    'carry-bag-making',
    'electric-stacker',
    'vibrating-screen',
    'hair-extension',
    'basmati-rice'
  ].join('|'),
  'i'
);

function productSearchTerms(intent) {
  const product = String(intent?.product || '')
    .toLowerCase()
    .trim();
  const words = product.split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  const extra = [];
  for (const w of words) {
    if (w.endsWith('s') && w.length > 4) extra.push(w.slice(0, -1));
    if (!w.endsWith('s')) extra.push(`${w}s`);
  }
  return [...new Set([...words, ...extra])];
}

function textBlob(parts) {
  return parts
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

function matchesProductTerms(blob, terms) {
  if (!terms.length) return true;
  return terms.some((t) => blob.includes(t));
}

function isJunkSupplierTitle(title) {
  const t = String(title || '').trim();
  if (!t || t.length < 2) return true;
  if (/^javascript\s+is\s+disabled/i.test(t)) return true;
  if (/^(popular products|sign in|log in|register|cookie|enable javascript)/i.test(t)) return true;
  if (/^supplier (listing|profile)$/i.test(t)) return true;
  if (/\b404\b|page\s+not\s+found|not\s+found$/i.test(t)) return true;
  if (/^(streamlining|how to choose|guide to|ultimate guide|blog:|article:)/i.test(t)) return true;
  if (t.length > 85 && /\b(how to choose|meet user needs|perfect supplier for|drinkware selection)\b/i.test(t)) {
    return true;
  }
  return false;
}

function isBlockedSupplierUrl(url) {
  const u = String(url || '').toLowerCase();
  if (!u) return true;
  if (/\/404|page-not-found|notfound|errorpage/i.test(u)) return true;
  if (UNRELATED_URL.test(u)) return true;
  if (/tradeindia\.com\/manufacturers\//i.test(u)) return true;
  if (/tradeindia\.com\/search/i.test(u)) return true;
  if (!/indiamart|alibaba|made-in-china|dir\.indiamart/i.test(u)) {
    if (/tradeindia|exportersindia/i.test(u)) return true;
  }
  return false;
}

function isTrustedPlatformProfile(url) {
  const u = String(url || '').toLowerCase();
  if (!/indiamart|alibaba|made-in-china|dir\.indiamart/i.test(u)) return false;
  return isRealSupplierProfileUrl(url);
}

function isCategoryListingSnippet(snippet) {
  const s = String(snippet || '');
  return (
    /find here .+ (manufacturers|dealers|retailers|suppliers & exporters)/i.test(s) ||
    /business listings of/i.test(s) ||
    /get latest prices, models & wholesale prices for buying/i.test(s) ||
    /page not found|something has gone wrong/i.test(s)
  );
}

function listingMatchesProduct(item, intent) {
  const terms = productSearchTerms(intent);
  const blob = textBlob([item.title, item.link, item.snippet]);
  if (matchesProductTerms(blob, terms)) return true;
  const slug = productSlug(intent?.product);
  if (slug && blob.includes(slug)) return true;
  if (slug && blob.includes(slug.replace(/-/g, ''))) return true;
  return false;
}

function isRelevantListing(item, intent) {
  if (!item?.link) return false;
  if (isBlockedSupplierUrl(item.link)) return false;
  if (isJunkSupplierTitle(item.title)) return false;

  if (isTrustedPlatformProfile(item.link)) {
    if (listingMatchesProduct(item, intent)) return true;
    // Company/product profiles from product-scoped search often lack keywords in the URL
    if (/dir\.indiamart\.com\/company\//i.test(item.link)) return true;
    if (/indiamart\.com\/proddetail\//i.test(item.link)) return true;
    if (/alibaba\.com\/(company|supplier|product-detail|product\/)/i.test(item.link)) return true;
    if (/made-in-china\.com\/(showroom|company|co_|product|manufacturer)/i.test(item.link)) return true;
    return false;
  }

  return listingMatchesProduct(item, intent);
}

function isRelevantSupplier(supplier, intent) {
  if (!supplier?.url) return false;
  if (isBlockedSupplierUrl(supplier.url)) return false;
  const name = supplier.company || supplier.name || '';
  if (isJunkSupplierTitle(name)) return false;

  if (isTrustedPlatformProfile(supplier.url)) {
    const item = {
      title: name,
      link: supplier.url,
      snippet: supplier.snippet || ''
    };
    return isRelevantListing(item, intent);
  }

  return listingMatchesProduct(
    { title: name, link: supplier.url, snippet: supplier.snippet },
    intent
  );
}

const BOTTLE_PRODUCT_RE =
  /water bottle|pet bottle|glass bottle|plastic bottle|beverage bottle|stainless steel bottle|mineral water|bottling|drinking water/i;

const UNRELATED_SNIPPET_RE =
  /hospital furniture|medical equipment|blood bank|true sword|medieval (helmet|dagger)|khukri|surgical equipment|corporate gift set|buffet counter|catering counter/i;

function snippetProductScore(snippet, intent) {
  const blob = textBlob([snippet]);
  let score = 0;
  if (BOTTLE_PRODUCT_RE.test(blob)) score += 35;
  if (productSearchTerms(intent).some((t) => blob.includes(t))) score += 12;
  if (UNRELATED_SNIPPET_RE.test(blob) && !BOTTLE_PRODUCT_RE.test(blob)) score -= 50;
  return score;
}

const WEAK_FOR_BOTTLES_RE =
  /kitchen accessories|home and kitchen|personal care(?!.*bottle)|trader - retailer of kitchen/i;

function isClearlyUnrelatedToBottles(supplier, intent) {
  const product = String(intent?.product || '').toLowerCase();
  if (!/bottle|water/i.test(product)) return false;
  const blob = textBlob([supplier.snippet, supplier.company, supplier.name]);
  if (UNRELATED_SNIPPET_RE.test(blob) && !BOTTLE_PRODUCT_RE.test(blob)) return true;
  if (WEAK_FOR_BOTTLES_RE.test(blob) && !BOTTLE_PRODUCT_RE.test(blob)) return true;
  return false;
}

function isWeakBottleListing(supplier, intent) {
  if (!/bottle|water/i.test(String(intent?.product || '').toLowerCase())) return false;
  const sn = String(supplier.snippet || '').trim();
  if (!sn || /^B2B listing from platform search$/i.test(sn)) return true;
  if (!BOTTLE_PRODUCT_RE.test(sn) && !productSearchTerms(intent).some((t) => sn.toLowerCase().includes(t))) {
    return true;
  }
  return false;
}

function shouldFilterSupplier(supplier, intent) {
  if (!supplier?.url) return true;
  if (isBlockedSupplierUrl(supplier.url)) return true;
  if (isB2BCategoryListingUrl(supplier.url)) return true;
  if (
    /indiamart|alibaba|made-in-china|dir\.indiamart/i.test(supplier.url) &&
    !isRealSupplierProfileUrl(supplier.url)
  ) {
    return true;
  }
  if (isJunkSupplierTitle(supplier.company || supplier.name)) return true;
  if (isCategoryListingSnippet(supplier.snippet)) return true;
  if (UNRELATED_URL.test(supplier.url)) return true;
  if (isClearlyUnrelatedToBottles(supplier, intent)) return true;
  return false;
}

function productSlug(product) {
  return String(product || 'product')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-');
}

module.exports = {
  productSearchTerms,
  isJunkSupplierTitle,
  isBlockedSupplierUrl,
  isB2BCategoryListingUrl,
  isRealSupplierProfileUrl,
  isCategoryListingSnippet,
  isTrustedPlatformProfile,
  isRelevantListing,
  isRelevantSupplier,
  shouldFilterSupplier,
  snippetProductScore,
  isClearlyUnrelatedToBottles,
  isWeakBottleListing,
  productSlug
};
