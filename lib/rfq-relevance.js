/**
 * Product relevance + junk filters for RFQ supplier listings.
 */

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
  return false;
}

function isBlockedSupplierUrl(url) {
  const u = String(url || '').toLowerCase();
  if (!u) return true;
  if (/tradeindia\.com\/manufacturers\//i.test(u)) return true;
  if (/tradeindia\.com\/search/i.test(u)) return true;
  if (!/indiamart|alibaba|made-in-china|dir\.indiamart/i.test(u)) {
    if (/tradeindia|exportersindia/i.test(u)) return true;
  }
  return false;
}

function isRelevantListing(item, intent) {
  if (!item?.link) return false;
  if (isBlockedSupplierUrl(item.link)) return false;
  if (isJunkSupplierTitle(item.title)) return false;

  const terms = productSearchTerms(intent);
  const blob = textBlob([item.title, item.link, item.snippet]);
  if (!matchesProductTerms(blob, terms)) return false;

  const u = item.link.toLowerCase();
  if (/indiamart|alibaba|made-in-china/i.test(u)) return true;
  return matchesProductTerms(blob, terms);
}

function isRelevantSupplier(supplier, intent) {
  if (!supplier?.url) return false;
  if (isBlockedSupplierUrl(supplier.url)) return false;
  const name = supplier.company || supplier.name || '';
  if (isJunkSupplierTitle(name)) return false;

  const terms = productSearchTerms(intent);
  const blob = textBlob([name, supplier.url, supplier.snippet, supplier.location]);
  return matchesProductTerms(blob, terms);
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
  isRelevantListing,
  isRelevantSupplier,
  productSlug
};
