/**
 * AI decision engine for supplier reply follow-ups (product-scoped).
 */
const { generateText } = require('../gemini-client');
const {
  classifySupplierQuestion,
  buildSafeReply,
  buildPartialQuoteFollowUp,
  sanitizeOutboundMessage,
  formatMessageForAlibabaChat,
  mergeBuyerIntent
} = require('../rfq-buyer-safe-profile');
const {
  detectQuotationInText,
  extractQuotationSummary,
  detectQuotationInSnippets,
  shouldSkipAutoReply
} = require('../alibaba-chat-negotiation');
const { requireProductContext, replyMatchesProduct } = require('../conversation-context');

const SYSTEM_PROMPT = `You are a B2B sourcing assistant negotiating on Alibaba for ONE specific product only.
Reply with ONLY valid JSON (no markdown):
{
  "decision": "send_reply" | "wait" | "close_deal" | "escalate_human",
  "reply": "single line message for Alibaba chat (no newlines)",
  "extracted": { "moq": null, "unitPriceUsd": null, "leadTimeDays": null },
  "goalMet": false,
  "reasoning": "brief"
}
Rules:
- The "product" field in the payload is the ONLY product you may discuss. Never mention laptops if product is notebooks/stationery, never mix categories.
- Read latestSupplierMessage carefully and answer THAT specific question about THIS product.
- Use buyerIntent specs, quantity, and shipping when relevant.
- close_deal / goalMet true ONLY when supplier provided usable quotation (price AND MOQ or formal quote/PDF/catalog sent).
- No personal phone, no home address, professional tone, reply under 500 chars.`;

function quotationGoalMet(latestText, messages) {
  if (!detectQuotationInText(latestText)) return false;
  const all = (messages || []).map((m) => m.body).join('\n');
  return detectQuotationInSnippets([latestText, all]);
}

