/**
 * Discover suppliers + contact emails via Gemini + Google Search grounding.
 */
const axios = require('axios');
const { hydrateSearchEnvFromDotenv } = require('./search-env');
const { cleanSupplierUrl } = require('./company-enrich');
const { detectPlatformFromLink } = require('./rfq-search');
const { collectEmails } = require('./company-enrich');
const { geminiModelsToTry } = require('./gemini-models');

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
    phone: row.phone || row.mobile || row.whatsapp || null,
    phonesFound: [row.phone, row.mobile, row.whatsapp].filter(Boolean),
    whatsappsFound: row.whatsapp ? [row.whatsapp] : [],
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

function rowsFromGeminiText(text, platformLabel, startIdx = 0) {
  let rows = [];
  try {
    rows = parseSuppliersJson(text);
  } catch {
    rows = [];
  }
  const suppliers = rows
    .map((r, i) => {
      if (!r.platform) r.platform = platformLabel;
      return mapRow(r, startIdx + i);
    })
    .filter((s) => s.url || s.website || s.email);

  const emailsInText = collectEmails(text);
  for (const s of suppliers) {
    if (!s.email && emailsInText.length) {
      const em = emailsInText.find((e) => !/@indiamart\.com$/i.test(e));
      if (em) {
        s.email = em;
        s.emailsFound = [em];
        s.emailSource = 'gemini-web-search';
        s.trustScore = 75;
      }
    }
  }
  return suppliers;
}

