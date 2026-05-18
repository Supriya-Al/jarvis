/**
 * SerpAPI email discovery — snippets + targeted Google queries for B2B contacts.
 */
const { getSerpApiConfig, serpApiGoogleSearch } = require('./serpapi-search');
const {
  collectEmails,
  isValidBusinessEmail,
  isWeakCompanyName,
  companySlugFromUrl
} = require('./company-enrich');

function serpEmailHuntLimit() {
  const n = parseInt(String(process.env.RFQ_SERP_EMAIL_HUNTS || '4').trim(), 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 8) : 4;
}

/** Skip SerpAPI email hunts for scraped product-page titles (waste quota + slow). */
function shouldSkipSerpEmailHunt(supplier) {
  const name = String(supplier.company || supplier.name || '').trim();
  if (!name || isWeakCompanyName(name)) return true;
  if (name.length > 72) return true;
  if (/\.html\b/i.test(name)) return true;
  if (/\b\d{6,}\b/.test(name) && !/dir\.indiamart\.com\/company\//i.test(supplier.url || '')) return true;
  if (/\b(dish washing|shampoo|detergent|chakra|turquoise|preform)\b/i.test(name)) return true;
  if (/^manufacturer\s+(direct sale|wholesale)/i.test(name)) return true;
  return false;
}

function emailsFromSerpItems(items) {
  const out = [];
  const seen = new Set();
  for (const it of items || []) {
    const text = `${it.title || ''} ${it.snippet || ''} ${it.link || ''}`;
    for (const raw of collectEmails(text)) {
      const email = String(raw || '').toLowerCase().trim();
      if (!isValidBusinessEmail(email) || seen.has(email)) continue;
      seen.add(email);
      out.push({ email, link: it.link || null, snippet: it.snippet || '' });
    }
  }
  return out;
}

function scoreEmailCandidate(c, supplier) {
  const em = c.email;
  let score = 10;
  if (/^(sales|export|enquiry|inquiry|info|contact|business|marketing)@/i.test(em)) score += 25;
  if (/^(noreply|no-reply|support|help|admin|webmaster)@/i.test(em)) score -= 20;
  if (/@(gmail|yahoo|hotmail|outlook)\.com$/i.test(em)) score += 5;

  const company = String(supplier.company || supplier.name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  const domain = (em.split('@')[1] || '').replace(/[^a-z0-9]/g, '');
  if (company.length > 4 && domain.includes(company.slice(0, Math.min(company.length, 12)))) score += 30;

  const web = String(supplier.website || '').toLowerCase();
  if (web && domain && web.includes(domain.split('.')[0])) score += 20;

  const blob = `${c.snippet} ${c.link}`.toLowerCase();
  const nameTok = String(supplier.company || supplier.name || '')
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 3);
  if (nameTok.some((w) => blob.includes(w))) score += 12;

  return score;
}

function pickBestEmail(candidates, supplier) {
  if (!candidates.length) return null;
  const ranked = candidates
    .map((c) => ({ ...c, score: scoreEmailCandidate(c, supplier) }))
    .sort((a, b) => b.score - a.score);
  const best = ranked[0];
  if (!best || best.score < 8) return null;
  return best;
}

function buildEmailHuntQueries(supplier, intent) {
  const company = String(supplier.company || supplier.name || '').trim().slice(0, 80);
  const product = String(intent?.product || 'product').trim().slice(0, 40);
  if (!company || isWeakCompanyName(company)) return [];

  const queries = [];
  if (/dir\.indiamart\.com\/company\//i.test(supplier.url || '')) {
    queries.push(`site:dir.indiamart.com "${company}" email contact`);
  }
  queries.push(`"${company}" email ${product} supplier`);
  queries.push(`"${company}" (sales OR export OR enquiry) email -indiamart`);

  const slug = companySlugFromUrl(supplier.url || '');
  if (slug && !/^\d{5,}$/.test(slug)) {
    queries.push(`"${humanizeSlugFromSlug(slug)}" contact email ${product}`);
  }

  if (supplier.website) {
    try {
      const host = new URL(supplier.website).hostname.replace(/^www\./, '');
      if (host && !/indiamart|alibaba|made-in-china/i.test(host)) {
        queries.push(`site:${host} (email OR contact OR sales@)`);
      }
    } catch {
      /* skip */
    }
  }

  const seen = new Set();
  return queries
    .map((q) => q.replace(/\s+/g, ' ').trim().slice(0, 256))
    .filter((q) => q.length > 8 && !seen.has(q) && seen.add(q))
    .slice(0, 3);
}

function humanizeSlugFromSlug(slug) {
  return String(slug || '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Pull emails from SerpAPI organic snippets (discovery / boost results).
 */
function applySnippetEmailsToSupplier(supplier, snippet) {
  if (supplier.email || !snippet) return false;
  const candidates = emailsFromSerpItems([{ title: '', snippet, link: supplier.url }]);
  const best = pickBestEmail(candidates, supplier);
  if (!best) return false;
  supplier.email = best.email;
  supplier.emailsFound = [best.email];
  supplier.emailSource = 'serpapi-snippet';
  return true;
}

async function serpApiHuntEmailForSupplier(supplier, intent) {
  if (!getSerpApiConfig().configured) return null;
  if (supplier.email) return null;
  if (shouldSkipSerpEmailHunt(supplier)) {
    console.log(`[serpapi-email] hunt skip | bad title: ${(supplier.company || supplier.name || '').slice(0, 48)}…`);
    return null;
  }

  const queries = buildEmailHuntQueries(supplier, intent);
  if (!queries.length) return null;

  const company = supplier.company || supplier.name;
  console.log(`[serpapi-email] hunt start | ${company} | ${queries.length} queries`);

  for (const q of queries) {
    const { items, error } = await serpApiGoogleSearch(q, 8);
    if (error) {
      console.warn(`[serpapi-email] hunt query error | ${company} | ${error}`);
      continue;
    }
    const candidates = emailsFromSerpItems(items);
    const best = pickBestEmail(candidates, supplier);
    if (best) {
      console.log(`[serpapi-email] found | ${company} | ${best.email}`);
      return best;
    }
  }
  console.log(`[serpapi-email] hunt miss | ${company}`);
  return null;
}

/**
 * After profile scrape — SerpAPI Google for public emails (top suppliers without email).
 */
async function serpApiEnrichMissingEmails(suppliers, intent, options = {}) {
  if (!getSerpApiConfig().configured) {
    console.log('[serpapi-email] skip — SERPAPI_KEY not set');
    return { found: 0, tried: 0 };
  }

  const maxHunts = options.maxHunts ?? serpEmailHuntLimit();
  const need = suppliers
    .filter(
      (s) =>
        !s.filtered && !s.email && (s.company || s.name) && s.url && !shouldSkipSerpEmailHunt(s)
    )
    .slice(0, maxHunts);

  if (!need.length) {
    console.log('[serpapi-email] skip — all targets already have email');
    return { found: 0, tried: 0 };
  }

  console.log(`[serpapi-email] enriching | ${need.length} suppliers without email`);
  let found = 0;
  const batchSize = 3;

  for (let i = 0; i < need.length; i += batchSize) {
    const batch = need.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (s) => {
        const hit = await serpApiHuntEmailForSupplier(s, intent);
        if (hit) {
          s.email = hit.email;
          s.emailsFound = [hit.email];
          s.emailSource = 'serpapi-email-hunt';
          s.trustScore = Math.max(s.trustScore || 0, 72);
          found++;
        }
      })
    );
  }

  console.log(`[serpapi-email] done | found=${found} | tried=${need.length}`);
  return { found, tried: need.length };
}

module.exports = {
  serpEmailHuntLimit,
  emailsFromSerpItems,
  applySnippetEmailsToSupplier,
  serpApiHuntEmailForSupplier,
  serpApiEnrichMissingEmails
};
