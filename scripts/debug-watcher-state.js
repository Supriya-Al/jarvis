require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const db = require('../lib/db').getDb();
const conversation = require('../lib/conversation-engine');

conversation.ensureConversationDb();

const rows = db
  .prepare(
    `SELECT c.id, c.status, c.chat_url, c.progress_json,
            s.name AS supplier_name, s.listing_url, camp.product
     FROM conversations c
     JOIN suppliers s ON s.id = c.supplier_id
     JOIN campaigns camp ON camp.id = c.campaign_id
     WHERE camp.product = 'slippers'
     ORDER BY c.updated_at DESC`
  )
  .all();

for (const r of rows) {
  const progress = JSON.parse(r.progress_json || '{}');
  const msgs = db
    .prepare('SELECT direction, substr(body,1,100) AS body FROM messages WHERE conversation_id = ? ORDER BY created_at')
    .all(r.id);
  console.log('\n---', r.supplier_name, '---');
  console.log('id:', r.id, 'status:', r.status);
  console.log('chat_url:', r.chat_url || '(none)');
  console.log('listing_url:', r.listing_url || '(none)');
  console.log('supplierTabUrl:', progress.supplierTabUrl || '(none)');
  console.log('messages in DB:', msgs.length);
  msgs.forEach((m) => console.log(' ', m.direction, m.body));
}

const queue = require('../lib/local-queue').loadQueue();
const pending = queue.filter((r) => r.taskType === 'supplier_reply');
console.log('\nSupplier reply queue items:', pending.length);
pending.forEach((r) => console.log(r.status, r.command, r.notes?.slice(0, 60)));
