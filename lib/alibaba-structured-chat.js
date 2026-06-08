/**
 * Scrape Alibaba chat with inbound/outbound direction when possible.
 */
const {
  isLikelyOurOutboundLine,
  isLikelyListingPageNoise,
  lineMatchesOurSent,
  inboundConflictsWithProduct
} = require('./alibaba-chat-negotiation');
const { productKeywords } = require('./conversation-context');

function cleanWebliteMessageText(text) {
  let t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t || /keep chats and transactions on alibaba/i.test(t)) return '';
  const start = t.search(
    /\b(Hello[!,.]|Hi[,!]|I'll confirm|I'll check|We can|The CIF|Samples are|Our MOQ|Thank you for your inquiry)\b/i
  );
  if (start >= 0 && start < 100) t = t.slice(start);
  return t
    .replace(/^[A-Za-z .'-]+\s+\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2}\s*[A-Z]?\s*/i, '')
    .trim();
}

function isWebliteUiNoise(line) {
  const low = String(line || '').toLowerCase();
  return (
    /keep chats and transactions on alibaba/i.test(low) ||
    /learn more$/i.test(low) ||
    /^messages$/i.test(low) ||
    /^\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2}$/.test(low.trim())
  );
}

async function scrapeStructuredChatMessages(page) {
  const structured = await page.evaluate(() => {
    const out = [];
    const nodes = document.querySelectorAll(
      [
        '[class*="message-item"]',
        '[class*="msg-item"]',
        '[class*="im-message"]',
        '[class*="chat-message"]',
        '[class*="message-list"] > *',
        '[class*="bubble"]'
      ].join(',')
    );
    nodes.forEach((el) => {
      const text = (el.innerText || '').trim().replace(/\s+/g, ' ');
      if (!text || text.length < 2 || text.length > 1200) return;
      const cls = (el.className || '').toString().toLowerCase();
      const parentCls = (el.parentElement?.className || '').toString().toLowerCase();
      const blob = cls + ' ' + parentCls;
      const isMine =
        /self|mine|send|outgoing|buyer|right|from-me|is-me|message-right/i.test(blob) ||
        !!el.closest('[class*="self"],[class*="mine"],[class*="send"],[class*="right"]');
      const isOther =
        /other|receive|incoming|supplier|seller|left|message-left/i.test(blob) ||
        !!el.closest('[class*="other"],[class*="receive"],[class*="left"]');
      let direction = 'unknown';
      if (isMine && !isOther) direction = 'outbound';
      else if (isOther && !isMine) direction = 'inbound';
      out.push({ text, direction });
    });
    return out;
  });

  const deduped = [];
  const seen = new Set();
  for (const m of structured || []) {
    const key = m.text.slice(0, 120).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(m);
  }
  return deduped;
}

function classifyLineDirection(line, ourSentTexts) {
  if (isLikelyOurOutboundLine(line)) return 'outbound';
  if (lineMatchesOurSent(line, ourSentTexts)) return 'outbound';
  return 'inbound';
}

function filterRelevantMessages(messages, product, ourSentTexts) {
  const keys = productKeywords(product);
  return messages.filter((m) => {
    const t = cleanWebliteMessageText(m.text || '') || m.text || '';
    if (t.length < 4) return false;
    if (isWebliteUiNoise(t) || isLikelyListingPageNoise(t)) return false;
    if (m.direction === 'outbound' || classifyLineDirection(t, ourSentTexts) === 'outbound') {
      return true;
    }
    if (!keys.length) return true;
    const low = t.toLowerCase();
    if (keys.some((k) => low.includes(k))) return true;
    if (/\b(moq|price|quotation|quote|usd|\$|₹|lead time|shipping|catalog|pdf)\b/i.test(low)) {
      return true;
    }
    if (/\?/.test(t) && t.length < 200) return true;
    return t.length < 80;
  });
}

/**
 * Sync scraped lines into conversation DB; returns newest inbound not yet stored.
 */
function syncScrapedMessages(conversation, scraped, product) {
  const { isContactNameOnlyStub } = require('./conversation-identity');
  const store = require('./conversation-engine/store');
  const ourSent = store
    .getMessages(conversation.id, 100)
    .filter((m) => m.direction === 'outbound')
    .map((m) => m.body);

  const relevant = filterRelevantMessages(scraped, product, ourSent);
  let latestInbound = null;
  for (const row of relevant) {
    const cleaned = cleanWebliteMessageText(row.text || '') || row.text || '';
    if (!cleaned || isWebliteUiNoise(cleaned) || isContactNameOnlyStub(cleaned)) continue;
    let direction = row.direction;
    if (direction === 'unknown') {
      direction = classifyLineDirection(cleaned, ourSent);
    }
    if (direction === 'outbound' && isLikelyListingPageNoise(cleaned)) continue;
    if (direction === 'inbound' && inboundConflictsWithProduct(cleaned, product)) continue;
    if (direction === 'inbound' && isLikelyOurOutboundLine(cleaned)) continue;

    const added = store.addMessage({
      conversationId: conversation.id,
      direction,
      senderType: direction === 'inbound' ? 'supplier' : 'ai',
      body: cleaned,
      raw: { source: 'structured_scrape' }
    });
    if (added && direction === 'inbound') {
      latestInbound = cleaned;
    }
  }
  return latestInbound;
}

module.exports = {
  scrapeStructuredChatMessages,
  classifyLineDirection,
  filterRelevantMessages,
  syncScrapedMessages,
  cleanWebliteMessageText
};