async function analyzeSupplierReply({
  campaign,
  conversation,
  messages,
  latestSupplierText,
  targetInbound
}) {
  const productCheck = requireProductContext(campaign);
  if (!productCheck.ok) {
    return {
      decision: 'escalate_human',
      reply: '',
      goalMet: false,
      reasoning: productCheck.reason,
      source: 'guard'
    };
  }

  const buyerIntent = mergeBuyerIntent(
    campaign.buyerIntent || {},
    campaign.user_command,
    campaign.product
  );

  const needsBuyerAnswer =
    /\?\s*$/.test(String(latestSupplierText).trim()) ||
    /\b(do you have|could you|can you|please (share|send|provide|confirm)|your (logo|design)|in mind\?)\b/i.test(
      latestSupplierText
    );

  if (quotationGoalMet(latestSupplierText, messages) && !needsBuyerAnswer) {
    const summary = extractQuotationSummary([latestSupplierText, ...messages.map((m) => m.body)]);
    return {
      decision: 'close_deal',
      reply: '',
      extracted: summary,
      goalMet: true,
      reasoning: 'Quotation/MOQ/price found — workflow goal met',
      source: 'rules'
    };
  }

  const preSkip = shouldSkipAutoReply({
    messages,
    latestInbound: latestSupplierText,
    product: campaign.product,
    targetInbound: targetInbound || latestSupplierText
  });
  if (preSkip.skip) {
    return {
      decision: 'wait',
      reply: '',
      goalMet: false,
      reasoning: preSkip.reason,
      source: 'dedup'
    };
  }

  const history = messages
    .slice(-20)
    .map((m) => `${m.direction === 'inbound' ? 'Supplier' : 'Buyer'}: ${m.body}`)
    .join('\n');

  const userPayload = JSON.stringify({
    supplierName: conversation.supplier_name,
    companyName: conversation.company_name,
    product: campaign.product,
    productKeywords: require('../conversation-context').productKeywords(campaign.product),
    listingUrl: conversation.listing_url || (conversation.progress || {}).listingUrl || '',
    campaignCommand: campaign.user_command,
    goal: campaign.goal || 'quotation',
    buyerIntent,
    progress: conversation.progress || {},
    conversationHistory: history,
    latestSupplierMessage: latestSupplierText,
    instruction:
      'Answer the supplier question about "' +
      campaign.product +
      '" only. Do not reference other products from prior searches.'
  });

  const gemini = await generateText(userPayload, SYSTEM_PROMPT, {
    temperature: 0.3,
    maxOutputTokens: 800
  });

  if (gemini.ok) {
    try {
      const raw = gemini.text.replace(/```json|```/g, '').trim();
      let parsed;
      try {
        parsed = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] || raw);
      } catch (parseErr) {
        const replyMatch = raw.match(/"reply"\s*:\s*"((?:[^"\\]|\\.)*)"/);
        const decisionMatch = raw.match(/"decision"\s*:\s*"([^"]+)"/);
        if (replyMatch) {
          parsed = {
            decision: decisionMatch?.[1] || 'send_reply',
            reply: replyMatch[1].replace(/\\n/g, ' ').replace(/\\"/g, '"'),
            goalMet: false
          };
        } else {
          throw parseErr;
        }
      }
      let reply = formatMessageForAlibabaChat(
        sanitizeOutboundMessage(parsed.reply || '')
      );
      if (reply && !replyMatchesProduct(reply, campaign.product)) {
        reply = formatMessageForAlibabaChat(
          sanitizeOutboundMessage(
            buildSafeReply(buyerIntent, 'general', campaign.product, campaign.user_command)
          )
        );
      }
      const dedup = shouldSkipAutoReply({
        messages,
        latestInbound: latestSupplierText,
        proposedReply: reply,
        product: campaign.product,
        targetInbound: targetInbound || latestSupplierText
      });
      if (dedup.skip && (parsed.decision === 'send_reply' || reply)) {
        return {
          decision: 'wait',
          reply: '',
          goalMet: false,
          reasoning: dedup.reason,
          source: 'dedup'
        };
      }
      const goalMet =
        !!parsed.goalMet &&
        parsed.decision === 'close_deal' &&
        quotationGoalMet(latestSupplierText, messages);
      return {
        decision: goalMet ? 'close_deal' : parsed.decision || 'send_reply',
        reply,
        extracted: parsed.extracted || {},
        goalMet,
        reasoning: parsed.reasoning || '',
        source: 'gemini',
        model: gemini.model
      };
    } catch (e) {
      console.warn('[conversation-ai] JSON parse failed:', e.message);
    }
  }

  const kind = classifySupplierQuestion(latestSupplierText);
  const lowInbound = String(latestSupplierText || '').toLowerCase();
  const needsPriceFollowUp =
    /\b(moq|lead\s*time|payment|exw|fob)\b/i.test(lowInbound) &&
    !/(?:\$|usd|unit\s*price|price\s*[:=]|per\s*piece|\/pc)\b/i.test(lowInbound);
  const reply = formatMessageForAlibabaChat(
    sanitizeOutboundMessage(
      needsPriceFollowUp
        ? buildPartialQuoteFollowUp(
            buyerIntent,
            campaign.product,
            campaign.user_command,
            latestSupplierText
          )
        : buildSafeReply(buyerIntent, kind, campaign.product, campaign.user_command)
    )
  );
  const postSkip = shouldSkipAutoReply({
    messages,
    latestInbound: latestSupplierText,
    proposedReply: reply,
    product: campaign.product,
    targetInbound: targetInbound || latestSupplierText
  });
  if (postSkip.skip) {
    return {
      decision: 'wait',
      reply: '',
      goalMet: false,
      reasoning: postSkip.reason,
      source: 'dedup'
    };
  }
  return {
    decision: reply.length > 10 ? 'send_reply' : 'wait',
    reply,
    extracted: {},
    goalMet: false,
    reasoning: 'Template fallback (' + kind + ')',
    source: 'template'
  };
}

module.exports = { analyzeSupplierReply, quotationGoalMet };
