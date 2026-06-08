const fs = require('fs');
const path = require('path');
const axios = require('axios');
const nodemailer = require('nodemailer');
const {
  discoverSuppliersForIntent,
  detectPlatformFromLink,
  searchConfigHelp,
  getLastSearchProvider
} = require('../lib/rfq-search');
const {
  isRelevantSupplier,
  isJunkSupplierTitle,
  shouldFilterSupplier,
  productSearchTerms,
  snippetProductScore,
  isWeakBottleListing,
  isBlockedSupplierUrl
} = require('../lib/rfq-relevance');
const {
  isPlatformDirectoryUrl,
  isB2BCategoryListingUrl,
  isRealSupplierProfileUrl,
  isLikelySupplierProfileUrl
} = require('../lib/supplier-scrape');
const {
  cleanSupplierUrl,
  enrichSuppliersFromProfiles,
  humanizeSlug,
  companySlugFromUrl,
  isWeakCompanyName,
  isNumericCompanySlug,
  isValidBusinessEmail,
  sanitizeAllSupplierContacts
} = require('../lib/company-enrich');
const { applySnippetEmailsToSupplier, serpApiEnrichMissingEmails } = require('../lib/serpapi-email');
const {
  geminiDiscoverSuppliersWithContacts,
  geminiDiscoverSuppliersBalanced,
  geminiEnrichWeakSuppliers,
  huntMissingEmails,
  mergeSupplierLists
} = require('../lib/gemini-suppliers');
const {
  TOP10_PLATFORM_QUOTAS,
  TOP5_PLATFORM_QUOTAS,
  getPlatformBucket,
  selectTopByPlatformQuotas,
  countByPlatform,
  quotaShortfallWarnings
} = require('../lib/rfq-platform-quota');
const {
  sendWhatsAppMessage,
  whatsappReady,
  webEnabled,
  renderWaMeMode,
  usesManualWaMeLinks,
  configHelp: whatsappConfigHelp,
  buildWaMeSendPlan
} = require('../lib/whatsapp-send');
const {
  resolveSupplierWhatsApp,
  hasWhatsAppForRfq,
  hasVerifiedBusinessWhatsApp,
  phoneFallbackEnabled,
  whatsappSafetyMode
} = require('../lib/whatsapp-contact');
const { rfqFastMode } = require('../lib/rfq-mode');

const PLATFORMS = [
  { id: 'indiamart', name: 'IndiaMART', site: 'indiamart.com' },
  { id: 'alibaba', name: 'Alibaba', site: 'alibaba.com' },
  { id: 'made-in-china', name: 'Made-in-China', site: 'made-in-china.com' }
];

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'rfq-campaigns.json');

const JUNK_EMAIL_RE =
  /^(noreply|no-reply|donotreply|support@facebook|mailer-daemon|postmaster|admin@example|test@|.*@sentry\.|.*@google\.com$)/i;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readDb() {
  ensureDataDir();
  if (!fs.existsSync(DB_PATH)) return { campaigns: [] };
  try {
    return JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
  } catch {
    return { campaigns: [] };
  }
}

function writeDb(db) {
  ensureDataDir();
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2), 'utf8');
}

function saveCampaign(campaign) {
  const db = readDb();
  db.campaigns.unshift(campaign);
  db.campaigns = db.campaigns.slice(0, 50);
  writeDb(db);
  return campaign;
}

function updateCampaign(campaign) {
  const db = readDb();
  const idx = db.campaigns.findIndex((c) => c.id === campaign.id);
  if (idx >= 0) db.campaigns[idx] = campaign;
  else db.campaigns.unshift(campaign);
  writeDb(db);
  return campaign;
}

function getSmtpConfig() {
  const user = (process.env.RFQ_SMTP_USER || process.env.RFQ_FROM_EMAIL || '').trim();
  const pass = (process.env.RFQ_SMTP_PASS || process.env.RFQ_SMTP_APP_PASSWORD || '').trim();
  return {
    host: (process.env.RFQ_SMTP_HOST || 'smtp.gmail.com').trim(),
    port: Number(process.env.RFQ_SMTP_PORT || 587),
    secure: String(process.env.RFQ_SMTP_SECURE || 'false') === 'true',
    user,
    pass,
    from: (process.env.RFQ_FROM_EMAIL || user).trim(),
    fromName: (process.env.RFQ_FROM_NAME || 'JARVIS RFQ').trim()
  };
}

function smtpReady() {
  const c = getSmtpConfig();
  return !!(c.user && c.pass && c.from);
}

function extractEmailsFromHtml(html) {
  const found = new Set();
  const re = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const e = m[0].toLowerCase();
    if (e.length > 80 || e.includes('..')) continue;
    if (JUNK_EMAIL_RE.test(e)) continue;
    if (/\.(png|jpg|gif|svg|webp)$/i.test(e.split('@')[1] || '')) continue;
    found.add(e);
  }
  return [...found];
}

function extractPhonesFromHtml(html) {
  const found = new Set();
  const re =
    /(?:\+?\d{1,3}[-.\s]?)?\(?\d{2,4}\)?[-.\s]?\d{3,4}[-.\s]?\d{3,4}(?:[-.\s]?\d{2,4})?/g;
  let m;
  while ((m = re.exec(String(html || ''))) !== null) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length >= 10 && digits.length <= 14) found.add(m[0].trim());
  }
  return [...found].slice(0, 5);
}

function repairJsonText(s) {
  return String(s || '')
    .replace(/[\u0000-\u001f]/g, ' ')
    .replace(/,\s*([\]}])/g, '$1')
    .replace(/\b(undefined|NaN|Infinity)\b/g, 'null');
}

