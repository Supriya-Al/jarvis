/**
 * Background watcher: detect new supplier replies on Alibaba chats.
 * Verifies supplier identity + product context before ingesting messages.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const path = require('path');
const conversation = require('../lib/conversation-engine');
const {
  scrapeAlibabaChatVisible,
  scrapeAlibabaChatFromPanel,
  scrapeWebliteMessenger,
  focusWebliteThread,
  verifyWebliteThread,
  findChatInput,
  ensureSupplierChatOpen
} = require('../lib/alibaba-supplier-rpa');
const {
  diffNewChatLines,
  pickLatestSupplierQuestion,
  isLikelyOurOutboundLine,
  isLikelyListingPageNoise,
  isLikelyAlibabaSystemNoise
} = require('../lib/alibaba-chat-negotiation');
const { cleanWebliteMessageText } = require('../lib/alibaba-structured-chat');
const {
  scrapeStructuredChatMessages,
  syncScrapedMessages
} = require('../lib/alibaba-structured-chat');
const {
  verifyConversationBeforeAction,
  isContactNameOnlyStub,
  isInvalidMessengerContactName
} = require('../lib/conversation-identity');
const { productKeywords } = require('../lib/conversation-context');
const { connectStealthOverCDP, humanDelay } = require('../lib/playwright-stealth');
const { ensureChromeCdp } = require('../lib/ensure-chrome-cdp');
const SHARED_PROFILE = path.join(__dirname, '..', '.jarvis-rpa-chrome-profile');
const { closeJunkTabsOnly } = require('../lib/rpa-chrome-tabs');
const { detectCaptchaOrBlock } = require('../lib/website-login-rpa');
const { ensureAlibabaChatSession } = require('../lib/alibaba-chat-session');
const { ensureAlibabaLoggedIn } = require('../lib/website-login-rpa');
const {
  getWatchPageForConversation,
  pickCanonicalTabUrl,
  isAlibabaChatUrl,
  closeDuplicateMessengerTabs,
  ensureAlibabaMessengerPage
} = require('../lib/supplier-tab-manager');
const {
  hasRunningCommand,
  upsertSupplierReplyItem,
  isInboundAlreadyQueued,
  supplierReplyRowsForConversation,
  shouldPauseWatcherForOutreach
} = require('../lib/local-queue');

const POLL_MS = parseInt(process.env.CONV_WATCH_POLL_MS || '45000', 10) || 45000;
const CDP_PORT = process.env.RPA_CHROME_DEBUG_PORT || '9222';

function log(...a) {
  console.log('[conv-watcher]', new Date().toLocaleTimeString('en-IN'), ...a);
}

function saveSupplierTabUrl(conv, page) {
  const url = pickCanonicalTabUrl(page.url(), conv);
  if (!url) return;
  const progress = {
    ...(conv.progress || {}),
    supplierTabUrl: url,
    campaignProduct: conv.campaign_product,
    campaignId: conv.campaign_id
  };
  const extra = { progress };
  if (isAlibabaChatUrl(url)) extra.chatUrl = url;
  conversation.updateConversationStatus(conv.id, conv.status, extra);
}

async function scrapeConversation(context, conv) {
  if (shouldPauseWatcherForOutreach()) {
    log('Outreach/search running — skip scrape for', conv.supplier_name);
    return { snippets: [], identityOk: false };
  }
  try {
    const watch = await getWatchPageForConversation(context, conv, log);
    let page = watch.page;

    const login = await ensureAlibabaLoggedIn(page, context, log, { timeout: 90000 });
    if (!login.ok) {
      log('Login required for', conv.supplier_name, '—', login.reason || 'skipped');
      return { snippets: [], identityOk: false };
    }
    page = login.page || page;

    saveSupplierTabUrl(conv, page);
    await ensureAlibabaChatSession(page, log, { timeout: 12000 });

    if (await detectCaptchaOrBlock(page)) {
      log('CAPTCHA/block on', conv.supplier_name, '— auto slide…');
      const { ensureAlibabaUnblocked } = require('../lib/alibaba-captcha-recover');
      const ok = await ensureAlibabaUnblocked(page, log, {
        maxAttempts: 2,
        retryUrl: conv.chat_url || conv.listing_url
      });
      if (!ok) {
        conversation.updateConversationStatus(conv.id, conv.status, {
          failureReason: 'alibaba_captcha_block',
          nextAction: 'captcha_retry'
        });
        return { snippets: [], identityOk: true };
      }
    }

    // Primary path: global Alibaba Messenger iframe (all suppliers in sidebar).
    log('Weblite scrape for', conv.supplier_name, '|', conv.campaign_product || 'product');
    const focus = await focusWebliteThread(page, conv, log);
    if (!focus.ok || !focus.verified) {
      log('Skip — could not focus messenger thread for', conv.supplier_name, focus.reason || '');
      conversation.addTimelineEntry(conv.id, 'WATCH_SKIP', 'Could not focus messenger thread', focus);
      return { snippets: [], identityOk: false };
    }
    const verify = await verifyWebliteThread(page, conv, log);
    if (!verify.ok) {
      log('Skip — wrong messenger thread for', conv.supplier_name, '| saw:', (verify.seen || '').slice(0, 60));
      conversation.addTimelineEntry(conv.id, 'WATCH_SKIP', 'Wrong messenger thread', verify);
      return { snippets: [], identityOk: false };
    }

    let structured = await scrapeWebliteMessenger(page, conv, log, { skipFocus: true });
    if (structured.length >= 1) {
      log('Weblite OK —', structured.length, 'message(s) for', conv.supplier_name);
      return { snippets: structured, identityOk: true, chatPage: page };
    }

    // Legacy fallback: product-page chat panel (only if messenger had no messages).
    if (watch.mode !== 'messenger' && watch.mode !== 'weblite') {
      const identity = await verifyConversationBeforeAction(page, conv, log);
      if (!identity.ok) {
        log('Skip — wrong supplier tab:', conv.supplier_name, identity.reason || '');
        conversation.addTimelineEntry(conv.id, 'WATCH_SKIP', 'Wrong supplier tab', identity);
        return { snippets: [], identityOk: false };
      }
    }

    let chatPage = page;
    const hasChat = !!(await findChatInput(chatPage));
    if (!hasChat) {
      log('Weblite empty — trying Chat now for', conv.supplier_name);
      const opened = await ensureSupplierChatOpen(page, 12000, log);
      if (opened.ok) {
        chatPage = opened.page;
        saveSupplierTabUrl(conv, chatPage);
      } else {
        log('Could not open chat:', opened.reason || 'unknown');
        return { snippets: [], identityOk: true };
      }
    }

    structured = await scrapeWebliteMessenger(page, conv, log);
    if (structured.length >= 1) {
      return { snippets: structured, identityOk: true, chatPage: page };
    }

    structured = await scrapeStructuredChatMessages(chatPage);
    if (structured.length < 2) {
      const panel = await scrapeAlibabaChatFromPanel(chatPage).catch(() => []);
      if (panel.length >= 2) {
        structured = panel.map((text) => ({ text, direction: 'unknown' }));
      } else {
        const flat = await scrapeAlibabaChatVisible(chatPage);
        structured = flat.map((text) => ({ text, direction: 'unknown' }));
      }
    }
    return { snippets: structured, identityOk: true, chatPage };
  } catch (e) {
    log('Scrape failed', conv.id, e.message);
    return { snippets: [], identityOk: false };
  }
}

function hashText(text) {
  return require('crypto')
    .createHash('sha256')
    .update(String(text || '').trim().toLowerCase())
    .digest('hex')
    .slice(0, 32);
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

function ensureSupplierConversationTracking(conv) {
  const progress = conv.progress || {};
  if (progress.supplierConversationId && progress.supplierId && progress.supplierName) return;
  const nextProgress = {
    ...progress,
    supplierConversationId: progress.supplierConversationId || `scid-${conv.id}`,
    supplierId: progress.supplierId || conv.supplier_id || '',
    supplierName: progress.supplierName || conv.supplier_name || '',
    campaignProduct: progress.campaignProduct || conv.campaign_product || '',
    conversationState: conv.status
  };
  conversation.updateConversationStatus(conv.id, conv.status, { progress: nextProgress });
  conv.progress = nextProgress;
}

/** Inbound already in DB but never turned into a queue item (e.g. after a watcher crash). */
function findUnqueuedSupplierReply(conv) {
  const messages = conversation.getMessages(conv.id, 100);
  const progress = conv.progress || {};
  const latest = pickBestInbound(messages);
  if (!latest) return null;
  const body = cleanWebliteMessageText(latest.body || '') || latest.body || '';
  const h = hashText(body);
  const norm = body.trim();
  const prior = supplierReplyRowsForConversation(conv.id).filter(
    (r) => String(r.inboundMessage || '').trim() === norm
  );
  if (prior.some((r) => r.outcome === 'sent' || !!String(r.replySent || '').trim())) return null;
  if (progress.lastQueuedInboundHash === h) {
    const retriable = prior.some(
      (r) =>
        r.status === 'Completed' &&
        (r.outcome === 'skipped' || r.outcome === 'waiting' || !String(r.replySent || '').trim())
    );
    if (!retriable) return null;
  }
  return body;
}

