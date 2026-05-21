/**
 * Universal B2B website RPA workflow plan (Alibaba, IndiaMART, Amazon, any known site).
 * Mobile app runs Chrome + Accessibility + Tasker; server handles email enrich + SMTP.
 */

const KNOWN_SITES = {
  alibaba: { name: 'Alibaba', home: 'https://www.alibaba.com', searchPath: '/trade/search?SearchText=' },
  indiamart: { name: 'IndiaMART', home: 'https://www.indiamart.com', searchPath: '/search.mp?ss=' },
  'made-in-china': { name: 'Made-in-China', home: 'https://www.made-in-china.com', searchPath: '/productdirectory.do?word=' },
  'made in china': { name: 'Made-in-China', home: 'https://www.made-in-china.com', searchPath: '/productdirectory.do?word=' },
  amazon: { name: 'Amazon', home: 'https://www.amazon.in', searchPath: '/s?k=' },
  flipkart: { name: 'Flipkart', home: 'https://www.flipkart.com', searchPath: '/search?q=' },
  ebay: { name: 'eBay', home: 'https://www.ebay.com', searchPath: '/sch/i.html?_nkw=' },
  meesho: { name: 'Meesho', home: 'https://www.meesho.com', searchPath: '/search?q=' },
  myntra: { name: 'Myntra', home: 'https://www.myntra.com', searchPath: '/search?q=' },
  tradeindia: { name: 'TradeIndia', home: 'https://www.tradeindia.com', searchPath: '/search.html?search=' },
  globalsources: { name: 'GlobalSources', home: 'https://www.globalsources.com', searchPath: '/search?q=' },
  dhgate: { name: 'DHgate', home: 'https://www.dhgate.com', searchPath: '/wholesale/search.do?searchkey=' },
  walmart: { name: 'Walmart', home: 'https://www.walmart.com', searchPath: '/search?q=' },
  etsy: { name: 'Etsy', home: 'https://www.etsy.com', searchPath: '/search?q=' }
};

function detectSite(command) {
  const t = String(command || '').toLowerCase();
  if (/\balibab\w*\b/.test(t)) {
    return { id: 'alibaba', ...KNOWN_SITES.alibaba };
  }
  for (const [key, meta] of Object.entries(KNOWN_SITES)) {
    if (t.includes(key.replace(/-/g, ' ')) || t.includes(key)) {
      return { id: key.replace(/\s+/g, '-'), ...meta };
    }
  }
  const domain = t.match(/\b([a-z0-9][-a-z0-9]*\.(?:com|in|org|net))\b/i);
  if (domain) {
    const host = domain[1];
    return {
      id: host.replace(/\./g, '-'),
      name: host,
      home: `https://${host}`,
      searchPath: null
    };
  }
  return { id: 'generic', name: 'website', home: 'https://www.google.com', searchPath: null };
}

function extractSearchQuery(command) {
  const t = String(command || '');
  const stripNoise =
    /\b(workflow|rpa|login|signup|sign\s*up|chat|communicat|collect\s+email|send\s+quotation|quotation|rfq|supplier|seller|website|chrome|alibaba|indiamart|amazon|flipkart|ebay|on|in|and|for|the)\b/gi;
  const patterns = [
    /\bsearch(?:\s+for)?\s+(.+?)(?:\s+on\s+|\s+in\s+|\s+and\s+(?:chat|collect|send|login)|$)/i,
    /\bfind\s+(.+?)(?:\s+supplier|\s+seller|\s+on\s+|\s+in\s+|$)/i,
    /\b(?:seller|supplier|product)\s+(?:for|of)\s+(.+?)(?:\s+and\s+|$)/i
  ];
  for (const p of patterns) {
    const m = t.match(p);
    if (m && m[1]) {
      let q = m[1].replace(stripNoise, ' ').replace(/\s+/g, ' ').trim();
      if (q.length >= 3) return q;
    }
  }
  const product = t.match(
    /\b(water\s*bottles?|pet\s*bottles?|bottles?|packaging|electronics|phones?|laptops?)\b/i
  );
  if (product) return product[1];
  return 'suppliers';
}

