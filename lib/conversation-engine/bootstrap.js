/**
 * Create campaign + placeholder conversations when user requests outreach.
 */
const { mergeBuyerIntent, resolveProductForChat } = require('../rfq-buyer-safe-profile');
const { parseIntentFallback } = require('../../rfq/rfq-pipeline');
const { createCampaign } = require('./store');

function createCampaignFromCommand(command, sourceTaskId) {
  const intent = mergeBuyerIntent(parseIntentFallback(command), command, '');
  const product = resolveProductForChat(intent, '', command);
  const campaign = createCampaign({
    userCommand: command,
    product,
    buyerIntent: intent,
    goal: 'quotation',
    sourceTaskId
  });
  console.log('[conversation] Campaign created:', campaign.id, '| product:', product);
  return campaign;
}

module.exports = { createCampaignFromCommand };
