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
  '--disable-infobars'
];

/**
 * @param {import('playwright')} playwright
 * @param {{ profileDir?: string, headed?: boolean, channel?: string }} opts
 */
async function launchStealthBrowser(playwright, opts = {}) {
  const profileDir = opts.profileDir || DEFAULT_PROFILE;
  const channel = opts.channel || 'chrome';
  const headed = opts.headed !== false;

  require('fs').mkdirSync(profileDir, { recursive: true });

  const base = {
    channel,
    headless: !headed,
    locale: 'en-US',
    timezoneId: process.env.RPA_TIMEZONE || 'Asia/Kolkata',
    ignoreDefaultArgs: ['--enable-automation'],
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
  return { context, page, browser };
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
  await locator.pressSequentially(value, {
    delay: 55 + Math.floor(Math.random() * 90)
  });
  await humanDelay(200, 500);
  const v = await locator.inputValue().catch(() => '');
  return v && v.length >= Math.min(String(value).length, 3);
}

module.exports = {
  launchStealthBrowser,
  applyStealthScripts,
  humanDelay,
  humanClick,
  humanFill,
  STEALTH_ARGS
};
