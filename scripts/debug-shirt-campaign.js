require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const db = require('../lib/db').getDb();
const conversation = require('../lib/conversation-engine');

conversation.ensureConversationDb();

const camp = db
  .prepare(
    `SELECT * FROM campaigns
     WHERE product LIKE '%shirt%' OR user_command LIKE '%shirt%'
     ORDER BY created_at DESC LIMIT 1`
  )
  .get();

if (!camp) {
  console.log('No shirt campaign found');
  process.exit(0);
}

console.log('Campaign:', camp.id, '|', camp.product, '|', camp.status);

const convs = db
  .prepare(
    `SELECT c.id, c.status, c.failure_reason, c.chat_url, c.platform_thread_key, c.progress_json,
            s.name AS supplier_name, s.listing_url
     FROM conversations c
     JOIN suppliers s ON s.id = c.supplier_id
     WHERE c.campaign_id = ?
     ORDER BY c.created_at`
  )
  .all(camp.id);

console.log('Conversations:', convs.length);

for (const r of convs) {
  const p = JSON.parse(r.progress_json || '{}');
  const msgs = db
    .prepare(
      'SELECT direction, substr(body,1,100) AS body, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at'
    )
    .all(r.id);
  const events = db
    .prepare(
      `SELECT event_type, substr(payload_json,1,120) AS payload FROM conversation_events
       WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 5`
    )
    .all(r.id);
  console.log('\n---', r.supplier_name, '---');
  console.log('  id:', r.id);
  console.log('  status:', r.status, '| fail:', r.failure_reason || '-');
  console.log('  contact:', p.contactName || '-');
  console.log('  threadKey:', r.platform_thread_key || p.platformThreadKey || '-');
  console.log('  listing:', (r.listing_url || '').slice(0, 70));
  console.log('  messages:', msgs.length);
  msgs.forEach((m) => console.log('   ', m.direction, m.body));
  if (events.length) {
    console.log('  events:');
    events.forEach((e) => console.log('   ', e.event_type, e.payload));
  }
}

const queue = require('../lib/local-queue').loadQueue();
const shirtReplies = queue.filter(
  (r) => r.taskType === 'supplier_reply' && r.campaignId === camp.id
);
console.log('\nQueue supplier_reply rows for campaign:', shirtReplies.length);
shirtReplies.forEach((r) =>
  console.log(' ', r.status, r.supplierName, 'round', r.replyRound, '|', (r.inboundMessage || '').slice(0, 50))
);
