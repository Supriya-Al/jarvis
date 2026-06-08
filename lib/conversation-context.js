/**
 * Load full supplier + product + history context before AI or RPA.
 */
const { getCampaign, getMessages } = require('./conversation-engine/store');

function productKeywords(product) {
  const p = normalizeName(product);
  if (!p) return [];
  const words = p.split(' ').filter((w) => w.length > 2);
  const extras = [];
  if (/\bchair/i.test(p)) extras.push('chair', 'seating');
  if (/\bbottle|flask|tumbler|cup/i.test(p)) extras.push('bottle', 'flask', 'tumbler', 'cup', 'water');
  if (/\bphone|mobile/i.test(p)) extras.push('phone', 'mobile');
  if (/\btable/i.test(p)) extras.push('table', 'desk');
  if (/\bearning/i.test(p)) extras.push('earning', 'jewelry');
  if (/\bnotebook/i.test(p) && !/\blaptop/i.test(p)) {
    extras.push('notebook', 'notebooks', 'stationery', 'composition', 'paper');
  }
  if (/\blaptop/i.test(p)) extras.push('laptop', 'laptops', 'ultrabook');
  return [...new Set([...words, ...extras])];
}

function normalizeName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Reject AI when campaign has no product context. */
function requireProductContext(campaign) {
  const product = String(campaign?.product || '').trim();
  if (!product || product.length < 2) {
    return { ok: false, reason: 'missing_campaign_product' };
  }
  return { ok: true, product };
}

/**
 * Build context object passed to AI — always includes supplier, product, campaign command.
 */
function buildConversationContext(conv) {
  const campaign = getCampaign(conv.campaign_id);
  if (!campaign) {
    return { ok: false, reason: 'campaign_not_found' };
  }
  const productCheck = requireProductContext(campaign);
  if (!productCheck.ok) return productCheck;

  const messages = getMessages(conv.id, 100);
  return {
    ok: true,
    campaign,
    conversation: conv,
    messages,
    product: campaign.product,
    supplierName: conv.supplier_name,
    companyName: conv.company_name,
    listingUrl: conv.listing_url,
    keywords: productKeywords(campaign.product)
  };
}

/** True if outbound reply text is clearly about a different product category. */
function replyMatchesProduct(replyText, product) {
  const r = normalizeName(replyText);
  const keys = productKeywords(product);
  if (!keys.length) return true;
  const hits = keys.filter((k) => r.includes(k));
  if (hits.length) return true;
  const wrong = [];
  if (/\bchair|seating\b/i.test(product)) wrong.push('bottle', 'flask', 'tumbler', 'salad bowl');
  if (/\bbottle|flask|tumbler|water\b/i.test(product)) wrong.push('chair', 'salad bowl', 'adhesive strip');
  if (/\bnotebook/i.test(product) && !/\blaptop/i.test(product)) {
    wrong.push('laptop', 'laptops', 'ultrabook', 'macbook', 'chromebook');
  }
  if (/\blaptop/i.test(product)) {
    wrong.push('composition notebook', 'paper notebook', 'stationery notebook', 'spiral notebook');
  }
  for (const w of wrong) {
    if (r.includes(w)) return false;
  }
  return true;
}

module.exports = {
  buildConversationContext,
  requireProductContext,
  productKeywords,
  replyMatchesProduct,
  normalizeName
};
