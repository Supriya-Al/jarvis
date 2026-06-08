// Load .env; then fill any empty search/Gemini vars from file (blank OS env vars won't block .env).
require('dotenv').config({ path: require('path').join(__dirname, '.env'), override: false });
const { hydrateSearchEnvFromDotenv, getGoogleSearchConfig } = require('./lib/search-env');
hydrateSearchEnvFromDotenv();

const express = require('express');
const session = require('express-session');
const cors = require('cors');
const axios = require('axios');
const { google } = require('googleapis');
const path = require('path');
const fs = require('fs');
const { EdgeTTS } = require('node-edge-tts');

const app = express();

/** Render health check — must respond fast (before heavy boot work). */
app.get('/health', (req, res) => {
  res.status(200).type('text/plain').send('ok');
});

/** Read Gemini key from env; strip quotes/whitespace users paste in Render dashboard. */
function getGeminiApiKey() {
  const raw = process.env.GEMINI_API_KEY || '';
  let k = String(raw).trim();
  if (
    (k.startsWith('"') && k.endsWith('"')) ||
    (k.startsWith("'") && k.endsWith("'"))
  ) {
    k = k.slice(1, -1).trim();
  }
  return k;
}

// ─────────────────────────────────────────────
// ENV CHECK
// ─────────────────────────────────────────────

const geminiKey = getGeminiApiKey();
console.log('\n========== ENV CHECK ==========');
if (geminiKey) {
  console.log('GEMINI_API_KEY: FOUND', `(length ${geminiKey.length})`);
} else {
  const defined = typeof process.env.GEMINI_API_KEY === 'string';
  console.log(
    'GEMINI_API_KEY: MISSING',
    defined
      ? '(variable exists but value is empty — paste key at https://aistudio.google.com/apikey, then Save rebuild and deploy on Render)'
      : '(not in environment — add GEMINI_API_KEY on Render → Environment)'
  );
}
console.log(
  'GEMINI_MODEL:',
  (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim()
);
console.log('GOOGLE_CLIENT_ID:', process.env.GOOGLE_CLIENT_ID ? 'FOUND' : 'MISSING');
console.log('GOOGLE_CLIENT_SECRET:', process.env.GOOGLE_CLIENT_SECRET ? 'FOUND' : 'MISSING');
console.log('GOOGLE_REDIRECT_URI:', process.env.GOOGLE_REDIRECT_URI || '(auto from RENDER_EXTERNAL_URL or localhost)');
console.log('GOOGLE_TOKEN_JSON (Render):', (process.env.GOOGLE_TOKEN_JSON || '').trim() ? 'SET' : 'not set');
console.log('RENDER:', process.env.RENDER ? 'yes — persist Google token via GOOGLE_TOKEN_JSON env' : 'no');
console.log('JARVIS_TIMEZONE:', process.env.JARVIS_TIMEZONE || '(auto: Asia/Kolkata if host is UTC, else system TZ)');
const searchCfgBoot = getGoogleSearchConfig();
const serpCfgBoot = require('./lib/serpapi-search').getSerpApiConfig();
console.log(
  'GOOGLE_SEARCH (optional CSE):',
  searchCfgBoot.configured
    ? `SET (cx ${searchCfgBoot.cx.slice(0, 6)}…) — RFQ also uses SerpAPI / Gemini / DuckDuckGo`
    : 'not set — RFQ uses SERPAPI_KEY and/or GEMINI_API_KEY (no Custom Search API needed)'
);
console.log(
  'SERPAPI (Google Search):',
  serpCfgBoot.configured ? 'SET — RFQ supplier discovery' : 'not set — add SERPAPI_KEY on Render'
);
console.log('NOTE: If Google contact lookup fails, sign out and visit /auth/google again (contacts.other.readonly scope).');
console.log(
  'GEMINI CLOUD STT (voice):',
  geminiKey ? 'AVAILABLE — uses same GEMINI_API_KEY' : 'OFF — set GEMINI_API_KEY'
);
const rfqSmtp = (process.env.RFQ_SMTP_USER || process.env.RFQ_FROM_EMAIL || '').trim();
console.log(
  'RFQ SMTP (supplier emails):',
  rfqSmtp && (process.env.RFQ_SMTP_PASS || '').trim()
    ? `CONFIGURED (${rfqSmtp})`
    : 'OFF — set RFQ_SMTP_USER + RFQ_SMTP_PASS (Gmail App Password)'
);
const {
  whatsappReady: waReady,
  webEnabled: waWeb,
  getWhatsAppStatus,
  startWhatsAppWebIfEnabled
} = require('./lib/whatsapp-send');
const { isOnRender, renderWaMeMode, getPublicBaseUrl } = require('./lib/whatsapp-send');
if (process.env.RENDER) {
  if (waReady()) {
    console.log('RFQ WhatsApp (Render): Twilio configured — auto-send enabled');
  } else {
    console.log(
      'RFQ WhatsApp (Render): wa.me link mode (FREE) — RFQ returns tap-to-send links on your phone'
    );
    console.log('   Optional auto-send: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_WHATSAPP_FROM');
  }
} else if (waWeb()) {
  console.log(`RFQ WhatsApp (FREE): WHATSAPP_WEB=1 — open ${getPublicBaseUrl()}/whatsapp to scan QR`);
  startWhatsAppWebIfEnabled();
} else if (waReady()) {
  console.log('RFQ WhatsApp: Twilio configured');
} else {
  console.log(
    'RFQ WhatsApp: OFF — LOCAL FREE: WHATSAPP_WEB=1 + /whatsapp | RENDER: Twilio or wa.me links'
  );
}
if (renderWaMeMode()) {
  console.log('   (WHATSAPP_WEB is disabled on Render — this is expected)');
}
const waSafety = require('./lib/whatsapp-safety');
console.log(
  'RFQ WhatsApp verification:',
  waSafety.phoneFallbackEnabled()
    ? 'try-phone — confirm listing before Send; set RFQ_WHATSAPP_TRY_PHONE=0 for verified-only'
    : 'verified-only — wa.me only from WhatsApp button on supplier page (Render default)'
);
console.log('RFQ UI: /rfq');
{
  const { rfqModeLabel } = require('./lib/rfq-mode');
  const mode = rfqModeLabel();
  console.log(
    'RFQ discovery mode:',
    mode,
    mode === 'full'
      ? '(RFQ_FULL=1 or Render default — Gemini + email hunts)'
      : '(set RFQ_FULL=1 or deploy on Render for full mode)'
  );
}
{
  const { searchWebItemsWithPlatformFallback, getLastSearchProvider } = require('./lib/rfq-search');
  searchWebItemsWithPlatformFallback('water bottle supplier test', { product: 'water bottles' }, 5)
    .then((items) => {
      if (items.length) {
        console.log(`✅ RFQ search OK (provider: ${getLastSearchProvider()}, ${items.length} hits)`);
      } else {
        console.log('⚠️  RFQ search test: 0 results');
      }
    })
    .catch((e) => console.log('⚠️  RFQ search test:', e.message));
}
console.log('===============================\n');

// ─────────────────────────────────────────────
// MIDDLEWARE
// ─────────────────────────────────────────────

app.use(express.json({ limit: '10mb' }));
app.use(cors());
app.use(express.static(path.join(__dirname, 'public')));

app.use(session({
  secret: process.env.SESSION_SECRET || 'jarvis-secret',
  resave: false,
  saveUninitialized: true
}));

// ─────────────────────────────────────────────
// TOKEN STORAGE (local file + Render env / persistent disk)
// Render: disk is wiped on deploy — set GOOGLE_TOKEN_JSON in Render Environment,
//   or mount a persistent disk and set GOOGLE_TOKEN_PATH=/data/token.json
// ─────────────────────────────────────────────

function resolveTokenPath() {
  const custom = (process.env.GOOGLE_TOKEN_PATH || '').trim();
  if (custom) return custom;
  if (process.env.RENDER && fs.existsSync('/data')) {
    return '/data/token.json';
  }
  return path.join(__dirname, 'token.json');
}

const TOKEN_PATH = resolveTokenPath();
let cachedOAuthTokens = null;

function getRedirectUri() {
  const explicit = (process.env.GOOGLE_REDIRECT_URI || '').trim();
  if (explicit) return explicit;
  const renderUrl = (process.env.RENDER_EXTERNAL_URL || process.env.RENDER_URL || '').trim();
  if (renderUrl) return renderUrl.replace(/\/$/, '') + '/auth/callback';
  return 'http://localhost:3000/auth/callback';
}

function parseTokenJson(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch (e) {
    console.error('[auth] Invalid GOOGLE_TOKEN_JSON:', e.message);
    return null;
  }
}

function readTokenFile() {
  if (!fs.existsSync(TOKEN_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8'));
  } catch (e) {
    console.error('[auth] Could not read', TOKEN_PATH, e.message);
    return null;
  }
}

/** Prefer newer OAuth file token (mobile sign-in) over stale GOOGLE_TOKEN_JSON env. */
function fileTokenPreferred(fileTok, envTok) {
  if (!fileTok?.refresh_token) return false;
  if (!envTok?.refresh_token) return true;
  const fe = Number(fileTok.expiry_date) || 0;
  const ee = Number(envTok.expiry_date) || 0;
  return fe >= ee;
}

function readStoredTokens() {
  if (cachedOAuthTokens) return cachedOAuthTokens;

  const fromEnv = parseTokenJson(process.env.GOOGLE_TOKEN_JSON || '');
  const fromFile = readTokenFile();

  if (fileTokenPreferred(fromFile, fromEnv)) {
    cachedOAuthTokens = fromFile;
    return fromFile;
  }

  if (fromEnv?.access_token || fromEnv?.refresh_token) {
    cachedOAuthTokens = fromEnv;
    return fromEnv;
  }

  if (fromFile?.access_token || fromFile?.refresh_token) {
    cachedOAuthTokens = fromFile;
    return fromFile;
  }

  const refreshOnly = (process.env.GOOGLE_REFRESH_TOKEN || '').trim();
  if (refreshOnly) {
    cachedOAuthTokens = { refresh_token: refreshOnly };
    return cachedOAuthTokens;
  }
  return null;
}

function persistTokens(tokens) {
  cachedOAuthTokens = tokens;
  try {
    const dir = path.dirname(TOKEN_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(TOKEN_PATH, JSON.stringify(tokens, null, 2), 'utf8');
    console.log('[auth] Token saved to', TOKEN_PATH);
  } catch (e) {
    console.warn('[auth] Could not write token file (ephemeral disk?):', e.message);
  }
  if (process.env.RENDER && !process.env.GOOGLE_TOKEN_JSON) {
    console.warn(
      '[auth] RENDER: Copy the token JSON from /auth/setup-render (after OAuth) into ' +
        'Render Environment variable GOOGLE_TOKEN_JSON so auth survives redeploys.'
    );
  }
}

function tokenSourceLabel() {
  if (process.env.GOOGLE_TOKEN_JSON) return 'env:GOOGLE_TOKEN_JSON';
  if (process.env.GOOGLE_REFRESH_TOKEN) return 'env:GOOGLE_REFRESH_TOKEN';
  if (fs.existsSync(TOKEN_PATH)) return 'file:' + TOKEN_PATH;
  return 'none';
}

// ─────────────────────────────────────────────
// GOOGLE SCOPES
// ─────────────────────────────────────────────

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/contacts.readonly',
  'https://www.googleapis.com/auth/contacts.other.readonly',
  'https://www.googleapis.com/auth/spreadsheets'
];

// ─────────────────────────────────────────────
// OAUTH CLIENT
// ─────────────────────────────────────────────

function getOAuthClient() {
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    getRedirectUri()
  );
}

const oauth2Client = getOAuthClient();

// ─────────────────────────────────────────────
// AUTH HELPERS
// ─────────────────────────────────────────────

function isTokenExpired(token) {
  if (!token?.expiry_date) return false;
  return Date.now() >= token.expiry_date - 60_000;
}

/** Load token.json, refresh if expired, persist updated tokens. */
async function ensureGoogleAuth() {
  try {
    const token = readStoredTokens();
    if (!token) return null;

    oauth2Client.setCredentials(token);

    const needsRefresh =
      isTokenExpired(token) ||
      (!token.access_token && token.refresh_token);

    if (needsRefresh && token.refresh_token) {
      console.log('[auth] Access token expired — refreshing…');
      const { credentials } = await oauth2Client.refreshAccessToken();
      const merged = { ...token, ...credentials };
      oauth2Client.setCredentials(merged);
      persistTokens(merged);
      console.log('[auth] Token refreshed OK');
    } else if (needsRefresh && !token.refresh_token) {
      console.warn('[auth] Token expired and no refresh_token — re-authenticate via /auth/google');
      return null;
    }

    if (!oauth2Client.credentials?.access_token) {
      console.warn('[auth] No access_token in credentials');
      return null;
    }

    return oauth2Client;
  } catch (e) {
    console.error('Auth error:', e.message);
    if (e.response?.data) {
      console.error('Auth API detail:', JSON.stringify(e.response.data).slice(0, 400));
    }
    return null;
  }
}

function getAuthedClient() {
  try {
    const token = readStoredTokens();
    if (!token?.access_token && !token?.refresh_token) return null;
    oauth2Client.setCredentials(token);
    return oauth2Client;
  } catch (e) {
    console.error('Auth error:', e.message);
    return null;
  }
}

function googleAuthRequiredMessage(replyLang) {
  return replyLang === 'ta'
    ? 'Google இணைப்பு இல்லை அல்லது காலாவதியானது. மேலே உள்ள AUTHENTICATE பொத்தானை அழுத்தி Gmail அனுமதியை மீண்டும் கொடுக்கவும்.'
    : 'Google is not connected or your session expired. Click AUTHENTICATE at the top, complete Google sign-in, then try sending again.';
}

app.get('/auth/status', async (req, res) => {
  try {
    const hasStored = !!(readStoredTokens());
    if (!hasStored) {
      return res.json({
        authed: false,
        reason: 'no_token',
        tokenSource: tokenSourceLabel(),
        redirectUri: getRedirectUri(),
        onRender: !!process.env.RENDER
      });
    }
    const auth = await ensureGoogleAuth();
    res.json({
      authed: !!auth,
      reason: auth ? 'ok' : 'expired_or_invalid',
      tokenSource: tokenSourceLabel(),
      tokenPath: TOKEN_PATH,
      redirectUri: getRedirectUri(),
      onRender: !!process.env.RENDER
    });
  } catch (e) {
    res.json({ authed: false, reason: 'error', message: e.message });
  }
});

// ─────────────────────────────────────────────
// GOOGLE AUTH ROUTES
// ─────────────────────────────────────────────

app.get('/auth/google', (req, res) => {
  const mobile = req.query.mobile === '1' || req.query.mobile === 'true';
  const url = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: SCOPES,
    state: mobile ? 'jarvis_mobile' : undefined
  });
  res.redirect(url);
});

