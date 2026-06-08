require('dotenv').config();
const c = require('../lib/conversation-engine');
const store = require('../lib/conversation-engine/store');
c.ensureConversationDb();
const rows = store.listConversations({ campaignId: 'camp-1780557328915-9kdtq0k' });
if (!rows.length) {
  console.log('No slipper campaign convs — listing all watchable:');
  store.listConversations().slice(0, 15).forEach(printConv);
} else {
  rows.forEach(printConv);
}
function printConv(r) {
  const msgs = c.getMessages(r.id, 30);
  const inbound = msgs.filter((m) => m.direction === 'inbound');
  const outbound = msgs.filter((m) => m.direction === 'outbound');
  console.log('---', r.supplier_name);
  console.log('  product:', r.campaign_product, '| status:', r.status, '| contact:', r.progress?.contactName || '-');
  console.log('  inbound:', inbound.length, '| outbound:', outbound.length);
  inbound.slice(-2).forEach((m) => console.log('  IN:', (m.body || '').slice(0, 120)));
  outbound.slice(-1).forEach((m) => console.log('  OUT:', (m.body || '').slice(0, 120)));
}
