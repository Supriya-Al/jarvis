/**
 * Stealth Playwright launch + human-like input (reduces bot detection).
 * Uses real Chrome, hides automation flags, random delays, natural typing/clicks.
 */

const DEFAULT_PROFILE = require('path').join(__dirname, '..', '.jarvis-rpa-chrome-profile');

function humanDelay(minMs = 280, maxMs = 900) {
  const ms = minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
  return new Promise((r) => setTimeout(r, ms));
}

function stealthInitScript() {
  return () => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });

    if (!window.chrome) {
      window.chrome = { runtime: {} };
    }

    const makePlugins = () => {
      const p = [
        { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer' },
        { name: 'Chrome PDF Viewer', filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai' },
        { name: 'Native Client', filename: 'internal-nacl-plugin' }
      ];
      p.item = (i) => p[i];
      p.namedItem = (n) => p.find((x) => x.name === n);
      p.refresh = () => {};
      return p;
    };
    Object.defineProperty(navigator, 'plugins', { get: makePlugins });

    Object.defineProperty(navigator, 'languages', {
      get: () => ['en-US', 'en']
    });

    const perm = window.navigator.permissions?.query;
    if (perm) {
      window.navigator.permissions.query = (parameters) =>
        parameters.name === 'notifications'
          ? Promise.resolve({ state: Notification.permission })
          : perm(parameters);
    }
  };
}

const STEALTH_ARGS = [
  '--disable-blink-features=AutomationControlled',
  '--disable-dev-shm-usage',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-infobars',
  '--disable-background-networking',
  '--remote-debugging-port=9222'
];

/** Playwright/Chromium often injects --no-sandbox (triggers Alibaba bot checks + Chrome warning). */
const IGNORE_AUTOMATION_ARGS = [
  '--enable-automation',
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-blink-features=AutomationControlled'
];

/**
 * @param {import('playwright')} playwright
 * @param {{ profileDir?: string, headed?: boolean, channel?: string }} opts
 */
async function launchStealthBrowser(playwright, opts = {}) {
  const cdp = await connectStealthOverCDP(playwright, opts);
  if (cdp) return cdp;

  const profileDir = opts.profileDir || DEFAULT_PROFILE;
  const channel = opts.channel || 'chrome';
  const headed = opts.headed !== false;

  require('fs').mkdirSync(profileDir, { recursive: true });

  const base = {
    channel,
    headless: !headed,
    locale: 'en-US',
    timezoneId: process.env.RPA_TIMEZONE || 'Asia/Kolkata',
    ignoreDefaultArgs: IGNORE_AUTOMATION_ARGS,
    args: STEALTH_ARGS,
    viewport: { width: 1366, height: 900 },
    deviceScaleFactor: 1,
    hasTouch: false,
    isMobile: false
  };

  let context;
  let browser;

  try {
    context = await playwright.chromium.launchPersistentContext(profileDir, {
      ...base,
      headless: false
    });
  } catch (e) {
    console.warn('[stealth] Chrome channel failed:', e.message, '— trying bundled Chromium');
    context = await playwright.chromium.launchPersistentContext(profileDir, {
      ...base,
      channel: undefined,
      headless: false
    });
  }

  await applyStealthScripts(context);

  let page = context.pages()[0] || (await context.newPage());
  const startUrl = opts.startUrl || 'https://www.alibaba.com/';
  await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});

  for (const p of [...context.pages()]) {
    if (p === page) continue;
    const u = (p.url() || '').trim();
    if (!u || /^about:blank$/i.test(u)) await p.close().catch(() => {});
  }

  if (/^about:blank$/i.test((page.url() || '').trim())) {
    await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  }
  await page.bringToFront().catch(() => {});
  await warmHomepageBehavior(page);
  return { context, page, browser };
}

/** Brief scroll/pause so the first navigation looks less like a bot burst. */
async function warmHomepageBehavior(page) {
  try {
    await humanDelay(1200, 2200);
    await page.mouse.wheel(0, 180 + Math.floor(Math.random() * 120));
    await humanDelay(400, 900);
    await page.mouse.wheel(0, -80);
    await humanDelay(300, 700);
  } catch (_) {}
}

/**
 * Attach to your normal Chrome (start with: chrome.exe --remote-debugging-port=9222)
 * Set RPA_CHROME_DEBUG_PORT=9222 — uses your real cookies/session, far fewer CAPTCHAs.
 */
