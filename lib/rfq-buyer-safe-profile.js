/**
 * Safe B2B buyer facts for supplier chat — no personal phone, home address, or private contact.
 */

const BLOCKED_OUTBOUND_PATTERNS = [
  /\b(?:my|personal|home)\s+(?:phone|mobile|cell|number)\b/i,
  /\bcall\s+me\s+(?:at|on)\b/i,
  /\bwhatsapp\s*[:=]?\s*\+?\d/i,
  /\b\d{3}[-.\s]?\d{3}[-.\s]?\d{4}\b/,
  /\b\+?\d{10,14}\b/,
  /\b(?:home|residential)\s+address\b/i,
  /\b(?:street|st\.|avenue|ave\.|road|rd\.)\s*[#\d]/i,
  /\b\d{1,5}\s+\w+\s+(?:street|st|road|rd|avenue|ave|lane|ln)\b/i
];

function allowedBusinessEmail() {
  return (
    (process.env.RFQ_BUYER_CONTACT_EMAIL || process.env.RFQ_FROM_EMAIL || '').trim() || null
  );
}

const PRODUCT_FROM_COMMAND_RE =
  /\b(gaming\s+laptops?|laptops?|notebooks?|ultrabooks?|water\s*bottles?|pet\s*bottles?|glass\s*bottles?|plastic\s*bottles?|bottles?|phones?|smartphones?|tablets?|headphones?|earbuds?|monitors?|keyboards?|mice|electronics|textiles|furniture|packaging|machinery|apparel|clothing|shoes?|bags?)\b/i;

function extractProductFromAboutPattern(command) {
  const t = String(command || '');
  const aboutM = t.match(/\babout\s+(.+?)(?:\s+supplier|\s+seller|\s+and\s+|$)/i);
  const forM = t.match(/\bfor\s+([a-z][\w\s]{1,40}?)(?:\s+supplier|\s+seller|\s+and\s+|$)/i);
  const raw = (aboutM?.[1] || forM?.[1] || '')
    .replace(/\b(supplier|seller|alibaba|indiamart|chat|quotation|open|with)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return raw.length >= 2 ? raw : null;
}

function extractProductFromCommand(command) {
  const t = String(command || '');
  const aboutFirst = extractProductFromAboutPattern(command);
  if (aboutFirst) return aboutFirst;

  const m = t.match(PRODUCT_FROM_COMMAND_RE);
  if (!m) return null;
  let p = m[1].toLowerCase();
  if (/^gaming\s+laptop/.test(p)) return 'gaming laptops';
  if (/^laptops?$/.test(p)) return 'laptops';
  if (/^notebooks?$/.test(p)) return 'notebooks';
  if (/^ultrabooks?$/.test(p)) return 'ultrabooks';
  if (/bottle/.test(p)) return /\bpet\b/.test(t) ? 'PET bottles' : 'water bottles';
  return p;
}

/** Search query beats default "water bottles" from intent fallback. */
function resolveProductForChat(intent, query, command = '') {
  const q = String(query || '')
    .replace(/\b(suppliers?|sellers?|quotation|quote)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  const fromCmd = extractProductFromCommand(command);
  const fromIntent = String(intent?.product || '').trim();
  const genericDefaults = new Set(['water bottles', 'water bottle', 'products', 'suppliers']);

  if (fromCmd) return fromCmd;
  if (q.length >= 2 && !genericDefaults.has(q.toLowerCase())) return q;
  if (fromIntent && !genericDefaults.has(fromIntent.toLowerCase())) return fromIntent;
  return q || fromIntent || 'products';
}

function mergeBuyerIntent(intent, command = '', searchQuery = '') {
  const base = intent && typeof intent === 'object' ? { ...intent } : {};
  const qtyEnv = parseInt(process.env.RFQ_BUYER_QUANTITY || '', 10);
  if (Number.isFinite(qtyEnv) && qtyEnv > 0) base.quantity = qtyEnv;
  if (process.env.RFQ_BUYER_SPECS) base.specs = String(process.env.RFQ_BUYER_SPECS).trim();
  if (process.env.RFQ_BUYER_SHIPPING) base.shipping = String(process.env.RFQ_BUYER_SHIPPING).trim();
  const budgetEnv = parseFloat(process.env.RFQ_BUYER_BUDGET_USD || '');
  if (Number.isFinite(budgetEnv)) base.budgetUsd = budgetEnv;
  base.product = resolveProductForChat(base, searchQuery, command);
  base.quantityUnit = base.quantityUnit || 'units';
  base.regions = Array.isArray(base.regions) && base.regions.length ? base.regions : ['India', 'China'];
  return base;
}

function formatQuantity(intent) {
  if (intent?.quantity == null) return 'quantity to be confirmed (please advise MOQ options)';
  return `${intent.quantity} ${intent.quantityUnit || 'units'}`;
}

function formatBudget(intent) {
  const parts = [];
  if (intent?.budgetUsd != null) parts.push(`USD ${intent.budgetUsd} target per unit or total — please quote`);
  if (intent?.budgetInr != null) parts.push(`INR ${intent.budgetInr}`);
  return parts.length ? parts.join('; ') : 'please share your best competitive price';
}

/** Alibaba chat sends on Enter — must be one line (no \\n). */
function formatMessageForAlibabaChat(text) {
  return String(text || '')
    .replace(/\r\n/g, ' ')
    .replace(/\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildInitialRfqMessage(intent, query, command = '') {
  const product = resolveProductForChat(intent, query, command);
  const qty = intent?.quantity != null ? `${intent.quantity} ${intent.quantityUnit || 'units'}` : '10 units';
  return formatMessageForAlibabaChat(
    `Hello, We are interested in sourcing ${product} for bulk purchase. ` +
    `Please share your best quotation with the following details: ` +
    `Product specifications and available models, ` +
    `MOQ (Minimum Order Quantity), ` +
    `Unit price for different quantity ranges, ` +
    `Shipping cost to India, ` +
    `Available colors / variations, ` +
    `Branding or custom logo options (if available), ` +
    `Sample availability and sample cost, ` +
    `Production lead time, ` +
    `Payment terms, ` +
    `Packaging details. ` +
    `Required quantity: ${qty}. ` +
    `Kindly send your most competitive quotation along with complete product details. Thank you.`
  );
}

function classifySupplierQuestion(text) {
  const t = String(text || '').toLowerCase();
  if (/\b(quantity|qty|how many|volume|order\s*quantity|pieces?\s*needed)\b/i.test(t)) return 'quantity';
  if (/\b(price|cost|budget|usd|\$|unit\s*rate|how much)\b/i.test(t)) return 'price';
  if (/\b(spec|material|size|capacity|ml|liter|color|custom|logo|packaging|dimension)\b/i.test(t))
    return 'spec';
  if (/\b(ship|shipping|delivery|port|fob|cif|freight|destination|address|warehouse|location)\b/i.test(t))
    return 'shipping';
  if (/\b(quotation|quote|moq|lead\s*time|payment)\b/i.test(t)) return 'general';
  return 'unknown';
}

/** Follow-up when supplier shared MOQ/lead time but not unit price — not the generic template. */
function buildPartialQuoteFollowUp(intent, query = '', command = '', supplierText = '') {
  const product = resolveProductForChat(intent, query, command) || 'our product';
  const qty = formatQuantity(intent || {});
  const low = String(supplierText || '').toLowerCase();
  const noted = [];
  if (/\bmoq\b/i.test(low)) noted.push('MOQ noted');
  if (/\blead\s*time\b/i.test(low)) noted.push('lead time noted');
  if (/\b(exw|fob|cif|payment)\b/i.test(low)) noted.push('payment terms noted');
  const prefix = noted.length ? `${noted.join(', ')}. ` : '';
  return `Thank you. ${prefix}Please share unit price per piece for ${qty} of ${product} and estimated shipping cost to India.`;
}

function buildSafeReply(intent, kind, query = '', command = '') {
  const product = resolveProductForChat(intent, query, command) || 'our product';
  const qty = formatQuantity(intent || {});
  const ship =
    intent?.shipping ||
    `Commercial shipment to ${(intent?.regions || ['India', 'China']).join(' / ')} — we will confirm incoterms (FOB/CIF) in writing. We do not share personal residential addresses.`;
  const specs = intent?.specs || intent?.notes || 'Please refer to standard commercial specs for this product; open to your recommended grade.';
  const budget = formatBudget(intent || {});
  const bizEmail = allowedBusinessEmail();

  const replies = {
    quantity: `Thank you. We need approximately ${qty} for ${product}. Please advise your MOQ and tier pricing.`,
    price: `Our target: ${budget}. Please share unit price breaks by quantity and currency (USD preferred).`,
    spec: `Specifications: ${specs}. Please confirm what you can supply and any customization options.`,
    shipping: `Shipping: ${ship}`,
    general: `Thank you. Please send MOQ, unit price, lead time, and payment terms for ${product}.`,
    unknown: `Thank you for your message. We need ${qty} of ${product}. Please share MOQ, unit price, lead time, and shipping terms.`
  };
  let msg = replies[kind] || replies.unknown;
  if (
    bizEmail &&
    String(process.env.RFQ_BUYER_SHARE_EMAIL || '0').trim() === '1' &&
    kind === 'general'
  ) {
    msg += ` Official business email for quotation documents only: ${bizEmail}.`;
  }
  return msg;
}

function sanitizeOutboundMessage(text) {
  let out = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\[?\s*(?:your|my)\s+phone[^\]]*\]?/gi, '')
    .trim();

  for (const re of BLOCKED_OUTBOUND_PATTERNS) {
    if (re.test(out)) {
      out = out.replace(re, '[removed]');
    }
  }

  const allowed = allowedBusinessEmail();
  const emails = out.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
  for (const em of emails) {
    if (allowed && em.toLowerCase() === allowed.toLowerCase()) continue;
    out = out.replace(em, '[email withheld — use Alibaba chat]');
  }

  return out.replace(/\s+/g, ' ').replace(/\[removed\]\s*/g, '').trim().slice(0, 1200);
}

function chatNegotiationEnabled() {
  return String(process.env.RPA_CHAT_UNTIL_QUOTE || '0').trim() === '1';
}

module.exports = {
  mergeBuyerIntent,
  resolveProductForChat,
  extractProductFromCommand,
  formatMessageForAlibabaChat,
  buildInitialRfqMessage,
  classifySupplierQuestion,
  buildPartialQuoteFollowUp,
  buildSafeReply,
  sanitizeOutboundMessage,
  chatNegotiationEnabled,
  allowedBusinessEmail
};