async function processConversation(context, conv) {
  const fresh = conversation.getConversation(conv.id);
  if (fresh) conv = fresh;
  ensureSupplierConversationTracking(conv);
  const progress = conv.progress || {};
  const supplierId = progress.supplierId || conv.supplier_id || '';
  const supplierConversationId = progress.supplierConversationId || `scid-${conv.id}`;
  if (isInvalidMessengerContactName(progress.contactName)) {
    const fixed = { ...progress };
    delete fixed.contactName;
    conversation.updateConversationStatus(conv.id, conv.status, { progress: fixed });
    conv.progress = fixed;
  }

  // Keep watching during pipeline states so a second supplier message can queue while RPA runs.
  const watchable = [
    'WAITING_REPLY',
    'REPLY_RECEIVED',
    'AI_PROCESSING',
    'RESPONDING',
    'REPLY_SENT',
    'INITIALIZING',
    'DEAL_CLOSED'
  ];
  if (!watchable.includes(conv.status)) {
    return;
  }

  const { snippets, identityOk } = await scrapeConversation(context, conv);
  const activeConv = conv;
  const product = activeConv.campaign_product || (activeConv.progress || {}).campaignProduct || '';

  conversation.updateConversationStatus(activeConv.id, activeConv.status, {
    lastWatcherCheckAt: new Date().toISOString()
  });

  if (!identityOk || !snippets.length) return;

  let latestInbound = null;
  try {
    if (Array.isArray(snippets) && snippets[0]?.text) {
      latestInbound = syncScrapedMessages(activeConv, snippets, product);
    }
  } catch (e) {
    log('syncScrapedMessages error:', e.message);
  }

  if (!latestInbound) {
    const messages = conversation.getMessages(activeConv.id, 80);
    const baseline = messages.map((m) => m.body);
    const ourSent = messages.filter((m) => m.direction === 'outbound').map((m) => m.body);
    const flat = snippets.map((s) => (typeof s === 'string' ? s : s.text));
    const newLines = diffNewChatLines(baseline, flat);
    const keys = productKeywords(product);
    const supplierLines = newLines.filter((line) => {
      if (isLikelyOurOutboundLine(line) || isLikelyListingPageNoise(line) || isLikelyAlibabaSystemNoise(line)) return false;
      if (line.length < 6) return false;
      if (keys.length && line.length > 100) {
        const low = line.toLowerCase();
        if (!keys.some((k) => low.includes(k)) && !/\b(moq|price|\$|₹|quote)\b/i.test(low)) return false;
      }
      return true;
    });
    if (!supplierLines.length) return;
    latestInbound =
      pickLatestSupplierQuestion(supplierLines, ourSent) || supplierLines[supplierLines.length - 1];
    const added = conversation.addMessage({
      conversationId: activeConv.id,
      direction: 'inbound',
      senderType: 'supplier',
      body: latestInbound
    });
    if (!added) {
      latestInbound = findUnqueuedSupplierReply(activeConv);
      if (!latestInbound) return;
    }
  }

  if (!latestInbound) {
    latestInbound = findUnqueuedSupplierReply(activeConv);
    if (!latestInbound) return;
  }

  const inboundText = String(latestInbound).trim();
  if (isInboundAlreadyQueued(activeConv.id, inboundText)) {
    log('Skip duplicate — same inbound already Queued/Processing for', activeConv.supplier_name);
    return;
  }

  if (activeConv.status === 'DEAL_CLOSED' && activeConv.goal_met) {
    log('Deal closed for', activeConv.supplier_name, '— not queuing further replies');
    return;
  }

  if (
    isLikelyOurOutboundLine(inboundText) ||
    isLikelyListingPageNoise(inboundText) ||
    isLikelyAlibabaSystemNoise(inboundText) ||
    isContactNameOnlyStub(inboundText)
  ) {
    log('Skip queue — not a supplier message |', activeConv.supplier_name);
    return;
  }

  const wasClosed = activeConv.status === 'DEAL_CLOSED';
  log(
    'New reply:',
    activeConv.supplier_name,
    `conv:${activeConv.id}`,
    `sup:${supplierId || '—'}`,
    `[${product}]`,
    '—',
    inboundText.slice(0, 60)
  );
  conversation.updateConversationStatus(activeConv.id, 'REPLY_RECEIVED', {
    lastSupplierMsgAt: new Date().toISOString(),
    nextAction: 'queue_reply',
    failureReason: wasClosed ? '' : undefined
  });
  conversation.addEvent({
    conversationId: activeConv.id,
    eventType: 'SUPPLIER_REPLY',
    payload: {
      text: String(latestInbound).slice(0, 500),
      product,
      supplier: activeConv.supplier_name
    }
  });
  conversation.addTimelineEntry(activeConv.id, 'SUPPLIER_REPLY', String(latestInbound).slice(0, 120), {
    product
  });

  const activeProgress = activeConv.progress || {};
  const row = upsertSupplierReplyItem({
    conversationId: activeConv.id,
    campaignId: activeConv.campaign_id,
    supplierName: activeProgress.supplierName || activeConv.supplier_name,
    product,
    inboundMessage: inboundText,
    supplierId: activeProgress.supplierId || activeConv.supplier_id || supplierId,
    supplierConversationId: activeProgress.supplierConversationId || supplierConversationId
  });
  if (row) {
    conversation.updateConversationStatus(activeConv.id, 'REPLY_RECEIVED', {
      progress: {
        ...(activeConv.progress || {}),
        supplierConversationId: `scid-${activeConv.id}`,
        conversationState: 'REPLY_RECEIVED',
        lastInboundPreview: String(latestInbound).slice(0, 200),
        lastInboundAt: new Date().toISOString(),
        lastQueuedInboundHash: hashText(latestInbound)
      }
    });
    log(
      'Queue item created:',
      row.id,
      'conv:',
      activeConv.id,
      'sup:',
      row.supplierId || supplierId,
      '—',
      activeConv.supplier_name,
      row.replyRound ? `(round ${row.replyRound})` : ''
    );
  }
  return row;
}

