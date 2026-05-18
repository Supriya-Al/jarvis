/**
 * WhatsApp RFQ sending.
 *
 * LOCAL (free): WHATSAPP_WEB=1 → scan QR at /whatsapp
 * RENDER (cloud): Twilio OR wa.me links (WHATSAPP_WEB does not work on Render)
 * FALLBACK: wa.me links — free, tap Send on your phone
 */
const path = require('path');
const fs = require('fs');

function isOnRender() {
  return !!(process.env.RENDER || process.env.RENDER_EXTERNAL_URL || process.env.RENDER_URL);
}

function getPublicBaseUrl() {
  const url = (process.env.RENDER_EXTERNAL_URL || process.env.RENDER_URL || '').trim();
  if (url) return url.replace(/\/$/, '');
  const port = process.env.PORT || 3000;
  return `http://localhost:${port}`;
}

function getTwilioConfig() {
  return {
    sid: (process.env.TWILIO_ACCOUNT_SID || '').trim(),
    token: (process.env.TWILIO_AUTH_TOKEN || '').trim(),
    from: (process.env.TWILIO_WHATSAPP_FROM || '').trim()
  };
}

function twilioReady() {
  const c = getTwilioConfig();
  return !!(c.sid && c.token && c.from && /^whatsapp:\+/i.test(c.from));
}

function webEnabled() {
  const want = String(process.env.WHATSAPP_WEB || process.env.WHATSAPP_FREE || '').trim() === '1';
  if (!want) return false;
  if (isOnRender() && String(process.env.WHATSAPP_WEB_FORCE || '').trim() !== '1') {
    return false;
  }
  return true;
}

/** On Render without Twilio — wa.me links (free, open on phone). */
function renderWaMeMode() {
  return isOnRender() && !twilioReady();
}

function whatsappReady() {
  if (webEnabled() && webReady) return true;
  return twilioReady();
}

/** True when RFQ can use free wa.me links (Render without Twilio, or any host without API). */
function freeWaMeAvailable() {
  return !whatsappReady();
}

function usesManualWaMeLinks() {
  return freeWaMeAvailable() || (webEnabled() && !webReady);
}

function getWhatsAppMode() {
  if (webEnabled()) return webReady ? 'web' : 'web-pending';
  if (twilioReady()) return 'twilio';
  return 'wame';
}

let webClient = null;
let webReady = false;
let webInitPromise = null;
let lastQr = null;
let lastQrDataUrl = null;
let lastWebError = null;

function toTwilioWhatsAppAddress(e164Digits) {
  const d = String(e164Digits || '').replace(/\D/g, '');
  if (!d) return null;
  return `whatsapp:+${d}`;
}

/** Free — opens WhatsApp with message filled; user taps Send once per supplier. */
function buildWaMeUrl(e164Digits, body) {
  const { isValidWhatsAppE164 } = require('./whatsapp-contact');
  const phone = String(e164Digits || '').replace(/\D/g, '');
  if (!phone || !isValidWhatsAppE164(phone)) return null;
  const text = encodeURIComponent(String(body || '').slice(0, 1500));
  // api.whatsapp.com opens reliably on desktop + mobile; wa.me is equivalent
  return `https://api.whatsapp.com/send/?phone=${phone}&text=${text}`;
}

function getWhatsAppStatus() {
  const base = getPublicBaseUrl();
  let help = null;
  if (isOnRender() && !twilioReady()) {
    help =
      'On Render: QR/WhatsApp Web is not supported. Use Twilio env vars for auto-send, ' +
      'or RFQ will return free wa.me links — tap each link on your phone to send.';
  } else if (webEnabled() && !webReady) {
    help = `Open ${base}/whatsapp and scan the QR (WhatsApp → Linked devices).`;
  } else if (!webEnabled() && !twilioReady() && !isOnRender()) {
    help = 'Add WHATSAPP_WEB=1 (local free) or Twilio credentials.';
  }
  return {
    mode: getWhatsAppMode(),
    ready: whatsappReady(),
    webEnabled: webEnabled(),
    twilioConfigured: twilioReady(),
    webReady,
    isRender: isOnRender(),
    renderWaMeMode: renderWaMeMode(),
    publicBaseUrl: base,
    hasQr: !!lastQrDataUrl,
    error: lastWebError,
    connectUrl: '/whatsapp',
    help
  };
}

