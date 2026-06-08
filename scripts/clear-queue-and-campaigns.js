/**
 * Remove all command-queue entries and all supplier campaigns/conversations.
 * node scripts/clear-queue-and-campaigns.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const fs = require('fs');
const path = require('path');
const { getDb, initDb } = require('../lib/db');
const { loadQueue, saveQueue } = require('../lib/local-queue');

const QUEUE_FILE = path.join(__dirname, '..', '.jarvis-queue.json');

function clearCommandQueue() {
  const before = loadQueue().length;
  saveQueue([]);
  if (fs.existsSync(QUEUE_FILE)) {
    fs.writeFileSync(QUEUE_FILE, '[]\n', 'utf8');
  }
  console.log('[clear] Command queue:', before, 'entry(ies) removed');
}

function clearCampaignData() {
  initDb();
  const db = getDb();
  const tables = [
    'conversation_queue',
    'ai_actions',
    'conversation_events',
    'messages',
    'conversations',
    'suppliers',
    'campaigns'
  ];
  for (const t of tables) {
    const n = db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;
    db.prepare(`DELETE FROM ${t}`).run();
    console.log('[clear]', t + ':', n, 'row(s) deleted');
  }
}

clearCommandQueue();
clearCampaignData();
console.log('[clear] Done — queue and campaigns are empty.');