function parseJsonFromAi(text) {
  const raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1].trim() : raw;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('No JSON in AI response');
  const slice = body.slice(start, end + 1);

  const tries = [slice, repairJsonText(slice)];
  for (const candidate of tries) {
    try {
      return JSON.parse(candidate);
    } catch {
      /* next */
    }
  }

  const supMatch = slice.match(/"suppliers"\s*:\s*(\[[\s\S]*)/);
  if (supMatch) {
    let depth = 0;
    let arrEnd = -1;
    const arr = supMatch[1];
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] === '[') depth++;
      else if (arr[i] === ']') {
        depth--;
        if (depth === 0) {
          arrEnd = i;
          break;
        }
      }
    }
    if (arrEnd > 0) {
      try {
        const suppliers = JSON.parse(repairJsonText(arr.slice(0, arrEnd + 1)));
        return { suppliers };
      } catch {
        /* fall through */
      }
    }
  }

  throw new Error('Invalid JSON from AI — try again');
}

function parseIntentFallback(userMessage) {
  const t = String(userMessage || '');
  const qtyM =
    t.match(/\bquantity\s+(?:is\s+)?(\d+)/i) ||
    t.match(/\b(\d+)\s*(?:units?|pieces?|pcs|bottles?)\b/i) ||
    t.match(/\b(\d+)\s+and\s+budget\b/i) ||
    t.match(/(?:water\s*)?bottles?\s+(\d+)\b/i) ||
    t.match(/\b(\d+)\s+and\s+budget\s+is\b/i);
  const budgetM =
    t.match(/\bbudget\s+(?:is\s+)?\$?\s*(\d+)/i) ||
    t.match(/\b(\d+)\s*dollars?\b/i);
  // Extract product from "about X", "for X", or "search X" patterns first
  let product = '';
  const aboutM = t.match(/\babout\s+(.+?)(?:\s+supplier|\s+seller|\s+and\s+|$)/i);
  const forM = t.match(/\bfor\s+([a-z][\w\s]{1,30}?)(?:\s+supplier|\s+seller|\s+and\s+|$)/i);
  const searchM = t.match(/\bsearch\s+(.+?)(?:\s+supplier|\s+seller|\s+on\s+|\s+and\s+|$)/i);
  const rawProduct = (aboutM?.[1] || forM?.[1] || searchM?.[1] || '').trim()
    .replace(/\b(supplier|seller|alibaba|indiamart|chat|quotation|and|for|the|with)\b/gi, '')
    .replace(/\s+/g, ' ').trim();
  if (rawProduct.length >= 2) product = rawProduct;

  if (/\bgaming\s+laptops?\b/i.test(t)) product = 'gaming laptops';
  else if (/\blaptops?\b/i.test(t)) product = 'laptops';
  else if (/\bnotebooks?\b/i.test(t)) product = 'notebooks';
  else if (/\b(phones?|smartphones?)\b/i.test(t)) product = 'phones';
  else if (/\bpet\s*bottle/i.test(t)) product = 'PET bottles';
  else if (/\b(?:w)?ater\s*bottle/i.test(t) || /\bbottle/i.test(t)) product = 'water bottles';
  else if (/\b(electronics|monitors?|tablets?|headphones?|chairs?|watches?|bags?|shoes?)\b/i.test(t)) {
    const m = t.match(/\b(electronics|monitors?|tablets?|headphones?|chairs?|watches?|bags?|shoes?)\b/i);
    if (m) product = m[1];
  }
  if (!product) product = 'products';
  return {
    product,
    brand: null,
    quantity: qtyM ? Number(qtyM[1]) : null,
    quantityUnit: /\bbottles?\b/i.test(t) ? 'bottles' : 'units',
    budgetUsd: budgetM ? Number(budgetM[1]) : null,
    budgetInr: null,
    regions: ['India', 'China'],
    notes: '',
    rawMessage: userMessage
  };
}

async function parseUserIntent(userMessage, callGeminiJson) {
  const fb = parseIntentFallback(userMessage);
  if (rfqFastMode() || !callGeminiJson) return fb;
  if (/\b(bottle|water|quantity|budget|\d+)\b/i.test(userMessage)) {
    if (fb.quantity != null || fb.budgetUsd != null) return fb;
  }
  const system = `You extract B2B sourcing intent from the user message. Return ONLY valid JSON:
{
  "product": "short product name",
  "brand": "brand name or null",
  "quantity": number or null,
  "quantityUnit": "units" or "pieces" etc,
  "budgetUsd": number or null,
  "budgetInr": number or null,
  "regions": ["India","China"],
  "notes": "any extra requirements"
}
Parse typos (e.g. aquanity -> quantity context, bidget -> budget).`;
  try {
    if (!getGeminiApiKeyFromEnv()) return parseIntentFallback(userMessage);
    const data = await Promise.race([
      callGeminiJson(userMessage, system),
      new Promise((_, reject) => setTimeout(() => reject(new Error('intent timeout')), 18000))
    ]);
    return {
      product: data.product || fb.product || 'water bottles',
      brand: data.brand || fb.brand || null,
      quantity: data.quantity ?? fb.quantity ?? null,
      quantityUnit: data.quantityUnit || fb.quantityUnit || 'units',
      budgetUsd: data.budgetUsd ?? fb.budgetUsd ?? null,
      budgetInr: data.budgetInr ?? fb.budgetInr ?? null,
      regions: Array.isArray(data.regions) && data.regions.length ? data.regions : ['India', 'China'],
      notes: data.notes || '',
      rawMessage: userMessage
    };
  } catch (e) {
    console.warn('[RFQ] intent parse fallback:', e.message);
    return parseIntentFallback(userMessage);
  }
}