async function getWebClient() {
  if (!webEnabled()) return null;
  if (webReady && webClient) return webClient;
  if (webInitPromise) return webInitPromise;

  webInitPromise = (async () => {
    try {
      const { Client, LocalAuth } = require('whatsapp-web.js');
      const dataPath = path.join(__dirname, '..', 'data', 'whatsapp-session');
      if (!fs.existsSync(path.dirname(dataPath))) {
        fs.mkdirSync(path.dirname(dataPath), { recursive: true });
      }

      const client = new Client({
        authStrategy: new LocalAuth({ dataPath }),
        puppeteer: {
          headless: true,
          args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
        }
      });

      client.on('qr', async (qr) => {
        lastQr = qr;
        lastWebError = null;
        try {
          const QRCode = require('qrcode');
          lastQrDataUrl = await QRCode.toDataURL(qr);
        } catch {
          lastQrDataUrl = null;
        }
        try {
          const qrcodeTerminal = require('qrcode-terminal');
          console.log('\n[WhatsApp FREE] Scan QR with your phone — or open http://localhost:3000/whatsapp\n');
          qrcodeTerminal.generate(qr, { small: true });
        } catch {
          console.log('[WhatsApp FREE] QR ready — open http://localhost:3000/whatsapp in your browser');
        }
      });

      client.on('ready', () => {
        webReady = true;
        lastQr = null;
        lastQrDataUrl = null;
        lastWebError = null;
        console.log('[WhatsApp FREE] Connected — RFQ messages will send from YOUR WhatsApp account');
      });

      client.on('auth_failure', (msg) => {
        lastWebError = String(msg || 'auth_failure');
        console.error('[WhatsApp FREE] Auth failed:', lastWebError);
      });

      client.on('disconnected', (reason) => {
        webReady = false;
        webClient = null;
        webInitPromise = null;
        lastWebError = String(reason || 'disconnected');
        console.warn('[WhatsApp FREE] Disconnected:', lastWebError);
      });

      await client.initialize();
      webClient = client;
      return client;
    } catch (e) {
      lastWebError = e.message;
      console.warn('[WhatsApp FREE] init failed:', e.message);
      if (/Cannot find module 'whatsapp-web\.js'/.test(e.message)) {
        console.warn('[WhatsApp FREE] Run: npm install whatsapp-web.js qrcode qrcode-terminal');
      }
      webInitPromise = null;
      return null;
    }
  })();

  return webInitPromise;
}

function startWhatsAppWebIfEnabled() {
  if (!webEnabled()) {
    if (
      isOnRender() &&
      String(process.env.WHATSAPP_WEB || process.env.WHATSAPP_FREE || '').trim() === '1'
    ) {
      console.warn(
        '[WhatsApp] WHATSAPP_WEB=1 ignored on Render — use Twilio or wa.me links. ' +
          'Remove WHATSAPP_WEB from Render env to silence this.'
      );
    }
    return;
  }
  if (String(process.env.WHATSAPP_WEB_AUTO_START || '').trim() !== '1') {
    console.log(
      '[WhatsApp] WHATSAPP_WEB=1 — lazy start (open /whatsapp to scan QR). Set WHATSAPP_WEB_AUTO_START=1 to launch on boot.'
    );
    return;
  }
  getWebClient().catch(() => {});
}

/** Call from /whatsapp page or before send — starts QR session if needed. */
function ensureWhatsAppWebStarted() {
  if (!webEnabled()) return Promise.resolve(null);
  return getWebClient();
}

async function waitForWebReady(timeoutMs = 90000) {
  if (webReady) return true;
  if (!webEnabled()) return false;
  await getWebClient();
  if (webReady) return true;
  return new Promise((resolve) => {
    const start = Date.now();
    const tick = setInterval(() => {
      if (webReady) {
        clearInterval(tick);
        resolve(true);
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(tick);
        resolve(false);
      }
    }, 400);
  });
}

