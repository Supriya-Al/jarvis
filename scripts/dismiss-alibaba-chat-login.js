/**
 * Dismiss Alibaba chat "Login Exception" on all open Chrome tabs (CDP).
 * node scripts/dismiss-alibaba-chat-login.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const path = require('path');
const fs = require('fs');
const { ensureChromeCdp } = require('../lib/ensure-chrome-cdp');
const { connectStealthOverCDP } = require('../lib/playwright-stealth');
const {
  detectAlibabaChatLoginException,
  ensureAlibabaChatSession
} = require('../lib/alibaba-chat-session');
const SHARED_PROFILE = path.join(__dirname, '..', '.jarvis-rpa-chrome-profile');

const CREDS_FILE = path.join(__dirname, '..', '.jarvis-rpa-env.json');
if (fs.existsSync(CREDS_FILE)) {
  try {
    const j = JSON.parse(fs.readFileSync(CREDS_FILE, 'utf8'));
    if (j.RPA_LOGIN_EMAIL) process.env.RPA_LOGIN_EMAIL = j.RPA_LOGIN_EMAIL;
    if (j.RPA_LOGIN_PASSWORD) process.env.RPA_LOGIN_PASSWORD = j.RPA_LOGIN_PASSWORD;
  } catch (_) {}
}

async function main() {
  const playwright = require('playwright');
  process.env.RPA_CHROME_DEBUG_PORT = '9222';
  process.env.RPA_CONV_MODE = '1';
  process.env.RPA_FROM_QUEUE = '0';

  const ready = await ensureChromeCdp({
    port: 9222,
    profileDir: SHARED_PROFILE,
    log: (...a) => console.log(...a)
  });
  if (!ready) process.exit(1);

  const cdp = await connectStealthOverCDP(playwright, {});
  if (!cdp) process.exit(1);

  let fixed = 0;
  let stillBlocked = 0;
  for (const page of cdp.context.pages()) {
    const url = page.url() || '';
    if (!/alibaba\.com/i.test(url)) continue;
    console.log('Tab:', url.slice(0, 72));
    if (await detectAlibabaChatLoginException(page)) {
      console.log('  → Login Exception');
      const r = await ensureAlibabaChatSession(page, (m) => console.log(' ', m));
      if (r.ok) fixed++;
      else stillBlocked++;
    }
  }
  console.log(
    'Done. Fixed:',
    fixed,
    '| Still need manual Confirm:',
    stillBlocked,
    '| Click the orange Confirm button in chat if popup remains.'
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
