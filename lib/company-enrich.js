/**
 * Parse B2B company profile pages for real names, emails, phones.
 */
const { fetchPageHtml } = require('./supplier-scrape');
const {
  collectWhatsAppFromHtml,
  resolveSupplierWhatsApp,
  mergeWhatsAppFromHtml
} = require('./whatsapp-contact');

const JUNK_EMAIL =
  /^(noreply|no-reply|donotreply|mailer-daemon|postmaster|support@facebook|.*@sentry\.|.*@(google|facebook)\.com$|.*@indiamart\.com$)/i;

function cleanSupplierUrl(url) {
  try {
    const raw = String(url || '').replace(/&amp;/g, '&').trim();
    const u = new URL(raw);
    u.search = '';
    u.hash = '';
    let path = u.pathname.replace(/\/+$/, '');
    if (path) u.pathname = path + '/';
    return u.toString();
  } catch {
    return String(url || '')
      .replace(/&amp;/g, '&')
      .split('?')[0]
      .split('#')[0];
  }
}

function companySlugFromUrl(url) {
  try {
    const u = new URL(cleanSupplierUrl(url));
    const m = u.pathname.match(/\/company\/([^/]+)/i);
    if (m) return decodeURIComponent(m[1]);
    const parts = u.pathname.split('/').filter(Boolean);
    return decodeURIComponent(parts[parts.length - 1] || '');
  } catch {
    return '';
  }
}

