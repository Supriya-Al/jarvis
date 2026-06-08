/**
 * Create queue items for supplier inbound messages already in DB but never queued.
 * Also scans messenger inbox previews when Chrome is available.
 * node scripts/backfill-unqueued-replies.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const path = require('path');
const conversation = require('../lib/conversation-engine');
const {
  upsertSupplierReplyItem,
  isInboundAlreadyQueued,
  supplierReplyRowsForConversation
} = require('../lib/local-queue');
const { isLikelyOurOutboundLine, isLikelyListingPageNoise, isLikelyAlibabaSystemNoise } = require('../lib/alibaba-chat-negotiation');
const { isContactNameOnlyStub } = require('../lib/conversation-identity');
const { cleanWebliteMessageText } = require('../lib/alibaba-structured-chat');
const crypto = require('crypto');

function hashText(text) {
  return crypto.createHash('sha256').update(String(text || '').trim().toLowerCase()).digest('hex').slice(0, 32);
}

function inboundQualityScore(body) {
  const b = String(body || '').trim();
  if (b.length < 12) return 0;
  if (/^lank\s/i.test(b) || /^r your\b/i.test(b)) return 1;
  if (/\b(moq|unit price|lead time|payment|exw|fob|\$|usd|quotation)\b/i.test(b)) return 12;
  if (b.length > 50) return 8;
  if (/\?/.test(b)) return 6;
  return 4;
}

function pickBestInbound(messages) {
  const candidates = messages.filter((m) => {
    if (m.direction !== 'inbound') return false;
    const body = cleanWebliteMessageText(m.body || '') || m.body || '';
    if (body.length < 8) return false;
    if (isContactNameOnlyStub(body)) return false;
    if (isLikelyListingPageNoise(body)) return false;
    if (isLikelyAlibabaSystemNoise(body)) return false;
    if (isLikelyOurOutboundLine(body)) return false;
    return inboundQualityScore(body) > 0;
  });
  if (!candidates.length) return null;
  return candidates.sort(
    (a, b) =>
      inboundQualityScore(cleanWebliteMessageText(b.body || '') || b.body) -
      inboundQualityScore(cleanWebliteMessageText(a.body || '') || a.body)
  )[0];
}

function findUnqueuedInbound(conv) {
  const progress = conv.progress || {};
  const messages = conversation.getMessages(conv.id, 100);
  const latest = pickBestInbound(messages);
  if (!latest) return null;
  const body = cleanWebliteMessageText(latest.body || '') || latest.body || '';
  const h = hashText(body);
  const norm = body.trim();
  const prior = supplierReplyRowsForConversation(conv.id).filter(
    (r) => String(r.inboundMessage || '').trim() === norm
  );
  const alreadySent = prior.some(
    (r) => r.outcome === 'sent' || !!String(r.replySent || '').trim()
  );
  if (alreadySent) return null;
  if (isInboundAlreadyQueued(conv.id, body)) return null;
  if (progress.lastQueuedInboundHash === h && prior.some((r) => r.status === 'Completed')) {
    const retriable = prior.some(
      (r) =>
        r.status === 'Completed' &&
        (r.outcome === 'skipped' || r.outcome === 'waiting' || !String(r.replySent || '').trim())
    );
    if (!retriable) return null;
  } else if (progress.lastQueuedInboundHash === h) {
    return null;
  }
  return body;
}

async function backfillFromDb() {
  conversation.ensureConversationDb();
  const convs = conversation.getConversationsForWatcher();
  let queued = 0;
  for (const conv of convs) {
    const inbound = findUnqueuedInbound(conv);
    if (!inbound) continue;
    const progress = conv.progress || {};
    const row = upsertSupplierReplyItem({
      conversationId: conv.id,
      campaignId: conv.campaign_id,
      supplierName: progress.supplierName || conv.supplier_name,
      product: conv.campaign_product || progress.campaignProduct || '',
      inboundMessage: inbound,
      supplierId: progress.supplierId || conv.supplier_id || '',
      supplierConversationId: progress.supplierConversationId || `scid-${conv.id}`
    });
    if (row) {
      conversation.updateConversationStatus(conv.id, 'REPLY_RECEIVED', {
        progress: {
          ...progress,
          lastQueuedInboundHash: hashText(inbound),
          lastInboundPreview: inbound.slice(0, 200),
          lastInboundAt: new Date().toISOString()
        }
      });
      console.log('Queued from DB:', conv.supplier_name, '→', inbound.slice(0, 60));
      queued++;
    }
  }
  return queued;
}

async function backfillFromInbox() {
  const { ensureChromeCdp } = require('../lib/ensure-chrome-cdp');
  const { connectStealthOverCDP, humanDelay } = require('../lib/playwright-stealth');
  const { ensureAlibabaMessengerPage } = require('../lib/supplier-tab-manager');
  const { listWebliteInboxThreads, scoreWebliteInboxRow, getMessengerContext } = require('../lib/alibaba-supplier-rpa');
  const { ensureAlibabaLoggedIn } = require('../lib/website-login-rpa');
  const CDP_PORT = process.env.RPA_CHROME_DEBUG_PORT || '9222';
  const PROFILE = path.join(__dirname, '..', '.jarvis-rpa-chrome-profile');

  const ready = await ensureChromeCdp({ port: parseInt(CDP_PORT, 10), profileDir: PROFILE });
  if (!ready) {
    console.log('Chrome not available — DB backfill only');
    return 0;
  }

  const playwright = require('playwright');
  const cdp = await connectStealthOverCDP(playwright, {});
  if (!cdp) return 0;

  const page = await ensureAlibabaMessengerPage(cdp.context, console.log);
  const login = await ensureAlibabaLoggedIn(page, cdp.context, console.log, { timeout: 60000 });
  if (!login.ok) return 0;

  const ctx = await getMessengerContext(login.page || page);
  if (!ctx?.target) return 0;

  const threads = await listWebliteInboxThreads(ctx.target);
  const convs = conversation.getConversationsForWatcher();
  let queued = 0;

  for (const conv of convs) {
    const progress = conv.progress || {};
    const contact = (progress.contactName || progress.contactPerson || '').trim();
    const ranked = threads
      .map((t) => ({ thread: t, score: scoreWebliteInboxRow(t, conv) }))
      .filter((r) => r.score >= (contact ? 100 : 40))
      .sort((a, b) => b.score - a.score);
    const best = ranked[0];
    if (!best) continue;

    const lines = String(best.thread.fullText || '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const skipFirst = new Set([contact.toLowerCase(), (best.thread.contactName || '').toLowerCase()]);
    const preview = lines.find((l) => {
      const low = l.toLowerCase();
      if (skipFirst.has(low)) return false;
      if (/^\[unread\]$/i.test(l)) return false;
      if (/ltd|co\.|company|factory|trading/i.test(l) && l.length < 80) return false;
      if (l.length < 8) return false;
      return true;
    });
    if (!preview) continue;
    if (isLikelyOurOutboundLine(preview) || isLikelyAlibabaSystemNoise(preview)) continue;
    if (isInboundAlreadyQueued(conv.id, preview)) continue;
    const h = hashText(preview);
    if (progress.lastQueuedInboundHash === h) continue;

    const row = upsertSupplierReplyItem({
      conversationId: conv.id,
      campaignId: conv.campaign_id,
      supplierName: progress.supplierName || conv.supplier_name,
      product: conv.campaign_product || progress.campaignProduct || '',
      inboundMessage: preview,
      supplierId: progress.supplierId || conv.supplier_id || '',
      supplierConversationId: progress.supplierConversationId || `scid-${conv.id}`
    });
    if (row) {
      conversation.addMessage({
        conversationId: conv.id,
        direction: 'inbound',
        senderType: 'supplier',
        body: preview
      });
      conversation.updateConversationStatus(conv.id, 'REPLY_RECEIVED', {
        progress: {
          ...progress,
          contactName: progress.contactName || best.thread.contactName || contact,
          lastQueuedInboundHash: h,
          lastInboundPreview: preview.slice(0, 200),
          lastInboundAt: new Date().toISOString()
        }
      });
      console.log('Queued from inbox:', conv.supplier_name, '←', preview.slice(0, 60));
      queued++;
    }
    await humanDelay(300, 600);
  }
  return queued;
}

async function main() {
  const fromDb = await backfillFromDb();
  const fromInbox = await backfillFromInbox();
  console.log('Backfill done —', fromDb, 'from DB,', fromInbox, 'from inbox');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