async function sendViaTwilio(toE164Digits, body) {
  const cfg = getTwilioConfig();
  const to = toTwilioWhatsAppAddress(toE164Digits);
  if (!to) throw new Error('Invalid WhatsApp number');
  const client = require('twilio')(cfg.sid, cfg.token);
  const msg = await client.messages.create({
    from: cfg.from,
    to,
    body: String(body || '').slice(0, 4096)
  });
  return { provider: 'twilio', sid: msg.sid };
}

async function sendViaWeb(toE164Digits, body) {
  const ready = await waitForWebReady();
  if (!ready || !webClient) {
    throw new Error(
      'WhatsApp not linked yet. Open http://localhost:3000/whatsapp and scan the QR code with your phone.'
    );
  }
  const digits = String(toE164Digits).replace(/\D/g, '');
  const chatId = `${digits}@c.us`;
  const msg = await webClient.sendMessage(chatId, String(body || '').slice(0, 4096));
  return { provider: 'whatsapp-web', id: msg.id?._serialized || msg.id };
}

async function sendWhatsAppMessage(toE164Digits, body) {
  if (webEnabled()) return sendViaWeb(toE164Digits, body);
  if (twilioReady()) return sendViaTwilio(toE164Digits, body);
  throw new Error(
    'WhatsApp not configured. FREE: add WHATSAPP_WEB=1 to .env, restart, scan QR at /whatsapp'
  );
}

/** When API not ready — return wa.me links (100% free, one tap Send per supplier). */
function buildWaMeSendPlan(suppliers, buildMessage) {
  const results = [];
  for (const s of suppliers) {
    const e164 = s.whatsapp;
    if (!e164) {
      results.push({
        supplierId: s.id,
        name: s.name,
        ok: false,
        mode: 'wame',
        error: 'No WhatsApp number'
      });
      continue;
    }
    const body = buildMessage(s);
    const url = buildWaMeUrl(e164, body);
    const unverified = !s.whatsappVerified && s.whatsappTryOnly;
    const profileUrl = s.url || s.website || null;
    results.push({
      supplierId: s.id,
      name: s.name || s.company,
      whatsapp: s.whatsappDisplay || e164,
      profileUrl,
      ok: !!url,
      mode: 'wame',
      url,
      unverified,
      verified: !!s.whatsappVerified,
      note: unverified
        ? 'Demo — tap Send in WhatsApp (number from listing phone)'
        : 'Open link and tap Send in WhatsApp'
    });
  }
  return {
    sent: 0,
    failed: results.filter((r) => !r.ok).length,
    wameLinks: results.filter((r) => r.ok && r.url),
    results,
    manual: true,
    autoOpen: String(process.env.RFQ_WA_AUTO_OPEN || '1').trim() !== '0'
  };
}

function configHelp() {
  if (whatsappReady()) return null;
  if (isOnRender()) {
    return (
      'On Render: add Twilio vars for automatic WhatsApp, OR use the wa.me links in the RFQ result ' +
      '(free — open each link on your phone and tap Send). WHATSAPP_WEB=1 does not work in the cloud.'
    );
  }
  if (webEnabled()) {
    return `Scan QR at ${getPublicBaseUrl()}/whatsapp (WhatsApp → Linked devices).`;
  }
  return 'LOCAL FREE: WHATSAPP_WEB=1 + scan QR at /whatsapp. RENDER: Twilio or wa.me links.';
}

module.exports = {
  isOnRender,
  getPublicBaseUrl,
  renderWaMeMode,
  getTwilioConfig,
  twilioReady,
  webEnabled,
  whatsappReady,
  freeWaMeAvailable,
  usesManualWaMeLinks,
  getWhatsAppMode,
  getWhatsAppStatus,
  toTwilioWhatsAppAddress,
  buildWaMeUrl,
  buildWaMeSendPlan,
  sendWhatsAppMessage,
  configHelp,
  getWebClient,
  startWhatsAppWebIfEnabled,
  ensureWhatsAppWebStarted,
  waitForWebReady,
  get lastQrDataUrl() {
    return lastQrDataUrl;
  }
};
