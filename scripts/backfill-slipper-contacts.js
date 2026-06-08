/**
 * One-time: set Messenger contact names for slipper campaign conversations.
 * Run: node scripts/backfill-slipper-contacts.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const conversation = require('../lib/conversation-engine');

const CONTACTS = [
  { id: 'conv-1780558015001-u9u21o9', contactName: 'Jack zhang' },
  { id: 'conv-1780558014993-xwgxix3', contactName: 'Deng Zane' },
  { id: 'conv-1780558014998-ck92ng6', contactName: 'Demi Xu' }
];

conversation.ensureConversationDb();

for (const { id, contactName } of CONTACTS) {
  const conv = conversation.getConversation(id);
  if (!conv) {
    console.log('Skip — not found:', id);
    continue;
  }
  const progress = { ...(conv.progress || {}), contactName };
  conversation.updateConversationStatus(id, conv.status, { progress });
  console.log('Updated', conv.supplier_name, '→', contactName);
}

console.log('Done.');
