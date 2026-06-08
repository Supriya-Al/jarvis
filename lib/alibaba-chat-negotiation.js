/**
 * Multi-turn Alibaba messenger chat until quotation signals appear (opt-in).
 */
const { humanDelay } = require('./playwright-stealth');
const {
  mergeBuyerIntent,
  classifySupplierQuestion,
  buildSafeReply,
  sanitizeOutboundMessage,
  formatMessageForAlibabaChat,
  chatNegotiationEnabled
} = require('./rfq-buyer-safe-profile');

function detectQuotationInText(text) {
  const t = String(text || '').toLowerCase();
  const hasPrice =
    /(?:us\s*)?\$\s*[\d,.]+/.test(t) ||
    /\busd\s*[\d,.]+/.test(t) ||
    /\bunit\s*price\b/.test(t) ||
    /\bprice\s*[:=]\s*[\d,.]+/.test(t) ||
    /\b[\d,.]+\s*(?:usd|\/pc|per\s*piece)\b/.test(t);
  const hasMoq = /\bmoq\b|\bminimum\s*order\b|\bmin\.?\s*order\b/.test(t);
  const hasQuoteWord = /\bquotation\b|\bquote\b|\boffer\s*sheet\b|\bproforma\b/i.test(t);
  const hasLead = /\blead\s*time\b|\bdelivery\s*time\b|\bproduction\s*time\b/i.test(t);
  return (
    (hasPrice && hasMoq) ||
    (hasPrice && hasQuoteWord) ||
    (hasPrice && hasLead && hasMoq) ||
    (hasQuoteWord && hasPrice && /\b\d/.test(t))
  );
}

function detectQuotationInSnippets(snippets) {
  const joined = (snippets || []).join('\n');
  return detectQuotationInText(joined);
}

function extractQuotationSummary(snippets) {
  const joined = (snippets || []).join('\n');
  const prices = joined.match(/(?:US\s*)?\$\s*[\d,.]+(?:\s*[-–—]\s*(?:US\s*)?\$\s*[\d,.]+)?/gi) || [];
  const moq = joined.match(/\bmoq\s*[:=]?\s*[\d,.]+|\bminimum\s*order\s*[:=]?\s*[\d,.]+/gi) || [];
  const lead = joined.match(/\blead\s*time\s*[:=]?\s*[^.\n]{3,40}/gi) || [];
  return {
    prices: [...new Set(prices)].slice(0, 5),
    moq: moq.slice(0, 3),
    leadTime: lead.slice(0, 3),
    excerpt: joined.slice(0, 800)
  };
}

/** Lines in current chat that were not in baseline (approximate new messages). */
function diffNewChatLines(baseline, current) {
  const baseSet = new Set((baseline || []).map((s) => s.trim().toLowerCase()));
  return (current || []).filter((s) => {
    const t = s.trim();
    if (t.length < 4) return false;
    const low = t.toLowerCase();
    if (baseSet.has(low)) return false;
    if (/^you may want to ask/i.test(low)) return false;
    if (/^type a message/i.test(low)) return false;
    return true;
  });
}

function isLikelyOurOutboundLine(line) {
  const low = String(line || '').toLowerCase();
  if (low.length < 4) return true;
  return (
    /we are sourcing|interested in .+ for bulk order|interested in sourcing/i.test(low) ||
    /for bulk purchase|required quantity|most competitive quotation|product specifications and available models/i.test(
      low
    ) ||
    /hi, i'?m interested in (the )?customization/i.test(low) ||
    /quantity needed|specifications|shipping cost to|shipping preferences|budget guidance/i.test(low) ||
    /formal quotation|commercial terms only|competitive price/i.test(low) ||
    /please send|moq options|per your catalog/i.test(low) ||
    /thank you for your message\. we need.*please share moq, unit price, lead time, and shipping terms/i.test(
      low
    ) ||
    /thank you\.? we need .* please share moq, unit price, lead time/i.test(low) ||
    /thank you\.?$/i.test(low) ||
    /^ty needed|^tions:|^ing:|^l guidance|^se send/i.test(low)
  );
}

