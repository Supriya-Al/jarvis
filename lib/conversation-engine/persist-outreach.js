/**
 * After RPA outreach bootstrap, persist suppliers as active conversations.
 */
const {
  getCampaign,
  upsertSupplier,
  createConversation,
  updateConversationStatus,
  enqueueJob
} = require('./store');
const { detectQuotationInSnippets, extractQuotationSummary } = require('../alibaba-chat-negotiation');
const { effectiveContactName } = require('../conversation-identity');
const { ensureSupplierReplySlot } = require('../local-queue');

function persistOutreachResults(campaignId, outreachReport) {
  const campaign = getCampaign(campaignId);
  if (!campaign) {
    console.error('[conversation] Campaign not found:', campaignId);
    return { ok: false, reason: 'campaign_not_found' };
  }

  const suppliers = outreachReport?.suppliers || [];
  let created = 0;

  for (const s of suppliers) {
    const chatReason = s.chat?.reason || s.chatStatus || '';
    const chatOk =
      chatReason === 'message_sent' ||
      chatReason === 'message_already_in_chat' ||
      chatReason === 'duplicate_thread_skipped' ||
      chatReason === 'inquiry_form_submitted' ||
      !!(s.messageSent || s.chat?.messageSent) ||
      (s.chat?.ok && s.chat?.skipped);
    const supplier = upsertSupplier({
      name: s.supplierName || 'Supplier',
      companyName: s.supplierName || '',
      listingUrl: s.listingUrl || '',
      profileUrl: s.url || s.pageUrl || '',
      rankScore: s.rankMeta?.score,
      metadata: s.rankMeta || {}
    });

    const snippets = s.chatSnippets || s.chat?.chatSnippets || [];
    const initialMsg = s.messageSent || s.chat?.messageSent || '';
    const chatUrl = s.chatUrl || s.url || s.listingUrl || '';
    const listingUrl = s.listingUrl || supplier.listing_url || '';
    const progress = {
      supplierId: supplier.id,
      supplierName: supplier.name || s.supplierName || '',
      supplierTabUrl: chatUrl,
      listingUrl,
      campaignProduct: campaign.product,
      campaignId,
      contactName: effectiveContactName(s.contactName || s.chat?.contactName || ''),
      platformThreadKey: s.chat?.threadKey || '',
      conversationState: chatOk ? 'WAITING_REPLY' : 'FAILED'
    };
    const conv = createConversation({
      campaignId,
      supplierId: supplier.id,
      chatUrl,
      threadKey: s.chat?.threadKey || '',
      status: chatOk ? 'WAITING_REPLY' : 'FAILED',
      initialMessage: initialMsg
    });
    progress.supplierConversationId = `scid-${conv.id}`;
    updateConversationStatus(conv.id, conv.status, { progress });

    if (!chatOk) {
      updateConversationStatus(conv.id, 'FAILED', {
        failureReason:
          chatReason === 'wrong_weblite_thread'
            ? 'wrong_weblite_thread'
            : chatReason || 'initial_message_not_sent',
        nextAction: 'manual',
        progress
      });
      continue;
    }
    if (chatReason === 'duplicate_thread_skipped' || chatReason === 'message_already_in_chat') {
      updateConversationStatus(conv.id, 'WAITING_REPLY', {
        failureReason: '',
        nextAction: 'watch'
      });
      enqueueJob({ conversationId: conv.id, jobType: 'WATCH', priority: 50 });
    ensureSupplierReplySlot({
      conversationId: conv.id,
      campaignId,
      supplierName: supplier.name || s.supplierName,
      product: campaign.product,
      supplierId: supplier.id,
      supplierConversationId: `scid-${conv.id}`
    });
    created++;
    continue;
  }

  const dealProgress = { ...progress };
    if (detectQuotationInSnippets(snippets)) {
      Object.assign(dealProgress, extractQuotationSummary(snippets));
      updateConversationStatus(conv.id, 'DEAL_CLOSED', {
        goalMet: true,
        progress: dealProgress,
        nextAction: 'closed'
      });
    } else {
      updateConversationStatus(conv.id, 'WAITING_REPLY', { nextAction: 'watch', progress });
      enqueueJob({ conversationId: conv.id, jobType: 'WATCH', priority: 50 });
    }
    ensureSupplierReplySlot({
      conversationId: conv.id,
      campaignId,
      supplierName: supplier.name || s.supplierName,
      product: campaign.product,
      supplierId: supplier.id,
      supplierConversationId: `scid-${conv.id}`
    });
    created++;
  }

  console.log('[conversation] Persisted', created, 'conversation(s) for campaign', campaignId);
  return { ok: true, created, campaignId };
}

module.exports = { persistOutreachResults };