async function connectStealthOverCDP(playwright, opts = {}) {
  const port = process.env.RPA_CHROME_DEBUG_PORT || opts.debugPort;
  if (!port) return null;
  const endpoint = `http://127.0.0.1:${port}`;
  try {
    const browser = await playwright.chromium.connectOverCDP(endpoint);
    const context = browser.contexts()[0] || (await browser.newContext());
    await applyStealthScripts(context);

    // Reuse an existing idle tab (on alibaba homepage, not a search result).
    // Only open a new tab if all existing tabs already have search results.
    const SEARCH_URL_RE = /SearchText=|trade\/search|search\/page/i;
    const pages = context.pages().filter(p => {
      const u = p.url() || '';
      return u && !/^about:blank$/i.test(u);
    });
    const idleTab = pages.find(p => !SEARCH_URL_RE.test(p.url() || ''));
    let page;
    if (idleTab) {
      page = idleTab;
      console.log('[stealth] Connected to Chrome via CDP port', port, '— reusing idle tab');
    } else {
      page = await context.newPage();
      const startUrl = opts.startUrl || 'https://www.alibaba.com/';
      await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
      console.log('[stealth] Connected to Chrome via CDP port', port, '— opened new tab');
    }
    await page.bringToFront().catch(() => {});
    return { context, page, browser, cdp: true };
  } catch (e) {
    console.warn('[stealth] CDP connect failed:', e.message, '— launching new Chrome');
    return null;
  }
}

async function applyStealthScripts(context) {
  await context.addInitScript(stealthInitScript());
}

/**
 * Human-like click (mouse move + short pause).
 * @param {import('playwright').Page} page
 * @param {import('playwright').Locator} locator
 */
async function humanClick(page, locator, timeout = 8000) {
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  const box = await locator.boundingBox().catch(() => null);
  if (box) {
    const x = box.x + box.width * (0.35 + Math.random() * 0.3);
    const y = box.y + box.height * (0.35 + Math.random() * 0.3);
    await page.mouse.move(x, y, { steps: 8 + Math.floor(Math.random() * 10) });
    await humanDelay(120, 380);
  }
  await locator.click({ timeout, delay: 40 + Math.floor(Math.random() * 80) });
  await humanDelay(200, 550);
}

/**
 * Human-like typing into a field.
 */
async function humanFill(page, locator, value, timeout = 8000) {
  await humanClick(page, locator, timeout);
  await locator.fill('', { timeout: 2000 }).catch(() => {});
  await humanDelay(150, 400);
  const text = String(value);
  if (text.length > 120) {
    await locator.fill(text, { timeout: Math.max(timeout, 15000) });
  } else {
    await locator.pressSequentially(text, {
      delay: 55 + Math.floor(Math.random() * 90)
    });
  }
  await humanDelay(200, 500);
  const v = await locator.inputValue().catch(() => '');
  return v && v.length >= Math.min(text.length, 3);
}

/** Visible typing for chat — watch Chrome while text appears. */
async function humanFillVisible(page, locator, value, log = () => {}) {
  const text = String(value).replace(/\r\n/g, ' ').replace(/\n/g, ' ').replace(/\s+/g, ' ').trim();
  const timeout = 20000;
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  await page.bringToFront().catch(() => {});
  await humanClick(page, locator, timeout);
  await humanDelay(400, 800);
  log('Watch Chrome — typing your message in the chat box…');

  await locator.fill('', { timeout: 3000 }).catch(() => {});
  const visibleType = process.env.RPA_CHAT_VISIBLE_TYPE !== '0';
  // Never pressSequentially with newlines — Enter sends each line as a separate chat message on Alibaba.
  if (visibleType && text.length <= 200) {
    const chunk = 30;
    for (let i = 0; i < text.length; i += chunk) {
      await locator.pressSequentially(text.slice(i, i + chunk), { delay: 45 });
      await page.waitForTimeout(100);
    }
  } else {
    await locator.fill(text, { timeout: 15000 });
  }

  await humanDelay(600, 1200);
  let v = await locator.inputValue().catch(() => '');
  if (!v || v.length < Math.min(text.length, 20)) {
    await locator.evaluate(
      (el, msg) => {
        el.value = msg;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      },
      text
    );
    v = await locator.inputValue().catch(() => text);
  }
  log(`Chat box filled (${v.length} characters) — review in Chrome before Send`);
  return v && v.length >= 20;
}

module.exports = {
  launchStealthBrowser,
  connectStealthOverCDP,
  applyStealthScripts,
  humanDelay,
  humanClick,
  humanFill,
  humanFillVisible,
  warmHomepageBehavior,
  STEALTH_ARGS
};