/** Generic auto-reply template — must not be sent twice to the same supplier. */
function isGenericFollowUpTemplate(text) {
  const low = String(text || '').toLowerCase();
  return (
    /thank you for your message\. we need .* please share moq, unit price, lead time, and shipping terms/i.test(
      low
    ) || /thank you\. we need .* please share moq, unit price, lead time, and payment terms/i.test(low)
  );
}

function isShortSupplierAck(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 40) return false;
  return /^(ok(ay)?\.?|thanks?\.?|thank you\.?|yes\.?|sure\.?|noted\.?|got it\.?|received\.?)$/i.test(t);
}

function alreadySentReplyText(messages, replyText) {
  const norm = (s) =>
    String(s || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
  const target = norm(replyText);
  if (target.length < 20) return false;
  for (const m of (messages || []).filter((x) => x.direction === 'outbound').slice(-10)) {
    const b = norm(m.body);
    if (!b) continue;
    if (b === target) return true;
    if (b.includes(target.slice(0, 50)) || target.includes(b.slice(0, 50))) return true;
  }
  return false;
}

function alreadySentGenericTemplate(messages) {
  return (messages || [])
    .filter((m) => m.direction === 'outbound')
    .some((m) => isGenericFollowUpTemplate(m.body));
}

function normalizeMsgBody(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function parseMessageRaw(msg) {
  try {
    if (msg?.raw_json) return JSON.parse(msg.raw_json);
    if (msg?.raw) return msg.raw;
  } catch (_) {}
  return null;
}

/** Count only RPA-confirmed outbound — ignore messenger scrape duplicates. */
function isRpaConfirmedOutbound(msg) {
  if (!msg || msg.direction !== 'outbound') return false;
  const raw = parseMessageRaw(msg);
  if (raw?.source === 'structured_scrape') return false;
  if (raw?.product || raw?.supplier) return true;
  const body = String(msg.body || '').trim();
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(body)) return false;
  if (/\bunread\b/i.test(body)) return false;
  if (/^hello,\s*we are interested in sourcing/i.test(body)) return false;
  return body.length > 0;
}

function hasOutboundAfterLatestInbound(messages) {
  const msgs = messages || [];
  let lastInboundIdx = -1;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].direction === 'inbound') {
      lastInboundIdx = i;
      break;
    }
  }
  if (lastInboundIdx < 0) return false;
  const inboundAt = msgs[lastInboundIdx]?.created_at || msgs[lastInboundIdx]?.createdAt || '';
  return msgs.slice(lastInboundIdx + 1).some((m) => {
    if (!isRpaConfirmedOutbound(m)) return false;
    if (!inboundAt) return true;
    const outAt = m.created_at || m.createdAt || '';
    return outAt && outAt > inboundAt;
  });
}

/** True only if we already sent outbound after this specific inbound (queue-safe dedup). */
function hasOutboundAfterInbound(messages, inboundText) {
  const target = normalizeMsgBody(inboundText);
  if (!target || target.length < 8) return hasOutboundAfterLatestInbound(messages);

  const msgs = messages || [];
  let inboundIdx = -1;
  const needle = target.slice(0, Math.min(120, target.length));
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].direction !== 'inbound') continue;
    const body = normalizeMsgBody(msgs[i].body);
    if (body === target || body.includes(needle) || needle.includes(body.slice(0, 80))) {
      inboundIdx = i;
      break;
    }
  }
  if (inboundIdx < 0) return hasOutboundAfterLatestInbound(messages);
  const inboundAt = msgs[inboundIdx]?.created_at || msgs[inboundIdx]?.createdAt || '';
  return msgs.slice(inboundIdx + 1).some((m) => {
    if (!isRpaConfirmedOutbound(m)) return false;
    if (!inboundAt) return true;
    const outAt = m.created_at || m.createdAt || '';
    return outAt && outAt > inboundAt;
  });
}

