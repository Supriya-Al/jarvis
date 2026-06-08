/**
 * One-shot: try to scrape supplier chat for a conversation and show why watcher might skip.
 * Usage: node scripts/debug-watch-once.js [conversationId]
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const conversation = require('../lib/conversation-engine');
const { scrapeAlibabaChatVisible, scrapeWebliteMessenger, findChatInput, ensureSupplierChatOpen } = require('../lib/alibaba-supplier-rpa');
const { scrapeStructuredChatMessages, syncScrapedMessages } = require('../lib/alibaba-structured-chat');
const { verifyConversationBeforeAction } = require('../lib/conversation-identity');
const { getOrOpenSupplierTab } = require('../lib/supplier-tab-manager');
const { connectStealthOverCDP } = require('../lib/playwright-stealth');
const { ensureChromeCdp } = require('../lib/ensure-chrome-cdp');
const path = require('path');

const CDP_PORT = process.env.RPA_CHROME_DEBUG_PORT || '9222';
const SHARED_PROFILE = path.join(__dirname, '..', '.jarvis-rpa-chrome-profile');
const convId = process.argv[2] || 'conv-1780558015001-u9u21o9';

function log(...a) {
  console.log('[debug-watch]', ...a);
}

async function main() {
  conversation.ensureConversationDb();
  const conv = conversation.getConversation(convId);
  if (!conv) {
    console.error('Conversation not found:', convId);
    process.exit(1);
  }
  log('Target:', conv.supplier_name, '| product:', conv.campaign_product);

  const ready = await ensureChromeCdp({
    port: parseInt(CDP_PORT, 10),
    profileDir: SHARED_PROFILE,
    log: (...a) => log(...a)
  });
  if (!ready) {
    console.error('Chrome CDP not ready on port', CDP_PORT);
    process.exit(1);
  }

  process.env.RPA_CHROME_DEBUG_PORT = CDP_PORT;
  process.env.RPA_CONV_MODE = '1';

  const playwright = require('playwright');
  const cdp = await connectStealthOverCDP(playwright, {});
  if (!cdp) {
    console.error('CDP attach failed');
    process.exit(1);
  }

  const { context } = cdp;
  const { page, reused } = await getOrOpenSupplierTab(context, conv, { log });
  log('Tab reused:', reused, '| url:', (page.url() || '').slice(0, 90));

  const identity = await verifyConversationBeforeAction(page, conv, log);
  log('Identity OK:', identity.ok, identity.reason || identity.identity?.slice(0, 80) || '');

  if (!identity.ok) {
    process.exit(2);
  }

  const hasChat = !!(await findChatInput(page));
  log('Chat input visible:', hasChat);
  if (!hasChat) {
    const opened = await ensureSupplierChatOpen(page, 15000, log);
    log('ensureSupplierChatOpen:', opened.ok, opened.reason || '');
    if (opened.ok) {
      page = opened.page;
    }
  }

  let structured = await scrapeWebliteMessenger(page, conv, log);
  log('Weblite structured:', structured.length);
  if (structured.length < 2) {
    structured = await scrapeStructuredChatMessages(page);
  }
  structured.slice(-8).forEach((m, i) => log(' ', i, m.direction, m.text.slice(0, 100)));

  if (structured.length < 2) {
    const flat = await scrapeAlibabaChatVisible(page);
    log('Flat scrape lines:', flat.length);
    flat.slice(-8).forEach((t, i) => log(' ', i, t.slice(0, 100)));
    structured = flat.map((text) => ({ text, direction: 'unknown' }));
  }

  const product = conv.campaign_product || 'slippers';
  const latestInbound = syncScrapedMessages(conv, structured, product);
  log('syncScrapedMessages latestInbound:', latestInbound ? latestInbound.slice(0, 120) : '(none)');

  const msgs = conversation.getMessages(conv.id, 20);
  log('DB messages now:', msgs.length);
  msgs.forEach((m) => log(' ', m.direction, m.body.slice(0, 90)));

  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
