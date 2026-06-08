/**
 * Process conversation queue: AI analyze → schedule RPA reply.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadRpaCredsIntoEnv } = require('../lib/load-rpa-creds');
loadRpaCredsIntoEnv();

const { spawnSync } = require('child_process');
const path = require('path');
const conversation = require('../lib/conversation-engine');
const { hasRunningCommand, resetStuckRunning } = require('../lib/local-queue');
const { analyzeSupplierReply } = require('../lib/conversation-engine/ai-decision');
const { buildConversationContext, replyMatchesProduct } = require('../lib/conversation-context');

const POLL_MS = parseInt(process.env.CONV_PROC_POLL_MS || '20000', 10) || 20000;
const MIN_REPLY_GAP_MS = parseInt(process.env.CONV_REPLY_GAP_MS || '75000', 10) || 75000;
const STUCK_JOB_MS = parseInt(process.env.CONV_STUCK_JOB_MS || '600000', 10) || 600000;
const ROOT = path.join(__dirname, '..');
let lastRpaReplyAt = 0;

function log(...a) {
  console.log('[conv-processor]', new Date().toLocaleTimeString('en-IN'), ...a);
}

async function handleAiAnalyze(job) {
  const conv = conversation.getConversation(job.conversation_id);
  if (!conv) return;

  if (['RESPONDING', 'AI_PROCESSING'].includes(conv.status) && conversation.hasPendingConversationJob(conv.id, ['RPA_REPLY'])) {
    conversation.completeJob(job.id, true, 'RPA reply already queued');
    return;
  }

  const ctx = buildConversationContext(conv);
  if (!ctx.ok) {
    conversation.completeJob(job.id, false, ctx.reason || 'no context');
    log('AI skipped —', conv.supplier_name, ctx.reason);
    return;
  }

  conversation.updateConversationStatus(conv.id, 'AI_PROCESSING', { nextAction: 'ai' });

  const { campaign, messages } = ctx;
  const inbound = messages.filter((m) => m.direction === 'inbound');
  const latest = inbound[inbound.length - 1];
  if (!latest) {
    conversation.completeJob(job.id, false, 'no inbound message');
    return;
  }

  log('AI analyze →', conv.supplier_name, '| product:', campaign.product);

  const decision = await analyzeSupplierReply({
    campaign,
    conversation: conv,
    messages,
    latestSupplierText: latest.body
  });

  conversation.addAiAction({
    conversationId: conv.id,
    model: decision.model || decision.source,
    input: { latest: latest.body.slice(0, 300) },
    output: decision,
    decision: decision.decision
  });

  if (decision.goalMet || decision.decision === 'close_deal') {
    conversation.updateConversationStatus(conv.id, 'DEAL_CLOSED', {
      goalMet: true,
      progress: {
        ...conv.progress,
        ...decision.extracted,
        campaignProduct: campaign.product
      },
      nextAction: 'closed'
    });
    conversation.addTimelineEntry(conv.id, 'GOAL_COMPLETED', 'Quotation / documents received', {
      product: campaign.product,
      extracted: decision.extracted
    });
    conversation.completeJob(job.id, true);
    log('Deal closed:', conv.supplier_name, '—', campaign.product);
    return;
  }

  if (decision.decision === 'wait' || !decision.reply) {
    conversation.updateConversationStatus(conv.id, 'WAITING_REPLY', { nextAction: 'watch' });
    conversation.enqueueJob({
      conversationId: conv.id,
      jobType: 'WATCH',
      priority: 80,
      scheduledAt: new Date(Date.now() + 90000).toISOString()
    });
    conversation.completeJob(job.id, true);
    return;
  }

  if (!replyMatchesProduct(decision.reply, campaign.product)) {
    conversation.completeJob(job.id, false, 'reply product mismatch');
    log('Blocked reply — wrong product context for', conv.supplier_name);
    return;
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
  conversation.enqueueJob({
    conversationId: conv.id,
    jobType: 'RPA_REPLY',
    priority: 20
  });
  conversation.completeJob(job.id, true);
  log('AI reply queued for', conv.supplier_name);
}

function handleRpaReply(job) {
  const conv = conversation.getConversation(job.conversation_id);
  if (!conv) {
    conversation.completeJob(job.id, false, 'conversation missing');
    return;
  }

  const replyText = (conv.progress || {}).pendingReply;
  if (!replyText) {
    if (conv.status === 'WAITING_REPLY') {
      conversation.completeJob(job.id, true, 'reply already sent');
      return;
    }
    conversation.completeJob(job.id, false, 'no pendingReply in progress');
    return;
  }

  log('RPA send →', conv.supplier_name);
  const result = spawnSync(
    process.execPath,
    [path.join(__dirname, 'conversation-rpa-reply.js'), '--id', conv.id],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        RPA_CHROME_DEBUG_PORT: process.env.RPA_CHROME_DEBUG_PORT || '9222',
        RPA_AUTO_SLIDE_CAPTCHA: '1',
        RPA_CONV_MODE: '1'
      },
      timeout: 10 * 60 * 1000,
      windowsHide: false
    }
  );

  lastRpaReplyAt = Date.now();
  const exitCode = typeof result.status === 'number' ? result.status : 1;
  const stderr = String(result.stderr || '').trim();
  const stdout = String(result.stdout || '').trim();
  if (stderr) log('RPA stderr:', stderr.slice(-400));
  if (stdout && exitCode !== 0) log('RPA stdout:', stdout.slice(-400));

  const fresh = conversation.getConversation(conv.id) || conv;
  const rpaDetail =
    (fresh.progress || {}).lastRpaError ||
    stderr.match(/Send failed:\s*(\S+)/)?.[1] ||
    stderr.match(/ReferenceError:.+/)?.[0] ||
    stdout.match(/Send failed:\s*(\S+)/)?.[1] ||
    '';
  if (exitCode === 2) {
    conversation.completeJob(job.id, false, 'captcha — retry scheduled');
    log('Captcha block for', conv.supplier_name, '— retry in ~3 min');
    return;
  }
  if (exitCode !== 0) {
    const retry = ((conv.progress || {})._replyAttempts || 0) + 1;
    if (retry < 5) {
      conversation.updateConversationStatus(conv.id, 'RESPONDING', {
        progress: { ...(conv.progress || {}), _replyAttempts: retry },
        nextAction: 'rpa_send'
      });
      conversation.enqueueJob({ conversationId: conv.id, jobType: 'RPA_REPLY', priority: 15 });
      conversation.completeJob(job.id, false, 'RPA retry ' + retry);
      log('Reply retry', retry, 'for', conv.supplier_name);
      return;
    }
  }

  if (exitCode === 0) {
    const camp = conversation.getCampaign(fresh.campaign_id);
    conversation.updateConversationStatus(conv.id, 'WAITING_REPLY', {
      lastAiMsgAt: new Date().toISOString(),
      nextAction: 'watch',
      progress: {
        ...(fresh.progress || {}),
        campaignProduct: camp?.product
      }
    });
    conversation.enqueueJob({
      conversationId: conv.id,
      jobType: 'WATCH',
      priority: 70,
      scheduledAt: new Date(Date.now() + 120000).toISOString()
    });
    conversation.completeJob(job.id, true);
    log('Reply sent:', conv.supplier_name);
  } else {
    const failReason = rpaDetail ? 'rpa_reply_failed: ' + rpaDetail : 'rpa_reply_failed';
    conversation.updateConversationStatus(conv.id, 'FAILED', {
      failureReason: failReason,
      nextAction: 'manual',
      progress: { ...(conv.progress || {}), lastRpaError: rpaDetail || 'exit_' + exitCode }
    });
    conversation.completeJob(job.id, false, 'RPA reply exit ' + exitCode + (rpaDetail ? ' — ' + rpaDetail : ''));
    log('Reply FAILED:', conv.supplier_name, 'exit', exitCode, rpaDetail || '');
  }
}

async function processJobs() {
  conversation.ensureConversationDb();

  const reset = conversation.resetStuckConversationJobs(STUCK_JOB_MS);
  if (reset) log('Reset', reset, 'stuck conversation job(s)');

  const queueReset = resetStuckRunning();
  if (queueReset) log('Reset', queueReset, 'stuck command queue Running row(s)');

  const queueBusy = hasRunningCommand();
  if (queueBusy) log('Queue RPA running — RPA_REPLY deferred; AI jobs still run');

  const jobs = conversation.getPendingJobs(8);
  let rpaReplies = 0;

  for (const job of jobs) {
    if (job.job_type === 'RPA_REPLY') {
      if (queueBusy) continue;
      if (conversation.hasRunningConversationRpaJob()) continue;
      if (Date.now() - lastRpaReplyAt < MIN_REPLY_GAP_MS) continue;
      if (rpaReplies >= 1) break;
    }
    if (!conversation.claimJob(job.id)) continue;
    try {
      if (job.job_type === 'AI_ANALYZE') {
        await handleAiAnalyze(job);
      } else if (job.job_type === 'RPA_REPLY') {
        handleRpaReply(job);
        rpaReplies++;
        break;
      } else if (job.job_type === 'WATCH') {
        conversation.completeJob(job.id, true);
      } else {
        conversation.completeJob(job.id, false, 'unknown job type');
      }
    } catch (e) {
      conversation.completeJob(job.id, false, e.message);
      log('Job error', job.id, e.message);
    }
  }
}

log('Conversation processor — every', POLL_MS / 1000, 's');
processJobs();
setInterval(processJobs, POLL_MS);
