const fs = require('fs');
const path = require('path');
const axios = require('axios');
const nodemailer = require('nodemailer');
const { getGoogleSearchConfig } = require('../lib/search-env');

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

let lastSearchApiError = null;

async function googleSearchItems(query, num = 8) {
  const { key, cx, configured } = getGoogleSearchConfig();
  if (!configured) {
    lastSearchApiError = 'GOOGLE_SEARCH_API_KEY or GOOGLE_SEARCH_ENGINE_ID not set in environment / .env';
    return [];
  }
  const q = String(query || '').trim().slice(0, 240);
  if (!q) return [];
  try {
    const { data } = await axios.get('https://www.googleapis.com/customsearch/v1', {
      params: { key, cx, q, num: Math.min(Math.max(num, 1), 10) },
      timeout: 15000
    });
    if (data.error) {
      lastSearchApiError = data.error.message || JSON.stringify(data.error);
      console.error('[RFQ] Custom Search API error:', lastSearchApiError);
      return [];
    }
    lastSearchApiError = null;
    return (data.items || []).map((it) => ({
      title: it.title || '',
      link: it.link || '',
      snippet: (it.snippet || '').replace(/\s+/g, ' ').trim()
    }));
  } catch (e) {
    const msg = e.response?.data?.error?.message || e.message;
    lastSearchApiError = msg;
    console.error('[RFQ] Custom Search:', msg);
    return [];
  }
}

function searchConfigHelp() {
  if (lastSearchApiError && /does not have the access|PERMISSION_DENIED|access not configured/i.test(lastSearchApiError)) {
    return (
      'Your GOOGLE_SEARCH_API_KEY is from a DIFFERENT Google Cloud project than where you enabled Custom Search API. ' +
      'Fix: open project "jarvis" (cellular-ratio-496310-u8) → APIs & Services → Credentials → Create API key → ' +
      'paste into GOOGLE_SEARCH_API_KEY in .env and Render, then redeploy. ' +
      'Keep GOOGLE_SEARCH_ENGINE_ID from https://programmablesearchengine.google.com/ (search entire web).'
    );
  }
  if (lastSearchApiError && /invalid|API key not valid/i.test(lastSearchApiError)) {
    return 'GOOGLE_SEARCH_API_KEY is invalid — create a key in Google Cloud with Custom Search API enabled.';
  }
  return lastSearchApiError || '';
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

async function fetchPageEmails(url) {
  try {
    const res = await axios.get(url, {
      timeout: 12000,
      maxRedirects: 4,
      maxContentLength: 600000,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml'
      },
      validateStatus: (s) => s >= 200 && s < 400
    });
    const html = typeof res.data === 'string' ? res.data : '';
    return extractEmailsFromHtml(html);
  } catch {
    return [];
  }
}

function parseJsonFromAi(text) {
  const raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1].trim() : raw;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('No JSON in AI response');
  return JSON.parse(body.slice(start, end + 1));
}

function buildSearchQueries(intent) {
  const product = intent.product || 'water bottles';
  const brand = intent.brand ? ` ${intent.brand}` : '';
  const regions = (intent.regions || ['India', 'China']).join(' ');
  const base = `${product}${brand} distributor supplier wholesale MOQ`;
  const queries = [];
  for (const p of PLATFORMS) {
    queries.push({
      platform: p.id,
      platformName: p.name,
      query: `site:${p.site} ${base} ${regions}`
    });
    queries.push({
      platform: p.id,
      platformName: p.name,
      query: `${product}${brand} ${p.name} supplier ${regions} contact`
    });
  }
  queries.push({
    platform: 'web',
    platformName: 'Web',
    query: `${base} ${regions} B2B supplier email`
  });
  return queries;
}

async function parseUserIntent(userMessage, callGeminiJson) {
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
  const data = await callGeminiJson(userMessage, system);
  return {
    product: data.product || 'water bottles',
    brand: data.brand || null,
    quantity: data.quantity ?? null,
    quantityUnit: data.quantityUnit || 'units',
    budgetUsd: data.budgetUsd ?? null,
    budgetInr: data.budgetInr ?? null,
    regions: Array.isArray(data.regions) && data.regions.length ? data.regions : ['India', 'China'],
    notes: data.notes || '',
    rawMessage: userMessage
  };
}

