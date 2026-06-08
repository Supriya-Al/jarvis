/**
 * Process a supplier_reply queue item: AI analyze → RPA send → session report.
 * Usage: node scripts/queue-supplier-reply.js --queue-id <id> --conversation-id <convId>
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadRpaCredsIntoEnv } = require('../lib/load-rpa-creds');
loadRpaCredsIntoEnv();

const { spawnSync } = require('child_process');
const path = require('path');
const conversation = require('../lib/conversation-engine');
const { analyzeSupplierReply } = require('../lib/conversation-engine/ai-decision');
const { buildConversationContext, replyMatchesProduct } = require('../lib/conversation-context');
const { writeReport, clearReport } = require('../lib/rpa-task-result');
const { loadQueue, updateQueueRow, supplierReplyTrackingNotes } = require('../lib/local-queue');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const queueId =
  process.env.RPA_QUEUE_ROW_ID ||
  (args.indexOf('--queue-id') >= 0 ? args[args.indexOf('--queue-id') + 1] : '');
const convId =
  process.env.RPA_CONVERSATION_ID ||
  (args.indexOf('--conversation-id') >= 0 ? args[args.indexOf('--conversation-id') + 1] : '');

function failReport(reason, extra = {}) {
  writeReport(ROOT, {
    success: false,
    taskKind: 'supplier_reply',
    failureReason: reason,
    conversationId: convId,
    queueId,
    ...extra
  });
  process.exit(1);
}

async function main() {
  if (!queueId || !convId) {
    console.error('Usage: node scripts/queue-supplier-reply.js --queue-id <id> --conversation-id <convId>');
    process.exit(1);
  }

  clearReport(ROOT);
  conversation.ensureConversationDb();

  const queueRow = loadQueue().find((r) => r.id === queueId);
  if (!queueRow) failReport('queue_row_not_found');
  if (queueRow.conversationId && queueRow.conversationId !== convId) {
    failReport('conversation_id_mismatch');
  }

  const resolved = conversation.resolveConversationForQueueItem({
    conversationId: convId,
    supplierId: queueRow.supplierId,
    supplierConversationId: queueRow.supplierConversationId
  });
  if (!resolved.ok) failReport(resolved.reason || 'conversation_resolve_failed', resolved);
  const conv = resolved.conv;

  const ctx = buildConversationContext(conv);
  if (!ctx.ok) failReport(ctx.reason || 'missing_context');

  const { campaign, messages } = ctx;
  const { isLikelyAlibabaSystemNoise } = require('../lib/alibaba-chat-negotiation');
  const queueInbound = String(queueRow.inboundMessage || queueRow.supplierReplyPreview || '').trim();
  let latest = null;
  if (queueInbound) {
    latest = { body: queueInbound };
  } else {
    const inbound = messages.filter((m) => m.direction === 'inbound');
    latest = inbound[inbound.length - 1];
  }
  if (!latest?.body) failReport('no_inbound_message');

  if (isLikelyAlibabaSystemNoise(latest.body)) {
    console.log('[queue-reply] Skip — Alibaba system UI text, not a supplier message');
    updateQueueRow(queueId, {
      replySent: '',
      notes: 'Skipped Alibaba UI banner — awaiting real supplier message'
    });
    writeReport(ROOT, {
      success: true,
      taskKind: 'supplier_reply',
      outcome: 'skipped',
      skipReason: 'alibaba_system_noise',
      conversationId: convId,
      queueId,
      skipped: true,
      notes: 'Skipped — Alibaba system banner, not a supplier message'
    });
    process.exit(0);
  }

  console.log(
    '[queue-reply] AI analyze →',
    conv.supplier_name,
    '| conv:',
    convId,
    '| sup:',
    resolved.supplierId || conv.supplier_id,
    '| product:',
    campaign.product
  );
  conversation.updateConversationStatus(conv.id, 'AI_PROCESSING', { nextAction: 'ai' });

  const decision = await analyzeSupplierReply({
    campaign,
    conversation: conv,
    messages,
    latestSupplierText: latest.body,
    targetInbound: queueInbound || latest.body
  });

  conversation.addAiAction({
    conversationId: conv.id,
    model: decision.model || decision.source,
    input: { latest: latest.body.slice(0, 300), product: campaign.product },
    output: decision,
    decision: decision.decision
  });

  if (decision.goalMet || decision.decision === 'close_deal') {
    conversation.updateConversationStatus(conv.id, 'DEAL_CLOSED', {
      goalMet: true,
      progress: { ...(conv.progress || {}), ...decision.extracted, campaignProduct: campaign.product },
      nextAction: 'closed'
    });
    conversation.addTimelineEntry(conv.id, 'GOAL_COMPLETED', 'Quotation received', {
      product: campaign.product
    });
    updateQueueRow(queueId, { replySent: '(deal closed — no reply needed)' });
    writeReport(ROOT, {
      success: true,
      taskKind: 'supplier_reply',
      outcome: 'deal_closed',
      conversationId: convId,
      queueId,
      supplierName: conv.supplier_name,
      product: campaign.product,
      replySent: '',
      dealClosed: true,
      notes: `Deal closed — quotation received from ${conv.supplier_name} for ${campaign.product}`
    });
    process.exit(0);
  }

  if (decision.decision === 'wait' || !decision.reply) {
    conversation.updateConversationStatus(conv.id, 'WAITING_REPLY', { nextAction: 'watch' });
    updateQueueRow(queueId, {
      replySent: '(waiting — no reply needed)',
      notes: decision.reasoning ? `Skipped: ${decision.reasoning}` : 'No reply needed'
    });
    writeReport(ROOT, {
      success: true,
      taskKind: 'supplier_reply',
      outcome: 'waiting',
      skipReason: decision.reasoning || 'wait',
      conversationId: convId,
      queueId,
      supplierName: conv.supplier_name,
      product: campaign.product,
      replySent: '',
      waited: true,
      notes: `No reply sent — waiting (${decision.reasoning || 'AI wait'})`
    });
    process.exit(0);
  }

  if (!replyMatchesProduct(decision.reply, campaign.product)) {
    failReport('reply_product_mismatch', {
      supplierName: conv.supplier_name,
      product: campaign.product,
      attemptedReply: decision.reply.slice(0, 200)
    });
  }

  const { shouldSkipAutoReply } = require('../lib/alibaba-chat-negotiation');
  const sendSkip = shouldSkipAutoReply({
    messages,
    latestInbound: latest.body,
    proposedReply: decision.reply,
    product: campaign.product,
    targetInbound: queueInbound || latest.body
  });
  if (sendSkip.skip) {
    console.log('[queue-reply] Skip send —', sendSkip.reason);
    conversation.updateConversationStatus(conv.id, 'WAITING_REPLY', { nextAction: 'watch' });
    updateQueueRow(queueId, {
      replySent: sendSkip.reason === 'duplicate_reply_text' ? decision.reply : '',
      notes: `Skipped duplicate: ${sendSkip.reason}`
    });
    writeReport(ROOT, {
      success: true,
      taskKind: 'supplier_reply',
      outcome: 'skipped',
      skipReason: sendSkip.reason,
      conversationId: convId,
      queueId,
      supplierName: conv.supplier_name,
      product: campaign.product,
      replySent: '',
      skipped: true,
      notes: `No reply sent — skipped (${sendSkip.reason})`
    });
    process.exit(0);
  }

  conversation.updateConversationStatus(conv.id, 'RESPONDING', {
    nextAction: 'rpa_send',
    progress: {
      ...(conv.progress || {}),
      pendingReply: decision.reply,
      campaignProduct: campaign.product,
      campaignId: conv.campaign_id,
      replyForSupplier: conv.supplier_name
    }
  });
  conversation.addTimelineEntry(conv.id, 'AI_REPLY_QUEUED', decision.reply.slice(0, 120), {
    product: campaign.product
  });

  console.log('[queue-reply] RPA send →', conv.supplier_name);
  const result = spawnSync(
    process.execPath,
    [path.join(__dirname, 'conversation-rpa-reply.js'), '--id', conv.id],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        RPA_QUEUE_ROW_ID: queueId,
        RPA_CONVERSATION_ID: convId,
        RPA_SUPPLIER_ID: resolved.supplierId || queueRow.supplierId || conv.supplier_id || '',
        RPA_SUPPLIER_CONVERSATION_ID:
          resolved.supplierConversationId || queueRow.supplierConversationId || `scid-${convId}`,
        RPA_CHROME_DEBUG_PORT: process.env.RPA_CHROME_DEBUG_PORT || '9222',
        RPA_AUTO_SLIDE_CAPTCHA: '1',
        RPA_SUPPLIER_REPLY_QUEUE: '1',
        RPA_FROM_QUEUE: '1',
        RPA_NO_STDIN_PAUSE: '1',
        RPA_LOGIN_TIMEOUT_MS: process.env.RPA_LOGIN_TIMEOUT_MS || '120000'
      },
      timeout: 10 * 60 * 1000,
      windowsHide: false
    }
  );

  const exitCode = typeof result.status === 'number' ? result.status : 1;
  const stderr = String(result.stderr || '').trim();
  const stdout = String(result.stdout || '').trim();

  if (exitCode === 2) {
    failReport('captcha_block — will retry when queue item is reset', {
      supplierName: conv.supplier_name,
      product: campaign.product
    });
  }

  if (exitCode !== 0) {
    const detail =
      stderr.match(/Send failed:\s*(\S+)/)?.[1] ||
      stderr.slice(-200) ||
      stdout.slice(-200) ||
      'rpa_send_failed';
    conversation.updateConversationStatus(conv.id, 'FAILED', {
      failureReason: 'rpa_reply_failed: ' + detail,
      nextAction: 'manual'
    });
    failReport(detail, {
      supplierName: conv.supplier_name,
      product: campaign.product,
      attemptedReply: decision.reply.slice(0, 200)
    });
  }

  conversation.updateConversationStatus(conv.id, 'WAITING_REPLY', {
    lastAiMsgAt: new Date().toISOString(),
    nextAction: 'watch',
    progress: {
      ...(conv.progress || {}),
      campaignProduct: campaign.product
    }
  });

  updateQueueRow(queueId, { replySent: decision.reply });
  writeReport(ROOT, {
    success: true,
    taskKind: 'supplier_reply',
    outcome: 'sent',
    conversationId: convId,
    queueId,
    supplierName: conv.supplier_name,
    product: campaign.product,
    replySent: decision.reply,
    supplierMessage: latest.body.slice(0, 300),
    notes:
      supplierReplyTrackingNotes({
        conversationId: convId,
        supplierId: (conv.progress || {}).supplierId || conv.supplier_id,
        product: campaign.product,
        phase: 'sent'
      }) || `Reply sent to ${conv.supplier_name} about ${campaign.product}`
  });
  console.log('[queue-reply] Done — reply sent');
  process.exit(0);
}

main().catch((e) => {
  console.error('[queue-reply] Fatal:', e.message);
  failReport(e.message);
});
