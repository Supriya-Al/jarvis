/**
 * Repair legacy supplier_reply queue rows (mark canonical flags).
 * Queue items are only created when suppliers actually reply — not at outreach time.
 *
 * node scripts/backfill-supplier-reply-slots.js
 * node scripts/backfill-supplier-reply-slots.js --campaign camp-xxx
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const conversation = require('../lib/conversation-engine');
const {
  ensureSupplierReplySlot,
  findCanonicalSupplierReplyRow,
  loadQueue,
  saveQueue,
  supplierReplyRowsForConversation
} = require('../lib/local-queue');

const args = process.argv.slice(2);
const campaignFilter =
  args.indexOf('--campaign') >= 0 ? args[args.indexOf('--campaign') + 1] : '';

const { getDb } = require('../lib/db');

conversation.ensureConversationDb();

let convs = conversation.getConversationsForWatcher();
if (campaignFilter) {
  convs = getDb()
    .prepare(
      `SELECT c.*, s.name AS supplier_name, camp.product AS campaign_product
       FROM conversations c
       JOIN suppliers s ON s.id = c.supplier_id
       JOIN campaigns camp ON camp.id = c.campaign_id
       WHERE c.campaign_id = ?`
    )
    .all(campaignFilter)
    .map((row) => ({
      ...row,
      progress: JSON.parse(row.progress_json || '{}')
    }));
}

let created = 0;
let marked = 0;
const rows = loadQueue();

for (const conv of convs) {
  const product = conv.campaign_product || (conv.progress || {}).campaignProduct || 'product';
  const before = supplierReplyRowsForConversation(conv.id).length;
  const progress = conv.progress || {};
  ensureSupplierReplySlot({
    conversationId: conv.id,
    campaignId: conv.campaign_id,
    supplierName: conv.supplier_name,
    product,
    supplierId: progress.supplierId || conv.supplier_id || '',
    supplierConversationId: progress.supplierConversationId || `scid-${conv.id}`
  });
  const after = supplierReplyRowsForConversation(conv.id).length;
  if (after > before) created++;

  const canonical = findCanonicalSupplierReplyRow(conv.id);
  if (canonical && !canonical.supplierReplyCanonical) {
    const row = rows.find((r) => r.id === canonical.id);
    if (row) {
      row.supplierReplyCanonical = true;
      marked++;
    }
  }
}

if (marked) saveQueue(rows);

console.log(
  'Backfill done —',
  convs.length,
  'conversation(s),',
  created,
  'new slot(s),',
  marked,
  'marked canonical'
);
