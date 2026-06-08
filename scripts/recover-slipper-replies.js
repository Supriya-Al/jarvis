/**
 * Reset slipper campaign suppliers and queue real replies.
 * node scripts/recover-slipper-replies.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const conversation = require('../lib/conversation-engine');
const { isLikelyAlibabaSystemNoise, isLikelyOurOutboundLine } = require('../lib/alibaba-chat-negotiation');
const { appendSupplierReplyItem, hasPendingReplyForConversation } = require('../lib/local-queue');

const CAMPAIGN = 'camp-1780557328915-9kdtq0k';
const SUPPLIERS = [
  { id: 'conv-1780558014993-xwgxix3', contact: 'Deng Zane', name: 'Foshan Renjinxin Furniture Co., Ltd.' },
  { id: 'conv-1780558014998-ck92ng6', contact: 'Demi Xu', name: 'Hefei Colorfly Stationery Co., Ltd.' },
  { id: 'conv-1780558015001-u9u21o9', contact: 'Jack zhang', name: 'Zhejiang Puxin Import And Export Co., Ltd.' }
];

conversation.ensureConversationDb();

for (const s of SUPPLIERS) {
  const conv = conversation.getConversation(s.id);
  if (!conv) {
    console.log('Missing', s.name);
    continue;
  }

  conversation.updateConversationStatus(s.id, 'WAITING_REPLY', {
    nextAction: 'watch',
    failureReason: '',
    progress: { ...(conv.progress || {}), contactName: s.contact, campaignProduct: 'slippers' }
  });

  const msgs = conversation.getMessages(s.id, 50);
  const inbound = msgs.filter((m) => {
    if (m.direction !== 'inbound') return false;
    const b = m.body || '';
    if (b.length < 20) return false;
    if (isLikelyAlibabaSystemNoise(b)) return false;
    if (isLikelyOurOutboundLine(b)) return false;
    return true;
  });

  if (!inbound.length) {
    console.log('No real inbound for', s.name);
    continue;
  }

  const latest = inbound[inbound.length - 1];
  const out = msgs.filter((m) => m.direction === 'outbound');
  const lastOut = (out[out.length - 1]?.body || '').slice(0, 80);
  const alreadyAnswered =
    lastOut &&
    /customs clearance|cif|ddp|moq|1500 pairs|standard designs/i.test(lastOut) &&
    /customs clearance|cif|ddp|moq|1500|styles and sizes/i.test(latest.body || '');

  if (hasPendingReplyForConversation(s.id)) {
    console.log('Already queued:', s.name);
    continue;
  }

  if (alreadyAnswered && !/\?/.test(latest.body || '')) {
    console.log('Likely already answered:', s.name);
    continue;
  }

  const row = appendSupplierReplyItem({
    conversationId: s.id,
    campaignId: CAMPAIGN,
    supplierName: s.name,
    product: 'slippers',
    inboundMessage: latest.body
  });
  console.log(row ? 'Queued:' : 'Skip:', s.name, '|', s.contact, '|', (latest.body || '').slice(0, 60));
}

console.log('Done. Run: npm run rpa-start');