function humanizeSlug(slug) {
  const s = String(slug || '').trim();
  if (!s || /^\d{5,}$/.test(s)) return '';
  return s
    .replace(/[-_]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function isNumericCompanySlug(slug) {
  return /^\d{5,}$/.test(String(slug || '').trim());
}

function isWeakCompanyName(name) {
  const n = String(name || '').trim();
  if (!n || n.length < 2) return true;
  if (/^\d{4,}$/.test(n)) return true;
  if (/^Supplier\s*\(\s*\d+\s*\)$/i.test(n)) return true;
  if (/^Supplier profile$/i.test(n)) return true;
  if (/^B2B listing/i.test(n)) return true;
  if (/javascript\s+is\s+disabled/i.test(n)) return true;
  if (/^popular products$/i.test(n)) return true;
  if (/\b404\b|page\s+not\s+found/i.test(n)) return true;
  if (n.length > 85 && /\b(how to choose|streamlining|meet user needs)\b/i.test(n)) return true;
  return false;
}

function collectEmails(html) {
  const found = new Set();
  const h = String(html || '');

  const add = (e) => {
    const x = String(e || '').toLowerCase().trim();
    if (!x || x.length > 80 || x.includes('..')) return;
    if (JUNK_EMAIL.test(x)) return;
    if (/\.(png|jpg|gif|svg|webp)$/i.test((x.split('@')[1] || ''))) return;
    found.add(x);
  };

  let m;
  const mailtoRe = /mailto:([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/gi;
  while ((m = mailtoRe.exec(h)) !== null) add(m[1]);

  const plainRe = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  while ((m = plainRe.exec(h)) !== null) add(m[0]);

  const keyedRe =
    /(?:glusr[_-]?email|cmp[_-]?email|company[_-]?email|emailid|email_id|prf_email|e-?mail)["':\s=]+["']([^"'\s]+@[^"'\s]+)["']/gi;
  while ((m = keyedRe.exec(h)) !== null) add(m[1]);

  const jsonEmailRe = /"email"\s*:\s*"([^"]+@[^"]+)"/gi;
  while ((m = jsonEmailRe.exec(h)) !== null) add(m[1]);

  return [...found];
}

/** IndiaMART toll-free / shared helplines scraped from every page — not the supplier. */
const JUNK_PHONE_NUMBERS = new Set([
  '9417528889',
  '8047630232',
  '8047839709',
  '8048989830',
  '8068971988',
  '8068441988'
]);

function isPlatformJunkPhone(digits, supplierUrl) {
  if (!digits || digits.length !== 10) return true;
  if (JUNK_PHONE_NUMBERS.has(digits)) return true;
  if (/^804\d{7}$/.test(digits)) return true;
  if (/^1800\d{6}$/.test(digits)) return true;
  const u = String(supplierUrl || '').toLowerCase();
  if (/indiamart/.test(u) && /^608[0-9]\d{6}$/.test(digits)) return true;
  return false;
}

function normalizeIndianPhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (!d) return null;
  if (d.startsWith('91') && d.length >= 12) d = d.slice(-10);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (d.length === 10 && /^[6-9]\d{9}$/.test(d) && !isPlatformJunkPhone(d, null)) return d;
  return null;
}

function formatIndianPhone(digits) {
  const d = normalizeIndianPhone(digits);
  if (!d) return null;
  return `+91-${d.slice(0, 5)}-${d.slice(5)}`;
}

function normalizeChinaMobile(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('86') && d.length >= 12) d = d.slice(-11);
  if (/^1[3-9]\d{9}$/.test(d)) return d;
  return null;
}

function formatChinaPhone(digits) {
  const d = normalizeChinaMobile(digits);
  if (!d) return null;
  return `+86-${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
}

/** Validate phone for supplier platform; returns { digits, display } or null. */
function normalizeContactPhone(raw, supplierUrl) {
  const u = String(supplierUrl || '').toLowerCase();
  let d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('91') && d.length >= 12) d = d.slice(-10);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (d.length === 10 && /^[6-9]\d{9}$/.test(d) && !isPlatformJunkPhone(d, supplierUrl)) {
    return { digits: d, display: formatIndianPhone(d) };
  }
  const inDigits = normalizeIndianPhone(raw);
  if (inDigits && !isPlatformJunkPhone(inDigits, supplierUrl)) {
    return { digits: inDigits, display: formatIndianPhone(inDigits) };
  }
  if (/alibaba|made-in-china/.test(u)) {
    const cn = normalizeChinaMobile(raw);
    if (cn) return { digits: `86${cn}`, display: formatChinaPhone(cn) };
  }
  return null;
}

function isValidBusinessEmail(email) {
  const e = String(email || '').toLowerCase().trim();
  if (!e || !e.includes('@') || e.length > 80) return false;
  return !JUNK_EMAIL.test(e);
}

/** Drop invalid / duplicate contact fields before display or RFQ. */
function sanitizeSupplierContacts(supplier) {
  const s = supplier;
  const url = s.url || s.website || '';

  const validPhones = [];
  const seen = new Set();
  const addPhone = (raw) => {
    const norm = normalizeContactPhone(raw, url);
    if (!norm || seen.has(norm.digits)) return;
    seen.add(norm.digits);
    validPhones.push(norm);
  };

  addPhone(s.phone);
  for (const p of s.phonesFound || []) addPhone(p);

  if (validPhones.length) {
    s.phone = validPhones[0].display;
    s.phonesFound = validPhones.map((p) => p.digits);
  } else {
    s.phone = null;
    s.phonesFound = [];
  }

  if (s.email && !isValidBusinessEmail(s.email)) {
    s.email = null;
    s.emailsFound = [];
  } else if (s.emailsFound?.length) {
    s.emailsFound = s.emailsFound.filter(isValidBusinessEmail);
    s.email = s.emailsFound[0] || null;
  }

  if (s.location && /^(borivali|mumbai|delhi|,|\s)+$/i.test(String(s.location).trim()) && s.location.length < 4) {
    s.location = null;
  }

  resolveSupplierWhatsApp(s);
  return s;
}

/** Remove phone numbers reused across many listings (IndiaMART portal noise). */
function stripSharedPlatformPhones(suppliers) {
  const counts = new Map();
  for (const s of suppliers) {
    for (const p of s.phonesFound || []) {
      counts.set(p, (counts.get(p) || 0) + 1);
    }
  }
  const shared = new Set(
    [...counts.entries()].filter(([, c]) => c >= 2).map(([p]) => p)
  );
  if (!shared.size) return suppliers;

  for (const s of suppliers) {
    const kept = (s.phonesFound || []).filter((p) => !shared.has(p));
    s.phonesFound = kept;
    s.phone = kept.length
      ? normalizeContactPhone(kept[0], s.url)?.display || null
      : null;
  }
  return suppliers;
}

function sanitizeAllSupplierContacts(suppliers) {
  stripSharedPlatformPhones(suppliers);
  for (const s of suppliers) sanitizeSupplierContacts(s);
  return suppliers;
}

function collectPhones(html) {
  const found = new Set();
  const h = String(html || '');

  const add = (raw) => {
    const norm = normalizeIndianPhone(raw);
    if (norm) found.add(norm);
  };

  let m;
  const mobileRe = /(?:\+91[\s.-]?|91[\s.-]?|0)?([6-9]\d{9})\b/g;
  while ((m = mobileRe.exec(h)) !== null) add(m[1]);

  const telRe = /tel:([+\d\s().-]+)/gi;
  while ((m = telRe.exec(h)) !== null) add(m[1]);

  const jsonPhoneRe = /"(?:phone|mobile|telephone|tel|contactPhone)"\s*:\s*"([+\d\s()-]+)"/gi;
  while ((m = jsonPhoneRe.exec(h)) !== null) add(m[1]);

  return [...found].slice(0, 3);
}

function parseJsonLdBlocks(html) {
  const out = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(String(html || ''))) !== null) {
    try {
      const j = JSON.parse(m[1].trim());
      if (Array.isArray(j)) out.push(...j);
      else out.push(j);
    } catch {
      /* skip */
    }
  }
  return out;
}

function pickCompanyName(html, url, slug) {
  const h = String(html || '');

  for (const block of parseJsonLdBlocks(h)) {
    const items = block['@graph'] || [block];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const t = item['@type'];
      const types = Array.isArray(t) ? t : [t];
      if (types.some((x) => /Organization|LocalBusiness|Store/i.test(String(x)))) {
        if (item.name && String(item.name).length > 2) return String(item.name).trim().slice(0, 120);
      }
    }
  }

  const og = h.match(/property=["']og:title["']\s+content=["']([^"']+)["']/i);
  if (og) {
    const t = og[1].split(/[|\-–—]/)[0].trim();
    if (t.length > 2 && !/indiamart/i.test(t)) return t.slice(0, 120);
  }

  const patterns = [
    /<h1[^>]*class="[^"]*company[^"]*"[^>]*>([^<]{3,120})</i,
    /<h1[^>]*>([^<]{3,120})</i,
    /class="[^"]*cmpname[^"]*"[^>]*>([^<]{3,120})</i,
    /class="[^"]*company-name[^"]*"[^>]*>([^<]{3,120})</i,
    /"companyName"\s*:\s*"([^"]{3,120})"/i,
    /"cmp_name"\s*:\s*"([^"]{3,120})"/i
  ];
  for (const re of patterns) {
    const m = h.match(re);
    if (m) {
      const t = m[1].replace(/\s+/g, ' ').trim();
      if (t.length > 2 && !/^indiamart$/i.test(t)) return t.slice(0, 120);
    }
  }

  const titleM = h.match(/<title[^>]*>([^<]{3,200})/i);
  if (titleM) {
    let t = titleM[1].replace(/\s+/g, ' ').trim();
    t = t.split(/[|\-–—]/)[0].trim();
    if (t.length > 2 && !/indiamart\.com/i.test(t)) return t.slice(0, 120);
  }

  return humanizeSlug(slug) || '';
}

function parseCompanyPage(html, url) {
  const cleanUrl = cleanSupplierUrl(url);
  const slug = companySlugFromUrl(cleanUrl);
  const emails = collectEmails(html);
  const phones = collectPhones(html);
  const company = pickCompanyName(html, cleanUrl, slug);

  let location = '';
  const locM =
    html.match(/"city"\s*:\s*"([^"]+)"/i) ||
    html.match(/"addressLocality"\s*:\s*"([^"]+)"/i) ||
    html.match(/(?:City|Location)[^>]*>([^<]{2,60})</i);
  if (locM) location = locM[1].replace(/\s+/g, ' ').trim().slice(0, 80);

  let snippet = '';
  const descM =
    html.match(/property=["']og:description["']\s+content=["']([^"']+)["']/i) ||
    html.match(/"description"\s*:\s*"([^"]{20,300})"/i);
  if (descM) snippet = descM[1].replace(/\s+/g, ' ').trim().slice(0, 220);

  const whatsappsFound = collectWhatsAppFromHtml(html);

  return {
    url: cleanUrl,
    company: company || humanizeSlug(slug) || slug,
    name: company || humanizeSlug(slug) || slug,
    email: emails[0] || null,
    emailsFound: emails,
    phone: phones[0] ? formatIndianPhone(phones[0]) : null,
    phonesFound: phones,
    whatsappsFound,
    location: location || null,
    snippet: snippet || null
  };
}

async function enrichOneSupplier(s) {
  const cleanUrl = cleanSupplierUrl(s.url);
  s.url = cleanUrl;
  const { isB2BCategoryListingUrl, isRealSupplierProfileUrl } = require('./supplier-scrape');
  if (isB2BCategoryListingUrl(cleanUrl) || !isRealSupplierProfileUrl(cleanUrl)) {
    s.filtered = true;
    s.filterReason = 'not-a-company-profile';
    return s;
  }
  const slug = companySlugFromUrl(cleanUrl);
  if (isWeakCompanyName(s.company) || isWeakCompanyName(s.name)) {
    const hint = humanizeSlug(slug);
    if (hint) {
      s.name = hint;
      s.company = hint;
    }
  }

  const altUrls = [];
  if (/dir\.indiamart\.com\/company\//i.test(cleanUrl)) {
    const slugPart = companySlugFromUrl(cleanUrl);
    altUrls.push(`https://www.indiamart.com/company/${slugPart}/`);
    altUrls.push(`https://m.indiamart.com/company/${slugPart}/`);
  }

  let html = await fetchPageHtml(cleanUrl);
  for (const alt of altUrls) {
    if (html && html.length > 500) break;
    const altHtml = await fetchPageHtml(alt);
    if (altHtml && altHtml.length > (html?.length || 0)) html = altHtml;
  }
  if (!html) return s;

  let parsed = parseCompanyPage(html, cleanUrl);

  if (!parsed.email && /dir\.indiamart\.com\/company\//i.test(cleanUrl)) {
    const contactUrl = cleanUrl.replace(/\/?$/, '/contactus.html');
    const contactHtml = await fetchPageHtml(contactUrl);
    if (contactHtml) {
      const extra = parseCompanyPage(contactHtml, contactUrl);
      if (extra.emailsFound?.length) {
        parsed.emailsFound = [...new Set([...(parsed.emailsFound || []), ...extra.emailsFound])];
        parsed.email = parsed.emailsFound[0];
      }
      if (extra.phone && !parsed.phone) parsed.phone = extra.phone;
      if (extra.whatsappsFound?.length) {
        parsed.whatsappsFound = [...new Set([...(parsed.whatsappsFound || []), ...extra.whatsappsFound])];
      }
    }
  }
  if (parsed.company && !isWeakCompanyName(parsed.company)) {
    s.company = parsed.company;
    s.name = parsed.company;
  }
  if (parsed.emailsFound?.length) {
    s.emailsFound = parsed.emailsFound;
    s.email = parsed.email;
    if (!s.emailSource) s.emailSource = 'profile-scrape';
  }
  if (parsed.phonesFound?.length) {
    s.phonesFound = parsed.phonesFound.map((p) => normalizeIndianPhone(p)).filter(Boolean);
    s.phone = s.phonesFound[0] ? formatIndianPhone(s.phonesFound[0]) : null;
  } else if (parsed.phone) {
    const norm = normalizeIndianPhone(parsed.phone);
    s.phone = norm ? formatIndianPhone(norm) : null;
    s.phonesFound = norm ? [norm] : [];
  }
  if (parsed.whatsappsFound?.length) {
    s.whatsappsFound = [...new Set([...(s.whatsappsFound || []), ...parsed.whatsappsFound])];
  }
  mergeWhatsAppFromHtml(s, html);
  if (parsed.location) s.location = parsed.location;
  if (parsed.snippet) s.snippet = parsed.snippet;
  else if (!s.snippet || /B2B listing from platform/i.test(s.snippet)) {
    s.snippet = parsed.company
      ? `${parsed.company} — ${s.platformName || 'B2B'} supplier profile`
      : s.snippet;
  }
  sanitizeSupplierContacts(s);
  return s;
}

async function enrichSuppliersFromProfiles(suppliers, limit = 10) {
  const targets = suppliers.slice(0, limit);
  const batchSize = 4;
  for (let i = 0; i < targets.length; i += batchSize) {
    const batch = targets.slice(i, i + batchSize);
    await Promise.all(batch.map((s) => enrichOneSupplier(s)));
  }
  return suppliers;
}

async function geminiFindMissingEmails(suppliers, callGeminiJson) {
  if (!callGeminiJson) return suppliers;
  const need = suppliers
    .map((s, i) => ({ i, name: s.company || s.name, url: s.url, platform: s.platformName }))
    .filter((x) => x.name && x.url)
    .filter((x) => !suppliers[x.i]?.email)
    .slice(0, 6);
  if (!need.length) return suppliers;

  const system =
    'Find PUBLIC business contact emails for these B2B suppliers. Return ONLY JSON: {"contacts":[{"i":0,"email":"x@company.com or null","company":"Official Company Name"}]}. ' +
    'Use only real emails you are confident are public. null if unknown. No indiamart.com system addresses.';

  try {
    const data = await callGeminiJson(JSON.stringify(need), system);
    for (const row of data.contacts || []) {
      const s = suppliers[row.i];
      if (!s || s.email) continue;
      const em = String(row.email || '').toLowerCase().trim();
      if (em && em.includes('@') && !JUNK_EMAIL.test(em)) {
        s.email = em;
        s.emailsFound = [em, ...(s.emailsFound || [])];
        s.emailSource = 'gemini-lookup';
      }
      if (row.company && !isWeakCompanyName(row.company)) {
        s.company = row.company;
        s.name = row.company;
      }
    }
  } catch (e) {
    console.warn('[RFQ] gemini email lookup:', e.message);
  }
  return suppliers;
}

module.exports = {
  cleanSupplierUrl,
  companySlugFromUrl,
  humanizeSlug,
  normalizeIndianPhone,
  formatIndianPhone,
  normalizeContactPhone,
  isValidBusinessEmail,
  sanitizeSupplierContacts,
  sanitizeAllSupplierContacts,
  isNumericCompanySlug,
  isWeakCompanyName,
  parseCompanyPage,
  enrichOneSupplier,
  enrichSuppliersFromProfiles,
  geminiFindMissingEmails,
  collectEmails,
  collectWhatsAppFromHtml,
  mergeWhatsAppFromHtml,
  resolveSupplierWhatsApp
};
