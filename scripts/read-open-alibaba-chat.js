/**
 * Print visible chat lines from open Alibaba tabs (CDP).
 * node scripts/read-open-alibaba-chat.js [supplier name substring]
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { scrapeAlibabaChatVisible, findChatInput } = require('../lib/alibaba-supplier-rpa');
const { connectStealthOverCDP } = require('../lib/playwright-stealth');
const { ensureChromeCdp } = require('../lib/ensure-chrome-cdp');
const path = require('path');

const filter = (process.argv[2] || '').toLowerCase();

async function main() {
  const port = parseInt(process.env.RPA_CHROME_DEBUG_PORT || '9222', 10);
  await ensureChromeCdp({
    port,
    profileDir: path.join(__dirname, '..', '.jarvis-rpa-chrome-profile'),
    log: () => {}
  });
  const playwright = require('playwright');
  const cdp = await connectStealthOverCDP(playwright, {});
  if (!cdp) {
    console.error('No Chrome CDP');
    process.exit(1);
  }
  for (const page of cdp.context.pages()) {
    const url = page.url() || '';
    if (!/alibaba/i.test(url)) continue;
    const body = await page.locator('body').innerText().catch(() => '');
    if (filter && !body.toLowerCase().includes(filter)) continue;
    console.log('\n--- TAB:', url.slice(0, 90));
    const hasInput = !!(await findChatInput(page));
    console.log('chat input:', hasInput ? 'yes' : 'no');
    const lines = await scrapeAlibabaChatVisible(page);
    console.log('--- scraped lines (' + lines.length + ') ---');
    lines.forEach((l, i) => console.log(String(i + 1).padStart(2) + '.', l.slice(0, 200)));
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
