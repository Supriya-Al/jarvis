/**
 * Discover suppliers + contact emails via Gemini + Google Search grounding.
 */
const axios = require('axios');
const { hydrateSearchEnvFromDotenv } = require('./search-env');
const { cleanSupplierUrl } = require('./company-enrich');
const { detectPlatformFromLink } = require('./rfq-search');
const { collectEmails } = require('./company-enrich');

function getGeminiKey() {
  hydrateSearchEnvFromDotenv();
  return (process.env.GEMINI_API_KEY || '').trim();
}

function repairJsonText(s) {
  return String(s || '')
    .replace(/[\u0000-\u001f]/g, ' ')
    .replace(/,\s*([\]}])/g, '$1');
}

function parseSuppliersJson(text) {
  const raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1].trim() : raw;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('No JSON');
  const slice = body.slice(start, end + 1);
  for (const candidate of [slice, repairJsonText(slice)]) {
    try {
      const data = JSON.parse(candidate);
      const list = data.suppliers || data.results || data.items || [];
      return Array.isArray(list) ? list : [];
    } catch {
      /* next */
    }
  }
  throw new Error('Invalid supplier JSON');
}

function extractGeminiText(data) {
  return (data?.candidates?.[0]?.content?.parts || [])
    .map((p) => p.text || '')
    .join('');
}

function mapRow(row, idx) {
  const profileUrl = cleanSupplierUrl(
    row.profileUrl || row.profile_url || row.url || row.listingUrl || row.link || ''
  );
  const website = row.website || row.web || row.companyWebsite || null;
  const platName = row.platform || '';
  const plat = profileUrl
    ? detectPlatformFromLink(profileUrl)
    : { id: 'web', name: platName || 'Web' };

  const company = String(row.company || row.companyName || row.name || '').trim();
  const contact = String(row.contactName || row.contact || row.contactPerson || '').trim();
  const email = String(row.email || row.emailAddress || '')
    .toLowerCase()
    .trim();
  const validEmail = email && email.includes('@') && !/@indiamart\.com$/i.test(email) ? email : null;

  return {
    id: `gemini-${idx}-${Date.now()}`,
    platform: plat.id,
    platformName: platName || plat.name,
    name: contact || company || 'Supplier',
    company: company || contact || 'Supplier',
    url: profileUrl || (website ? cleanSupplierUrl(website) : ''),
    website: website ? cleanSupplierUrl(website) : null,
    snippet: [company, row.city, row.moq, row.priceHint].filter(Boolean).join(' · ').slice(0, 220),
    location: row.city || row.location || null,
    email: validEmail,
    emailsFound: validEmail ? [validEmail] : [],
    phone: row.phone || row.mobile || null,
    phonesFound: row.phone ? [row.phone] : [],
    moq: row.moq || null,
    priceHint: row.priceHint || row.price || null,
    rating: row.rating || null,
    responseRate: null,
    trustScore: validEmail ? 72 : 38,
    filtered: false,
    filterReason: null,
    emailSource: validEmail ? 'gemini-web-search' : null
  };
}