function inboundConflictsWithProduct(inbound, product) {
  const low = String(inbound || '').toLowerCase();
  const { productKeywords, normalizeName } = require('./conversation-context');
  const keys = productKeywords(product);
  const prod = normalizeName(product);

  const foreign = [];
  if (!/\bchair|seating|stacking\b/i.test(prod)) foreign.push('chair', 'stacking', 'seating');
  if (!/\bbottle|flask|tumbler|water\b/i.test(prod)) foreign.push('water bottle', 'flask', 'tumbler');
  if (!/\bslipper|footwear\b/i.test(prod)) foreign.push('slipper', 'footwear');
  if (!/\bpillow|cushion|cover\b/i.test(prod)) foreign.push('pillow', 'cushion', 'cover');

  const mentionsOurs = keys.some((k) => k.length >= 4 && low.includes(k));
  for (const f of foreign) {
    if (low.includes(f) && !mentionsOurs) return true;
  }
  if (/\.docx|\.pdf|stacking chair|chair\.docx/i.test(low) && /\bbottle|water\b/i.test(prod)) return true;
  return false;
}

/**
 * Decide whether to skip queuing/sending an auto-reply (duplicate or unnecessary).
 */
function shouldSkipAutoReply({ messages, latestInbound, proposedReply, product, targetInbound }) {
  const inbound = String(latestInbound || '').trim();
  if (!inbound) return { skip: true, reason: 'no_inbound' };

  if (isLikelyOurOutboundLine(inbound) || isLikelyAlibabaSystemNoise(inbound)) {
    return { skip: true, reason: 'not_a_supplier_message' };
  }

  if (inboundConflictsWithProduct(inbound, product)) {
    return { skip: true, reason: 'message_for_different_product' };
  }

  const dedupeInbound = String(targetInbound || inbound).trim();
  if (hasOutboundAfterInbound(messages, dedupeInbound)) {
    return { skip: true, reason: 'already_replied_to_inbound' };
  }

  if (isShortSupplierAck(inbound)) {
    return { skip: true, reason: 'short_ack_no_reply_needed' };
  }

  if (proposedReply && alreadySentReplyText(messages, proposedReply)) {
    return { skip: true, reason: 'duplicate_reply_text' };
  }

  if (
    proposedReply &&
    isGenericFollowUpTemplate(proposedReply) &&
    alreadySentGenericTemplate(messages)
  ) {
    return { skip: true, reason: 'generic_template_already_sent' };
  }

  if (
    /\b(docx|pdf|quotation|specification|unit price|moq is|cif|ddp|stacking chair)\b/i.test(inbound) &&
    proposedReply &&
    isGenericFollowUpTemplate(proposedReply) &&
    /(?:\$|usd|unit\s*price|price\s*[:=]|per\s*piece|\/pc)\b/i.test(inbound)
  ) {
    return { skip: true, reason: 'supplier_sent_full_quote' };
  }

  if (!proposedReply && alreadySentGenericTemplate(messages)) {
    const low = inbound.toLowerCase();
    const needsUnitPriceFollowUp =
      /\b(moq|lead\s*time|payment|exw|fob)\b/i.test(low) &&
      !/(?:\$|usd|unit\s*price|price\s*[:=]|per\s*piece|\/pc)\b/i.test(low);
    if (!needsUnitPriceFollowUp) {
      return { skip: true, reason: 'generic_template_already_sent' };
    }
  }

  return { skip: false };
}

/** Alibaba Messenger UI banners — not supplier messages. */
function isLikelyAlibabaSystemNoise(line) {
  const low = String(line || '').toLowerCase().trim();
  if (!low || low.length < 8) return false;
  return (
    /keep chats and transactions on alibaba/i.test(low) ||
    /order protection/i.test(low) ||
    /learn more$/i.test(low) ||
    /awaiting reply/i.test(low) ||
    /verified manufacturers/i.test(low) ||
    /rate supplier|send order request|view all payment options/i.test(low)
  );
}

