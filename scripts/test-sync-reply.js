const { syncScrapedMessages, cleanWebliteMessageText } = require('../lib/alibaba-structured-chat');
const { classifyLineDirection } = require('../lib/alibaba-structured-chat');
const { isLikelyOurOutboundLine, isLikelyListingPageNoise } = require('../lib/alibaba-chat-negotiation');
const conversation = require('../lib/conversation-engine');

conversation.ensureConversationDb();
const conv = conversation.getConversation('conv-1780558015001-u9u21o9');
const ourSent = conversation.getMessages(conv.id, 10).filter((m) => m.direction === 'outbound').map((m) => m.body);

const raw =
  "Gao Aaron 2026-06-04 12:49 G Hello! I'll confirm the best price for 50 units and shipping to India with our manager. Samples are $60/pair (excluding freight); half is refunded on bulk MOQ orders. Do you have a specific design or your own logo in mind?";
const cleaned = cleanWebliteMessageText(raw);
console.log('cleaned:', cleaned);
console.log('noise?', isLikelyListingPageNoise(cleaned));
console.log('outbound?', isLikelyOurOutboundLine(cleaned));
console.log('direction:', classifyLineDirection(cleaned, ourSent));

const scraped = [{ text: raw, direction: 'unknown' }];
const store = require('../lib/conversation-engine/store');
const added = store.addMessage({
  conversationId: conv.id,
  direction: 'inbound',
  senderType: 'supplier',
  body: cleaned
});
console.log('direct addMessage:', added);
const db = require('../lib/db').getDb();
const hits = db.prepare("SELECT direction, substr(body,1,100) b FROM messages WHERE conversation_id=? AND body LIKE '%confirm%'").all(conv.id);
console.log('confirm msgs:', hits);
