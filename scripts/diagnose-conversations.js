/**
 * Diagnose conversation workflow state.
 * node scripts/diagnose-conversations.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const conversation = require('../lib/conversation-engine');
const { hasRunningCommand } = require('../lib/local-queue');
const { DB_PATH } = require('../lib/db');

conversation.ensureConversationDb();

const convs = conversation.listConversations({ limit: 50 });
const jobs = conversation.getPendingJobs(20);

console.log('=== JARVIS Conversation Diagnostics ===');
console.log('DB:', DB_PATH);
console.log('Stats:', JSON.stringify(conversation.getStats(), null, 2));
console.log('Queue RPA running (blocks replies):', hasRunningCommand());
console.log('GEMINI_API_KEY set:', !!(process.env.GEMINI_API_KEY || '').trim());
console.log('');

console.log('--- Pending jobs (' + jobs.length + ') ---');
for (const j of jobs) {
  const c = conversation.getConversation(j.conversation_id);
  console.log(
    j.job_type,
    '|',
    c?.supplier_name || j.conversation_id,
    '| status:',
    j.status,
    '| scheduled:',
    j.scheduled_at,
    '| attempts:',
    j.attempts
  );
}

console.log('\n--- Conversations ---');
for (const c of convs) {
  const msgs = conversation.getMessages(c.id, 30);
  const inbound = msgs.filter((m) => m.direction === 'inbound');
  const outbound = msgs.filter((m) => m.direction === 'outbound');
  console.log('\n' + c.supplier_name);
  console.log('  id:', c.id);
  console.log('  status:', c.status, '| next:', c.next_action, '| fail:', c.failure_reason || '-');
  console.log('  chat_url:', (c.chat_url || '-').slice(0, 70));
  console.log('  listing:', (c.listing_url || '-').slice(0, 70));
  console.log('  pendingReply:', ((c.progress || {}).pendingReply || '').slice(0, 80) || '-');
  console.log('  messages: outbound=' + outbound.length + ' inbound=' + inbound.length);
  console.log('  lastWatcher:', c.last_watcher_check_at || '-');
  console.log('  lastSupplier:', c.last_supplier_msg_at || '-');
  console.log('  lastAi:', c.last_ai_msg_at || '-');
  if (inbound.length) {
    console.log('  latest inbound:', inbound[inbound.length - 1].body.slice(0, 100));
  }
  if (outbound.length) {
    console.log('  latest outbound:', outbound[outbound.length - 1].body.slice(0, 100));
  }
}

const recentJobs = require('../lib/db').getDb();
const allJobs = recentJobs
  .prepare(
    `SELECT job_type, status, error, conversation_id, completed_at, started_at
     FROM conversation_queue ORDER BY started_at DESC LIMIT 15`
  )
  .all();
console.log('\n--- Recent queue jobs ---');
for (const j of allJobs) {
  const c = conversation.getConversation(j.conversation_id);
  console.log(j.job_type, j.status, c?.supplier_name || j.conversation_id, j.error || '');
}