/** Product listing page UI — not a real supplier chat message. */
function isLikelyListingPageNoise(line) {
  const t = String(line || '').trim();
  if (!t || t.length < 6) return true;
  if (isLikelyAlibabaSystemNoise(t)) return true;
  const low = t.toLowerCase();
  if (
    /\b(i'll confirm|samples are|shipping to|bulk moq|with our manager|do you have a specific design)\b/i.test(
      t
    )
  ) {
    return false;
  }
  if (t.length > 180 && !/\?/.test(t) && !/\b(moq|price|quote|shipping|sample|\$|₹)\b/i.test(low)) {
    return true;
  }
  if (
    /^(closure type|adhesive strip|customization|certification|packaging|supply ability)/i.test(
      low
    )
  ) {
    return true;
  }
  if (
    /\b(wholesale|product-detail|tumbler|flask|vacuum|stainless steel|acrylic|disposable|salad bowl|milk tea bottle)\b/i.test(
      low
    ) &&
    t.length > 70
  ) {
    return true;
  }
  if (/\b(moq|minimum order|unit price|quotation|quote|lead time)\b/i.test(low)) {
    return false;
  }
  if (/\b\d+\s*(ml|oz|pcs|pieces)\b/i.test(low) && t.length > 60 && !/\?/.test(t)) {
    return true;
  }
  return false;
}

function lineMatchesOurSent(line, ourSentTexts) {
  const low = String(line || '').trim().toLowerCase();
  if (!low) return true;
  for (const sent of ourSentTexts || []) {
    const s = String(sent || '').trim().toLowerCase();
    if (!s) continue;
    if (low === s || s.includes(low) || low.includes(s.slice(0, 40))) return true;
  }
  return false;
}

function pickLatestSupplierQuestion(newLines, ourSentTexts) {
  const candidates = (newLines || []).filter((line) => {
    if (isLikelyOurOutboundLine(line)) return false;
    if (isLikelyListingPageNoise(line)) return false;
    if (lineMatchesOurSent(line, ourSentTexts)) return false;
    return true;
  });
  return candidates[candidates.length - 1] || '';
}

/** True only when chat shows new text that is not from our outbound templates. */
function hasNewSupplierReply(baseline, current, ourSentTexts) {
  const newLines = diffNewChatLines(baseline, current);
  return newLines.some((line) => !isLikelyOurOutboundLine(line) && !lineMatchesOurSent(line, ourSentTexts));
}

/**
 * @param {import('playwright').Page} page
 * @param {object} deps - scrapeChat, findInput, sendMessage (from alibaba-supplier-rpa)
 */
