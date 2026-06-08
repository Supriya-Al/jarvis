const { initDb } = require('../db');
const { createCampaignFromCommand } = require('./bootstrap');
const { persistOutreachResults } = require('./persist-outreach');
const store = require('./store');

function ensureConversationDb() {
  initDb();
}

module.exports = {
  ensureConversationDb,
  createCampaignFromCommand,
  persistOutreachResults,
  ...store
};
