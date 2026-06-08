/**
 * Send one AI-generated reply in an Alibaba supplier chat (CDP).
 * Reuses the supplier's existing Chrome tab when open; opens Chrome if needed.
 * Usage: node scripts/conversation-rpa-reply.js --id <conversationId>
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadRpaCredsIntoEnv } = require('../lib/load-rpa-creds');
loadRpaCredsIntoEnv();

const conversation = require('../lib/conversation-engine');
const { ensureAlibabaChatSession } = require('../lib/alibaba-chat-session');
const { replyInSupplierChat, findChatInput, focusWebliteThread, verifyWebliteThread } = require('../lib/alibaba-supplier-rpa');
const path = require('path');
const { connectStealthOverCDP } = require('../lib/playwright-stealth');
const { ensureChromeCdp } = require('../lib/ensure-chrome-cdp');
const { ensureAlibabaUnblocked } = require('../lib/alibaba-captcha-recover');
const { ensureAlibabaLoggedIn } = require('../lib/website-login-rpa');
const MESSENGER_HOME = 'https://message.alibaba.com/message/messenger.htm';
const { closeJunkTabsOnly, labelJarvisTab } = require('../lib/rpa-chrome-tabs');
const { formatSupplierReplyCommand } = require('../lib/local-queue');
const {
  getWatchPageForConversation,
  pickCanonicalTabUrl,
  isAlibabaChatUrl,
  closeDuplicateSupplierTabs,
  closeDuplicateMessengerTabs
} = require('../lib/supplier-tab-manager');
const { verifyConversationBeforeAction } = require('../lib/conversation-identity');
const { buildConversationContext, replyMatchesProduct } = require('../lib/conversation-context');
const SHARED_PROFILE = path.join(__dirname, '..', '.jarvis-rpa-chrome-profile');

const args = process.argv.slice(2);
const idIdx = args.indexOf('--id');
const convId = idIdx >= 0 ? args[idIdx + 1] : '';

function scheduleCaptchaRetry(convId, conv, reply) {
  conversation.updateConversationStatus(convId, 'WAITING_REPLY', {
    failureReason: 'alibaba_captcha_block',
    nextAction: 'captcha_retry',
    progress: { ...(conv.progress || {}), pendingReply: reply }
  });
  conversation.enqueueJob({
    conversationId: convId,
    jobType: 'RPA_REPLY',
    priority: 20,
    scheduledAt: new Date(Date.now() + 3 * 60 * 1000).toISOString()
  });
}

async function main() {
  if (!convId) {
    console.error('Usage: node scripts/conversation-rpa-reply.js --id <conversationId>');
    process.exit(1);
  }

  process.env.RPA_AUTO_SLIDE_CAPTCHA = process.env.RPA_AUTO_SLIDE_CAPTCHA || '1';

  conversation.ensureConversationDb();
  const envConvId = String(process.env.RPA_CONVERSATION_ID || '').trim();
  if (envConvId && envConvId !== convId) {
    console.error('[reply] Conversation ID mismatch — arg:', convId, 'env:', envConvId);
    process.exit(1);
  }
  const resolved = conversation.resolveConversationForQueueItem({
    conversationId: convId,
    supplierId: process.env.RPA_SUPPLIER_ID,
    supplierConversationId: process.env.RPA_SUPPLIER_CONVERSATION_ID
  });
  if (!resolved.ok && process.env.RPA_FROM_QUEUE === '1') {
    console.error('[reply] Queue ID resolve failed:', resolved.reason || 'unknown');
    process.exit(1);
  }
  const conv = resolved.ok ? resolved.conv : conversation.getConversation(convId);
  if (!conv) {
    console.error('Conversation not found:', convId);
    process.exit(1);
  }

  const reply = (conv.progress || {}).pendingReply;
  if (!reply) {
    console.error('No pendingReply on conversation');
    process.exit(1);
  }

  const ctx = buildConversationContext(conv);
  if (!ctx.ok) {
    console.error('[reply] Missing context:', ctx.reason);
    process.exit(1);
  }
  if (!replyMatchesProduct(reply, ctx.product)) {
    console.error('[reply] Reply does not match campaign product:', ctx.product);
    process.exit(1);
  }

  const playwright = require('playwright');
  const port = process.env.RPA_CHROME_DEBUG_PORT || '9222';
  const fromQueue = process.env.RPA_FROM_QUEUE === '1';
  const queueRowId = process.env.RPA_QUEUE_ROW_ID || '';
  process.env.RPA_CHROME_DEBUG_PORT = port;
  if (fromQueue) {
    process.env.RPA_SUPPLIER_REPLY_QUEUE = '1';
    process.env.RPA_CONV_MODE = '0';
  } else {
    process.env.RPA_CONV_MODE = '1';
    process.env.RPA_FROM_QUEUE = '0';
  }

  const ready = await ensureChromeCdp({
    port: parseInt(port, 10),
    profileDir: SHARED_PROFILE,
    log: (m, ...a) => console.log('[reply]', m, ...a)
  });
  if (!ready) {
    console.error('CDP Chrome not available — run: npm run rpa-start');
    process.exit(1);
  }

  const cdp = await connectStealthOverCDP(playwright, {});
  if (!cdp) {
    console.error('Could not attach to Chrome');
    process.exit(1);
  }

  const { context } = cdp;
  const log = (m) => console.log('[reply]', m);
  console.log(
    '[reply] Supplier:',
    conv.supplier_name,
    '| conv:',
    convId,
    '| sup:',
    conv.supplier_id || (conv.progress || {}).supplierId || '—',
    '| Product:',
    ctx.product
  );

  let exitCode = 1;
  let supplierPage = null;
  try {
    const watch = await getWatchPageForConversation(context, conv, {
      log,
      dedicated: fromQueue,
      product: ctx.product
    });
    supplierPage = watch.page;
    const login = await ensureAlibabaLoggedIn(supplierPage, context, log, { timeout: 120000 });
    if (!login.ok) {
      console.error('[reply] Alibaba login failed:', login.reason || 'alibaba_login_required');
      conversation.updateConversationStatus(convId, conv.status, {
        failureReason: 'alibaba_login_required',
        nextAction: 'rpa_send',
        progress: { ...(conv.progress || {}), pendingReply: reply }
      });
      process.exit(1);
    }
    supplierPage = login.page || supplierPage;
    if (!/message\.alibaba/i.test(supplierPage.url() || '')) {
      await supplierPage.goto(MESSENGER_HOME, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
      await supplierPage.bringToFront().catch(() => {});
    }
    if (fromQueue && watch.label) {
      await labelJarvisTab(supplierPage, watch.label.replace(/^\[JARVIS\]\s*/, ''));
      try {
        const { registerQueueTab } = require('../lib/jarvis-tab-registry');
        registerQueueTab({
          queueId: queueRowId,
          url: supplierPage.url() || 'https://message.alibaba.com/message/messenger.htm',
          label: watch.label,
          command: formatSupplierReplyCommand({
            supplierName: conv.supplier_name,
            product: ctx.product,
            conversationId: convId,
            supplierId: conv.supplier_id || (conv.progress || {}).supplierId
          }),
          key: queueRowId ? `reply:${queueRowId}` : `reply:${convId}`
        });
      } catch (_) {}
    }
    await ensureAlibabaChatSession(supplierPage, log, { timeout: 12000 });

    const useMessenger = watch.mode === 'messenger' || watch.mode === 'weblite';

    if (useMessenger) {
      const focus = await focusWebliteThread(supplierPage, conv, log);
      if (!focus.ok || !focus.verified) {
        console.error('[reply] Could not focus correct Messenger thread:', focus.reason || 'focus_failed');
        conversation.addTimelineEntry(convId, 'RPA_BLOCKED', 'Could not focus messenger thread', focus);
        conversation.updateConversationStatus(convId, conv.status, {
          failureReason: 'wrong_weblite_thread: ' + (focus.reason || 'focus_failed'),
          nextAction: 'rpa_send',
          progress: { ...(conv.progress || {}), pendingReply: reply }
        });
        process.exit(1);
      }
      const verify = await verifyWebliteThread(supplierPage, conv, log);
      if (!verify.ok) {
        console.error('[reply] Wrong supplier thread — expected', conv.supplier_name, '| saw:', verify.seen || '');
        conversation.addTimelineEntry(convId, 'RPA_BLOCKED', 'Wrong messenger thread', verify);
        conversation.updateConversationStatus(convId, conv.status, {
          failureReason: 'wrong_weblite_thread',
          nextAction: 'rpa_send',
          progress: { ...(conv.progress || {}), pendingReply: reply }
        });
        process.exit(1);
      }
      log('Verified thread: ' + (verify.identity || '').slice(0, 80));
    } else {
      const identity = await verifyConversationBeforeAction(supplierPage, conv, log);
      if (!identity.ok) {
        console.error('[reply] Wrong supplier tab — expected', conv.supplier_name);
        conversation.addTimelineEntry(convId, 'RPA_BLOCKED', 'Wrong supplier tab', identity);
        process.exit(1);
      }
    }

    const chatAlreadyOpen = !!(await findChatInput(supplierPage));

    if (chatAlreadyOpen) {
      log('Chat tab open — replying in same page');
    } else if (!(await ensureAlibabaUnblocked(supplierPage, log, {
      maxAttempts: 3,
      retryUrl: conv.chat_url || conv.listing_url
    }))) {
      scheduleCaptchaRetry(convId, conv, reply);
      console.error('[reply] Captcha block — will retry in 3 min');
      exitCode = 2;
    }

    if (exitCode !== 2) {
      const sent = await replyInSupplierChat(supplierPage, reply, 15000, log, { conv: useMessenger ? conv : null });
      const tabUrl = pickCanonicalTabUrl(sent.chatPageUrl || supplierPage.url(), conv);
      const progress = { ...(conv.progress || {}), supplierTabUrl: tabUrl };

      if (sent.chatPageUrl && isAlibabaChatUrl(sent.chatPageUrl)) {
        conversation.updateConversationStatus(convId, conv.status, {
          chatUrl: sent.chatPageUrl,
          progress
        });
      } else {
        conversation.updateConversationStatus(convId, conv.status, { progress });
      }

      if (!fromQueue) {
        await closeDuplicateSupplierTabs(context, conv, supplierPage, log);
      }

      if (sent?.ok) {
        if (sent.reason === 'duplicate_message_skipped' && useMessenger) {
          console.error('[reply] Duplicate skip on unverified thread — not treating as sent');
          conversation.updateConversationStatus(convId, conv.status, {
            failureReason: 'duplicate_skip_unverified_thread',
            nextAction: 'rpa_send',
            progress: { ...(conv.progress || {}), pendingReply: reply }
          });
          process.exit(1);
        }
        if (useMessenger) {
          const afterSend = await verifyWebliteThread(supplierPage, conv, log);
          if (!afterSend.ok) {
            console.error('[reply] Send succeeded but thread identity wrong after send');
            conversation.updateConversationStatus(convId, conv.status, {
              failureReason: 'post_send_wrong_thread',
              nextAction: 'rpa_send',
              progress: { ...(conv.progress || {}), pendingReply: reply }
            });
            process.exit(1);
          }
        }
        conversation.addMessage({
          conversationId: convId,
          direction: 'outbound',
          senderType: 'ai',
          body: reply,
          raw: { product: ctx.product, supplier: conv.supplier_name }
        });
        delete progress.pendingReply;
        delete progress._replyAttempts;
        progress.campaignProduct = ctx.product;
        conversation.updateConversationStatus(convId, 'REPLY_SENT', {
          progress,
          lastAiMsgAt: new Date().toISOString(),
          nextAction: 'watch',
          failureReason: ''
        });
        conversation.addTimelineEntry(convId, 'RPA_SENT', reply.slice(0, 200), {
          product: ctx.product,
          supplier: conv.supplier_name
        });
        conversation.updateConversationStatus(convId, 'WAITING_REPLY', {
          progress,
          lastAiMsgAt: new Date().toISOString(),
          nextAction: 'watch'
        });
        if (fromQueue && queueRowId) {
          try {
            const { registerQueueTab } = require('../lib/jarvis-tab-registry');
            const tabUrl = pickCanonicalTabUrl(sent.chatPageUrl || supplierPage.url(), conv);
            registerQueueTab({
              queueId: queueRowId,
              url: tabUrl || supplierPage.url(),
              label: watch.label || `reply: ${conv.supplier_name} · ${ctx.product}`,
              command: formatSupplierReplyCommand({
                supplierName: conv.supplier_name,
                product: ctx.product,
                conversationId: convId,
                supplierId: conv.supplier_id || (conv.progress || {}).supplierId
              }),
              key: `reply:${queueRowId}`
            });
            const { updateQueueRow } = require('../lib/local-queue');
            updateQueueRow(queueRowId, {
              tabLabel: watch.label || '',
              tabUrl: tabUrl || supplierPage.url() || ''
            });
          } catch (_) {}
        }
        log(fromQueue ? 'Sent OK — shared Messenger tab' : 'Sent OK — supplier tab kept open');
        exitCode = 0;
      } else if (sent?.reason === 'alibaba_captcha_block') {
        scheduleCaptchaRetry(convId, conv, reply);
        exitCode = 2;
      } else {
        const failReason = sent?.reason || 'rpa_send_failed';
        console.error('[reply] Send failed:', failReason);
        conversation.updateConversationStatus(convId, conv.status, {
          failureReason: 'rpa_reply_failed: ' + failReason,
          nextAction: 'rpa_send',
          progress: {
            ...(conv.progress || {}),
            pendingReply: reply,
            lastRpaError: failReason,
            lastRpaErrorAt: new Date().toISOString()
          }
        });
        exitCode = 1;
      }
    }
  } finally {
    if (supplierPage) await closeDuplicateMessengerTabs(context, supplierPage, log);
    await closeJunkTabsOnly(context, supplierPage, log);
  }
  process.exit(exitCode);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