async function runChatNegotiationLoop(page, deps) {
  const log = deps.log || (() => {});
  const intent = mergeBuyerIntent(deps.intent || {}, deps.command || '', deps.searchQuery || '');
  const maxTurns = deps.maxTurns || parseInt(process.env.RPA_CHAT_MAX_TURNS || '8', 10) || 8;
  const pollMs = deps.pollMs || parseInt(process.env.RPA_CHAT_POLL_MS || '25000', 10) || 25000;
  const maxWaitMs = deps.maxWaitMs || parseInt(process.env.RPA_CHAT_MAX_WAIT_MS || '300000', 10) || 300000;
  const timeout = deps.timeout || 10000;
  const scrapeChat = deps.scrapeChat;
  const findInput = deps.findInput;
  const sendMessage = deps.sendMessage;

  const started = Date.now();
  let baseline = deps.initialSnippets || [];
  const ourSent = [deps.initialMessage || ''].filter(Boolean);
  const turns = [];

  log('Chat negotiation ON — one reply only after supplier messages (no personal phone/address)');

  const initialWait =
    deps.initialWaitMs || parseInt(process.env.RPA_CHAT_INITIAL_WAIT_MS || '35000', 10) || 35000;
  log(`Waiting ${Math.round(initialWait / 1000)}s for supplier to reply after your first message…`);
  await humanDelay(initialWait * 0.9, initialWait * 1.05);
  baseline = await scrapeChat(page);

  while (Date.now() - started < maxWaitMs && turns.length < maxTurns) {
    const snippets = await scrapeChat(page);
    if (detectQuotationInSnippets(snippets)) {
      const summary = extractQuotationSummary(snippets);
      log('Quotation detected in chat');
      return {
        ok: true,
        quotationReceived: true,
        reason: 'quotation_received',
        turns,
        snippets,
        quotation: summary
      };
    }

    if (!hasNewSupplierReply(baseline, snippets, ourSent)) {
      log('No supplier reply yet — waiting…');
      turns.push({ wait: true, at: new Date().toISOString(), reason: 'awaiting_supplier' });
      await humanDelay(pollMs * 0.85, pollMs * 1.1);
      baseline = await scrapeChat(page);
      continue;
    }

    const newLines = diffNewChatLines(baseline, snippets);
    const questionLine = pickLatestSupplierQuestion(newLines, ourSent);

    if (!questionLine || questionLine.length < 6) {
      turns.push({ wait: true, at: new Date().toISOString(), newLines: newLines.length });
      await humanDelay(pollMs * 0.85, pollMs * 1.1);
      baseline = snippets;
      continue;
    }

    const kind = classifySupplierQuestion(questionLine);
    let reply = formatMessageForAlibabaChat(
      sanitizeOutboundMessage(buildSafeReply(intent, kind, deps.searchQuery, deps.command))
    );
    if (!reply || reply.length < 10) {
      reply = formatMessageForAlibabaChat(
        sanitizeOutboundMessage(buildSafeReply(intent, 'general', deps.searchQuery, deps.command))
      );
    }

    log(`Supplier asked (${kind}): ${questionLine.slice(0, 70)}…`);
    log(`Auto-reply: ${reply.slice(0, 90)}…`);

    const sent = await sendMessage(page, reply, timeout, log);
    ourSent.push(reply);
    turns.push({
      at: new Date().toISOString(),
      questionKind: kind,
      question: questionLine.slice(0, 300),
      reply: reply.slice(0, 500),
      sent: sent?.ok
    });
    baseline = await scrapeChat(page);
    await humanDelay(pollMs * 0.85, pollMs * 1.1);

    if (detectQuotationInSnippets(baseline)) {
      const summary = extractQuotationSummary(baseline);
      log('Quotation detected after reply');
      return {
        ok: true,
        quotationReceived: true,
        reason: 'quotation_received',
        turns,
        snippets: baseline,
        quotation: summary
      };
    }
  }

  log('Chat negotiation timeout — no full quotation yet');
  const finalSnippets = await scrapeChat(page);
  return {
    ok: false,
    quotationReceived: false,
    reason: 'negotiation_timeout',
    turns,
    snippets: finalSnippets,
    quotation: detectQuotationInSnippets(finalSnippets)
      ? extractQuotationSummary(finalSnippets)
      : null
  };
}

module.exports = {
  chatNegotiationEnabled,
  detectQuotationInText,
  detectQuotationInSnippets,
  extractQuotationSummary,
  runChatNegotiationLoop,
  diffNewChatLines,
  hasNewSupplierReply,
  pickLatestSupplierQuestion,
  isLikelyOurOutboundLine,
  isLikelyListingPageNoise,
  isLikelyAlibabaSystemNoise,
  lineMatchesOurSent,
  isGenericFollowUpTemplate,
  isShortSupplierAck,
  alreadySentReplyText,
  alreadySentGenericTemplate,
  hasOutboundAfterLatestInbound,
  hasOutboundAfterInbound,
  isRpaConfirmedOutbound,
  normalizeMsgBody,
  inboundConflictsWithProduct,
  shouldSkipAutoReply
};
