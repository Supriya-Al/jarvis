/**
 * Reset repairable FAILED supplier conversations → WAITING_REPLY + WATCH job.
 * node scripts/repair-conversations.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const conversation = require('../lib/conversation-engine');

conversation.ensureConversationDb();
const { getDb } = require('../lib/db');
const db = getDb();

const stuck = db
  .prepare(
    `UPDATE conversation_queue SET status = 'Pending', started_at = NULL, error = 'repair reset'
     WHERE status = 'Running'`
  )
  .run();
if (stuck.changes) console.log('[repair] Reset', stuck.changes, 'stuck Running job(s)');

const rows = conversation.listConversations({ status: 'FAILED', limit: 200 });
let fixed = 0;

for (const c of rows) {
  const msgs = conversation.getMessages(c.id, 20);
  const hasOutbound = msgs.some((m) => m.direction === 'outbound');
  const reason = c.failure_reason || '';

  const repairable =
    hasOutbound ||
    reason === 'duplicate_thread_skipped' ||
    reason === 'message_already_in_chat' ||
    reason === 'initial_message_not_sent';

  if (!repairable && (reason === 'rpa_reply_failed' || reason === 'alibaba_captcha_block') && (c.progress || {}).pendingReply) {
    conversation.updateConversationStatus(c.id, 'RESPONDING', {
      failureReason: '',
      nextAction: 'rpa_send',
      progress: { ...(c.progress || {}), _replyAttempts: 0 }
    });
    conversation.enqueueJob({ conversationId: c.id, jobType: 'RPA_REPLY', priority: 10 });
    fixed++;
    console.log('[repair]', c.supplier_name, '← RPA_REPLY requeued');
    continue;
  }

  if (!repairable) continue;

  conversation.updateConversationStatus(c.id, 'WAITING_REPLY', {
    failureReason: '',
    nextAction: 'watch'
  });
  conversation.enqueueJob({ conversationId: c.id, jobType: 'WATCH', priority: 40 });
  fixed++;
  console.log('[repair]', c.supplier_name, '← WAITING_REPLY');
}

console.log('[repair] Fixed', fixed, 'of', rows.length, 'FAILED conversation(s)');

const all = conversation.listConversations({ limit: 50 });
let queued = 0;
for (const c of all) {
  const pr = (c.progress || {}).pendingReply;
  if (!pr || !String(pr).trim()) continue;
  if (c.status === 'DEAL_CLOSED') continue;
  conversation.updateConversationStatus(c.id, 'RESPONDING', {
    nextAction: 'rpa_send',
    failureReason: ''
  });
  conversation.enqueueJob({ conversationId: c.id, jobType: 'RPA_REPLY', priority: 5 });
  queued++;
  console.log('[repair] RPA_REPLY queued:', c.supplier_name);
}
if (queued) console.log('[repair] Queued', queued, 'pending AI reply(ies)');

let rpaQueued = 0;
for (const c of conversation.listConversations({ limit: 50 })) {
  const pr = (c.progress || {}).pendingReply;
  if (!pr || !String(pr).trim()) continue;
  if (c.status === 'DEAL_CLOSED') continue;
  const pending = db
    .prepare(
      `SELECT 1 FROM conversation_queue WHERE conversation_id = ? AND job_type = 'RPA_REPLY' AND status IN ('Pending','Running')`
    )
    .get(c.id);
  if (pending) continue;
  conversation.updateConversationStatus(c.id, 'RESPONDING', {
    nextAction: 'rpa_send',
    failureReason: ''
  });
  conversation.enqueueJob({ conversationId: c.id, jobType: 'RPA_REPLY', priority: 5 });
  rpaQueued++;
  console.log('[repair] RPA_REPLY queued:', c.supplier_name);
}
if (rpaQueued) console.log('[repair] Queued', rpaQueued, 'RPA reply job(s)');