function buildSearchUrl(site, query) {
  const q = encodeURIComponent(query.trim() || 'suppliers');
  if (site.searchPath) {
    const base = site.home.replace(/\/$/, '');
    if (site.searchPath.startsWith('http')) return `${site.searchPath}${q}`;
    return `${base}${site.searchPath}${q}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(`site:${new URL(site.home).host} ${query}`)}`;
}

function isWebsiteWorkflowIntent(command) {
  const t = String(command || '').toLowerCase();
  if (t.length < 12) return false;

  try {
    const { parseVoiceCredentials, hasVoiceCredentials } = require('./voice-credentials');
    const creds = parseVoiceCredentials(command);
    if (
      hasVoiceCredentials(creds) &&
      /\b(alibab\w*|indiamart|made.in.china|amazon|flipkart|ebay|website|login|signup|sign\s*up|search|workflow|open\s+\w+\s+to)\b/i.test(t)
    ) {
      return true;
    }
  } catch (_) {}
  const hasWorkflow =
    /\b(workflow|rpa|full\s+process|complete\s+process|end\s+to\s+end)\b/i.test(t) ||
    /\b(login|signup|sign\s*up).*\b(search|chat|quotation|email)\b/i.test(t) ||
    /\b(search|chat|communicat).*\b(quotation|email|collect)\b/i.test(t) ||
    /\b(collect\s+email|send\s+quotation).*\b(supplier|seller|alibaba|website)\b/i.test(t);
  const hasSite =
    /\b(alibab\w*|indiamart|made.in.china|amazon|flipkart|ebay|website|\.com)\b/i.test(t);
  const hasAction =
    /\b(login|signup|sign\s*up|search|chat|communicat|quotation|rfq|supplier|seller|sourcing)\b/i.test(t);
  return hasWorkflow || (hasSite && hasAction && /\b(and|then)\b/i.test(t));
}

/** New account flow (voice says signup, not register). */
function isNewUserAuthMode(authMode) {
  return authMode === 'signup' || authMode === 'register';
}

/**
 * Voice intent: new user (signup) vs existing user (login only).
 * @returns {'signup'|'login'|'auto'}
 */
function detectAuthModeFromCommand(command) {
  const t = String(command || '').toLowerCase();
  const wantsSignup =
    /\bsign\s*up\s+(?:and\s+)?(?:login|log\s*in|sign\s*in)\b/i.test(t) ||
    /\bsignup\s+(?:and\s+)?(?:login|log\s*in|sign\s*in)\b/i.test(t) ||
    /\b(?:sign\s*up|signup|create\s+(?:an?\s+)?account|new\s+user|first\s+time)\b/i.test(t);
  const wantsLogin = /\b(?:login|log\s*in|sign\s*in|existing\s+user|already\s+registered)\b/i.test(t);

  if (wantsSignup) return 'signup';
  if (wantsLogin) return 'login';
  return 'auto';
}

/** Prefer explicit voice phrase over saved session / plan defaults. */
function resolveAuthMode(command, fallback = 'auto') {
  const mode = detectAuthModeFromCommand(command);
  return mode === 'auto' ? fallback : mode;
}

function authModeDescription(authMode) {
  if (isNewUserAuthMode(authMode)) {
    return 'New user: RPA signup → auto login → your task (OTP manual if shown)';
  }
  if (authMode === 'login') {
    return 'Existing user: RPA login only → your task (OTP manual if shown)';
  }
  return 'Auto: signup if new, otherwise login → your task';
}

function buildWebsiteWorkflowPlan(command) {
  const site = detectSite(command);
  const query = extractSearchQuery(command);
  const searchUrl = buildSearchUrl(site, query);
  const homeUrl = site.home;
  const authMode = detectAuthModeFromCommand(command);
  const authSteps = isNewUserAuthMode(authMode)
    ? 'signup → login'
    : authMode === 'login'
      ? 'login'
      : 'login or signup';

  const taskerVars = {
    site: site.id,
    site_name: site.name,
    site_url: homeUrl,
    search_url: searchUrl,
    query,
    command: 'website_workflow',
    workflow: 'open_login_search_chat_email_quotation'
  };

  const steps = [
    { type: 'open_chrome', url: homeUrl, label: `Open ${site.name} in Chrome` },
    { type: 'wait', ms: 3500 },
    { type: 'login_or_register', mode: authMode, app: 'chrome', package: 'com.android.chrome' },
    { type: 'wait', ms: 5000 },
    { type: 'open_url', url: searchUrl, app: 'chrome', label: `Search ${query} on ${site.name}` },
    { type: 'wait', ms: 4000 },
    {
      type: 'tasker',
      task: 'Jarvis_Website_Workflow',
      vars: {
        ...taskerVars,
        step: 'search_and_open_seller'
      }
    },
    { type: 'wait', ms: 6000 },
    {
      type: 'tasker',
      task: 'Jarvis_Website_Workflow',
      vars: {
        ...taskerVars,
        step: 'open_chat_and_message',
        message: 'Hello, we are interested in your products. Please share your best quotation.'
      }
    },
    { type: 'wait', ms: 5000 },
    {
      type: 'tasker',
      task: 'Jarvis_Website_Workflow',
      vars: {
        ...taskerVars,
        step: 'collect_email'
      }
    },
    { type: 'server_enrich_profile', optional: true },
    { type: 'server_send_quotation', optional: true }
  ];

  return {
    summary: `${site.name} RPA: ${authSteps} → search "${query}" → chat → collect email → send quotation`,
    authMode,
    authModeDescription: authModeDescription(authMode),
    site: site.id,
    siteName: site.name,
    homeUrl,
    searchUrl,
    query,
    taskerVars,
    steps,
    notes: [
      'Uses Chrome + JARVIS Accessibility (login/register) + Tasker Jarvis_Website_Workflow for UI.',
      'OTP/captcha must be completed manually on screen.',
      'Quotation email sent via server SMTP when seller email is found.',
      'UiPath on PC can call the same /api/jarvis/website-workflow plan.'
    ]
  };
}

module.exports = {
  KNOWN_SITES,
  detectSite,
  extractSearchQuery,
  buildSearchUrl,
  isWebsiteWorkflowIntent,
  detectAuthModeFromCommand,
  isNewUserAuthMode,
  resolveAuthMode,
  authModeDescription,
  buildWebsiteWorkflowPlan
};
