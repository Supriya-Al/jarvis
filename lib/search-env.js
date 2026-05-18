const fs = require('fs');
const path = require('path');

/** Fill empty env vars from .env (helps when OS has blank vars and override:false). */
function hydrateSearchEnvFromDotenv() {
  const envPath = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return;
  let content;
  try {
    content = fs.readFileSync(envPath, 'utf8');
  } catch {
    return;
  }
  const want = ['GOOGLE_SEARCH_API_KEY', 'GOOGLE_SEARCH_ENGINE_ID', 'GEMINI_API_KEY', 'SERPAPI_KEY'];
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    const name = trimmed.slice(0, eq).trim();
    if (!want.includes(name)) continue;
    const cur = (process.env[name] || '').trim();
    if (cur) continue;
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1).trim();
    }
    if (val) process.env[name] = val;
  }
}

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

function getGoogleSearchConfig() {
  hydrateSearchEnvFromDotenv();
  const key = stripEnvVal(
    process.env.GOOGLE_SEARCH_API_KEY || process.env.GOOGLE_API_KEY || ''
  );
  const cx = stripEnvVal(
    process.env.GOOGLE_SEARCH_ENGINE_ID || process.env.GOOGLE_CSE_ID || ''
  );
  return { key, cx, configured: !!(key && cx) };
}

module.exports = { getGoogleSearchConfig, hydrateSearchEnvFromDotenv };