async function callGeminiSupplierSearch(prompt, platformLabel, startIdx = 0) {
  const key = getGeminiKey();
  if (!key) return [];

  const model = geminiModelsToTry(process.env.GEMINI_MODEL)[0];
  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}` +
    `:generateContent?key=${encodeURIComponent(key)}`;

  try {
    const res = await axios.post(
      url,
      {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0.1, maxOutputTokens: 2048 }
      },
      { headers: { 'Content-Type': 'application/json' }, validateStatus: () => true, timeout: 28000 }
    );
    if (res.status !== 200) return [];
    const text = extractGeminiText(res.data);
    return rowsFromGeminiText(text, platformLabel, startIdx);
  } catch (e) {
    const msg = e.code === 'ECONNABORTED' ? 'timeout' : e.message;
    console.warn('[gemini-suppliers]', platformLabel, msg);
    return [];
  }
}

async function geminiDiscoverSuppliersWithContacts(intent) {
  if (!getGeminiKey()) return [];

  const product = intent?.product || 'water bottles';
  const qty = intent?.quantity != null ? intent.quantity : 100;
  const budget = intent?.budgetUsd != null ? intent.budgetUsd : 50;
  const regions = (intent?.regions || ['India', 'China']).join(', ');

  const platformJobs = [
    {
      label: 'Alibaba',
      prompt:
        `Google Search ONLY on alibaba.com for: ${product}. Qty ${qty}, budget USD ${budget}. ` +
        `Find 4 suppliers with public business email (sales@/export@) and alibaba.com profile URLs. ` +
        `Return ONLY JSON: {"suppliers":[{"company":"","contactName":"","email":"","phone":"","profileUrl":"https://www.alibaba.com/...","website":"","platform":"Alibaba","city":"","moq":"","priceHint":""}]}`
    },
    {
      label: 'Made-in-China',
      prompt:
        `Google Search ONLY on made-in-china.com for: ${product}. Qty ${qty}, budget USD ${budget}. ` +
        `Find 4 manufacturers with public email and made-in-china.com profile URLs. ` +
        `Return ONLY JSON: {"suppliers":[{"company":"","contactName":"","email":"","phone":"","profileUrl":"https://www.made-in-china.com/...","website":"","platform":"Made-in-China","city":"","moq":"","priceHint":""}]}`
    },
    {
      label: 'IndiaMART',
      prompt:
        `Google Search ONLY on indiamart.com for: ${product}. Regions: ${regions}. Qty ${qty}, budget USD ${budget}. ` +
        `Find 4 suppliers with public email and indiamart profile URLs. ` +
        `Return ONLY JSON: {"suppliers":[{"company":"","contactName":"","email":"","phone":"","profileUrl":"https://www.indiamart.com/... or dir.indiamart.com/company/...","website":"","platform":"IndiaMART","city":"","moq":"","priceHint":""}]}`
    }
  ];

  const batches = await Promise.all(
    platformJobs.map((job) =>
      callGeminiSupplierSearch(job.prompt, job.label, 0).then((batch) => {
        console.log(
          `[gemini-suppliers] ${job.label}:`,
          batch.length,
          'suppliers,',
          batch.filter((s) => s.email).length,
          'with email'
        );
        return batch;
      })
    )
  );

  let all = [];
  let idx = 0;
  for (const batch of batches) {
    for (const s of batch) {
      s.id = `gemini-${idx++}-${Date.now()}`;
    }
    all = mergeSupplierLists(all, batch);
  }

  if (all.length) {
    console.log(
      '[gemini-suppliers] total',
      all.length,
      '| emails:',
      all.filter((s) => s.email).length
    );
  }
  return all.slice(0, 14);
}

/** One Gemini+Search call — fallback when balanced discovery returns few results. */
async function geminiDiscoverSuppliersFast(intent) {
  if (!getGeminiKey()) return [];

  const product = intent?.product || 'water bottles';
  const qty = intent?.quantity != null ? intent.quantity : 100;
  const budget = intent?.budgetUsd != null ? intent.budgetUsd : 50;

  const prompt =
    `Use Google Search. Find 8 wholesale B2B suppliers for "${product}" (quantity ${qty}, budget USD ${budget}). ` +
    `Each entry MUST include a real profile URL on dir.indiamart.com/company/ OR www.alibaba.com OR made-in-china.com. ` +
    `Include public business email when visible. ` +
    `Return ONLY minified JSON: {"suppliers":[{"company":"","contactName":"","email":"","phone":"","profileUrl":"https://...","platform":"IndiaMART|Alibaba|Made-in-China","city":"","moq":""}]}`;

  const batch = await callGeminiSupplierSearch(prompt, 'B2B', 0);
  const filtered = batch.filter((s) => /indiamart|alibaba|made-in-china/i.test(s.url || s.website || ''));
  if (filtered.length) {
    console.log(
      '[gemini-suppliers] fast:',
      filtered.length,
      'suppliers,',
      filtered.filter((s) => s.email).length,
      'with email'
    );
  }
  return filtered.slice(0, 12);
}

async function geminiDiscoverForPlatform(intent, platformKey, count) {
  if (!getGeminiKey() || !count) return [];

  const product = intent?.product || 'water bottles';
  const qty = intent?.quantity != null ? intent.quantity : 100;
  const budget = intent?.budgetUsd != null ? intent.budgetUsd : 50;
  const jsonShape =
    '{"suppliers":[{"company":"","email":"","phone":"","profileUrl":"https://...","platform":"","city":""}]}';

  const jobs = {
    indiamart: {
      label: 'IndiaMART',
      match: /indiamart/i,
      prompt:
        `Google Search ONLY dir.indiamart.com for "${product}" water/PET bottle suppliers. Qty ${qty}, USD ${budget}. ` +
        `Return ${count} results with dir.indiamart.com/company/ URLs. ONLY JSON: ${jsonShape}`
    },
    alibaba: {
      label: 'Alibaba',
      match: /alibaba/i,
      prompt:
        `Google Search ONLY alibaba.com for "${product}" wholesale. Qty ${qty}, USD ${budget}. ` +
        `Return ${count} suppliers with alibaba.com company or product-detail URLs. ONLY JSON: ${jsonShape}`
    },
    'made-in-china': {
      label: 'Made-in-China',
      match: /made-in-china/i,
      prompt:
        `Google Search ONLY made-in-china.com for "${product}" manufacturer. Qty ${qty}, USD ${budget}. ` +
        `Return ${count} manufacturers with made-in-china.com URLs. ONLY JSON: ${jsonShape}`
    }
  };

  const job = jobs[platformKey];
  if (!job) return [];

  const batch = await callGeminiSupplierSearch(job.prompt, job.label, 0);
  return batch.filter((s) => job.match.test(s.url || s.website || '')).slice(0, count);
}

/** Target mix: 5 IndiaMART + 3 Alibaba + 2 Made-in-China (via Gemini+Search per platform). */
async function geminiDiscoverSuppliersBalanced(intent) {
  if (!getGeminiKey()) return [];

  const product = intent?.product || 'water bottles';
  const qty = intent?.quantity != null ? intent.quantity : 100;
  const budget = intent?.budgetUsd != null ? intent.budgetUsd : 50;
  const regions = (intent?.regions || ['India', 'China']).join(', ');

  const jsonShape =
    '{"suppliers":[{"company":"","contactName":"","email":"","phone":"","profileUrl":"https://...","platform":"","city":"","moq":""}]}';

  const platformJobs = [
    {
      label: 'IndiaMART',
      count: 5,
      match: /indiamart/i,
      prompt:
        `Google Search ONLY on dir.indiamart.com and indiamart.com for: ${product}. Regions: ${regions}. Qty ${qty}, budget USD ${budget}. ` +
        `Find exactly 5 different suppliers with dir.indiamart.com/company/ profile URLs for ${product} or PET/water bottles. ` +
        `Return ONLY JSON: ${jsonShape} Set platform to "IndiaMART".`
    },
    {
      label: 'Alibaba',
      count: 3,
      match: /alibaba/i,
      prompt:
        `Google Search ONLY on alibaba.com for: ${product} wholesale. Qty ${qty}, budget USD ${budget}. ` +
        `Find exactly 3 suppliers with alibaba.com company profile or product-detail URLs. ` +
        `Return ONLY JSON: ${jsonShape} Set platform to "Alibaba".`
    },
    {
      label: 'Made-in-China',
      count: 2,
      match: /made-in-china/i,
      prompt:
        `Google Search ONLY on made-in-china.com for: ${product} manufacturer export. Qty ${qty}, budget USD ${budget}. ` +
        `Find exactly 2 manufacturers with made-in-china.com showroom or company URLs. ` +
        `Return ONLY JSON: ${jsonShape} Set platform to "Made-in-China".`
    }
  ];

  const batches = await Promise.all(
    platformJobs.map((job) =>
      callGeminiSupplierSearch(job.prompt, job.label, 0).then((batch) => {
        const filtered = batch
          .filter((s) => job.match.test(s.url || s.website || ''))
          .slice(0, job.count);
        console.log(`[gemini-suppliers] ${job.label}:`, filtered.length, '/', job.count);
        return filtered;
      })
    )
  );

  let all = [];
  let idx = 0;
  for (const batch of batches) {
    for (const s of batch) {
      s.id = `gemini-${idx++}-${Date.now()}`;
    }
    all = mergeSupplierLists(all, batch);
  }

  if (all.length < 8) {
    const extra = await geminiDiscoverSuppliersFast(intent);
    all = mergeSupplierLists(all, extra);
  }

  const gaps = [
    { key: 'indiamart', need: 5 },
    { key: 'alibaba', need: 3 },
    { key: 'made-in-china', need: 2 }
  ];
  for (const { key, need } of gaps) {
    const have = all.filter((s) => {
      const u = (s.url || '').toLowerCase();
      if (key === 'indiamart') return /indiamart/.test(u);
      if (key === 'alibaba') return /alibaba/.test(u);
      return /made-in-china/.test(u);
    }).length;
    if (have < need) {
      const more = await geminiDiscoverForPlatform(intent, key, need - have);
      if (more.length) all = mergeSupplierLists(all, more);
    }
  }

  if (all.length) {
    console.log(
      '[gemini-suppliers] balanced total:',
      all.length,
      '|',
      countByPlatformSimple(all)
    );
  }
  return all;
}

function countByPlatformSimple(list) {
  let im = 0;
  let ab = 0;
  let mic = 0;
  for (const s of list) {
    const u = (s.url || '').toLowerCase();
    if (/indiamart/.test(u)) im++;
    else if (/alibaba/.test(u)) ab++;
    else if (/made-in-china/.test(u)) mic++;
  }
  return `IM:${im} AB:${ab} MIC:${mic}`;
}

/** Fill company names + emails when profile HTML is blocked (numeric IndiaMART IDs). */
async function geminiEnrichWeakSuppliers(suppliers, max = 8) {
  const key = getGeminiKey();
  if (!key || !suppliers?.length) return suppliers;

  const { isWeakCompanyName, cleanSupplierUrl } = require('./company-enrich');
  const need = suppliers
    .map((s, i) => ({ i, url: cleanSupplierUrl(s.url), company: s.company || s.name }))
    .filter(
      (x) =>
        x.url &&
        /indiamart|alibaba|made-in-china/i.test(x.url) &&
        (isWeakCompanyName(x.company) || !suppliers[x.i]?.email)
    )
    .slice(0, max);

  if (!need.length) return suppliers;

  const prompt =
    `Use Google Search. For each B2B supplier profile URL, find the official company name and public business email (sales@, export@, info@) if visible on the web.\n` +
    `Return ONLY minified JSON: {"items":[{"url":"exact profile url","company":"Official Company Name","email":null}]}\n` +
    `Do not use @indiamart.com addresses. URLs:\n` +
    need.map((n) => n.url).join('\n');

  const model = geminiModelsToTry(process.env.GEMINI_MODEL)[0];
  const apiUrl =
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}` +
    `:generateContent?key=${encodeURIComponent(key)}`;

  try {
    const res = await axios.post(
      apiUrl,
      {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0.1, maxOutputTokens: 2048 }
      },
      { headers: { 'Content-Type': 'application/json' }, validateStatus: () => true, timeout: 22000 }
    );
    if (res.status !== 200) return suppliers;
    const rows = parseSuppliersJson(extractGeminiText(res.data));
    let updated = 0;
    for (const row of rows) {
      const rowUrl = cleanSupplierUrl(row.url || row.profileUrl || row.link || '');
      const match = need.find(
        (n) => rowUrl && (n.url === rowUrl || n.url.includes(companySlugFromRow(rowUrl)))
      );
      if (!match) continue;
      const s = suppliers[match.i];
      if (!s) continue;
      const company = String(row.company || row.companyName || row.name || '').trim();
      const em = String(row.email || '').toLowerCase().trim();
      if (company && !isWeakCompanyName(company)) {
        s.company = company;
        s.name = company;
        updated++;
      }
      if (em && em.includes('@') && !/@indiamart\.com$/i.test(em)) {
        s.email = em;
        s.emailsFound = [em, ...(s.emailsFound || [])];
        s.emailSource = 'gemini-web-search';
      }
    }
    if (updated) console.log('[gemini-suppliers] enriched weak names:', updated);
  } catch (e) {
    console.warn('[gemini-suppliers] weak enrich:', e.message);
  }
  return suppliers;
}

function companySlugFromRow(url) {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean);
    return parts[parts.length - 1] || '';
  } catch {
    return '';
  }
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
    new Promise((r) => setTimeout(() => r([]), 8000))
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

async function huntMissingEmails(suppliers, maxHunts = 2) {
  if (!maxHunts) return suppliers;
  const need = suppliers.filter((s) => !s.email).slice(0, maxHunts);
  await Promise.all(need.map((s) => groundingHuntEmail(s)));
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
  geminiDiscoverSuppliersFast,
  geminiDiscoverForPlatform,
  geminiDiscoverSuppliersBalanced,
  geminiEnrichWeakSuppliers,
  groundingHuntEmail,
  huntMissingEmails,
  mergeSupplierLists
};
