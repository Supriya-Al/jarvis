/**
 * Re-queue slipper supplier replies (after thread-focus fix).
 * Run from JARVIS folder: node scripts/requeue-slipper-replies.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const conversation = require('../lib/conversation-engine');
const { appendSupplierReplyItem, loadQueue, updateQueueRow } = require('../lib/local-queue');

const SLIPPER_CONVS = [
  'conv-1780558014993-xwgxix3',
  'conv-1780558014998-ck92ng6',
  'conv-1780558015001-u9u21o9'
];

const CONTACTS = {
  'conv-1780558015001-u9u21o9': 'Jack zhang',
  'conv-1780558014993-xwgxix3': 'Deng Zane',
  'conv-1780558014998-ck92ng6': 'Demi Xu'
};

conversation.ensureConversationDb();

for (const convId of SLIPPER_CONVS) {
  const conv = conversation.getConversation(convId);
  if (!conv) {
    console.log('Skip — not found:', convId);
    continue;
  }

  const contactName = CONTACTS[convId] || '';
  conversation.updateConversationStatus(convId, 'WAITING_REPLY', {
    nextAction: 'watch',
    failureReason: '',
    progress: { ...(conv.progress || {}), contactName, campaignProduct: 'slippers' }
  });

  const inbound = conversation
    .getMessages(convId, 50)
    .filter((m) => m.direction === 'inbound')
    .pop();
  if (!inbound?.body) {
    console.log('No inbound message for', conv.supplier_name);
    continue;
  }

  const row = appendSupplierReplyItem({
    conversationId: convId,
    campaignId: conv.campaign_id,
    supplierName: conv.supplier_name,
    product: 'slippers',
    inboundMessage: inbound.body
  });
  console.log('Queued reply for', conv.supplier_name, '→', contactName, '| row', row?.id);
}

const dupes = loadQueue().filter(
  (r) =>
    r.taskType === 'supplier_reply' &&
    r.status === 'Completed' &&
    SLIPPER_CONVS.includes(r.conversationId)
);
for (const d of dupes) {
  updateQueueRow(d.id, { notes: (d.notes || '') + ' [old — may have sent to wrong thread]' });
}

console.log('Done. Restart: npm run rpa-start');