async function geminiDiscoverSuppliersWithContacts(intent) {
  const key = getGeminiKey();
  if (!key) return [];

  const product = intent?.product || 'water bottles';
  const qty = intent?.quantity != null ? intent.quantity : 100;
  const budget = intent?.budgetUsd != null ? intent.budgetUsd : 50;
  const regions = (intent?.regions || ['India', 'China']).join(', ');

  const prompt =
    `Use Google Search now. Find 10 real wholesale B2B suppliers for: ${product}. ` +
    `Quantity: ${qty}. Budget: USD ${budget}. Regions: ${regions}. ` +
    `Search IndiaMART, Alibaba, Made-in-China, TradeIndia, and company websites. ` +
    `For each supplier you MUST try to find a public business email (sales@, info@, export@) and phone. ` +
    `Return ONLY valid JSON (no markdown fences):\n` +
    `{"suppliers":[{"company":"Legal company name","contactName":"Contact person or Sales","email":"business@domain.com","phone":"+91...","profileUrl":"https://www.indiamart.com/... or alibaba listing","website":"https://company-website.com","platform":"IndiaMART","city":"City","moq":"text","priceHint":"text"}]}\n` +
    `Minimum 8 suppliers. At least 6 must include a real business email. No noreply@indiamart.com.`;

  const models = ['gemini-2.0-flash', 'gemini-2.5-flash', 'gemini-1.5-flash', 'gemini-flash-latest'];

  for (const model of models) {
    const url =
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}` +
      `:generateContent?key=${encodeURIComponent(key)}`;
    try {
      const res = await axios.post(
        url,
        {
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          tools: [{ google_search: {} }],
          generationConfig: {
            temperature: 0.15,
            maxOutputTokens: 4096,
            responseMimeType: 'application/json'
          }
        },
        { headers: { 'Content-Type': 'application/json' }, validateStatus: () => true, timeout: 55000 }
      );

      if (res.status === 401 || res.status === 403) {
        console.warn('[gemini-suppliers] auth error', res.status);
        return [];
      }
      if (res.status === 404) continue;
      if (res.status !== 200) continue;

      const text = extractGeminiText(res.data);
      let rows = [];
      try {
        rows = parseSuppliersJson(text);
      } catch {
        const retryPayload = {
          contents: [{ role: 'user', parts: [{ text: prompt + '\nOutput JSON only.' }] }],
          tools: [{ google_search: {} }],
          generationConfig: { temperature: 0.1, maxOutputTokens: 4096 }
        };
        const res2 = await axios.post(url, retryPayload, {
          headers: { 'Content-Type': 'application/json' },
          validateStatus: () => true,
          timeout: 55000
        });
        if (res2.status === 200) rows = parseSuppliersJson(extractGeminiText(res2.data));
      }

      const suppliers = rows
        .map((r, i) => mapRow(r, i))
        .filter((s) => s.company && (s.url || s.website));

      const emailsInText = collectEmails(text);
      if (suppliers.length && emailsInText.length) {
        let ei = 0;
        for (const s of suppliers) {
          if (!s.email && emailsInText[ei]) {
            s.email = emailsInText[ei++];
            s.emailsFound = [s.email];
            s.emailSource = 'gemini-web-search';
            s.trustScore = 75;
          }
        }
      }

      if (suppliers.length) {
        console.log(
          '[gemini-suppliers] discovered',
          suppliers.length,
          '| with email:',
          suppliers.filter((s) => s.email).length
        );
        return suppliers.slice(0, 12);
      }
    } catch (e) {
      console.warn('[gemini-suppliers] model', model, e.message);
    }
  }
  return [];
}

async function groundingHuntEmail(supplier) {
  if (supplier.email) return supplier;
  const key = getGeminiKey();
  if (!key) return supplier;

  const company = supplier.company || supplier.name || '';
  const q =
    `"${company}" ${supplier.platformName || ''} supplier contact email phone ` +
    `${supplier.url || ''} ${supplier.website || ''}`;

  const { geminiGroundingSearch } = require('./rfq-search');
  const items = await Promise.race([
    geminiGroundingSearch(q, 6),
    new Promise((r) => setTimeout(() => r([]), 22000))
  ]);

  for (const it of items) {
    const emails = collectEmails(`${it.title} ${it.snippet} ${it.link}`);
    if (emails.length) {
      supplier.email = emails[0];
      supplier.emailsFound = emails;
      supplier.emailSource = 'gemini-email-hunt';
      supplier.trustScore = Math.max(supplier.trustScore || 0, 68);
      return supplier;
    }
  }
  return supplier;
}

async function huntMissingEmails(suppliers, maxHunts = 6) {
  const need = suppliers.filter((s) => !s.email).slice(0, maxHunts);
  for (const s of need) {
    await groundingHuntEmail(s);
  }
  return suppliers;
}

function mergeSupplierLists(primary, secondary) {
  const out = [...primary];
  const seen = new Set();
  for (const s of out) {
    if (s.url) seen.add(s.url.toLowerCase());
    if (s.email) seen.add(s.email.toLowerCase());
  }
  for (const s of secondary) {
    const key = (s.url || '').toLowerCase() || (s.email || '').toLowerCase();
    if (key && seen.has(key)) continue;
    if (s.url) seen.add(s.url.toLowerCase());
    if (s.email) seen.add((s.email || '').toLowerCase());
    out.push(s);
  }
  return out;
}

module.exports = {
  geminiDiscoverSuppliersWithContacts,
  groundingHuntEmail,
  huntMissingEmails,
  mergeSupplierLists
};
