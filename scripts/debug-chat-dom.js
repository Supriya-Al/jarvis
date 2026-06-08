require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const path = require('path');
const { connectStealthOverCDP } = require('../lib/playwright-stealth');
const { ensureChromeCdp } = require('../lib/ensure-chrome-cdp');
const conversation = require('../lib/conversation-engine');
const { getOrOpenSupplierTab } = require('../lib/supplier-tab-manager');

async function main() {
  process.env.RPA_CHROME_DEBUG_PORT = '9222';
  process.env.RPA_CONV_MODE = '1';
  conversation.ensureConversationDb();
  const conv = conversation.getConversation('conv-1780558015001-u9u21o9');
  await ensureChromeCdp({ port: 9222, profileDir: path.join(__dirname, '..', '.jarvis-rpa-chrome-profile') });
  const { context } = await connectStealthOverCDP(require('playwright'), {});
  const { page } = await getOrOpenSupplierTab(context, conv, { log: console.log });
  await page.bringToFront();

  const info = await page.evaluate(() => {
    const needles = ['confirm the best price', 'Gao Aaron', 'samples are', 'bulk MOQ'];
    const hits = [];
    const body = document.body?.innerText || '';
    for (const n of needles) {
      if (body.toLowerCase().includes(n.toLowerCase())) hits.push('body:' + n);
    }
    const frames = [];
    for (const f of document.querySelectorAll('iframe')) {
      frames.push({ src: (f.src || '').slice(0, 120), id: f.id, name: f.name });
    }
    const inputs = [...document.querySelectorAll('textarea, [contenteditable="true"]')].map((el) => ({
      tag: el.tagName,
      ph: el.placeholder || '',
      cls: (el.className || '').toString().slice(0, 80)
    }));
    return { hits, frameCount: frames.length, frames: frames.slice(0, 8), inputs, bodySample: body.slice(0, 500) };
  });
  console.log(JSON.stringify(info, null, 2));

  for (const frame of page.frames()) {
    const fu = frame.url() || '';
    if (!/message|im|chat|alibaba/i.test(fu)) continue;
    const text = await frame.locator('body').innerText().catch(() => '');
    if (/confirm the best price|samples are/i.test(text)) {
      console.log('\nFOUND in frame:', fu.slice(0, 100));
      console.log(text.slice(0, 800));
    }
  }
}

main().catch(console.error);
