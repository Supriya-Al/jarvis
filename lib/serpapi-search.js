/**
 * SerpAPI Google Search — set SERPAPI_KEY on Render (engine=google).
 * https://serpapi.com/google-search-api
 */
const axios = require('axios');
const { hydrateSearchEnvFromDotenv } = require('./search-env');
const { collectEmails, isValidBusinessEmail } = require('./company-enrich');

function stripEnvVal(raw) {
  let k = String(raw || '').trim();
  if (
    (k.startsWith('"') && k.endsWith('"')) ||
    (k.startsWith("'") && k.endsWith("'"))
  ) {
    k = k.slice(1, -1).trim();
  }
  return k;
}

function getSerpApiConfig() {
  hydrateSearchEnvFromDotenv();
  const key = stripEnvVal(process.env.SERPAPI_KEY || process.env.SERPAPI_API_KEY || '');
  return { key, configured: !!key };
}

function serpQueryPreview(q) {
  const s = String(q || '').trim();
  return s.length > 96 ? `${s.slice(0, 96)}…` : s;
}

/**
 * @param {string} query
 * @param {number} num
 * @returns {Promise<{ items: Array<{title, link, snippet}>, error: string|null }>}
 */
async function serpApiGoogleSearch(query, num = 10) {
  const { key, configured } = getSerpApiConfig();
  if (!configured) {
    console.log('[serpapi] skip — SERPAPI_KEY not set');
    return { items: [], error: null };
  }

  const q = String(query || '').trim().slice(0, 256);
  if (!q) {
    console.log('[serpapi] skip — empty query');
    return { items: [], error: null };
  }

  const want = Math.min(Math.max(num, 1), 10);
  const gl = stripEnvVal(process.env.SERPAPI_GL || 'in') || 'in';
  const hl = stripEnvVal(process.env.SERPAPI_HL || 'en') || 'en';
  const preview = serpQueryPreview(q);
  const t0 = Date.now();

  console.log(`[serpapi] loading | q="${preview}" | num=${want} gl=${gl} hl=${hl}`);

  try {
    const res = await axios.get('https://serpapi.com/search.json', {
      params: {
        engine: 'google',
        q,
        api_key: key,
        num: want,
        gl,
        hl,
        google_domain: 'google.com'
      },
      timeout: 20000,
      validateStatus: () => true
    });

    const ms = Date.now() - t0;
    const status = res.status;
    const data = res.data || {};

    if (status !== 200) {
      const msg =
        (typeof data.error === 'string' ? data.error : data.error?.message) ||
        data.message ||
        `HTTP ${status}`;
      console.error(`[serpapi] error | HTTP ${status} | ${msg} | ${ms}ms | q="${preview}"`);
      return { items: [], error: String(msg) };
    }

    if (data.error) {
      const msg =
        typeof data.error === 'string' ? data.error : data.error?.message || 'SerpAPI error';
      console.error(`[serpapi] error | ${msg} | ${ms}ms | q="${preview}"`);
      return { items: [], error: msg };
    }

    const rawOrganic = data.organic_results || [];
    const items = rawOrganic
      .map((row) => {
        const link = row.link || row.redirect_link || '';
        if (!link || !/^https?:\/\//i.test(link)) return null;
        const snippet = String(row.snippet || '').replace(/\s+/g, ' ').trim();
        const emailsInSnippet = collectEmails(`${row.title || ''} ${snippet}`).filter(
          isValidBusinessEmail
        );
        return {
          title: String(row.title || link).slice(0, 200),
          link,
          snippet,
          emailsInSnippet
        };
      })
      .filter(Boolean);

    const meta = data.search_metadata || {};
    const emailInSnippets = items.reduce((n, it) => n + (it.emailsInSnippet?.length || 0), 0);
    console.log(
      `[serpapi] OK | ${items.length} hits (${rawOrganic.length} organic) | ${ms}ms` +
        (emailInSnippets ? ` | emails_in_snippets=${emailInSnippets}` : '') +
        (meta.id ? ` | id=${meta.id}` : '') +
        ` | q="${preview}"`
    );
    if (!items.length && rawOrganic.length) {
      console.log('[serpapi] warning — organic rows had no usable https links');
    } else if (!rawOrganic.length) {
      console.log(
        `[serpapi] warning — zero organic_results` +
          (meta.status ? ` | status=${meta.status}` : '')
      );
    }

    return { items, error: null };
  } catch (e) {
    const ms = Date.now() - t0;
    const status = e.response?.status;
    const body = e.response?.data;
    const apiErr =
      (typeof body?.error === 'string' ? body.error : body?.error?.message) ||
      body?.message ||
      null;
    const msg = apiErr || e.message || 'SerpAPI request failed';
    console.error(
      `[serpapi] error | ${msg}` +
        (status ? ` | HTTP ${status}` : '') +
        ` | ${ms}ms | q="${preview}"`
    );
    if (body && !apiErr && typeof body === 'object') {
      try {
        console.error('[serpapi] error body:', JSON.stringify(body).slice(0, 400));
      } catch {
        /* ignore */
      }
    }
    return { items: [], error: String(msg) };
  }
}

module.exports = { getSerpApiConfig, serpApiGoogleSearch };
