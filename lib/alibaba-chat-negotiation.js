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
    /we are sourcing|interested in .+ for bulk order/i.test(low) ||
    /quantity needed|specifications|shipping|budget guidance/i.test(low) ||
    /formal quotation|commercial terms only|competitive price/i.test(low) ||
    /please send|moq options|per your catalog/i.test(low) ||
    /thank you\.?$/i.test(low) ||
    /^ty needed|^tions:|^ing:|^l guidance|^se send/i.test(low)
  );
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
  runChatNegotiationLoop
};
