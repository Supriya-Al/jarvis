require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const conversation = require('../lib/conversation-engine');
const { appendSupplierReplyItem } = require('../lib/local-queue');

conversation.ensureConversationDb();
const convId = 'conv-1780558015001-u9u21o9';
const conv = conversation.getConversation(convId);
const inbound = conversation
  .getMessages(convId, 50)
  .filter((m) => m.direction === 'inbound' && (m.body || '').includes('confirm the best price'))
  .pop();

if (!conv || !inbound) {
  console.error('No conversation or inbound message found');
  process.exit(1);
}

conversation.updateConversationStatus(convId, 'WAITING_REPLY', {
  nextAction: 'watch',
  goalMet: false,
  progress: {
    ...(conv.progress || {}),
    lastQueuedInboundHash: ''
  }
});

const row = appendSupplierReplyItem({
  conversationId: convId,
  campaignId: conv.campaign_id,
  supplierName: conv.supplier_name,
  product: conv.campaign_product || 'slippers',
  inboundMessage: inbound.body
});
console.log('Re-queued:', row?.id, row?.command);