function parseProfileUrlsFromInput(textOrList) {
  const rawList = Array.isArray(textOrList)
    ? textOrList
    : String(textOrList || '')
        .split(/[\n,;]+/)
        .concat(String(textOrList || '').match(/https?:\/\/[^\s<>"')\]]+/gi) || []);
  const out = [];
  const seen = new Set();
  for (const raw of rawList) {
    const link = cleanSupplierUrl(String(raw || '').trim());
    if (!link || !/^https?:\/\//i.test(link) || seen.has(link)) continue;
    if (!/indiamart|alibaba|made-in-china|tradeindia|exportersindia/i.test(link)) continue;
    if (isPlatformDirectoryUrl(link) || isB2BCategoryListingUrl(link) || isBlockedSupplierUrl(link)) continue;
    if (!isRealSupplierProfileUrl(link) && !/indiamart\.com\/proddetail/i.test(link)) continue;
    seen.add(link);
    out.push(link);
  }
  return out.slice(0, 30);
}

function supplierRecordFromProfileUrl(url, index, intent) {
  const plat = detectPlatformFromLink(url);
  const slug = companySlugFromUrl(url);
  let name = humanizeSlug(slug) || '';
  if (!name || isJunkSupplierTitle(name) || /^\d{4,}$/.test(name)) {
    name = slug ? `Supplier (${slug})` : 'Imported supplier';
  }
  return {
    id: `import-${index}-${Date.now()}`,
    platform: plat.id,
    platformName: plat.name,
    name,
    company: name,
    url,
    website: null,
    snippet: 'Imported supplier profile (logged-in search)',
    location: null,
    email: null,
    emailsFound: [],
    phone: null,
    phonesFound: [],
    whatsapp: null,
    whatsappDisplay: null,
    whatsappsFound: [],
    moq: null,
    priceHint: null,
    rating: null,
    responseRate: null,
    trustScore: 55,
    filtered: false,
    filterReason: null,
    emailSource: null,
    imported: true
  };
}

function suppliersFromImportedUrls(urls, intent) {
  const suppliers = [];
  for (let i = 0; i < urls.length; i++) {
    const s = supplierRecordFromProfileUrl(urls[i], i, intent);
    if (isRelevantSupplier(s, intent)) suppliers.push(s);
  }
  return suppliers;
}

async function searchSuppliersFromWeb(intent) {
  const items = await discoverSuppliersForIntent(intent);
  const suppliers = [];
  for (const it of items) {
    if (!it.link || isPlatformDirectoryUrl(it.link) || isB2BCategoryListingUrl(it.link)) continue;
    const url = cleanSupplierUrl(it.link);
    if (!isRealSupplierProfileUrl(url)) continue;
    const plat = detectPlatformFromLink(url);
    const slug = companySlugFromUrl(url);
    let name = (it.title || '').slice(0, 200);
    if (isJunkSupplierTitle(name)) name = humanizeSlug(slug) || '';
    if (!name || /^\d{4,}$/.test(name)) name = humanizeSlug(slug) || name;
    if (/^\d{4,}$/.test(name) || /^Supplier \(\d+\)$/i.test(name)) {
      name = humanizeSlug(slug) || (slug ? `Supplier (${slug})` : 'Supplier');
    }
    if (isJunkSupplierTitle(name)) continue;
    const row = {
      id: `${plat.id}-${suppliers.length}-${Date.now()}`,
      platform: plat.id,
      platformName: plat.name,
      name,
      company: name,
      url,
      website: null,
      snippet: it.snippet || '',
      location: null,
      email: null,
      emailsFound: [],
      phone: null,
      phonesFound: [],
      whatsapp: null,
      whatsappDisplay: null,
      whatsappsFound: [],
      moq: null,
      priceHint: null,
      rating: null,
      responseRate: null,
      trustScore: null,
      filtered: false,
      filterReason: null
    };
    if (it.emailsInSnippet?.length) {
      const em = it.emailsInSnippet.find(isValidBusinessEmail);
      if (em) {
        row.email = em;
        row.emailsFound = [...it.emailsInSnippet];
        row.emailSource = 'serpapi-snippet';
      }
    } else {
      applySnippetEmailsToSupplier(row, it.snippet);
    }
    suppliers.push(row);
  }
  const relevant = suppliers.filter((s) => isRelevantSupplier(s, intent));
  relevant.sort((a, b) => supplierSortRank(b, intent) - supplierSortRank(a, intent));
  return relevant;
}

function supplierSortRank(s, intent) {
  let score = 0;
  if (!isWeakCompanyName(s.company || s.name)) score += 20;
  if (/alibaba|made-in-china/i.test(s.url || '')) score += 8;
  const slug = companySlugFromUrl(s.url || '');
  if (isNumericCompanySlug(slug)) score -= 15;
  if (/^Supplier\s*\(\s*\d+\s*\)$/i.test(s.company || '')) score -= 20;
  if (s.email) score += 25;
  if (intent) score += snippetProductScore(s.snippet, intent);
  return score;
}

async function searchSuppliers(intent) {
  let geminiList = [];
  if (getGeminiApiKeyFromEnv()) {
    if (rfqFastMode()) {
      geminiList = await geminiDiscoverSuppliersBalanced(intent);
    } else {
      geminiList = await geminiDiscoverSuppliersWithContacts(intent);
    }
    if (geminiList.length) {
      console.log('[RFQ] Gemini supplier discovery:', geminiList.length, 'suppliers');
    }
  }

  const webList = await searchSuppliersFromWeb(intent);
  let suppliers = mergeSupplierLists(geminiList, webList);

  if (getGeminiApiKeyFromEnv()) {
    for (const [platformKey, target] of Object.entries(TOP10_PLATFORM_QUOTAS)) {
      const have = suppliers.filter((s) => getPlatformBucket(s) === platformKey).length;
      if (have < target) {
        const { geminiDiscoverForPlatform } = require('../lib/gemini-suppliers');
        const more = await geminiDiscoverForPlatform(intent, platformKey, target - have);
        if (more.length) suppliers = mergeSupplierLists(suppliers, more);
      }
    }
  }

  const withEmail = suppliers.filter((s) => s.email).length;
  const strong = suppliers.filter((s) => !isWeakCompanyName(s.company) && s.email);
  if (strong.length >= 5) {
    suppliers = suppliers.filter((s) => s.email || !isWeakCompanyName(s.company));
  }

  return suppliers;
}

async function enrichSupplierDetails(suppliers, callGeminiJson, limit = 10, intent = null) {
  const profileLimit = rfqFastMode() ? 12 : limit;
  const rfqIntent = intent || { product: 'water bottles', regions: ['India', 'China'] };
  await enrichSuppliersFromProfiles(suppliers, profileLimit);
  const beforeSerpEmail = suppliers.filter((s) => s.email).length;
  await serpApiEnrichMissingEmails(suppliers, rfqIntent, {
    maxHunts: rfqFastMode() ? 3 : 4
  });
  const afterSerpEmail = suppliers.filter((s) => s.email).length;
  if (afterSerpEmail > beforeSerpEmail) {
    console.log(
      `[RFQ] serpapi emails | +${afterSerpEmail - beforeSerpEmail} (total ${afterSerpEmail} with email)`
    );
  }
  if (getGeminiApiKeyFromEnv()) {
    await geminiEnrichWeakSuppliers(suppliers, rfqFastMode() ? 8 : 10);
  }
  if (callGeminiJson) {
    const { geminiFindMissingEmails } = require('../lib/company-enrich');
    await geminiFindMissingEmails(suppliers, callGeminiJson);
  }
  if (rfqFastMode()) return suppliers;
  const withEmail = suppliers.filter((s) => s.email).length;
  if (withEmail < 4) {
    await huntMissingEmails(suppliers, 2);
  }
  return suppliers;
}

function scoreSuppliersHeuristic(suppliers, intent) {
  const terms = productSearchTerms(intent);
  for (const s of suppliers) {
    let score = 20;
    if (s.email) score += 45;
    if (s.phone) score += 10;
    if (hasVerifiedBusinessWhatsApp(s)) score += 25;
    else if (s.whatsappTryOnly) score += 4;
    if (isRealSupplierProfileUrl(s.url)) score += 12;
    else score -= 35;
    if (/indiamart|alibaba|made-in-china/i.test(s.url || '')) score += 15;
    if (s.company && !/^\d{4,}$/.test(String(s.company))) score += 8;
    const blob = `${s.name} ${s.snippet} ${s.url}`.toLowerCase();
    if (terms.some((t) => blob.includes(t))) score += 18;
    score += snippetProductScore(s.snippet, intent);
    if (isRelevantSupplier(s, intent)) score += 10;
    if (/tradeindia/i.test(s.url || '')) score -= 25;
    s.trustScore = Math.min(100, Math.max(0, score));
    s.filtered = shouldFilterSupplier(s, intent);
  }
  return suppliers;
}

async function aiFilterAndScore(suppliers, intent, callGeminiJson) {
  if (!suppliers.length) return suppliers;
  return scoreSuppliersHeuristic(suppliers, intent);
}

function selectTopN(suppliers, n, requireKeep = true, intent = null) {
  const pool = suppliers
    .filter((s) => (requireKeep ? !s.filtered : true))
    .filter((s) => !(intent && isWeakBottleListing(s, intent)))
    .sort((a, b) => {
      const eA = a.email ? 1 : 0;
      const eB = b.email ? 1 : 0;
      if (eB !== eA) return eB - eA;
      return (b.trustScore || 0) - (a.trustScore || 0);
    });
  return pool.slice(0, n);
}

function buildRfqEmail(intent, supplier) {
  const qty =
    intent.quantity != null
      ? `${intent.quantity} ${intent.quantityUnit || 'units'}`
      : 'to be confirmed';
  const budgetParts = [];
  if (intent.budgetUsd != null) budgetParts.push(`USD ${intent.budgetUsd}`);
  if (intent.budgetInr != null) budgetParts.push(`INR ${intent.budgetInr}`);
  const budget = budgetParts.length ? budgetParts.join(' / ') : 'Please quote your best price';

  const subject = `RFQ: ${intent.product}${intent.brand ? ` (${intent.brand})` : ''} — ${qty}`;
  const body = `Dear Supplier,

We are sourcing ${intent.product}${intent.brand ? ` (brand: ${intent.brand})` : ''} for commercial distribution.

Requested quantity: ${qty}
Target budget: ${budget}
Regions of interest: ${(intent.regions || []).join(', ')}

Please reply with:
- Unit price (USD and INR if possible)
- MOQ
- Lead time / delivery
- Shipping terms (FOB/CIF etc.)
- Payment terms

${intent.notes ? `Notes: ${intent.notes}\n\n` : ''}Reference listing: ${supplier.url}

Best regards,
${getSmtpConfig().fromName}
${getSmtpConfig().from}
`;

  return { subject, body };
}

function wantsWhatsAppChannel(userMessage) {
  return /\b(whatsapp|whats\s*app|what'?s\s*app|wa\.me)\b/i.test(String(userMessage || ''));
}

function wantsEmailChannel(userMessage) {
  const t = String(userMessage || '');
  if (wantsWhatsAppChannel(t) && !/\b(e-?mail|smtp|inbox)\b/i.test(t)) return false;
  return /\b(e-?mail|smtp)\b/i.test(t) || !wantsWhatsAppChannel(t);
}

function buildRfqWhatsAppMessage(intent, supplier) {
  const qty =
    intent.quantity != null
      ? `${intent.quantity} ${intent.quantityUnit || 'units'}`
      : 'TBC';
  const budgetParts = [];
  if (intent.budgetUsd != null) budgetParts.push(`USD ${intent.budgetUsd}`);
  if (intent.budgetInr != null) budgetParts.push(`INR ${intent.budgetInr}`);
  const budget = budgetParts.length ? budgetParts.join(' / ') : 'please quote';

  const name = supplier.company || supplier.name || 'Supplier';
  return (
    `Hello ${name},\n\n` +
    `We are sourcing *${intent.product}*${intent.brand ? ` (${intent.brand})` : ''}.\n\n` +
    `• Quantity: ${qty}\n` +
    `• Target budget: ${budget}\n` +
    `• Regions: ${(intent.regions || []).join(', ') || 'India, China'}\n\n` +
    `Please share unit price, MOQ, lead time, and payment terms.\n` +
    `${intent.notes ? `Notes: ${intent.notes}\n` : ''}` +
    `\nRef: ${supplier.url || 'B2B listing'}\n\n` +
    `— JARVIS RFQ`
  ).slice(0, 3800);
}

async function sendRfqViaWhatsApp(suppliers, intent) {
  for (const s of suppliers) resolveSupplierWhatsApp(s);
  const withWa = suppliers.filter((s) => hasWhatsAppForRfq(s));
  const buildMsg = (s) => buildRfqWhatsAppMessage(intent, s);

  if (usesManualWaMeLinks() || renderWaMeMode()) {
    const plan = buildWaMeSendPlan(withWa, buildMsg);
    return {
      sent: 0,
      linkCount: plan.wameLinks.length,
      failed: plan.failed,
      results: plan.results,
      wameLinks: plan.wameLinks,
      manual: true,
      autoOpen: plan.autoOpen !== false,
      mode: 'wame',
      safetyMode: whatsappSafetyMode(),
      note: renderWaMeMode()
        ? 'Opening each WhatsApp chat automatically — tap Send once per supplier (WhatsApp security).'
        : 'Opening each WhatsApp chat automatically — tap Send once per supplier.'
    };
  }

  const results = [];
  for (const s of withWa) {
    if (!hasWhatsAppForRfq(s)) continue;
    const wa = s.whatsapp;
    const body = buildMsg(s);
    try {
      const info = await sendWhatsAppMessage(wa, body);
      results.push({
        supplierId: s.id,
        name: s.name,
        whatsapp: s.whatsappDisplay || wa,
        ok: true,
        provider: info.provider,
        messageId: info.sid || info.id
      });
      s.whatsappRfqSentAt = new Date().toISOString();
      await new Promise((r) => setTimeout(r, 1200));
    } catch (e) {
      const url = require('../lib/whatsapp-send').buildWaMeUrl(wa, body);
      results.push({
        supplierId: s.id,
        name: s.name,
        whatsapp: s.whatsappDisplay || wa,
        ok: false,
        error: e.message,
        url
      });
    }
  }

  const skipped = suppliers.length - withWa.length;
  return {
    sent: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    skippedNoNumber: skipped,
    results,
    manual: false,
    mode: webEnabled() ? 'whatsapp-web' : 'twilio'
  };
}

async function sendRfqViaSmtp(suppliers, intent) {
  const cfg = getSmtpConfig();
  if (!cfg.user || !cfg.pass) {
    throw new Error('RFQ SMTP not configured. Set RFQ_SMTP_USER and RFQ_SMTP_PASS (Gmail App Password) in .env');
  }

  const transporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass }
  });

  const withEmail = suppliers.filter((s) => s.email);
  const results = [];

  for (const s of withEmail) {
    const { subject, body } = buildRfqEmail(intent, s);
    try {
      const info = await transporter.sendMail({
        from: `"${cfg.fromName}" <${cfg.from}>`,
        to: s.email,
        replyTo: cfg.from,
        subject,
        text: body
      });
      results.push({
        supplierId: s.id,
        name: s.name,
        email: s.email,
        ok: true,
        messageId: info.messageId
      });
      s.rfqSentAt = new Date().toISOString();
      await new Promise((r) => setTimeout(r, 500));
    } catch (e) {
      results.push({
        supplierId: s.id,
        name: s.name,
        email: s.email,
        ok: false,
        error: e.message
      });
    }
  }

  return { sent: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
}

function isPersonalEmailOrCalendarOnly(text) {
  const t = String(text || '');
  if (/\b(read|show|list|check|open|summarize)\s+(my\s+)?(inbox|emails?|mail)\b/i.test(t)) return true;
  if (/\bmy\s+(calendar|schedule|meetings?)\b/i.test(t)) return true;
  if (
    /\bsend\s+(?:an?\s+)?(?:e-?)?mail\s+to\s+[a-z]/i.test(t) &&
    !/\b(supplier|distribut|manufacturer|wholesale|bottle|rfq|sourcing)\b/i.test(t)
  ) {
    return true;
  }
  return false;
}

function isRfqIntent(text) {
  const t = String(text || '').toLowerCase().trim();
  if (!t || t.length < 8) return false;
  if (isPersonalEmailOrCalendarOnly(text)) return false;

  try {
    const { isBrowserAutomationIntent } = require('../lib/natural-workflow-intent');
    if (isBrowserAutomationIntent(text)) return false;
  } catch (_) {}

  try {
    const { parseVoiceCredentials, hasVoiceCredentials } = require('../lib/voice-credentials');
    if (hasVoiceCredentials(parseVoiceCredentials(text))) return false;
  } catch (_) {}

  const hasProduct =
    /\b(water\s*bottles?|bottles?|pet\s*bottle|packaging|aquanity)\b/i.test(t) ||
    /\b(product|item|goods)\b/i.test(t);
  const hasQty =
    /\b(\d+)\s*(units?|pieces?|pcs|qty|quantit(?:y|ies)|bottles?)\b/i.test(t) ||
    /\b(\d+)\s+and\s+budget/i.test(t) ||
    /\bquantity\s+(is\s+)?\d+/i.test(t) ||
    /\bqty\s*[:=]?\s*\d+/i.test(t);
  const hasBudget =
    /\b(budget|usd|\$|dollar|inr|rupee|rupees)\b/i.test(t) ||
    /\b\d+\s*(dollars?|usd|inr|rupees?)\b/i.test(t);
  const hasSourcing =
    /\b(rfq|request for quotation|sourcing|source suppliers?)\b/i.test(t) ||
    /\b(distribut(or|ion)|seller|supplier|manufacturer|wholesale|vendor)\b/i.test(t) ||
    /\b(indiamart|alibaba|made.in.china)\b/i.test(t) ||
    /\b(looking for|find|search for|search|need)\b/i.test(t);

  const wantsWa =
    /\b(whatsapp|whats\s*app|send.*quotation|quotation.*whatsapp)\b/i.test(t);

  const openWebSearch =
    /\bopen\b[\s\S]{0,40}\b(website|site|web)\b[\s\S]{0,80}\b(search|find|supplier)/i.test(t);

  const sendQuote =
    /\b(send|sending)\b[\s\S]{0,40}\b(quotation|quatation|quote|rfq)\b/i.test(t);

  if (openWebSearch && (hasProduct || hasSourcing) && !/\b(chat|message)\b/i.test(t)) return true;
  if (sendQuote && hasProduct && (hasQty || hasBudget || hasSourcing)) return true;
  if (hasProduct && (hasQty || hasBudget)) return true;
  if (hasSourcing && hasProduct) return true;
  if (hasSourcing && (hasQty || hasBudget)) return true;
  if (wantsWa && hasProduct) return true;

  return (
    /\b(looking for|find|search for).{0,40}\b(distribut(or|ion)|seller|supplier|manufacturer|wholesale)\b/i.test(t) ||
    /\b(distribut(or|ion)|seller|supplier).{0,50}\b(bottle|water|pet|packaging)\b/i.test(t) ||
    /\b(bottle|water bottle|pet bottle).{0,50}\b(distribut|seller|supplier|indiamart|alibaba)\b/i.test(t) ||
    /\b(indiamart|alibaba|made.in.china)\b/i.test(t)
  );
}

function formatSupplierDetailBlock(s, rank, opts = {}) {
  const lines = [];
  const top5 = opts.top5Ids && opts.top5Ids.has(s.id);
  lines.push(`${rank}. ${s.name || 'Supplier'}${top5 ? ' ★ TOP-5' : ''} · Trust ${s.trustScore ?? '—'}`);
  lines.push(`   Company: ${s.company || s.name || '—'}`);
  lines.push(`   Platform: ${s.platformName || '—'}`);
  if (s.location) lines.push(`   Location: ${s.location}`);
  if (s.website) lines.push(`   Website: ${s.website}`);
  lines.push(`   Profile: ${cleanSupplierUrl(s.url) || '—'}`);
  const em = s.email && isValidBusinessEmail(s.email) ? s.email : '—';
  lines.push(`   Email: ${em}${s.emailSource ? ` (${s.emailSource})` : ''}`);
  if (s.phone) lines.push(`   Phone: ${s.phone}`);
  if (s.whatsappVerified && (s.whatsappDisplay || s.whatsapp)) {
    lines.push(`   WhatsApp (verified): ${s.whatsappDisplay || s.whatsapp}`);
  } else if (s.whatsappTryOnly && (s.whatsappDisplay || s.whatsapp)) {
    lines.push(`   WhatsApp (try — may not be on WhatsApp): ${s.whatsappDisplay || s.whatsapp}`);
  }
  if (s.moq) lines.push(`   MOQ: ${s.moq}`);
  if (s.priceHint) lines.push(`   Price: ${s.priceHint}`);
  if (s.rating) lines.push(`   Rating: ${s.rating}`);
  if (s.responseRate) lines.push(`   Response rate: ${s.responseRate}`);
  if (s.snippet) lines.push(`   About: ${String(s.snippet).slice(0, 200)}`);
  return lines.join('\n');
}

function formatRfqSummary(campaign, sendResult) {
  const i = campaign.intent || {};
  const top5Ids = new Set((campaign.top5 || []).map((s) => s.id));
  const lines = [];
  lines.push('Supplier sourcing complete, sir. Full pipeline ran from your single request — no further prompts needed.');
  lines.push('');
  lines.push(`Product: ${i.product || '—'}${i.brand ? ` (${i.brand})` : ''}`);
  lines.push(`Quantity: ${i.quantity != null ? `${i.quantity} ${i.quantityUnit || 'units'}` : '—'}`);
  const budget = [];
  if (i.budgetUsd != null) budget.push(`USD ${i.budgetUsd}`);
  if (i.budgetInr != null) budget.push(`INR ${i.budgetInr}`);
  lines.push(`Budget: ${budget.length ? budget.join(' / ') : '—'}`);
  lines.push('');
  const provider = campaign.searchProvider
    ? ` (via ${campaign.searchProvider.replace(/-/g, ' ')})`
    : '';
  const top5Counts = countByPlatform(campaign.top5 || []);
  const q5 = campaign.top5Quotas || TOP5_PLATFORM_QUOTAS;
  const platCounts = countByPlatform(campaign.top10 || []);
  const quotas = campaign.platformQuotas || TOP10_PLATFORM_QUOTAS;
  lines.push(
    `RFQ top 5 (mixed): IndiaMART (${top5Counts.indiamart}/${q5.indiamart}), Alibaba (${top5Counts.alibaba}/${q5.alibaba}), Made-in-China (${top5Counts['made-in-china']}/${q5['made-in-china']})${provider}`
  );
  lines.push(
    `Top 10: IndiaMART (${platCounts.indiamart}/${quotas.indiamart}), Alibaba (${platCounts.alibaba}/${quotas.alibaba}), Made-in-China (${platCounts['made-in-china']}/${quotas['made-in-china']}) · ${campaign.counts?.discovered || 0} discovered · ${campaign.counts?.withEmail || 0} with email · ${campaign.counts?.withWhatsApp || 0} with WhatsApp`
  );

  const waResult = campaign.whatsappSendResult;
  if (waResult) {
    if (waResult.manual && waResult.wameLinks?.length) {
      lines.push(
        `RFQ WhatsApp (demo): ${waResult.wameLinks.length} tap-to-send link(s) — open each and tap Send:`
      );
      waResult.wameLinks.forEach((l, i) => {
        const tag = l.unverified ? ' [try]' : '';
        lines.push(`  ${i + 1}. ${l.name}${tag}: ${l.url}`);
      });
    } else {
      lines.push(`RFQ WhatsApp sent: ${waResult.sent} · Failed: ${waResult.failed}`);
    }
    if (waResult.note) lines.push(waResult.note);
  } else if (campaign.channel === 'whatsapp' && !whatsappReady() && !webEnabled()) {
    const { isOnRender, configHelp } = require('../lib/whatsapp-send');
    lines.push(isOnRender() ? configHelp() : 'RFQ WhatsApp — add WHATSAPP_WEB=1 (local) or Twilio (Render).');
  } else if (campaign.warnings?.some((w) => /no whatsapp/i.test(w))) {
    lines.push('RFQ not sent on WhatsApp — no supplier numbers found on listing pages.');
  }

  if (sendResult) {
    lines.push(`RFQ emails sent: ${sendResult.sent} · Failed: ${sendResult.failed}`);
  } else if (campaign.channel === 'email' && !smtpReady()) {
    lines.push('RFQ send skipped — set RFQ_SMTP_PASS on Render to email suppliers.');
  } else if (campaign.warnings?.some((w) => /no emails/i.test(w))) {
    lines.push('RFQ not emailed — no supplier emails found on listing pages.');
  }

  const top10 = campaign.top10 || [];
  if (top10.length) {
    lines.push('');
    lines.push('── Top 10 suppliers (full details) ──');
    top10.forEach((s, n) => {
      lines.push(formatSupplierDetailBlock(s, n + 1, { top5Ids }));
      lines.push('');
    });
  }

  if ((campaign.warnings || []).length) {
    lines.push('Notes: ' + campaign.warnings.join(' '));
  }

  return lines.join('\n').trim();
}

function logRfqStage(label) {
  console.log('[RFQ]', label, '| mode:', require('../lib/rfq-mode').rfqModeLabel());
}

async function runRfqPipeline(userMessage, callGeminiJson, options = {}) {
  const warnings = [];
  logRfqStage('pipeline start');
  if (!getGeminiApiKeyFromEnv()) {
    warnings.push('GEMINI_API_KEY missing — set at https://aistudio.google.com/apikey (used for AI + web search fallback).');
  }

  logRfqStage('parsing intent');
  const intent = await parseUserIntent(userMessage, callGeminiJson);
  const importedUrls = parseProfileUrlsFromInput(
    options.profileUrls ?? options.importUrls ?? options.importedUrls ?? ''
  );
  if (importedUrls.length) {
    warnings.push(
      `Using ${importedUrls.length} pasted supplier profile link(s) plus web search (search while logged in on IndiaMART/Alibaba, then paste URLs here).`
    );
  }

  logRfqStage('searching suppliers (SerpAPI + Gemini — can take 1–3 min if RFQ_FULL=1)');
  let suppliers = await searchSuppliers(intent);
  if (importedUrls.length) {
    const imported = suppliersFromImportedUrls(importedUrls, intent);
    suppliers = mergeSupplierLists(imported, suppliers);
    console.log('[RFQ] imported profiles:', importedUrls.length, '→', imported.length, 'suppliers');
  }
  let searchProvider = getLastSearchProvider();
  const geminiSourced = suppliers.filter((s) => String(s.id || '').startsWith('gemini-')).length;
  if (geminiSourced > 0) {
    searchProvider =
      geminiSourced >= suppliers.length / 2 ? 'gemini-balanced' : 'gemini-balanced+scrape';
  } else if (suppliers.some((s) => s.emailSource === 'gemini-web-search')) {
    searchProvider = 'gemini-contacts';
  }
  if (!getGeminiApiKeyFromEnv() && countByPlatform(suppliers).alibaba === 0) {
    warnings.push(
      'GEMINI_API_KEY required on Render to find Alibaba and Made-in-China suppliers (scrape alone is usually IndiaMART only).'
    );
  }
  if (!suppliers.length) {
    const help = searchConfigHelp();
    if (help) warnings.push(help);
    else warnings.push('No supplier listings found via web search.');
  } else if (searchProvider) {
    console.log('[RFQ] search provider:', searchProvider, '| suppliers:', suppliers.length);
  }

  logRfqStage('enriching profiles + emails + WhatsApp');
  suppliers = await enrichSupplierDetails(suppliers, callGeminiJson, 15, intent);
  sanitizeAllSupplierContacts(suppliers);
  suppliers = await aiFilterAndScore(suppliers, intent, callGeminiJson);
  sanitizeAllSupplierContacts(suppliers);

  let top10 = selectTopByPlatformQuotas(
    suppliers,
    TOP10_PLATFORM_QUOTAS,
    true,
    intent,
    snippetProductScore
  );
  if (!top10.length && suppliers.length) {
    top10 = selectTopByPlatformQuotas(
      suppliers,
      TOP10_PLATFORM_QUOTAS,
      false,
      intent,
      snippetProductScore
    );
  }
  let top5 = selectTopByPlatformQuotas(
    suppliers,
    TOP5_PLATFORM_QUOTAS,
    true,
    intent,
    snippetProductScore
  );
  if (top5.length < 5) {
    const more = selectTopByPlatformQuotas(
      suppliers,
      TOP5_PLATFORM_QUOTAS,
      false,
      intent,
      snippetProductScore
    );
    const seen = new Set(top5.map((s) => s.id || s.url));
    for (const s of more) {
      if (top5.length >= 5) break;
      if (seen.has(s.id || s.url)) continue;
      top5.push(s);
      seen.add(s.id || s.url);
    }
  }
  sanitizeAllSupplierContacts(top5);
  sanitizeAllSupplierContacts(top10);

  const quotaWarnings = [
    ...quotaShortfallWarnings(top5, TOP5_PLATFORM_QUOTAS),
    ...quotaShortfallWarnings(top10, TOP10_PLATFORM_QUOTAS)
  ];

  const campaign = {
    id: `rfq-${Date.now()}`,
    createdAt: new Date().toISOString(),
    intent,
    userMessage,
    warnings: [...warnings, ...quotaWarnings],
    searchProvider: searchProvider || getLastSearchProvider(),
    platformQuotas: TOP10_PLATFORM_QUOTAS,
    top5Quotas: TOP5_PLATFORM_QUOTAS,
    counts: {
      discovered: suppliers.length,
      withEmail: suppliers.filter((s) => s.email).length,
      withWhatsApp: suppliers.filter((s) => {
        resolveSupplierWhatsApp(s);
        return hasWhatsAppForRfq(s);
      }).length,
      withWhatsAppVerified: suppliers.filter((s) => hasVerifiedBusinessWhatsApp(s)).length,
      withPhone: suppliers.filter((s) => s.phone).length,
      top10: top10.length,
      top5: top5.length
    },
    top10,
    top5,
    allSuppliers: suppliers,
    whatsappSafetyMode: whatsappSafetyMode(),
    whatsappTryPhone: phoneFallbackEnabled(),
    emailsSent: false,
    whatsappSent: false
  };

  saveCampaign(campaign);
  return campaign;
}

/**
 * Full automatic flow: search → filter → top 10 → top 5 → send RFQ (no follow-up questions).
 */
async function runRfqPipelineAuto(userMessage, callGeminiJson, options = {}) {
  logRfqStage('auto pipeline (email + WhatsApp)');
  const campaign = await runRfqPipeline(userMessage, callGeminiJson, options);
  let sendResult = null;
  let whatsappSendResult = null;

  const targets = campaign.top5 || [];
  for (const s of targets) resolveSupplierWhatsApp(s);
  const waCount = targets.filter((s) => hasWhatsAppForRfq(s)).length;
  const emailOnly = /\b(email only|e-?mail only|no whatsapp)\b/i.test(String(userMessage || ''));

  const useWhatsApp =
    !emailOnly &&
    (wantsWhatsAppChannel(userMessage) ||
      waCount > 0 ||
      /\b(quotation|quote|rfq)\b/i.test(String(userMessage || '')));

  const useEmail = wantsEmailChannel(userMessage);
  campaign.channel = useWhatsApp && !useEmail ? 'whatsapp' : useEmail && !useWhatsApp ? 'email' : 'both';

  if (useWhatsApp) {
    if (waCount > 0) {
      logRfqStage('sending WhatsApp RFQ to ' + waCount + ' supplier(s)');
      whatsappSendResult = await sendRfqViaWhatsApp(targets, campaign.intent);
      campaign.whatsappSent = !whatsappSendResult.manual && (whatsappSendResult.sent || 0) > 0;
      campaign.whatsappSendResult = whatsappSendResult;
      if (whatsappSendResult.manual && whatsappSendResult.linkCount) {
        campaign.warnings = campaign.warnings || [];
        const tryN = (whatsappSendResult.wameLinks || []).filter((l) => l.unverified).length;
        campaign.warnings.push(
          `WhatsApp: opening ${whatsappSendResult.linkCount} chat(s) automatically — tap Send in WhatsApp for each supplier.`
        );
      }
      updateCampaign(campaign);
    } else {
      campaign.warnings = campaign.warnings || [];
      campaign.warnings.push('No WhatsApp numbers found on top suppliers.');
      updateCampaign(campaign);
    }
  }

  if (useEmail && smtpReady()) {
    const withEmail = targets.filter((s) => s.email);
    if (withEmail.length) {
      sendResult = await sendRfqViaSmtp(targets, campaign.intent);
      campaign.emailsSent = true;
      campaign.sendResult = sendResult;
      updateCampaign(campaign);
    } else if (!useWhatsApp) {
      campaign.warnings = campaign.warnings || [];
      campaign.warnings.push('No emails found on top-5 pages — RFQ not sent.');
      updateCampaign(campaign);
    }
  }

  const summary = formatRfqSummary(campaign, sendResult);
  return { campaign, sendResult, whatsappSendResult, summary };
}

function getGeminiApiKeyFromEnv() {
  return (process.env.GEMINI_API_KEY || '').trim();
}

module.exports = {
  PLATFORMS,
  isRfqIntent,
  isPersonalEmailOrCalendarOnly,
  smtpReady,
  getSmtpConfig,
  parseJsonFromAi,
  parseUserIntent,
  parseIntentFallback,
  parseProfileUrlsFromInput,
  formatRfqSummary,
  runRfqPipeline,
  runRfqPipelineAuto,
  sendRfqViaSmtp,
  sendRfqViaWhatsApp,
  wantsWhatsAppChannel,
  wantsEmailChannel,
  whatsappReady,
  readDb,
  writeDb,
  updateCampaign,
  getCampaign: (id) => readDb().campaigns.find((c) => c.id === id)
};
