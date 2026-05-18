/**
 * SerpAPI Google Search — set SERPAPI_KEY on Render (engine=google).
 * https://serpapi.com/google-search-api
 */
const axios = require('axios');
const { hydrateSearchEnvFromDotenv } = require('./search-env');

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

/**
 * @param {string} query
 * @param {number} num
 * @returns {Promise<{ items: Array<{title, link, snippet}>, error: string|null }>}
 */
async function serpApiGoogleSearch(query, num = 10) {
  const { key, configured } = getSerpApiConfig();
  if (!configured) return { items: [], error: null };

  const q = String(query || '').trim().slice(0, 256);
  if (!q) return { items: [], error: null };

  const want = Math.min(Math.max(num, 1), 10);
  const gl = stripEnvVal(process.env.SERPAPI_GL || 'in') || 'in';
  const hl = stripEnvVal(process.env.SERPAPI_HL || 'en') || 'en';

  try {
    const { data } = await axios.get('https://serpapi.com/search.json', {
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

    if (data?.error) {
      const msg = typeof data.error === 'string' ? data.error : data.error?.message || 'SerpAPI error';
      return { items: [], error: msg };
    }

    const items = (data.organic_results || [])
      .map((row) => {
        const link = row.link || row.redirect_link || '';
        if (!link || !/^https?:\/\//i.test(link)) return null;
        return {
          title: String(row.title || link).slice(0, 200),
          link,
          snippet: String(row.snippet || '').replace(/\s+/g, ' ').trim()
        };
      })
      .filter(Boolean);

    return { items, error: null };
  } catch (e) {
    const msg = e.response?.data?.error || e.response?.data?.message || e.message;
    return { items: [], error: String(msg) };
  }
}

module.exports = { getSerpApiConfig, serpApiGoogleSearch };