async function searchSuppliers(intent) {
  const queries = buildSearchQueries(intent);
  const seenLinks = new Set();
  const suppliers = [];

  for (const { platform, platformName, query } of queries) {
    if (suppliers.length >= 30) break;
    const items = await googleSearchItems(query, 8);
    for (const it of items) {
      if (!it.link || seenLinks.has(it.link)) continue;
      const link = it.link.toLowerCase();
      if (
        platform !== 'web' &&
        !/indiamart|alibaba|made-in-china|tradeindia|exportersindia|dir\.indiamart/i.test(link)
      ) {
        continue;
      }
      if (platform === 'web' && !/indiamart|alibaba|made-in-china|tradeindia|supplier|distribut|wholesale|b2b/i.test(link)) {
        continue;
      }
      seenLinks.add(it.link);
      suppliers.push({
        id: `${platform}-${suppliers.length}-${Date.now()}`,
        platform,
        platformName,
        name: it.title.slice(0, 200),
        url: it.link,
        snippet: it.snippet,
        email: null,
        emailsFound: [],
        moq: null,
        priceHint: null,
        rating: null,
        responseRate: null,
        trustScore: null,
        filtered: false,
        filterReason: null
      });
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  return suppliers;
}

async function enrichSuppliersWithEmails(suppliers, limit = 20) {
  let fetched = 0;
  for (const s of suppliers) {
    if (fetched >= limit) break;
    const emails = await fetchPageEmails(s.url);
    s.emailsFound = emails;
    s.email = emails[0] || null;
    if (emails.length) fetched++;
    await new Promise((r) => setTimeout(r, 400));
  }
  return suppliers;
}

async function aiFilterAndScore(suppliers, intent, callGeminiJson) {
  const batch = suppliers.slice(0, 35).map((s, i) => ({
    i,
    name: s.name,
    platform: s.platformName,
    url: s.url,
    snippet: s.snippet,
    email: s.email,
    hasEmail: !!s.email
  }));

  const system = `You score B2B suppliers for a sourcing campaign. Return ONLY JSON:
{
  "suppliers": [
    {
      "i": 0,
      "trustScore": 0-100,
      "keep": true,
      "filterReason": "short reason if keep=false",
      "moq": "text or null",
      "priceHint": "text or null",
      "rating": "text or null",
      "responseRate": "text or null"
    }
  ]
}
Mark keep=false for obvious spam, unrelated retail, or fake listings. Prefer suppliers with contact emails. Product: ${intent.product}; qty: ${intent.quantity || 'unspecified'}; budget USD ${intent.budgetUsd || 'n/a'} INR ${intent.budgetInr || 'n/a'}.`;

  const data = await callGeminiJson(JSON.stringify({ intent, suppliers: batch }), system);
  const scores = data.suppliers || [];
  for (const row of scores) {
    const s = suppliers[row.i];
    if (!s) continue;
    s.trustScore = Number(row.trustScore) || 0;
    s.filtered = row.keep === false;
    s.filterReason = row.filterReason || null;
    s.moq = row.moq || s.moq;
    s.priceHint = row.priceHint || s.priceHint;
    s.rating = row.rating || s.rating;
    s.responseRate = row.responseRate || s.responseRate;
  }
  for (const s of suppliers) {
    if (s.trustScore == null) s.trustScore = s.email ? 45 : 25;
    if (!s.email) {
      s.trustScore = Math.min(s.trustScore, 40);
    }
  }
  return suppliers;
}

function selectTopN(suppliers, n, requireKeep = true) {
  const pool = suppliers
    .filter((s) => (requireKeep ? !s.filtered : true))
    .sort((a, b) => (b.trustScore || 0) - (a.trustScore || 0));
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
      await new Promise((r) => setTimeout(r, 1200));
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

  const hasProduct =
    /\b(water\s*bottles?|bottles?|pet\s*bottle|packaging|aquanity)\b/i.test(t) ||
    /\b(product|item|goods)\b/i.test(t);
  const hasQty =
    /\b(\d+)\s*(units?|pieces?|pcs|qty|quantity|bottles?)\b/i.test(t) ||
    /\bquantity\s+(is\s+)?\d+/i.test(t) ||
    /\bqty\s*[:=]?\s*\d+/i.test(t);
  const hasBudget =
    /\b(budget|usd|\$|dollar|inr|rupee|rupees)\b/i.test(t) ||
    /\b\d+\s*(dollars?|usd|inr|rupees?)\b/i.test(t);
  const hasSourcing =
    /\b(rfq|request for quotation|sourcing|source suppliers?)\b/i.test(t) ||
    /\b(distribut(or|ion)|seller|supplier|manufacturer|wholesale|vendor)\b/i.test(t) ||
    /\b(indiamart|alibaba|made.in.china)\b/i.test(t) ||
    /\b(looking for|find|search for|need)\b/i.test(t);

  if (hasProduct && (hasQty || hasBudget)) return true;
  if (hasSourcing && hasProduct) return true;
  if (hasSourcing && (hasQty || hasBudget)) return true;

  return (
    /\b(looking for|find|search for).{0,40}\b(distribut(or|ion)|seller|supplier|manufacturer|wholesale)\b/i.test(t) ||
    /\b(distribut(or|ion)|seller|supplier).{0,50}\b(bottle|water|pet|packaging)\b/i.test(t) ||
    /\b(bottle|water bottle|pet bottle).{0,50}\b(distribut|seller|supplier|indiamart|alibaba)\b/i.test(t) ||
    /\b(indiamart|alibaba|made.in.china)\b/i.test(t)
  );
}

function formatRfqSummary(campaign, sendResult) {
  const i = campaign.intent || {};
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
  lines.push(
    `Platforms searched: IndiaMART, Alibaba, Made-in-China · Found ${campaign.counts?.discovered || 0} listings · ${campaign.counts?.withEmail || 0} with email`
  );
  lines.push(`Top 10 filtered → Top 5 ranked for RFQ.`);

  if (sendResult) {
    lines.push('');
    lines.push(`RFQ emails sent: ${sendResult.sent} · Failed: ${sendResult.failed}`);
  } else if (!smtpReady()) {
    lines.push('');
    lines.push('RFQ send skipped — set RFQ_SMTP_PASS (Gmail App Password) in .env and redeploy.');
  }

  lines.push('');
  lines.push('Top 5 suppliers:');
  (campaign.top5 || []).forEach((s, n) => {
    const em = s.email ? s.email : '(no email on page)';
    lines.push(`${n + 1}. [${s.trustScore || '—'}] ${s.name.slice(0, 70)}`);
    lines.push(`   ${s.platformName} · ${em}`);
  });

  if ((campaign.warnings || []).length) {
    lines.push('');
    lines.push('Notes: ' + campaign.warnings.join(' '));
  }

  return lines.join('\n');
}

async function runRfqPipeline(userMessage, callGeminiJson) {
  const warnings = [];
  if (!getGeminiApiKeyFromEnv()) warnings.push('GEMINI_API_KEY missing — AI steps may fail.');
  const searchCfg = getGoogleSearchConfig();
  if (!searchCfg.configured) {
    warnings.push('GOOGLE_SEARCH_API_KEY or GOOGLE_SEARCH_ENGINE_ID missing — add both to .env or Render Environment.');
  }

  const intent = await parseUserIntent(userMessage, callGeminiJson);
  let suppliers = await searchSuppliers(intent);
  if (!suppliers.length) {
    const help = searchConfigHelp();
    if (help) warnings.push(help);
    else warnings.push('No supplier listings returned from Google Custom Search — check API key and Search Engine ID (cx).');
  }

  suppliers = await enrichSuppliersWithEmails(suppliers, 18);
  suppliers = await aiFilterAndScore(suppliers, intent, callGeminiJson);

  const top10 = selectTopN(suppliers, 10, true);
  const top5 = selectTopN(top10, 5, false);

  const campaign = {
    id: `rfq-${Date.now()}`,
    createdAt: new Date().toISOString(),
    intent,
    userMessage,
    warnings,
    counts: {
      discovered: suppliers.length,
      withEmail: suppliers.filter((s) => s.email).length,
      top10: top10.length,
      top5: top5.length
    },
    top10,
    top5,
    allSuppliers: suppliers,
    emailsSent: false
  };

  saveCampaign(campaign);
  return campaign;
}

/**
 * Full automatic flow: search → filter → top 10 → top 5 → send RFQ (no follow-up questions).
 */
async function runRfqPipelineAuto(userMessage, callGeminiJson) {
  const campaign = await runRfqPipeline(userMessage, callGeminiJson);
  let sendResult = null;

  if (smtpReady()) {
    const targets = campaign.top5 || [];
    const withEmail = targets.filter((s) => s.email);
    if (withEmail.length) {
      sendResult = await sendRfqViaSmtp(targets, campaign.intent);
      campaign.emailsSent = true;
      campaign.sendResult = sendResult;
      updateCampaign(campaign);
    } else {
      campaign.warnings = campaign.warnings || [];
      campaign.warnings.push('No emails found on top-5 pages — RFQ not sent.');
      updateCampaign(campaign);
    }
  }

  const summary = formatRfqSummary(campaign, sendResult);
  return { campaign, sendResult, summary };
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
  formatRfqSummary,
  runRfqPipeline,
  runRfqPipelineAuto,
  sendRfqViaSmtp,
  readDb,
  writeDb,
  updateCampaign,
  getCampaign: (id) => readDb().campaigns.find((c) => c.id === id)
};
