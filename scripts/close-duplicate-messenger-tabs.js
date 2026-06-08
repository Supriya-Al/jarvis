/**
 * Close extra Alibaba Messenger tabs — keep one inbox.
 * node scripts/close-duplicate-messenger-tabs.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const path = require('path');
const { ensureChromeCdp } = require('../lib/ensure-chrome-cdp');
const { connectStealthOverCDP } = require('../lib/playwright-stealth');
const {
  ensureAlibabaMessengerPage,
  closeDuplicateMessengerTabs
} = require('../lib/supplier-tab-manager');

const CDP_PORT = process.env.RPA_CHROME_DEBUG_PORT || '9222';
const PROFILE = path.join(__dirname, '..', '.jarvis-rpa-chrome-profile');

async function main() {
  const ready = await ensureChromeCdp({ port: parseInt(CDP_PORT, 10), profileDir: PROFILE });
  if (!ready) {
    console.error('Chrome CDP not ready on port', CDP_PORT);
    process.exit(1);
  }
  const playwright = require('playwright');
  const cdp = await connectStealthOverCDP(playwright, {});
  if (!cdp) {
    console.error('Could not attach to Chrome');
    process.exit(1);
  }
  const before = cdp.context.pages().filter((p) => !p.isClosed()).length;
  const page = await ensureAlibabaMessengerPage(cdp.context, console.log);
  await closeDuplicateMessengerTabs(cdp.context, page, console.log);
  const after = cdp.context.pages().filter((p) => !p.isClosed()).length;
  console.log('Tabs:', before, '→', after, '(kept one Messenger inbox)');
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