app.get('/auth/callback', async (req, res) => {
  try {
    const code = req.query.code;
    if (!code) {
      return res.status(400).send('Missing OAuth code. Start again from /auth/google');
    }
    const { tokens } = await oauth2Client.getToken(code);
    oauth2Client.setCredentials(tokens);
    persistTokens(tokens);
    cachedOAuthTokens = tokens;
    console.log('[auth] OAuth complete — source:', tokenSourceLabel());

    const mobileDone = req.query.state === 'jarvis_mobile';
    if (mobileDone) {
      const json = JSON.stringify(tokens);
      const escaped = json.replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
      const renderNote = process.env.RENDER
        ? '<p class="ok">On Render: also paste this JSON into <strong>GOOGLE_TOKEN_JSON</strong> so auth survives redeploy.</p>'
        : '';
      return res.send(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>JARVIS — Signed in</title>
<meta http-equiv="refresh" content="2;url=jarvis://auth/success">
<style>body{font-family:system-ui;background:#0a1520;color:#b8eaf8;padding:24px;text-align:center}
h1{color:#00d4ff}a.btn{display:inline-block;margin-top:16px;padding:12px 20px;background:#00d4ff22;border:1px solid #00d4ff;color:#00d4ff;text-decoration:none;border-radius:6px}
.ok{color:#0f8;font-size:13px;margin-top:12px}</style></head><body>
<h1>Google connected</h1>
<p>Returning to JARVIS app…</p>
<a class="btn" href="jarvis://auth/success">Open JARVIS app</a>
${renderNote}
<textarea readonly id="tok" style="display:none">${escaped}</textarea>
</body></html>`);
    }

    if (process.env.RENDER) {
      const json = JSON.stringify(tokens);
      const escaped = json.replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
      return res.send(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>JARVIS — Save Google token</title>
<style>body{font-family:system-ui;background:#0a1520;color:#b8eaf8;padding:24px;max-width:720px;margin:0 auto}
h1{color:#00d4ff;font-size:1.2rem}textarea{width:100%;height:180px;background:#001828;color:#b8eaf8;border:1px solid #00d4ff44;padding:12px;font-size:11px}
ol{line-height:1.8}.ok{color:#0f8}a.btn{display:inline-block;margin-top:16px;padding:12px 20px;background:#00d4ff22;border:1px solid #00d4ff;color:#00d4ff;text-decoration:none;border-radius:6px}
</style></head><body>
<h1>Google connected on Render</h1>
<p>Render deletes <code>token.json</code> on every deploy. <strong>Copy the JSON below</strong> into your Render service:</p>
<ol>
<li>Render Dashboard → your Web Service → <strong>Environment</strong></li>
<li>Add variable: <strong>GOOGLE_TOKEN_JSON</strong></li>
<li>Paste the entire JSON (one line is fine)</li>
<li>Save → <strong>Manual Deploy</strong> (or wait for redeploy)</li>
</ol>
<textarea readonly id="tok">${escaped}</textarea>
<p><button onclick="navigator.clipboard.writeText(document.getElementById('tok').value)">Copy JSON</button></p>
<p class="ok">Until you add GOOGLE_TOKEN_JSON, auth works only until the next restart.</p>
<a class="btn" href="/?authed=1">Continue to J.A.R.V.I.S. →</a>
</body></html>`);
    }
    return res.redirect('/?authed=1');
  } catch (err) {
    console.error('OAuth error:', err.message);
    const hint = getRedirectUri();
    return res.status(500).send(
      `OAuth failed: ${err.message}\n\nCheck GOOGLE_REDIRECT_URI matches Google Cloud Console exactly:\n${hint}`
    );
  }
});

// ─────────────────────────────────────────────
// GOOGLE SERVICES
// ─────────────────────────────────────────────

function getGmail(auth) {
  return google.gmail({ version: 'v1', auth });
}

function getCalendar(auth) {
  return google.calendar({ version: 'v3', auth });
}

// ─────────────────────────────────────────────
// LANGUAGE STATE
// ─────────────────────────────────────────────

let currentLanguage = 'en';

function detectLanguageSwitch(message) {
  const tamilTriggers = /speak in tamil|switch to tamil|tamil mode|தமிழில் பேசு|talk in tamil/i;
  const englishTriggers = /speak in english|switch to english|english mode|back to english|talk in english/i;
  if (tamilTriggers.test(message)) return 'ta';
  if (englishTriggers.test(message)) return 'en';
  return null;
}

/** Infer reply language from script (Tamil Unicode vs Latin) — used every message */
function detectMessageLanguage(text) {
  const s = String(text || '');
  let tamil = 0;
  let latin = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.codePointAt(i);
    if (c > 0xffff) i++;
    if (c >= 0x0b80 && c <= 0x0bff) tamil++;
    else if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) latin++;
  }
  if (tamil >= 2 && tamil >= latin * 0.2) return 'ta';
  if (tamil >= 1 && latin === 0) return 'ta';
  return 'en';
}

function buildReplyLanguageDirective(replyLang) {
  if (replyLang === 'ta') {
    return (
      'LANGUAGE (mandatory): The user is writing in Tamil. You MUST respond ONLY in Tamil using Tamil script (தமிழ்). ' +
      'Do not use English for the main answer. If you return send_email JSON, put subject and body in Tamil when the user asked in Tamil.'
    );
  }
  return (
    'LANGUAGE (mandatory): The user is writing in English. Respond in clear, professional English.'
  );
}

// ─────────────────────────────────────────────
// GEMINI CLOUD STT (same GEMINI_API_KEY as chat)
// https://aistudio.google.com/apikey
// ─────────────────────────────────────────────

function normalizeAudioMime(mime) {
  const m = String(mime || '').toLowerCase().split(';')[0].trim();
  const ok = new Set(['audio/webm', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/flac', 'audio/aac']);
  if (ok.has(m)) return m;
  if (m.includes('webm')) return 'audio/webm';
  if (m.includes('mp4') || m.includes('m4a')) return 'audio/mp4';
  return 'audio/webm';
}

const voiceEmailNorm = require('./public/voice-email-normalize.js');

const STT_EMAIL_EXTRA = `
EMAIL / ADDRESS RULES (critical for mobile voice):
- When the user says an email: write standard form name@domain.com only.
- Spoken "at" or "at the rate" → @ ; spoken "dot" → . ; keep all digits (e.g. v716, 123).
- Examples: "master v 716 at gmail dot com" → master716@gmail.com
- "john underscore smith at yahoo dot com" → john_smith@yahoo.com
- Never output offensive mis-hearings in the local part; prefer sensible alphanumeric local parts.
- Do not add spaces inside the email.`;

const STT_TRANSCRIBE_PROMPT = `You are a speech-to-text engine. Transcribe the audio verbatim.

Rules:
- Output ONLY the transcript text — no labels, quotes, or commentary.
- English and Tamil: transcribe in the language(s) actually spoken.
- Email addresses: use name@domain.com (spoken "at" → @, "dot" → .). Keep digits in addresses.
- Do not invent words. If a fragment is unintelligible, write [unclear].`;

async function transcribeAudioWithGemini(audioBase64, mimeType, langHint, opts = {}) {
  const key = getGeminiApiKey();
  if (!key) return { error: 'GEMINI_API_KEY not configured' };

  const preferred = (process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim();
  const models = geminiModelsToTry(preferred);
  const mime = normalizeAudioMime(mimeType);
  const lang = String(langHint || 'en-IN').trim();
  const emailHint = opts.emailHint !== false;
  const userPart =
    STT_TRANSCRIBE_PROMPT +
    (emailHint ? STT_EMAIL_EXTRA : '') +
    `\n\nBCP-47 language hint for the speaker: ${lang}`;

  const payload = {
    contents: [{
      role: 'user',
      parts: [
        { inlineData: { mimeType: mime, data: audioBase64 } },
        { text: userPart }
      ]
    }],
    generationConfig: { temperature: 0.15, maxOutputTokens: 1024 }
  };

  for (let mi = 0; mi < models.length; mi++) {
    const model = models[mi];
    const url =
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}` +
      ':generateContent?key=' + encodeURIComponent(key);

    try {
      const res = await axios.post(url, payload, {
        headers: { 'Content-Type': 'application/json' },
        validateStatus: () => true
      });

      if (res.status === 401 || res.status === 403) {
        return { error: 'Gemini API key invalid or API disabled' };
      }
      if (isGeminiModelUnavailable(res)) continue;
      if (res.status !== 200) {
        if (mi < models.length - 1) continue;
        return { error: res.data?.error?.message || `HTTP ${res.status}` };
      }

      let text = extractGeminiText(res.data).trim();
      text = text.replace(/^```[\w]*\n?/g, '').replace(/\n?```$/g, '').trim();
      if (!text) {
        if (mi < models.length - 1) continue;
        return { error: 'Empty transcription' };
      }
      const rawTranscript = text;
      const normalized = voiceEmailNorm.normalizeVoiceEmailText(text);
      console.log('[Gemini STT] OK model=', model, '| chars=', normalized.length);
      return { transcript: normalized, rawTranscript, model };
    } catch (e) {
      console.error('[Gemini STT] failed model=', model, e.message);
      if (mi < models.length - 1) continue;
      return { error: e.message };
    }
  }
  return { error: 'No Gemini model available for audio transcription' };
}

app.get('/api/health/ai', (req, res) => {
  const key = getGeminiApiKey();
  res.json({
    gemini: {
      configured: !!key,
      keyLength: key ? key.length : 0,
      model: (process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim()
    }
  });
});

app.get('/api/stt/status', (req, res) => {
  const available = !!getGeminiApiKey();
  res.json({
    available,
    provider: available ? 'gemini' : null,
    hint: available
      ? 'Cloud STT uses your GEMINI_API_KEY (Google AI Studio).'
      : 'Set GEMINI_API_KEY in .env / Render — https://aistudio.google.com/apikey'
  });
});

app.post('/api/stt/transcribe', async (req, res) => {
  try {
    const { audio, mimeType, lang, emailHint } = req.body || {};
    if (!audio || typeof audio !== 'string') {
      return res.status(400).json({ error: 'Missing audio (base64)' });
    }
    if (audio.length > 12_000_000) {
      return res.status(413).json({ error: 'Audio too large — speak shorter (under ~45s)' });
    }
    const result = await transcribeAudioWithGemini(audio, mimeType, lang, { emailHint: emailHint !== false });
    if (result.error) {
      return res.status(502).json({ error: result.error });
    }
    res.json({
      transcript: result.transcript,
      rawTranscript: result.rawTranscript || result.transcript,
      provider: 'gemini',
      model: result.model
    });
  } catch (e) {
    console.error('[stt/transcribe]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─────────────────────────────────────────────
// MOBILE AUTOMATION — Gemini → JSON → Tasker + Intents
// ─────────────────────────────────────────────

const AUTOMATION_SYSTEM_PROMPT = `You convert Android voice commands into a JSON automation plan for JARVIS mobile.

Return ONLY valid JSON (no markdown):
{
  "summary": "short description",
  "actions": [ ... ]
}

Allowed action types:
1. {"type":"open_app","app":"chrome|flipkart|whatsapp|..."} — app alias only
2. {"type":"open_url","url":"https://...","app":"chrome"} — optional app package target
3. {"type":"wait","ms":1500} — pause between steps (500-8000)
4. {"type":"tasker","task":"TASK_NAME","vars":{"query":"...","text":"...","label":"..."}} — UI automation via Tasker+AutoInput

Standard Tasker task names (user creates these with AutoInput plugin):
- Jarvis_Open_URL — vars: url, app (optional)
- Jarvis_AutoInput_Search — vars: query, package (optional)
- Jarvis_AutoInput_Type — vars: text
- Jarvis_AutoInput_Click — vars: label (visible text to tap)
- Jarvis_Run_Sequence — vars: command (full instruction), query, text, label

Rules:
- Simple "open X and go to website Y": use open_app then open_url (no tasker unless search/click/type needed).
- "search for Z in/on app": open_app, open_url if needed, wait, tasker Jarvis_AutoInput_Search with query.
- "click/tap/type": use tasker with appropriate task and vars.
- Use real https URLs (alibaba.com → https://www.alibaba.com).
- Max 12 actions. Prefer intents for open/navigate; Tasker only for UI interaction.`;

app.post('/api/jarvis/automation-plan', async (req, res) => {
  try {
    const command = String(req.body?.command || '').trim();
    if (!command) return res.status(400).json({ error: 'Missing command' });

    const key = getGeminiApiKey();
    if (!key) return res.status(502).json({ error: 'GEMINI_API_KEY not configured' });

    const raw = await callGemini(command, AUTOMATION_SYSTEM_PROMPT, {
      temperature: 0.2,
      maxOutputTokens: 2048
    });

    if (!raw || raw === 'AI service error') {
      return res.status(502).json({ error: 'Gemini automation plan failed' });
    }

    let jsonStr = raw.trim();
    const fence = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fence) jsonStr = fence[1].trim();
    const objMatch = jsonStr.match(/\{[\s\S]*\}/);
    if (objMatch) jsonStr = objMatch[0];

    const plan = JSON.parse(jsonStr);
    if (!Array.isArray(plan.actions)) {
      return res.status(502).json({ error: 'Invalid plan: missing actions array' });
    }

    res.json({
      summary: plan.summary || command,
      actions: plan.actions,
      provider: 'gemini'
    });
  } catch (e) {
    console.error('[automation-plan]', e.message);
    res.status(500).json({ error: e.message });
  }
});

const {
  isWebsiteWorkflowIntent,
  isBrowserAutomationIntent,
  parseNaturalWorkflow,
  buildWebsiteWorkflowPlan,
  detectAuthModeFromCommand,
  isNewUserAuthMode,
  resolveAuthMode,
  authModeDescription
} = require('./lib/website-rpa-workflow');

const {
  parseVoiceCredentials,
  stripCredentialsFromCommand,
  hasVoiceCredentials
} = require('./lib/voice-credentials');
const { saveVoiceSession, loadVoiceSession } = require('./lib/voice-session');
const { spawnWindowsRpa } = require('./lib/spawn-windows-rpa');

app.post('/api/jarvis/detect-workflow', (req, res) => {
  try {
    const message = String(req.body?.message || req.body?.text || '').trim();
    if (!message) return res.status(400).json({ error: 'Missing message' });
    const parsed = parseNaturalWorkflow(message);
    const websiteRpa = isWebsiteWorkflowIntent(message);
    const saved = loadVoiceSession();
    res.json({
      ok: true,
      browserRpa: parsed.browserRpa,
      websiteRpa,
      ...parsed,
      hasSavedCredentials: !!(saved?.credentials?.email && saved?.credentials?.password)
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/jarvis/parse-voice-credentials', (req, res) => {
  try {
    const text = String(req.body?.text || req.body?.command || '').trim();
    if (!text) return res.status(400).json({ error: 'Missing text' });
    const credentials = parseVoiceCredentials(text);
    const command = stripCredentialsFromCommand(text);
    const authMode = detectAuthModeFromCommand(text);
    res.json({
      ok: true,
      credentials,
      command,
      authMode,
      authModeDescription: authModeDescription(authMode),
      hasCredentials: hasVoiceCredentials(credentials)
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/** Phone saves credentials for Windows RPA on same machine (via synced repo / shared folder). */
app.post('/api/jarvis/voice-session', (req, res) => {
  try {
    const text = String(req.body?.command || req.body?.text || '').trim();
    const credentials = {
      ...parseVoiceCredentials(text),
      ...(req.body?.credentials || {})
    };
    const command = stripCredentialsFromCommand(text) || String(req.body?.command || '').trim();
    if (!hasVoiceCredentials(credentials)) {
      return res.status(400).json({
        error: 'Missing email or password in voice',
        hint: 'Say: email supriya@gmail.com first name supriya last name AL password YourPass Alibaba workflow...'
      });
    }
    const authMode = detectAuthModeFromCommand(text || command);
    const session = saveVoiceSession({ command, credentials, authMode });
    res.json({
      ok: true,
      savedAt: session.savedAt,
      command,
      email: credentials.email,
      authMode: session.authMode,
      authModeDescription: authModeDescription(authMode)
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/** Windows RPA pulls credentials saved by phone voice (same JARVIS_PUBLIC_URL). */
app.get('/api/jarvis/voice-session', (req, res) => {
  const session = loadVoiceSession();
  if (!session?.credentials?.email) {
    return res.status(404).json({ error: 'No voice session — speak credentials on phone first' });
  }
  res.json({
    ok: true,
    command: session.command,
    credentials: session.credentials,
    authMode: session.authMode || detectAuthModeFromCommand(session.command),
    savedAt: session.savedAt
  });
});

app.post('/api/jarvis/website-workflow', (req, res) => {
  try {
    const raw = String(req.body?.command || '').trim();
    if (!raw) return res.status(400).json({ error: 'Missing command' });
    const bodyCreds = req.body?.credentials || {};
    const parsed = parseVoiceCredentials(raw);
    const credentials = { ...parsed, ...bodyCreds };
    const command = stripCredentialsFromCommand(raw) || raw;
    if (!isWebsiteWorkflowIntent(command) && !hasVoiceCredentials(credentials)) {
      return res.status(400).json({
        error: 'Not a website RPA workflow command',
        hint: 'Say: Alibaba workflow — login, search water bottles, chat seller, collect email, send quotation'
      });
    }
    const authMode = detectAuthModeFromCommand(raw);
    if (hasVoiceCredentials(credentials)) {
      saveVoiceSession({ command, credentials, authMode });
    }
    const plan = buildWebsiteWorkflowPlan(command);
    res.json({
      ok: true,
      ...plan,
      credentials: hasVoiceCredentials(credentials)
        ? {
            email: credentials.email,
            firstName: credentials.firstName,
            lastName: credentials.lastName,
            password: credentials.password ? '***' : ''
          }
        : null
    });
  } catch (e) {
    console.error('[website-workflow]', e.message);
    res.status(500).json({ error: e.message });
  }
});

const {
  buildUiPathWorkflowPlan,
  isWebsiteWorkflowIntent: isUiPathWorkflowIntent
} = require('./lib/uipath-workflow');
const { createUiPathJob, getUiPathJob, updateUiPathJob } = require('./lib/uipath-jobs');

/** UiPath Studio / Orchestrator: full desktop RPA plan (Chrome, login, chat, email, quotation). */
app.post('/api/jarvis/uipath/plan', (req, res) => {
  try {
    const command = String(req.body?.command || '').trim();
    if (!command) return res.status(400).json({ error: 'Missing command' });
    const parsed = parseVoiceCredentials(command);
    const credentials = { ...parsed, ...(req.body?.credentials || {}) };
    const plan = buildUiPathWorkflowPlan(stripCredentialsFromCommand(command) || command, {
      email: credentials.email || req.body?.email,
      password: credentials.password || req.body?.password,
      firstName: credentials.firstName || req.body?.firstName,
      lastName: credentials.lastName || req.body?.lastName,
      voiceOnly: hasVoiceCredentials(credentials),
      jarvisBaseUrl: req.body?.jarvisBaseUrl || process.env.JARVIS_PUBLIC_URL
    });
    res.json({ ok: true, ...plan });
  } catch (e) {
    console.error('[uipath/plan]', e.message);
    res.status(500).json({ error: e.message });
  }
});

/** Queue job + optional webhook to UiPath Orchestrator (set UIPATH_ORCHESTRATOR_URL in .env). */
app.post('/api/jarvis/uipath/start', async (req, res) => {
  try {
    const command = String(req.body?.command || '').trim();
    if (!command) return res.status(400).json({ error: 'Missing command' });
    if (!isUiPathWorkflowIntent(command)) {
      return res.status(400).json({ error: 'Not a website RPA workflow command' });
    }
    const parsed = parseVoiceCredentials(command);
    const credentials = { ...parsed, ...(req.body?.credentials || {}) };
    const cleanCommand = stripCredentialsFromCommand(command) || command;
    if (hasVoiceCredentials(credentials)) {
      saveVoiceSession({ command: cleanCommand, credentials });
    }
    const plan = buildUiPathWorkflowPlan(cleanCommand, {
      email: credentials.email,
      password: credentials.password,
      firstName: credentials.firstName,
      lastName: credentials.lastName,
      voiceOnly: hasVoiceCredentials(credentials),
      jarvisBaseUrl: process.env.JARVIS_PUBLIC_URL || `${req.protocol}://${req.get('host')}`
    });
    const job = createUiPathJob(cleanCommand, plan, { credentials });

    const orchUrl = (process.env.UIPATH_ORCHESTRATOR_URL || '').trim();
    if (orchUrl) {
      try {
        const axios = require('axios');
        await axios.post(
          orchUrl,
          { jobId: job.id, command, plan: { site: plan.site, homeUrl: plan.homeUrl, searchUrl: plan.searchUrl, query: plan.query } },
          { timeout: 15000 }
        );
        updateUiPathJob(job.id, { status: 'dispatched', stage: 'orchestrator' });
      } catch (e) {
        console.warn('[uipath/start] orchestrator webhook failed:', e.message);
      }
    }

    res.json({
      ok: true,
      jobId: job.id,
      status: job.status,
      message:
        'UiPath job queued. Run your UiPath robot on Windows with this plan, or configure UIPATH_ORCHESTRATOR_URL.',
      planSummary: plan.summary,
      uipathSteps: plan.uipathSteps,
      docs: '/docs/UIPATH_WORKFLOW.md'
    });
  } catch (e) {
    console.error('[uipath/start]', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/jarvis/uipath/status/:id', (req, res) => {
  const job = getUiPathJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  res.json(job);
});

/** UiPath robot reports progress (stage, sellerEmail, profileUrl). */
app.post('/api/jarvis/uipath/status/:id', (req, res) => {
  const job = getUiPathJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  const { status, stage, sellerEmail, profileUrl, error } = req.body || {};
  updateUiPathJob(job.id, {
    ...(status && { status }),
    ...(stage && { stage }),
    ...(sellerEmail && { sellerEmail }),
    ...(profileUrl && { profileUrl }),
    ...(error && { error })
  });
  res.json({ ok: true, job: getUiPathJob(job.id) });
});

// ─────────────────────────────────────────────
// MICROSOFT EDGE TTS — FREE, NO API KEY
// ─────────────────────────────────────────────

app.post('/api/tts/speak', async (req, res) => {
  try {
    const { text, lang } = req.body;

    if (!text) {
      return res.status(400).json({
        error: 'No text provided'
      });
    }

    const limited =
      text.length > 500
        ? text.slice(0, 500) + '...'
        : text;

    const activeLang = lang || currentLanguage;

    const voice =
      activeLang === 'ta'
        ? 'ta-IN-PallaviNeural'
        : 'en-US-JennyNeural';

    console.log(`🔊 Edge TTS — voice: ${voice}`);

    // Create temp directory if not exists
    const tempDir = path.join(__dirname, 'temp');

    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir);
    }

    // Unique temp mp3 file
    const outputFile = path.join(
      tempDir,
      `tts-${Date.now()}.mp3`
    );

    // Initialize TTS
    const tts = new EdgeTTS({
      voice,
      pitch: '0Hz',
      rate: '0%',
      volume: '0%'
    });

    // Generate mp3 file
    let success = false;
let lastError = null;

for (let attempt = 1; attempt <= 3; attempt++) {
  try {
    console.log(`🔊 TTS attempt ${attempt}...`);

    await tts.ttsPromise(limited, outputFile);

    success = true;
    break;

  } catch (err) {
    lastError = err;

    console.error(`TTS attempt ${attempt} failed:`, err.message);

    // wait before retry
    await new Promise(r => setTimeout(r, 1500));
  }
}

if (!success) {
  throw lastError;
}

    // Read generated audio
    const audioBuffer = fs.readFileSync(outputFile);

    // Send audio
    res.set({
      'Content-Type': 'audio/mpeg',
      'Content-Length': audioBuffer.length
    });

    res.send(audioBuffer);

    // Cleanup temp file
    fs.unlink(outputFile, () => {});

  } catch (e) {
    console.error('Edge TTS error:', e);

    res.status(500).json({
      error: 'TTS failed',
      details: e.message
    });
  }
});

// ─────────────────────────────────────────────
// LANGUAGE STATUS ROUTE
// ─────────────────────────────────────────────

app.get('/api/language', (req, res) => {
  res.json({ language: currentLanguage });
});

app.post('/api/language', (req, res) => {
  const { lang } = req.body;
  if (lang === 'ta' || lang === 'en') {
    currentLanguage = lang;
    console.log(`🌐 Language switched to: ${lang === 'ta' ? 'Tamil' : 'English'}`);
    res.json({ language: currentLanguage });
  } else {
    res.status(400).json({ error: 'Invalid language. Use "en" or "ta"' });
  }
});

// ─────────────────────────────────────────────
// RECIPIENT RESOLUTION — Contacts, connections, other contacts, Gmail headers
// ─────────────────────────────────────────────

function normalizeContactQuery(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/["'`]/g, ' ')
    .replace(/[^a-z0-9\u0b80-\u0bff\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseEmailFromHeader(value) {
  if (!value) return null;
  const v = String(value).trim();
  const bracket = v.match(/<([^>\s]+@[^>\s]+)>/);
  if (bracket) {
    return {
      email: bracket[1].trim().toLowerCase(),
      display: v.replace(/<[^>]*>/, '').replace(/["']/g, '').replace(/\s+/g, ' ').trim()
    };
  }
  const bare = v.match(/([\w.+-]+@[\w.-]+\.\w{2,})/);
  if (bare) {
    const email = bare[1].toLowerCase();
    const display = v.replace(bare[0], '').replace(/["']/g, '').trim() || email.split('@')[0];
    return { email, display };
  }
  return null;
}

function scoreNameMatch(displayName, queryNorm) {
  const dn = normalizeContactQuery(displayName);
  const qn = normalizeContactQuery(queryNorm);
  if (!dn || !qn) return 0;
  if (dn === qn) return 100;
  if (dn.includes(qn) || qn.includes(dn)) return 88;
  const qTok = qn.split(/\s+/).filter((t) => t.length > 1);
  const dTok = dn.split(/\s+/);
  if (!qTok.length) return 0;
  let hits = 0;
  for (const q of qTok) {
    if (dTok.some((dt) => dt.includes(q) || q.includes(dt))) hits++;
  }
  return (hits / qTok.length) * 72;
}

async function findEmailBySearchContacts(auth, name) {
  const people = google.people({ version: 'v1', auth });
  const queries = [...new Set([name, name.split(/\s+/)[0], name.split(/\s+/).slice(-2).join(' ')].filter(Boolean))];
  for (const q of queries) {
    try {
      const res = await people.people.searchContacts({
        query: q,
        readMask: 'names,emailAddresses',
        pageSize: 10
      });
      const results = res.data.results || [];
      let best = null;
      let bestScore = 0;
      for (const r of results) {
        const emails = r.person?.emailAddresses;
        if (!emails?.length) continue;
        const display = r.person.names?.[0]?.displayName || name;
        const sc = scoreNameMatch(display, name);
        if (sc > bestScore) {
          bestScore = sc;
          best = {
            email: emails[0].value,
            name: display,
            source: 'Google Contacts (search)',
            score: sc
          };
        }
      }
      if (best && bestScore >= 40) return best;
    } catch (e) {
      console.error('searchContacts error:', e.message);
    }
  }
  return null;
}

async function findEmailFromConnectionsList(auth, nameQuery) {
  const people = google.people({ version: 'v1', auth });
  const qn = normalizeContactQuery(nameQuery);
  if (!qn) return null;
  let pageToken;
  let best = null;
  let bestScore = 0;
  for (let page = 0; page < 10; page++) {
    const res = await people.people.connections.list({
      resourceName: 'people/me',
      pageSize: 100,
      personFields: 'names,emailAddresses',
      pageToken: pageToken || undefined,
      sortOrder: 'LAST_MODIFIED_DESCENDING'
    });
    const connections = res.data.connections || [];
    for (const person of connections) {
      const names = person.names || [];
      const display = names.map((n) => n.displayName).filter(Boolean).join(' ') || '';
      const emails = person.emailAddresses;
      if (!emails?.length) continue;
      const sc = scoreNameMatch(display, qn);
      if (sc > bestScore) {
        bestScore = sc;
        best = {
          email: emails[0].value,
          name: display || nameQuery,
          source: 'Google Contacts (saved)'
        };
      }
    }
    pageToken = res.data.nextPageToken;
    if (!pageToken) break;
  }
  return bestScore >= 38 ? best : null;
}

async function findEmailFromOtherContacts(auth, nameQuery) {
  const people = google.people({ version: 'v1', auth });
  const qn = normalizeContactQuery(nameQuery);
  if (!qn) return null;
  let pageToken;
  let best = null;
  let bestScore = 0;
  try {
    for (let page = 0; page < 6; page++) {
      const res = await people.otherContacts.list({
        pageSize: 1000,
        readMask: 'names,emailAddresses',
        pageToken: pageToken || undefined
      });
      const contacts = res.data.otherContacts || [];
      for (const person of contacts) {
        const names = person.names || [];
        const display = names.map((n) => n.displayName).filter(Boolean).join(' ') || '';
        const emails = person.emailAddresses;
        if (!emails?.length) continue;
        const sc = scoreNameMatch(display, qn);
        if (sc > bestScore) {
          bestScore = sc;
          best = {
            email: emails[0].value,
            name: display || nameQuery,
            source: 'Google other contacts'
          };
        }
      }
      pageToken = res.data.nextPageToken;
      if (!pageToken) break;
    }
  } catch (e) {
    console.error('otherContacts error:', e.message);
    return null;
  }
  return bestScore >= 38 ? best : null;
}

async function findEmailByMailboxHeaderScan(auth, nameQuery) {
  const gmail = getGmail(auth);
  const qn = normalizeContactQuery(nameQuery);
  if (!qn) return null;
  const listQueries = ['in:sent', 'in:inbox'];
  let best = null;
  let bestScore = 0;
  for (const gq of listQueries) {
    let listRes;
    try {
      listRes = await gmail.users.messages.list({ userId: 'me', q: gq, maxResults: 25 });
    } catch (e) {
      continue;
    }
    const messages = listRes.data.messages || [];
    for (const m of messages.slice(0, 25)) {
      let full;
      try {
        full = await gmail.users.messages.get({
          userId: 'me',
          id: m.id,
          format: 'metadata',
          metadataHeaders: ['From', 'To', 'Cc']
        });
      } catch (e) {
        continue;
      }
      const headers = full.data.payload.headers || [];
      for (const h of headers) {
        const parsed = parseEmailFromHeader(h.value);
        if (!parsed) continue;
        const sc = scoreNameMatch(parsed.display, qn);
        if (sc > bestScore) {
          bestScore = sc;
          best = {
            email: parsed.email,
            name: parsed.display || parsed.email,
            source: `Gmail (${gq.replace('in:', '')})`
          };
        }
      }
    }
  }
  return bestScore >= 40 ? best : null;
}

function fixCommonEmailTypos(email) {
  let e = String(email || '').toLowerCase().trim();
  const fixes = [
    [/(@|\.)ogmail\.com$/i, '@gmail.com'],
    [/(@|\.)gmial\.com$/i, '@gmail.com'],
    [/(@|\.)gmai\.com$/i, '@gmail.com'],
    [/(@|\.)gamil\.com$/i, '@gmail.com'],
    [/(@|\.)gnail\.com$/i, '@gmail.com'],
    [/(@|\.)yaho\.com$/i, '@yahoo.com'],
    [/(@|\.)hotmial\.com$/i, '@hotmail.com'],
    [/(@|\.)outlok\.com$/i, '@outlook.com']
  ];
  for (const [re, rep] of fixes) e = e.replace(re, rep);
  return e;
}

function normalizeSpokenEmail(raw) {
  let s = String(raw || '').trim();
  const at = s.indexOf('@');
  if (at < 0) return fixCommonEmailTypos(s.replace(/\s+/g, ''));
  const local = s.slice(0, at).replace(/\s+/g, '');
  const domain = s.slice(at + 1).replace(/\s+/g, '');
  return fixCommonEmailTypos(`${local}@${domain}`);
}

function extractEmailFromText(text) {
  return voiceEmailNorm.extractEmailFromText(text) || null;
}

/** Prefer contact name from "send mail to Krishna …" */
function extractNameFromSendMessage(message) {
  const m = String(message || '');
  const patterns = [
    /send\s+(?:an?\s+)?(?:e-?)?mails?\s+to\s+(.+?)(?:\s+subject\s+is\b|\s+subject\b|\s+body\s+is\b|\s+body\b|,|\.|$)/i,
    /(?:e-?)?mail\s+to\s+(.+?)(?:\s+subject\s+is\b|\s+subject\b|\s+body\s+is\b|\s+body\b|,|\.|$)/i,
    /message\s+to\s+(.+?)(?:\s+subject\b|\s+body\b|,|\.|$)/i
  ];
  for (const p of patterns) {
    const hit = m.match(p);
    if (!hit) continue;
    let name = hit[1].trim();
    name = name.replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, '').trim();
    name = name.replace(/\s+/g, ' ').trim();
    if (name && !name.includes('@') && name.length >= 2) return name;
  }
  return null;
}

async function resolveRecipientCandidates(auth, nameOrEmail, opts = {}) {
  const userMessage = opts.userMessage || '';
  const explicitEmail = extractEmailFromText(userMessage) || extractEmailFromText(nameOrEmail);
  if (explicitEmail) {
    const email = fixCommonEmailTypos(explicitEmail);
    const nm = extractNameFromSendMessage(userMessage) || email.split('@')[0];
    return [{ email, name: nm, source: 'address in your message', score: 100 }];
  }

  const raw = String(nameOrEmail || '').trim();
  if (/@/.test(raw)) {
    const email = normalizeSpokenEmail(raw);
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return [{ email, name: extractNameFromSendMessage(userMessage) || email.split('@')[0], source: 'direct', score: 100 }];
    }
  }

  const nameQuery = extractNameFromSendMessage(userMessage) || raw;
  if (!nameQuery || /@/.test(nameQuery)) return [];

  const seen = new Map();
  const add = (hit) => {
    if (!hit?.email) return;
    const key = hit.email.toLowerCase();
    const prev = seen.get(key);
    if (!prev || (hit.score || 0) > (prev.score || 0)) seen.set(key, hit);
  };

  const searchHit = await findEmailBySearchContacts(auth, nameQuery);
  if (searchHit) add({ ...searchHit, score: searchHit.score || 95 });
  const connHit = await findEmailFromConnectionsList(auth, nameQuery);
  if (connHit) add({ ...connHit, score: connHit.score || 80 });
  const otherHit = await findEmailFromOtherContacts(auth, nameQuery);
  if (otherHit) add({ ...otherHit, score: otherHit.score || 75 });
  const mailHit = await findEmailByMailboxHeaderScan(auth, nameQuery);
  if (mailHit) add({ ...mailHit, score: mailHit.score || 70 });

  return [...seen.values()].sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 6);
}

async function resolveRecipient(auth, nameOrEmail, opts = {}) {
  const candidates = await resolveRecipientCandidates(auth, nameOrEmail, opts);
  return candidates[0] || null;
}

// ─────────────────────────────────────────────
// GOOGLE CUSTOM SEARCH — live web snippets (Programmable Search Engine)
// https://programmablesearchengine.google.com/  →  create engine "Search the entire web"
// Enable "Custom Search API" in Google Cloud → create API key → .env:
//   GOOGLE_SEARCH_API_KEY=...
//   GOOGLE_SEARCH_ENGINE_ID=...   (the "cx" value)
// ─────────────────────────────────────────────

async function googleCustomSearch(query, num = 6) {
  const key = (process.env.GOOGLE_SEARCH_API_KEY || '').trim();
  const cx = (process.env.GOOGLE_SEARCH_ENGINE_ID || '').trim();
  if (!key || !cx) return null;
  const q = String(query || '').trim().slice(0, 240);
  if (!q) return null;
  try {
    const { data } = await axios.get('https://www.googleapis.com/customsearch/v1', {
      params: { key, cx, q, num: Math.min(Math.max(num, 1), 10) }
    });
    const items = data.items || [];
    if (!items.length) {
      return '\n\nGOOGLE WEB SEARCH: No indexed results for this query (try rephrasing).';
    }
    let block = '\n\nGOOGLE WEB SEARCH RESULTS (live snippets — synthesize carefully; do not invent beyond what is written here):\n';
    items.forEach((it, i) => {
      const sn = (it.snippet || '').replace(/\s+/g, ' ').trim();
      block += `${i + 1}. ${it.title}\n   LINK: ${it.link}\n   ${sn}\n\n`;
    });
    return block;
  } catch (e) {
    const errMsg = e.response?.data?.error?.message || e.message;
    console.error('Custom Search error:', errMsg);
    return `\n\nGOOGLE WEB SEARCH: Request failed — ${errMsg}`;
  }
}

function isPersonalGoogleOnlyQuery(message) {
  const m = message.trim();
  return /^(read |show |list |open )?my (inbox|emails?|mail)|^summarize my (inbox|emails)|^what'?s? on my calendar|my (calendar|schedule|meetings)\b|^send (an )?email|^compose|latest (from )?my (inbox|mail)/i.test(m);
}

function shouldPrefetchWebSearch(message) {
  if (isPersonalGoogleOnlyQuery(message)) return false;
  const m = message.trim();
  if (/(search (the )?(web|internet)|google (it|this)|look (that )?up online|web search)/i.test(m)) return true;
  if (/latest|breaking|headlines?|current events|world news|live update|news today|செய்தி|தற்போதைய|புதிய தகவல்/i.test(m)) return true;
  if (/current updates?\b|give me (an? )?update|what'?s? new (in|on|with) the world/i.test(m)) return true;
  if (/weather in|stock price of|who won|election|score (for|between|of)/i.test(m)) return true;
  if (/\bwhat happened\b.*\b(today|recently|now)\b|\bwhat'?s? going on\b/i.test(m)) return true;
  if (/\b(tell(\s+me)?\s+about|what is|who is|where is|when was|how (do|does|did)|describe|explain|history of|facts about|information about)\b/i.test(m)) return true;
  if (/\b(about|regarding)\s+[a-z\u0b80-\u0bff]{3,}/i.test(m)) return true;
  return false;
}

function canUseWebSearch() {
  return !!((process.env.GOOGLE_SEARCH_API_KEY || '').trim() && (process.env.GOOGLE_SEARCH_ENGINE_ID || '').trim());
}

function replySuggestsMissingInfo(text) {
  return /don'?t have|do not have|no(t )?(information|data)|not (in the context|provided|available)|cannot (find|answer|provide)|unable to (find|answer|access)|no access to|not aware of|கிடைக்கவில்லை|தகவல் இல்லை|அறிய முடியவில்லை|வழங்க முடியவில்லை/i.test(text);
}

function shouldFallbackWebSearch(message, liveContext) {
  if (!canUseWebSearch()) return false;
  if (liveContext.includes('GOOGLE WEB SEARCH RESULTS')) return false;
  if (isPersonalGoogleOnlyQuery(message)) return false;
  return String(message).trim().length > 2;
}

// ─────────────────────────────────────────────
// GOOGLE GEMINI (Generative Language API)
// Env: GEMINI_API_KEY — https://aistudio.google.com/apikey
// Optional: GEMINI_MODEL (default gemini-2.5-flash). Fallbacks: 2.0-flash, flash-latest.
// ─────────────────────────────────────────────

const { geminiModelsToTry, DEFAULT_GEMINI_MODEL } = require('./lib/gemini-models');

function isGeminiModelUnavailable(res) {
  if (res.status !== 404) return false;
  const msg = String(res.data?.error?.message || '').toLowerCase();
  return (
    res.data?.error?.status === 'NOT_FOUND' ||
    msg.includes('not found') ||
    msg.includes('not available') ||
    msg.includes('no longer available')
  );
}

function extractGeminiText(data) {
  const cand = data?.candidates?.[0];
  if (!cand) return '';
  const parts = cand.content?.parts;
  if (Array.isArray(parts)) {
    return parts.map((p) => p.text || '').join('');
  }
  return '';
}

async function callGemini(message, systemPrompt, opts = {}) {
  const key = getGeminiApiKey();
  if (!key) {
    console.error('GEMINI_API_KEY is missing or empty in environment');
    return 'AI service error';
  }

  const preferred = (process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim();
  const models = geminiModelsToTry(preferred);
  const userText = String(message || '');
  const generationConfig = {
    temperature: opts.temperature != null ? opts.temperature : 0.7,
    maxOutputTokens: opts.maxOutputTokens != null ? opts.maxOutputTokens : 1024
  };

  const payload = {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents: [{ role: 'user', parts: [{ text: userText }] }],
    generationConfig
  };

  const mergedText = `[System instructions]\n${systemPrompt}\n\n[User]\n${userText}`;
  const mergedPayload = {
    contents: [{ role: 'user', parts: [{ text: mergedText }] }],
    generationConfig
  };

  for (let mi = 0; mi < models.length; mi++) {
    const model = models[mi];
    const url =
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}` +
      ':generateContent?key=' + encodeURIComponent(key);

    try {
      let res = await axios.post(url, payload, {
        headers: { 'Content-Type': 'application/json' },
        validateStatus: () => true
      });

      if (res.status === 401 || res.status === 403) {
        console.error('[Gemini] Auth error — check GEMINI_API_KEY:', res.status);
        return 'AI service error';
      }

      if (isGeminiModelUnavailable(res)) {
        continue;
      }

      if (res.status !== 200) {
        const mergedRes = await axios.post(url, mergedPayload, {
          headers: { 'Content-Type': 'application/json' },
          validateStatus: () => true
        });
        res = mergedRes;
      }

      if (isGeminiModelUnavailable(res)) continue;

      if (res.status !== 200) {
        if (mi < models.length - 1) continue;
        return 'AI service error';
      }

      const promptBlock = res.data?.promptFeedback?.blockReason;
      if (promptBlock) return 'I cannot respond to that request, sir.';
      const finish = res.data?.candidates?.[0]?.finishReason;
      if (finish === 'SAFETY') return 'I cannot respond to that request, sir.';

      const text = extractGeminiText(res.data);
      if (!text) {
        if (mi < models.length - 1) continue;
        return 'AI service error';
      }

      console.log('[Gemini] OK — model:', model, '| response length:', text.length);
      return text;
    } catch (e) {
      console.error('[Gemini] Request failed model=', model, '|', e.message);
      if (mi < models.length - 1) continue;
      return 'AI service error';
    }
  }

  console.error('[Gemini] All model fallbacks failed.');
  return 'AI service error';
}

function buildJarvisSystemPrompt(replyLangDirective, liveContext) {
  return `You are J.A.R.V.I.S., Tony Stark's AI assistant. Be concise, intelligent, and slightly formal.

${replyLangDirective}

DATA RULES:
- Gmail and Calendar lines in the context are from the user's Google account — never invent messages or events; quote only what appears there.
- If CURRENT_TIME lines appear at the top, the LOCAL / wall-clock block (with its stated zone, e.g. Asia/Kolkata) is the user's date and time — quote that block exactly. The UTC line is reference only — never answer "current time" using the UTC line alone.
- If GOOGLE WEB SEARCH RESULTS appear, they are live web snippets from Google Search — answer using them, attribute as web/search results, and do not invent facts beyond those snippets. If snippets are insufficient, say so briefly and add what you know from general knowledge.
- If the context contains "GOOGLE WEB SEARCH: Request failed" or "API key not valid" or similar, web search did NOT run — say clearly that live search failed (configuration or API key), and do NOT present generic news as if it came from search results.

GENERAL KNOWLEDGE (important):
- Answer geography, history, culture, science, places (e.g. Thanjavur, Tamil Nadu), celebrities, and "tell me about X" using your training knowledge and any web snippets in context.
- Do NOT refuse general questions by saying you only have access to provided context. The context supplements you; it does not limit general knowledge answers.
- For current events and "latest" news, prefer GOOGLE WEB SEARCH snippets when present; otherwise give a helpful answer and note if information may not be the very latest.

When the user asks to SEND an email (in English, Tamil, or mixed), return ONLY this JSON (no other text) — never ask "Subject, please" in plain text:
{"action":"send_email","to":"CONTACT NAME ONLY (preferred) — e.g. Krishna, Vlog Master, John Smith. Do NOT put email addresses in \"to\" unless the user has no name and only gave an email.","subject":"SUBJECT","body":"BODY","confirmation":"SHORT CONFIRMATION IN THE USER'S LANGUAGE"}

If the user only names a recipient without subject/body, still return send_email JSON: use subject "Message" and body "Hello" (or infer subject/body from anything they said). The user confirms before send.

IMPORTANT — EMAIL RECIPIENT (safe mode):
- PREFER the person's name in "to" (as in Google Contacts / Gmail). The server looks up their email via People API and the user must confirm name + email before anything is sent.
- Do NOT put email addresses in "to" when the user also said a name — put only the name.
- Never invent or guess an email. Never say the email was sent in plain text — only return the JSON; sending happens after user confirmation.

When the user asks to CREATE a calendar event, return ONLY this JSON (no other text):
{"action":"create_event","title":"TITLE","start":"ISO_DATE","end":"ISO_DATE","description":"DESC"}

For all other requests, respond helpfully in plain text. Use Gmail/Calendar context only for personal inbox/calendar questions; for general knowledge, places, and explanations, answer fully from web snippets (if any) and your knowledge.

CURRENT CONTEXT:
${liveContext}`;
}

function buildClockContextLine() {
  const now = new Date();
  const sysTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const explicit = (process.env.JARVIS_TIMEZONE || '').trim();
  // Render / many clouds run Node with TZ=UTC — that is NOT the user's wall clock.
  const isGenericUtc =
    !explicit &&
    (sysTz === 'UTC' || sysTz === 'Etc/UTC' || sysTz === 'GMT' || sysTz === 'Etc/GMT');
  const tz = explicit || (isGenericUtc ? 'Asia/Kolkata' : sysTz);
  const localLong = new Intl.DateTimeFormat('en-IN', {
    timeZone: tz,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
    timeZoneName: 'long'
  }).format(now);
  const local24 = new Intl.DateTimeFormat('sv-SE', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(now);
  const note =
    isGenericUtc && !explicit
      ? '\n(NOTE: Host reports UTC; wall clock above uses Asia/Kolkata. Set JARVIS_TIMEZONE in env for another region.)\n'
      : '';
  return (
    `CURRENT_TIME — LOCAL WALL CLOCK (use this for "what time is it" — zone ${tz}):${note}` +
    `  ${localLong}\n` +
    `  24h form: ${local24.replace(' ', 'T')}\n` +
    `CURRENT_TIME — UTC (reference only, not the user's wall clock): ${now.toISOString()}\n`
  );
}

// ─────────────────────────────────────────────
// JARVIS CHAT
// ─────────────────────────────────────────────

app.post('/api/jarvis/chat', async (req, res) => {
  try {
    const { message, context } = req.body;
    const preview = String(message || '').slice(0, 120).replace(/\s+/g, ' ');

    // ── Detect language switch ──
    const langSwitch = detectLanguageSwitch(message);
    if (langSwitch) {
      currentLanguage = langSwitch;
      const confirmMsg = langSwitch === 'ta'
        ? 'சரி, இனி நான் தமிழில் பேசுகிறேன். என்ன உதவி வேண்டும்?'
        : 'Switched to English mode. How may I assist you, sir?';
      console.log(`🌐 Language switched to: ${langSwitch === 'ta' ? 'Tamil' : 'English'}`);
      return res.json({ reply: confirmMsg, language: langSwitch });
    }

    const replyLang = detectMessageLanguage(message);
    currentLanguage = replyLang;
    console.log('[jarvis/chat]', new Date().toISOString(), '| chars:', (message || '').length, '| replyLang:', replyLang, '| preview:', preview);

    // ── Website RPA (voice credentials → register/login in Chrome, not RFQ, not native app) ──
    const voiceCreds = parseVoiceCredentials(message);
    const websiteCommand = stripCredentialsFromCommand(message) || message;
    const savedSession = loadVoiceSession();
    const sessionCreds = savedSession?.credentials || {};
    // Permanent fallback: use .env credentials if session is empty
    const envCreds = {
      email: (process.env.RPA_LOGIN_EMAIL || '').trim(),
      password: (process.env.RPA_LOGIN_PASSWORD || '').trim()
    };
    const credsOk =
      hasVoiceCredentials(voiceCreds) ||
      hasVoiceCredentials(sessionCreds) ||
      hasVoiceCredentials(envCreds);
    const naturalWorkflow = parseNaturalWorkflow(message);
    const { wantsFullSupplierOutreach } = require('./lib/alibaba-supplier-rpa');
    const browserRpa =
      isBrowserAutomationIntent(message) ||
      isWebsiteWorkflowIntent(message) ||
      wantsFullSupplierOutreach(message);

    if (browserRpa) {
      const mergedCreds = { ...sessionCreds, ...voiceCreds };
      const authMode = resolveAuthMode(message, detectAuthModeFromCommand(message));
      if (credsOk) {
        saveVoiceSession({
          command: websiteCommand || savedSession?.command || message,
          credentials: mergedCreds,
          authMode
        });
      }
      const plan = buildWebsiteWorkflowPlan(websiteCommand || message);
      let rpaSpawn = { ok: false, reason: 'no_credentials' };
      if (credsOk) {
        // If queue poller is active, add to queue and let it handle execution
        // Otherwise spawn directly as before
        try {
          const { appendCommand } = require('./lib/local-queue');
          const isOutreach = wantsFullSupplierOutreach(websiteCommand || message);
          let campaignId = null;
          if (isOutreach) {
            try {
              const conv = require('./lib/conversation-engine');
              conv.ensureConversationDb();
              const camp = conv.createCampaignFromCommand(websiteCommand || message);
              campaignId = camp.id;
            } catch (convErr) {
              console.warn('[conversation] Campaign create failed:', convErr.message);
            }
          }
          const row = appendCommand(websiteCommand || message, 'queued', {
            taskType: isOutreach ? 'outreach_bootstrap' : 'generic',
            campaignId
          });
          rpaSpawn = { ok: true, queued: true, taskType: row.taskType, campaignId: row.campaignId };
        } catch (_) {
          // Fallback to direct spawn if queue fails
          rpaSpawn = spawnWindowsRpa(message);
        }
      }
      console.log(
        '[jarvis/chat] Website RPA — creds:',
        credsOk,
        '| auth:',
        authMode,
        '| spawn:',
        rpaSpawn.ok,
        '|',
        plan.summary
      );

      const modeLine =
        isNewUserAuthMode(authMode)
          ? 'NEW USER mode: Opens Alibaba homepage (Sign in / Join for free), then signup, login, and your search. You only help if OTP, slide captcha, or email verify appears.\n\n'
          : authMode === 'login'
            ? 'EXISTING USER mode: I will log in only (no registration), then search on Alibaba (Chrome RPA).\n\n'
            : '';

      let reply;
      if (!credsOk) {
        reply =
          'I understood: ' +
          naturalWorkflow.summary +
          '\n\n' +
          'Say your Alibaba login once (saved for next time):\n' +
          'email you@gmail.com password YourPass — then repeat:\n' +
          '"Open alibaba search water bottle suppliers and chat for quotation"\n\n' +
          'Or include email and password in the same sentence.';
      } else if (rpaSpawn.ok && rpaSpawn.queued) {
        const jarvisBase = (process.env.JARVIS_PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, '');
        const trackLines =
          rpaSpawn.taskType === 'outreach_bootstrap'
            ? `Track all tasks: ${jarvisBase}/queue\n\n`
            : `Track progress: ${jarvisBase}/queue\n\n`;
        reply =
          modeLine +
          '✅ Command added to queue! Chrome will open automatically within 30 seconds.\n\n' +
          trackLines +
          `Plan: ${plan.summary}`;
      } else if (rpaSpawn.ok) {
        reply =
          modeLine +
          'Opening Chrome for full RPA: login → search → top suppliers → auto chat → collect emails → send quotations. If Alibaba shows slide CAPTCHA, complete it once in Chrome.\n\n' +
          `Plan: ${plan.summary}`;
      } else if (rpaSpawn.reason === 'cooldown') {
        reply = modeLine + 'Chrome RPA is already running — check the browser.\n\n' + `Plan: ${plan.summary}`;
      } else {
        reply =
          modeLine +
          'Credentials saved. Run in PowerShell:\n\n  .\\scripts\\run-windows-rpa.ps1 -Headed -Pause\n\n' +
          `Plan: ${plan.summary}`;
      }

      return res.json({
        reply,
        websiteRpa: true,
        browserRpa: true,
        naturalWorkflow,
        plan,
        authMode,
        authModeDescription: plan.authModeDescription,
        credentialsSaved: credsOk,
        rpaStarted: !!rpaSpawn.ok,
        rpaSpawn,
        language: replyLang
      });
    }

    // ── Supplier RFQ: background job (avoids mobile/Render HTTP timeout) ──
    if (
      isRfqIntent(message) &&
      !hasVoiceCredentials(voiceCreds) &&
      !/\b(workflow|login|signup|sign\s*up|open\s+\w+\s+to)\b/i.test(message)
    ) {
      console.log('[jarvis/chat] RFQ auto pipeline (background job)');
      const { startRfqJob } = require('./rfq/rfq-jobs');
      const jobId = startRfqJob(message, () => runRfqPipelineAuto(message, null));
      const viaWa = /\b(whatsapp|whats\s*app|quotation|quote)\b/i.test(message);
      const onRenderFreeWa =
        !!(process.env.RENDER || process.env.RENDER_EXTERNAL_URL) &&
        !require('./lib/whatsapp-send').whatsappReady();
      return res.json({
        reply: viaWa
          ? onRenderFreeWa
            ? 'Supplier sourcing started, sir. I will find suppliers with WhatsApp numbers and prepare free tap-to-send quotation links for your phone (30–90 seconds).'
            : 'Supplier sourcing started, sir. Finding suppliers and WhatsApp numbers — quotation messages will be sent when ready (30–90 seconds).'
          : 'Supplier sourcing started, sir. Searching Alibaba, Made-in-China, and IndiaMART — emails and WhatsApp where found. About 30–90 seconds.',
        rfqJobId: jobId,
        language: replyLang
      });
    }

    // ── Detect intent (English + Tamil cues) ──
    const isCalendarRead =
      /calendar|schedule|meeting|event|today|week|upcoming/i.test(message) ||
      /நாட்காட்டி|கூட்டம்|நிகழ்வு|அட்டவணை|இன்று|வாரம்/i.test(message);
    const isEmailRead =
      /email|inbox|mail|unread|urgent/i.test(message) ||
      /மின்னஞ்சல்|இன்பாக்ஸ்|அஞ்சல்|படிக்க|பட்டியல்/i.test(message);
    const isSendEmail =
      /send\s+(?:an?\s+)?(?:e-?mail|mail)|compose.*e-?mail|write.*e-?mail|mail\s+to\b/i.test(message) ||
      /மின்னஞ்சல்.*அனுப்ப|அனுப்பு.*மின்னஞ்சல்|கடிதம்.*அனுப்ப|மெயில்.*அனுப்ப|இமெயில்/i.test(message);
    const isCreateEvent =
      /create.*event|schedule.*meeting|add.*calendar/i.test(message) ||
      /நிகழ்வு.*உருவாக்க|கூட்டம்.*சேர்|நாட்காட்டியில்.*சேர்/i.test(message);

    const clockLine = buildClockContextLine();
    let liveContext = clockLine + (context || '');
    let auth = await ensureGoogleAuth();

    // ── Fetch REAL calendar data ──
    if (isCalendarRead && !isCreateEvent && auth) {
      try {
        const calendar = getCalendar(auth);
        const now = new Date();
        const weekLater = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
        const eventsRes = await calendar.events.list({
          calendarId: 'primary',
          timeMin: now.toISOString(),
          timeMax: weekLater.toISOString(),
          maxResults: 10,
          singleEvents: true,
          orderBy: 'startTime'
        });
        const events = eventsRes.data.items || [];
        if (events.length > 0) {
          liveContext += '\n\nREAL GOOGLE CALENDAR EVENTS (next 7 days):\n';
          events.forEach(ev => {
            const start = ev.start.dateTime || ev.start.date;
            const end   = ev.end.dateTime   || ev.end.date;
            liveContext += `- ${ev.summary || 'Untitled'} | START: ${start} | END: ${end} | LOCATION: ${ev.location || 'N/A'} | DESC: ${ev.description || ''}\n`;
          });
        } else {
          liveContext += '\n\nREAL GOOGLE CALENDAR: No upcoming events in the next 7 days.';
        }
      } catch(e) {
        console.error('Calendar fetch error:', e.message);
        liveContext += '\n\nCALENDAR: Could not fetch events — ' + e.message;
      }
    }

    // ── Fetch REAL email data ──
    if (isEmailRead && !isSendEmail && auth) {
      try {
        const gmail = getGmail(auth);
        const listRes = await gmail.users.messages.list({
          userId: 'me',
          maxResults: 10,
          labelIds: ['INBOX']
        });
        const messages = listRes.data.messages || [];
        if (messages.length > 0) {
          liveContext += '\n\nREAL GMAIL INBOX:\n';
          for (const msg of messages.slice(0, 8)) {
            const full = await gmail.users.messages.get({
              userId: 'me',
              id: msg.id,
              format: 'metadata',
              metadataHeaders: ['From', 'Subject', 'Date']
            });
            const headers = full.data.payload.headers;
            const from    = headers.find(h => h.name === 'From')?.value    || 'Unknown';
            const subject = headers.find(h => h.name === 'Subject')?.value || '(no subject)';
            const date    = headers.find(h => h.name === 'Date')?.value    || '';
            const unread  = full.data.labelIds?.includes('UNREAD');
            liveContext += `- FROM: ${from} | SUBJECT: ${subject} | DATE: ${date} | UNREAD: ${unread} | SNIPPET: ${full.data.snippet || ''}\n`;
          }
        }
      } catch(e) {
        console.error('Gmail fetch error:', e.message);
      }
    }

    // ── Live web: prefetch when query clearly needs world/current info ──
    if (shouldPrefetchWebSearch(message) && canUseWebSearch()) {
      const web = await googleCustomSearch(message);
      if (web) liveContext += web;
    }

    // ── System prompt ──
    const replyLangDirective = buildReplyLanguageDirective(replyLang);
    let systemPrompt = buildJarvisSystemPrompt(replyLangDirective, liveContext);

    console.log('[jarvis/chat] invoking Gemini…');
    let aiReply = await callGemini(message, systemPrompt);
    console.log(
      '[jarvis/chat] Gemini finished — reply length:',
      (aiReply || '').length,
      aiReply === 'AI service error' ? '⚠ AI_SERVICE_ERROR' : ''
    );

    // ── If model still has no data, run Google Search once and ask again ──
    if (
      replySuggestsMissingInfo(aiReply) &&
      shouldFallbackWebSearch(message, liveContext) &&
      !/^\s*\{[\s\S]*"action"\s*:/.test(aiReply.trim())
    ) {
      const web = await googleCustomSearch(message);
      if (web) {
        liveContext += web;
        systemPrompt = buildJarvisSystemPrompt(replyLangDirective, liveContext);
        console.log('[jarvis/chat] fallback web search — invoking Gemini again…');
        aiReply = await callGemini(message, systemPrompt);
        console.log('[jarvis/chat] Gemini (2nd) finished — reply length:', (aiReply || '').length);
      }
    }

    // ── Handle action JSON responses ──
    try {
      const jsonStr =
        aiReply.match(/\{[\s\S]*?"action"\s*:\s*"(?:send_email|create_event)"[\s\S]*?\}/)?.[0] ||
        aiReply.replace(/```json/g, '').replace(/```/g, '').trim();
      const parsed = JSON.parse(jsonStr);

      if (parsed.action === 'send_email' || parsed.action === 'create_event') {
        auth = await ensureGoogleAuth();
        if (!auth) {
          return res.json({
            reply: googleAuthRequiredMessage(replyLang),
            language: replyLang,
            needsAuth: true
          });
        }
      }

      // ── SEND EMAIL — resolve name → email, user must confirm (never auto-send here) ──
      if (parsed.action === 'send_email') {
        const candidates = await resolveRecipientCandidates(auth, parsed.to, { userMessage: message });
        const resolved = candidates[0];

        if (!resolved) {
          return res.json({
            reply: replyLang === 'ta'
              ? `"${parsed.to}" பெயருக்கு Google Contacts / Gmail-இல் மின்னஞ்சல் கிடைக்கவில்லை. Contacts-இல் உள்ள பெயரைச் சொல்லுங்கள்.`
              : `I could not find "${parsed.to}" in Google Contacts or your Gmail history. Say the exact name as saved in Contacts (e.g. how it appears in Gmail), sir.`,
            language: replyLang
          });
        }

        const confirmLine = replyLang === 'ta'
          ? `கண்டுபிடித்தது: ${resolved.name} → ${resolved.email} (${resolved.source}). அனுப்புவதற்கு முன் பெயரையும் மின்னஞ்சலையும் உறுதிப்படுத்துங்கள்.`
          : `Found: **${resolved.name}** → ${resolved.email} (via ${resolved.source}). Please confirm the name and email before I send, sir.`;

        return res.json({
          reply: confirmLine,
          language: replyLang,
          pendingEmail: {
            toName: resolved.name,
            toEmail: resolved.email,
            source: resolved.source,
            subject: parsed.subject || '',
            body: parsed.body || '',
            confirmation: parsed.confirmation,
            originalQuery: String(parsed.to || '').trim(),
            candidates: candidates.map((c) => ({
              name: c.name,
              email: c.email,
              source: c.source
            }))
          }
        });
      }

      // ── CREATE CALENDAR EVENT ──
      if (parsed.action === 'create_event') {
        const calendar = getCalendar(auth);
        await calendar.events.insert({
          calendarId: 'primary',
          requestBody: {
            summary: parsed.title,
            description: parsed.description || '',
            start: { dateTime: parsed.start },
            end:   { dateTime: parsed.end }
          }
        });
        return res.json({
          reply: replyLang === 'ta'
            ? `"${parsed.title}" நிகழ்வு வெற்றிகரமாக உருவாக்கப்பட்டது.`
            : `Event "${parsed.title}" created successfully, sir.`,
          language: replyLang
        });
      }

    } catch(e) { /* not JSON — normal text reply */ }

    res.json({ reply: aiReply, language: replyLang });

  } catch (err) {
    console.error('[jarvis/chat] FATAL:', err.message);
    console.error(err.stack);
    res.json({ reply: 'System error, sir.' });
  }
});

// ─────────────────────────────────────────────
// GMAIL API ROUTES
// ─────────────────────────────────────────────

app.get('/api/gmail/inbox', async (req, res) => {
  try {
    const auth = await ensureGoogleAuth();
    if (!auth) return res.status(401).json({ error: 'Not authenticated', needsAuth: true });

    const gmail = getGmail(auth);
    const listRes = await gmail.users.messages.list({
      userId: 'me',
      maxResults: 20,
      labelIds: ['INBOX']
    });

    const messages = listRes.data.messages || [];
    const emails = [];

    for (const msg of messages.slice(0, 15)) {
      const full = await gmail.users.messages.get({
        userId: 'me',
        id: msg.id,
        format: 'metadata',
        metadataHeaders: ['From', 'Subject', 'Date']
      });
      const headers = full.data.payload.headers;
      emails.push({
        id: msg.id,
        from: headers.find(h => h.name === 'From')?.value || 'Unknown',
        subject: headers.find(h => h.name === 'Subject')?.value || '(no subject)',
        date: headers.find(h => h.name === 'Date')?.value || '',
        snippet: full.data.snippet || '',
        unread: full.data.labelIds?.includes('UNREAD') || false
      });
    }

    res.json(emails);
  } catch(e) {
    console.error('Inbox error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/gmail/send', async (req, res) => {
  try {
    const auth = await ensureGoogleAuth();
    if (!auth) return res.status(401).json({ error: 'Not authenticated', needsAuth: true });

    const { to, subject, body } = req.body;
    if (!to || !subject || !body) return res.status(400).json({ error: 'Missing fields' });

    const gmail = getGmail(auth);
    const raw = Buffer.from(
      `To: ${to}\r\nSubject: ${subject}\r\n\r\n${body}`
    ).toString('base64url');

    await gmail.users.messages.send({ userId: 'me', requestBody: { raw } });
    res.json({ success: true });
  } catch(e) {
    console.error('Send error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Preview recipient resolution before user confirms send
app.post('/api/jarvis/resolve-recipient', async (req, res) => {
  try {
    const auth = await ensureGoogleAuth();
    if (!auth) return res.status(401).json({ error: 'Not authenticated', needsAuth: true });
    const to = String(req.body?.to || '').trim();
    const userMessage = String(req.body?.userMessage || '').trim();
    if (!to && !userMessage) return res.status(400).json({ error: 'Missing to' });
    const candidates = await resolveRecipientCandidates(auth, to || extractNameFromSendMessage(userMessage), {
      userMessage
    });
    const resolved = candidates[0];
    if (!resolved) {
      return res.status(404).json({
        error: `No contact found for "${to || extractNameFromSendMessage(userMessage)}". Use the name exactly as in Google Contacts.`
      });
    }
    res.json({ ...resolved, candidates });
  } catch (e) {
    console.error('resolve-recipient error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─────────────────────────────────────────────
// SEND EMAIL FROM CHAT (AI triggered)
// ─────────────────────────────────────────────

app.post('/api/jarvis/send-from-chat', async (req, res) => {
  try {
    const auth = await ensureGoogleAuth();
    if (!auth) return res.status(401).json({ error: 'Not authenticated', needsAuth: true });

    const { to, subject, body, forceEmail, userMessage, recipientName } = req.body;
    const gmail = getGmail(auth);

    let sendToEmail = null;
    let sendToName = recipientName || to;

    if (forceEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(forceEmail).trim())) {
      sendToEmail = fixCommonEmailTypos(String(forceEmail).trim());
      sendToName = recipientName || sendToName || sendToEmail.split('@')[0];
    } else {
      const resolved = await resolveRecipient(auth, to, { userMessage: userMessage || '' });
      if (!resolved) {
        return res.status(404).json({
          error: `Could not find a contact for "${to}". Use the name as saved in Google Contacts.`
        });
      }
      sendToEmail = fixCommonEmailTypos(resolved.email);
      sendToName = resolved.name;
    }

    const raw = Buffer.from(
      `To: ${sendToEmail}\r\nSubject: ${subject}\r\n\r\n${body}`
    ).toString('base64url');

    await gmail.users.messages.send({ userId: 'me', requestBody: { raw } });
    res.json({ success: true, to: sendToEmail, name: sendToName });
  } catch(e) {
    console.error('Send from chat error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─────────────────────────────────────────────
// CALENDAR API ROUTES
// ─────────────────────────────────────────────

app.get('/api/calendar/upcoming', async (req, res) => {
  try {
    const auth = await ensureGoogleAuth();
    if (!auth) return res.status(401).json({ error: 'Not authenticated', needsAuth: true });

    const calendar = getCalendar(auth);
    const now = new Date();
    const weekLater = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    const eventsRes = await calendar.events.list({
      calendarId: 'primary',
      timeMin: now.toISOString(),
      timeMax: weekLater.toISOString(),
      maxResults: 10,
      singleEvents: true,
      orderBy: 'startTime'
    });

    const events = (eventsRes.data.items || []).map(ev => ({
      id: ev.id,
      title: ev.summary || 'Untitled',
      start: ev.start.dateTime || ev.start.date,
      end: ev.end.dateTime || ev.end.date,
      location: ev.location || '',
      description: ev.description || '',
      attendees: (ev.attendees || []).map(a => a.email)
    }));

    res.json(events);
  } catch(e) {
    console.error('Calendar error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─────────────────────────────────────────────
// KEEP RENDER ALIVE (ping every 10 mins)
// ─────────────────────────────────────────────

setInterval(() => {
  const url = process.env.RENDER_URL;
  if (url) {
    axios.get(url).catch(() => {});
    console.log('🔄 Keep-alive ping sent');
  }
}, 10 * 60 * 1000);

// ─────────────────────────────────────────────
// ROOT
// ─────────────────────────────────────────────

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ── Local Command Queue Dashboard ─────────────────────────────────────────────
function escapeQueueHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function taskTypeLabel(taskType) {
  if (taskType === 'supplier_reply') return '💬 Supplier reply';
  if (taskType === 'outreach_bootstrap') return '📤 Initial outreach';
  return '🔍 Search / command';
}

app.get('/queue', (req, res) => {
  const { loadQueue, repairPrematureCompletedRows } = require('./lib/local-queue');
  repairPrematureCompletedRows();
  const rows = loadQueue().filter((r) => r.status !== 'Superseded');
  const statusIcon = { Pending: '⏳', Running: '🔄', Completed: '✅', Failed: '❌' };
  const rowsHtml = rows.length === 0
    ? '<tr><td colspan="9" style="text-align:center;color:#888;padding:20px">No commands yet — send a command via JARVIS chat</td></tr>'
    : [...rows].reverse().map(r => {
        const replyCell = r.replySent
          ? `<div class="reply-sent">${escapeQueueHtml(r.replySent)}</div>`
          : r.outcome === 'skipped' || r.outcome === 'waiting'
            ? `<div class="reply-wait"><span class="muted">No reply sent</span>${r.skipReason ? `<br><span class="muted">${escapeQueueHtml(r.skipReason)}</span>` : ''}</div>`
            : r.outcome === 'deal_closed'
              ? `<div class="reply-wait"><span class="muted">Deal closed — no reply needed</span></div>`
              : (r.supplierReplyPreview
                ? `<div class="reply-wait">Inbound:<br><span class="muted">${escapeQueueHtml(r.supplierReplyPreview)}</span></div>`
                : '<span class="muted">—</span>');
        const tabLabel = r.tabLabel || (r.command || '').replace(/^open alibaba search /i, '').trim() || '—';
        const tabCell = r.tabUrl
          ? `<a class="tab-link" href="${escapeQueueHtml(r.tabUrl)}" target="_blank" rel="noopener">[JARVIS] ${escapeQueueHtml(tabLabel)}</a>`
          : `<span class="muted">${escapeQueueHtml(tabLabel)}</span>`;
        const roundTag = r.taskType === 'supplier_reply' && r.replyRound ? ` <span class="muted">· round ${r.replyRound}</span>` : '';
        const statusText =
          r.status === 'Running' ? 'Processing' : r.status === 'Pending' ? 'Queued' : r.status;
        return `
        <tr style="border-bottom:1px solid #eee">
          <td style="padding:10px;white-space:nowrap;font-size:12px">${taskTypeLabel(r.taskType)}</td>
          <td style="padding:10px;max-width:240px;word-break:break-word">${escapeQueueHtml(r.command)}</td>
          <td style="padding:10px;max-width:140px;word-break:break-word;font-size:12px">${tabCell}</td>
          <td style="padding:10px;white-space:nowrap">${escapeQueueHtml(r.supplierName || '—')}</td>
          <td style="padding:10px;white-space:nowrap">${statusIcon[r.status] || ''} ${statusText}${roundTag}</td>
          <td style="padding:10px;white-space:nowrap;color:#666;font-size:12px">${r.createdAt ? new Date(r.createdAt).toLocaleString('en-IN') : ''}</td>
          <td style="padding:10px;white-space:nowrap;color:#666;font-size:12px">${r.completedAt ? new Date(r.completedAt).toLocaleString('en-IN') : '-'}</td>
          <td style="padding:10px;max-width:200px;word-break:break-word;font-size:12px;color:#555">${escapeQueueHtml(r.notes || '')}</td>
          <td style="padding:10px;max-width:260px;word-break:break-word;font-size:12px">${replyCell}</td>
        </tr>`;
      }).join('');
  const pending   = rows.filter(r => r.status === 'Pending').length;
  const running   = rows.filter(r => r.status === 'Running').length;
  const completed = rows.filter(r => r.status === 'Completed').length;
  const failed    = rows.filter(r => r.status === 'Failed').length;
  res.send(`<!DOCTYPE html><html><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>JARVIS Command Queue</title>
    <meta http-equiv="refresh" content="30">
    <style>
      body{font-family:sans-serif;margin:0;padding:0;background:#f5f5f5}
      .header{background:#1a1a2e;color:#fff;padding:20px 30px}
      .header h1{margin:0;font-size:22px}
      .header p{margin:8px 0 0;font-size:13px;color:#94a3b8}
      .stats{display:flex;gap:15px;padding:20px 30px;flex-wrap:wrap}
      .stat{background:#fff;border-radius:10px;padding:15px 25px;text-align:center;box-shadow:0 1px 4px rgba(0,0,0,.1)}
      .stat .n{font-size:28px;font-weight:bold}
      .stat .l{font-size:13px;color:#888;margin-top:4px}
      table{width:100%;border-collapse:collapse;background:#fff;margin:0 30px;width:calc(100% - 60px);border-radius:10px;box-shadow:0 1px 4px rgba(0,0,0,.1);overflow:hidden}
      th{background:#1a1a2e;color:#fff;padding:12px 10px;text-align:left;font-size:12px}
      tr:hover{background:#f9f9f9}
      .back{display:inline-block;margin:20px 30px;color:#1a1a2e;text-decoration:none;font-size:14px}
      .refresh{font-size:12px;color:#aaa;padding:10px 30px}
      .reply-sent{background:#ecfdf5;border-left:3px solid #10b981;padding:8px;border-radius:4px;color:#065f46}
      .reply-wait{color:#555}
      .tab-link{color:#2563eb;text-decoration:none;font-weight:600}
      .tab-link:hover{text-decoration:underline}
    </style>
  </head><body>
    <div class="header">
      <h1>📋 JARVIS Command Queue</h1>
      <p>Each search opens its own Chrome tab titled <strong>[JARVIS] search: …</strong>. Tabs stay open — one per command.</p>
    </div>
    <div class="stats">
      <div class="stat"><div class="n" style="color:#f59e0b">${pending}</div><div class="l">⏳ Queued</div></div>
      <div class="stat"><div class="n" style="color:#3b82f6">${running}</div><div class="l">🔄 Processing</div></div>
      <div class="stat"><div class="n" style="color:#10b981">${completed}</div><div class="l">✅ Completed</div></div>
      <div class="stat"><div class="n" style="color:#ef4444">${failed}</div><div class="l">❌ Failed</div></div>
    </div>
    <table>
      <thead><tr>
        <th>Type</th><th>Command</th><th>Chrome tab</th><th>Supplier</th><th>Status</th><th>Created</th><th>Completed</th><th>Notes</th><th>Reply sent</th>
      </tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <div class="refresh">Auto-refreshes every 30 seconds</div>
    <a class="back" href="/">← Back to JARVIS</a>
  </body></html>`);
});

app.get('/api/queue', (req, res) => {
  const { loadQueue } = require('./lib/local-queue');
  res.json({ ok: true, rows: loadQueue() });
});

app.get('/whatsapp', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'whatsapp.html'));
});

app.get('/api/whatsapp/status', async (req, res) => {
  const mod = require('./lib/whatsapp-send');
  if (mod.webEnabled()) await mod.ensureWhatsAppWebStarted().catch(() => {});
  const st = getWhatsAppStatus();
  res.json({
    ...st,
    qrDataUrl: mod.lastQrDataUrl || null
  });
});

// ─────────────────────────────────────────────
// SUPPLIER RFQ PIPELINE (separate from personal Gmail chat/calendar)
// ─────────────────────────────────────────────

const { registerRfqRoutes } = require('./rfq/rfq-routes');
const {
  isRfqIntent,
  parseJsonFromAi,
  runRfqPipelineAuto
} = require('./rfq/rfq-pipeline');
registerRfqRoutes(app, { callGemini });

try {
  const { registerConversationRoutes } = require('./lib/conversation-routes');
  registerConversationRoutes(app, { redirectOnly: true });
} catch (e) {
  console.warn('[conversation] Routes not loaded:', e.message);
}

async function callGeminiJsonForRfq(userMessage, systemPrompt) {
  const jsonHint =
    systemPrompt + '\n\nCRITICAL: Reply with ONLY one valid minified JSON object. No markdown. No trailing commas.';
  const geminiOpts = { temperature: 0.15, maxOutputTokens: 2048 };

  let raw = await callGemini(userMessage, jsonHint, geminiOpts);
  if (raw === 'AI service error') throw new Error('Gemini unavailable — set GEMINI_API_KEY on Render');
  try {
    return parseJsonFromAi(raw);
  } catch (e1) {
    console.warn('[RFQ] JSON parse retry:', e1.message);
    raw = await callGemini(
      userMessage,
      systemPrompt + '\n\nOutput ONLY minified JSON on one line. Escape quotes inside strings.',
      geminiOpts
    );
    if (raw === 'AI service error') throw new Error('Gemini unavailable — set GEMINI_API_KEY on Render');
    return parseJsonFromAi(raw);
  }
}

// ─────────────────────────────────────────────
// START SERVER
// ─────────────────────────────────────────────

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

app.listen(PORT, HOST, () => {
  const tok = readStoredTokens();
  console.log('\n🟢 JARVIS ONLINE');
  console.log(`🌐 Listening on ${HOST}:${PORT}`);
  if (process.env.RENDER) console.log('☁️  Render detected — use GOOGLE_TOKEN_JSON env for persistent Google auth');
  console.log('🔗 OAuth redirect URI:', getRedirectUri());
  console.log(geminiKey ? '🤖 Gemini AI Ready' : '⚠️ Gemini AI OFF — set GEMINI_API_KEY on Render and redeploy');
  console.log('📧 Gmail Ready');
  console.log('📅 Calendar Ready');
  console.log(
    '🔐 Google token:',
    tok ? `OK (${tokenSourceLabel()})` : 'MISSING — open /auth/google and complete sign-in'
  );
  console.log('🔊 Microsoft Edge TTS Ready (English + Tamil) — FREE');
});