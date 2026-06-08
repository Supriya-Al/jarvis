/**
 * Reset failed canonical supplier_reply rows to Pending for retry.
 * Preserves inboundMessage; skips Superseded rows.
 *
 * node scripts/reset-failed-replies.js
 * node scripts/reset-failed-replies.js --campaign camp-xxx
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadQueue, saveQueue, findCanonicalSupplierReplyRow } = require('../lib/local-queue');

const args = process.argv.slice(2);
const campaignFilter =
  args.indexOf('--campaign') >= 0 ? args[args.indexOf('--campaign') + 1] : '';

const rows = loadQueue();
const convIds = [
  ...new Set(
    rows
      .filter((r) => r.taskType === 'supplier_reply' && r.conversationId)
      .map((r) => r.conversationId)
  )
];

let n = 0;
for (const convId of convIds) {
  const failedRows = rows.filter(
    (r) =>
      r.taskType === 'supplier_reply' &&
      r.conversationId === convId &&
      r.status === 'Failed' &&
      r.status !== 'Superseded'
  );
  const canonical = findCanonicalSupplierReplyRow(convId);
  const target =
    failedRows.find((r) => r.id === canonical?.id) ||
    failedRows.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0];
  if (!target) continue;
  if (campaignFilter && target.campaignId !== campaignFilter) continue;
  if (!String(target.inboundMessage || '').trim()) {
    console.log('Skip', convId, '— no inbound on failed row');
    continue;
  }

  const row = rows.find((r) => r.id === target.id);
  if (!row) continue;

  row.status = 'Pending';
  row.startedAt = '';
  row.completedAt = '';
  row.replySent = '';
  row.supplierReplyCanonical = true;
  row.notes = 'reset — retry after fix';
  n++;

  for (const dup of rows) {
    if (
      dup.taskType === 'supplier_reply' &&
      dup.conversationId === convId &&
      dup.id !== row.id &&
      dup.status === 'Failed'
    ) {
      dup.status = 'Superseded';
      dup.notes = (dup.notes || '') + ' [superseded on retry reset]';
    }
  }
}

if (n) saveQueue(rows);
console.log('Reset', n, 'failed canonical supplier reply row(s) to Pending');
