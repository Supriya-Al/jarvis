/**
 * One-time: merge duplicate supplier_reply rows per conversation into a single canonical row.
 * node scripts/consolidate-supplier-queue.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const {
  loadQueue,
  saveQueue,
  findCanonicalSupplierReplyRow,
  supplierReplyRowsForConversation
} = require('../lib/local-queue');

const rows = loadQueue();
const byConv = new Map();

for (const r of rows) {
  if (r.taskType !== 'supplier_reply' || !r.conversationId) continue;
  if (!byConv.has(r.conversationId)) byConv.set(r.conversationId, []);
  byConv.get(r.conversationId).push(r);
}

let merged = 0;
for (const [convId, convRows] of byConv) {
  const active = convRows.filter((r) => r.status !== 'Superseded');
  if (active.length <= 1) {
    const only = active[0] || convRows[0];
    if (only && !only.supplierReplyCanonical) {
      only.supplierReplyCanonical = true;
      merged++;
    }
    continue;
  }
  const canonical = findCanonicalSupplierReplyRow(convId);
  if (!canonical) continue;
  canonical.supplierReplyCanonical = true;
  if (canonical.status === 'Failed' && !canonical.inboundMessage) {
    const withInbound = convRows.find((r) => r.inboundMessage && r.status !== 'Superseded');
    if (withInbound) canonical.inboundMessage = withInbound.inboundMessage;
  }
  if (!canonical.replyRound) {
    const completed = convRows.filter((r) => r.status === 'Completed' && r.replySent).length;
    canonical.replyRound = Math.max(completed, 1);
  }
  for (const r of convRows) {
    if (r.id === canonical.id) continue;
    if (r.status === 'Pending' || r.status === 'Running') continue;
    r.status = 'Superseded';
    r.notes = (r.notes || '') + ' [consolidated]';
    merged++;
  }
}

saveQueue(rows);
console.log('Consolidated', merged, 'duplicate supplier row(s) across', byConv.size, 'conversation(s).');
