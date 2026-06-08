require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadQueue, getPendingCommands, shouldPauseWatcherForOutreach } = require('../lib/local-queue');
const conversation = require('../lib/conversation-engine');
const db = require('../lib/db').getDb();

conversation.ensureConversationDb();

const running = loadQueue().filter((r) => r.status === 'Running');
const pending = getPendingCommands();
const watcher = conversation.getConversationsForWatcher();

console.log('=== Queue blockers ===');
console.log('Running:', running.length);
running.forEach((r) => console.log(' ', r.id, r.taskType, r.command?.slice(0, 60), r.startedAt, r.notes?.slice(0, 40)));

console.log('\nPending (poller will pick):', pending.length);
pending.slice(0, 5).forEach((r) => console.log(' ', r.id, r.taskType, r.supplierName || r.command?.slice(0, 50)));

console.log('\nWatcher pause for outreach:', shouldPauseWatcherForOutreach());
console.log('Watcher conversations:', watcher.length);
watcher.slice(0, 8).forEach((c) =>
  console.log(' ', c.supplier_name, '|', c.campaign_product, '|', c.status)
);

const camp = db
  .prepare(
    `SELECT id, product, status FROM campaigns WHERE product LIKE '%water bottle%' ORDER BY updated_at DESC LIMIT 1`
  )
  .get();
console.log('\nLatest water bottle campaign:', camp);
if (camp) {
  const convs = db
    .prepare(
      `SELECT c.id, c.status, s.name, c.progress_json FROM conversations c
       JOIN suppliers s ON s.id = c.supplier_id WHERE c.campaign_id = ?`
    )
    .all(camp.id);
  console.log('Conversations in campaign:', convs.length);
  convs.forEach((c) => {
    const p = JSON.parse(c.progress_json || '{}');
    console.log(' ', c.name, '| contact:', p.contactName || '-', '|', c.status);
  });
}
