/**
 * Match WAITING_REPLY conversations to Messenger sidebar threads and save contactName.
 * node scripts/discover-messenger-contacts.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const path = require('path');
const conversation = require('../lib/conversation-engine');
const { ensureChromeCdp } = require('../lib/ensure-chrome-cdp');
const { connectStealthOverCDP } = require('../lib/playwright-stealth');
const { ensureAlibabaMessengerPage } = require('../lib/supplier-tab-manager');
const {
  listWebliteInboxThreads,
  scoreWebliteInboxRow,
  companyFocusTokens
} = require('../lib/alibaba-supplier-rpa');

const CDP_PORT = process.env.RPA_CHROME_DEBUG_PORT || '9222';
const PROFILE = path.join(__dirname, '..', '.jarvis-rpa-chrome-profile');

async function main() {
  conversation.ensureConversationDb();
  const rows = conversation.getConversationsForWatcher().filter((c) => {
    const p = c.progress || {};
    return !p.contactName && !p.contactPerson;
  });
  if (!rows.length) {
    console.log('All watched conversations already have contactName.');
    return;
  }

  const ready = await ensureChromeCdp({ port: parseInt(CDP_PORT, 10), profileDir: PROFILE });
  if (!ready) throw new Error('Chrome CDP not available');

  const playwright = require('playwright');
  const cdp = await connectStealthOverCDP(playwright, {});
  if (!cdp) throw new Error('Could not attach to Chrome');

  const page = await ensureAlibabaMessengerPage(cdp.context, console.log);
  const ctx = page.frames().find((f) => /onetalk\.alibaba\.com\/message/i.test(f.url() || ''));
  const target = ctx || page;
  const threads = await listWebliteInboxThreads(target);

  let saved = 0;
  for (const conv of rows) {
    const ranked = threads
      .map((t) => ({ thread: t, score: scoreWebliteInboxRow(t, conv) }))
      .filter((r) => r.score >= 40)
      .sort((a, b) => b.score - a.score);
    const best = ranked[0];
    if (!best) {
      console.log('No match:', conv.supplier_name, '| tokens:', companyFocusTokens(conv.supplier_name).join(', '));
      continue;
    }
    const name = best.thread.contactName;
    if (!name || name.length > 60) continue;
    conversation.updateConversationStatus(conv.id, conv.status, {
      progress: { ...(conv.progress || {}), contactName: name }
    });
    console.log('Saved', conv.supplier_name, '→', name);
    saved++;
  }
  console.log('Done — saved', saved, 'contact(s).');
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
