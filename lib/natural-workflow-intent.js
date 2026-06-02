/**
 * Natural voice/text commands → browser RPA workflow (Alibaba search → chat → quotation).
 * Examples:
 *   "Open alibaba search water bottle suppliers and chat with them to get the quotation"
 *   "Go to Alibaba, find PET bottle sellers, message them for a quote"
 */

const KNOWN_SITES = {
  alibaba: { name: 'Alibaba', home: 'https://www.alibaba.com', searchPath: '/trade/search?SearchText=' },
  indiamart: { name: 'IndiaMART', home: 'https://www.indiamart.com', searchPath: '/search.mp?ss=' },
  'made-in-china': {
    name: 'Made-in-China',
    home: 'https://www.made-in-china.com',
    searchPath: '/productdirectory.do?word='
  }
};

const B2B_SITES = /\b(alibab\w*|indiamart|made[\s-]?in[\s-]?china|tradeindia|globalsources|dhgate)\b/i;
const OPEN_VERBS = /\b(open|go\s+to|launch|visit|start|show)\b/i;
const SEARCH_VERBS = /\b(search|find|look(?:ing)?\s+for|browse)\b/i;
const SUPPLIER_WORDS = /\b(suppliers?|sellers?|manufacturers?|vendors?|companies)\b/i;
const CHAT_WORDS = /\b(chat|message|talk|contact|communicat|inquir(?:y|ies)|reach\s+out)\b/i;
const QUOTE_WORDS = /\b(quotation|quatation|quotes?|rfq|pricing|price\s+list|moq)\b/i;

function normalizeCommand(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/\bplease\b/gi, '')
    .replace(/\bfor\s+me\b/gi, '')
    .trim();
}

/**
 * True when the user wants Chrome RPA on a B2B site (not background SerpAPI-only RFQ).
 */
function isBrowserAutomationIntent(command) {
  const t = normalizeCommand(command).toLowerCase();
  if (t.length < 10) return false;

  const hasSite = B2B_SITES.test(t) || (SUPPLIER_WORDS.test(t) && QUOTE_WORDS.test(t));
  const hasOpen = OPEN_VERBS.test(t);
  const hasSearch = SEARCH_VERBS.test(t);
  const hasSupplier = SUPPLIER_WORDS.test(t) || /\bwater\s*bottle|pet\s*bottle|packaging\b/i.test(t);
  const hasChat = CHAT_WORDS.test(t);
  const hasQuote = QUOTE_WORDS.test(t);

  if (/\b(workflow|rpa|automation|full\s+process)\b/i.test(t) && (hasSite || hasSupplier)) return true;

  // "open alibaba search X" or "search X on alibaba" — always RPA, no chat keyword needed
  if (/\bopen\s+alibab\w*\b/i.test(t) && (hasSearch || hasOpen)) return true;
  if (/\bopen\s+alibab\w*\s+search\b/i.test(t)) return true;
  if (/\balibab\w*\b/i.test(t) && hasSearch) return true;

  if (hasSite && (hasOpen || hasSearch) && (hasChat || hasQuote)) return true;

  if (hasOpen && hasSupplier && (hasChat || hasQuote)) return true;

  return false;
}

function detectSiteFromNatural(command) {
  const t = command.toLowerCase();
  if (/\balibab\w*\b/.test(t)) return { id: 'alibaba', ...KNOWN_SITES.alibaba };
  if (/\bindiamart\b/.test(t)) return { id: 'indiamart', ...KNOWN_SITES.indiamart };
  if (/\bmade[\s-]?in[\s-]?china\b/.test(t)) return { id: 'made-in-china', ...KNOWN_SITES['made-in-china'] };
  if (SUPPLIER_WORDS.test(t) || QUOTE_WORDS.test(t)) {
    return { id: 'alibaba', ...KNOWN_SITES.alibaba };
  }
  for (const [key, meta] of Object.entries(KNOWN_SITES)) {
    if (t.includes(key.replace(/-/g, ' ')) || t.includes(key)) {
      return { id: key.replace(/\s+/g, '-'), ...meta };
    }
  }
  return { id: 'alibaba', ...KNOWN_SITES.alibaba };
}

function extractProductQuery(command) {
  const raw = normalizeCommand(command);
  const patterns = [
    /\bopen\s+alibab\w*\s+search\s+(.+?)(?:\s+suppliers?|\s+sellers?|\s+and\s+|\s+to\s+|\s*$)/i,
    /\b(?:open|go\s+to)\s+alibab\w*\s+(?:and\s+)?search\s+(.+?)(?:\s+suppliers?|\s+and\s+|$)/i,
    /\bsearch\s+(?:for\s+)?(.+?)(?:\s+suppliers?|\s+sellers?|\s+on\s+alibab\w*|\s+and\s+chat|\s+and\s+get|\s*$)/i,
    /\bfind\s+(.+?)(?:\s+suppliers?|\s+sellers?|\s+on\s+|\s+and\s+|$)/i,
    /\bopen\s+(.+?)\s+suppliers?\b/i
  ];
  const stripNoise =
    /\b(alibab\w*|indiamart|open|search|find|supplier|seller|chat|communicat|quotation|quote|get|them|with|for|the|and|to|on|in|using|automation|workflow|rpa|go|visit)\b/gi;

  for (const p of patterns) {
    const m = raw.match(p);
    if (m?.[1]) {
      const q = m[1].replace(stripNoise, ' ').replace(/\s+/g, ' ').trim();
      if (q.length >= 2) return q;
    }
  }

  // "about X" — catches "chat with suppliers about chairs"
  const aboutM = raw.match(/\babout\s+(.+?)(?:\s+supplier|\s+seller|\s+and\s+|$)/i);
  if (aboutM?.[1]) {
    const q = aboutM[1].replace(stripNoise, ' ').replace(/\s+/g, ' ').trim();
    if (q.length >= 2) return q;
  }

  // Last-word fallback — any noun after "for" or "of"
  const forM = raw.match(/\bfor\s+([a-z][\w\s]{1,30}?)(?:\s+supplier|\s+seller|\s+and\s+|$)/i);
  if (forM?.[1]) {
    const q = forM[1].replace(stripNoise, ' ').replace(/\s+/g, ' ').trim();
    if (q.length >= 2) return q;
  }

  const product = raw.match(
    /\b(water\s*bottles?|pet\s*bottles?|glass\s*bottles?|plastic\s*bottles?|bottles?|packaging|electronics|phones?|laptops?|textiles|furniture|chairs?|watches?|headphones?|tablets?|monitors?|keyboards?|bags?|shoes?)\b/i
  );
  if (product) return product[1];

  return '';
}

function parseNaturalWorkflow(command) {
  const site = detectSiteFromNatural(command);
  const query = extractProductQuery(command);
  const t = normalizeCommand(command).toLowerCase();

  return {
    browserRpa: isBrowserAutomationIntent(command),
    site: site.id,
    siteName: site.name,
    query,
    actions: {
      open: OPEN_VERBS.test(t) || true,
      search: SEARCH_VERBS.test(t) || true,
      chat: CHAT_WORDS.test(t),
      quotation: QUOTE_WORDS.test(t)
    },
    summary: `${site.name}: search "${query}" → top suppliers → chat → quotation`
  };
}

module.exports = {
  isBrowserAutomationIntent,
  parseNaturalWorkflow,
  extractProductQuery,
  detectSiteFromNatural,
  normalizeCommand
};