async function poll() {
  conversation.ensureConversationDb();

  if (shouldPauseWatcherForOutreach()) {
    log('Queue outreach/search running — watcher paused (protects Chrome tabs)');
    return;
  }

  const rows = conversation.getConversationsForWatcher();
  if (!rows.length) {
    log('No active conversations to watch.');
    return;
  }

  let playwright;
  try {
    playwright = require('playwright');
  } catch (e) {
    log('Install playwright:', e.message);
    return;
  }

  process.env.RPA_CHROME_DEBUG_PORT = CDP_PORT;
  process.env.RPA_CONV_MODE = '1';
  process.env.RPA_FROM_QUEUE = '0';

  const ready = await ensureChromeCdp({
    port: parseInt(CDP_PORT, 10),
    profileDir: SHARED_PROFILE,
    log: (...a) => log(...a)
  });
  if (!ready) {
    log('Chrome CDP not available — could not start Chrome');
    return;
  }

  const cdp = await connectStealthOverCDP(playwright, {});
  if (!cdp) {
    log('Could not attach to Chrome on port', CDP_PORT);
    return;
  }

  const { context } = cdp;
  log('Watching', rows.length, 'conversation(s) — supplier + product verified…');

  for (const conv of rows) {
    if (shouldPauseWatcherForOutreach()) {
      log('Outreach/search started — stopping watcher mid-cycle');
      break;
    }
    try {
      await processConversation(context, conv);
      await humanDelay(2000, 4000);
    } catch (e) {
      log('Error on', conv.id, e.message);
    }
  }

  if (shouldPauseWatcherForOutreach() || hasRunningCommand()) {
    log('Queue RPA running — skipping tab collapse (avoids killing active search tab)');
  } else {
    try {
      const messenger = await ensureAlibabaMessengerPage(context, log);
      await closeDuplicateMessengerTabs(context, messenger, log);
    } catch (_) {}
    await closeJunkTabsOnly(context, context.pages().find((p) => !p.isClosed()) || null, log);
  }
}

log('Supplier reply watcher — every', POLL_MS / 1000, 's');
if (process.argv.includes('--once')) {
  poll().then(() => process.exit(0)).catch((e) => {
    console.error(e);
    process.exit(1);
  });
} else {
  poll();
  setInterval(poll, POLL_MS);
}
