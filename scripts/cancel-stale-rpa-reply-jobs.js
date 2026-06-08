/**
 * Cancel Pending RPA_REPLY jobs when conversation has no pendingReply.
 * node scripts/cancel-stale-rpa-reply-jobs.js
 */
const { getDb } = require('../lib/db');
const conversation = require('../lib/conversation-engine');

conversation.ensureConversationDb();
const db = getDb();

const rows = db
  .prepare(
    `SELECT q.id, q.conversation_id FROM conversation_queue q
     WHERE q.job_type = 'RPA_REPLY' AND q.status = 'Pending'`
  )
  .all();

let n = 0;
for (const row of rows) {
  const conv = conversation.getConversation(row.conversation_id);
  const pr = (conv?.progress || {}).pendingReply;
  if (pr && String(pr).trim()) continue;
  db.prepare(
    `UPDATE conversation_queue SET status = 'Completed', error = 'stale — no pendingReply', completed_at = datetime('now') WHERE id = ?`
  ).run(row.id);
  n++;
  console.log('[cancel]', conv?.supplier_name || row.conversation_id);
}
console.log('[cancel] Cleared', n, 'stale RPA_REPLY job(s)');
