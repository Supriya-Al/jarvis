/**
 * Local file-based command queue — no Google API needed.
 * Stores commands in .jarvis-queue.json in the project root.
 */
const fs   = require('fs');
const path = require('path');

const QUEUE_FILE = path.join(__dirname, '..', '.jarvis-queue.json');

function loadQueue() {
  try {
    if (!fs.existsSync(QUEUE_FILE)) return [];
    return JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8')) || [];
  } catch { return []; }
}

function saveQueue(rows) {
  fs.writeFileSync(QUEUE_FILE, JSON.stringify(rows, null, 2), 'utf8');
}

/** Human-readable command line for supplier_reply rows (shown in existing /queue table). */
function formatSupplierReplyCommand({ supplierName, product, conversationId, supplierId }) {
  const name = String(supplierName || 'Supplier').trim();
  const prod = String(product || 'product').trim();
  const conv = String(conversationId || '').trim();
  const sup = String(supplierId || '').trim();
  let cmd = `Supplier reply: ${name} · ${prod}`;
  if (conv) cmd += ` [conv:${conv}]`;
  if (sup) cmd += ` [sup:${sup}]`;
  return cmd;
}

function supplierReplyTrackingNotes({
  conversationId,
  supplierId,
  supplierConversationId,
  product,
  inboundMessage,
  phase
}) {
  const conv = String(conversationId || '').trim();
  const sup = String(supplierId || '').trim();
  const scid = String(supplierConversationId || '').trim();
  const prod = String(product || '').trim();
  const msg = String(inboundMessage || '').trim().slice(0, 120);
  const ids = [conv ? `conv:${conv}` : '', sup ? `sup:${sup}` : '', scid ? `scid:${scid}` : '']
    .filter(Boolean)
    .join(' · ');
  if (phase === 'awaiting') {
    return ids ? `Awaiting supplier reply — ${ids}${prod ? ` · ${prod}` : ''}` : 'Awaiting supplier reply';
  }
  if (phase === 'received') {
    return `Supplier reply received${ids ? ` — ${ids}` : ''}${msg ? ` — "${msg}"` : ''}`;
  }
  if (phase === 'processing') {
    return `Processing supplier reply${ids ? ` — ${ids}` : ''}`;
  }
  if (phase === 'sent') {
    return `Reply sent in Alibaba chat${ids ? ` (${ids})` : ''}`;
  }
  if (phase === 'waiting') {
    return `No reply needed — waiting for supplier${ids ? ` (${ids})` : ''}`;
  }
  if (phase === 'skipped') {
    const why = String(inboundMessage || '').trim();
    return `No reply sent — skipped${why ? `: ${why}` : ''}${ids ? ` (${ids})` : ''}`;
  }
  if (phase === 'deal_closed') {
    return `Deal closed — quotation received${ids ? ` (${ids})` : ''}`;
  }
  if (phase === 'processed') {
    return `Supplier reply processed${ids ? ` (${ids})` : ''}`;
  }
  return ids || '';
}

/** Valid transitions: Pending (Queued) → Running (Processing) → Completed | Failed */
function canTransitionStatus(from, to) {
  if (!to || from === to) return true;
  if (to === 'Superseded') return from !== 'Running';
  if (to === 'Running') return from === 'Pending';
  if (to === 'Completed') return from === 'Running';
  if (to === 'Failed') return from === 'Running' || from === 'Pending';
  if (to === 'Pending') return from === 'Running';
  return false;
}

function appendCommand(command, notes = '', meta = {}) {
  const rows = loadQueue();
  const id   = meta.id || Date.now().toString();
  const status = meta.status || 'Pending';
  if (status === 'Completed' || status === 'Failed') {
    console.warn('[queue] Refusing to create row directly as', status, '— use Pending');
  }
  const row  = {
    id,
    command:     String(command).trim(),
    status:      status === 'Completed' || status === 'Failed' ? 'Pending' : status,
    createdAt:   meta.createdAt || new Date().toISOString(),
    startedAt:   meta.startedAt || '',
    completedAt: '',
    notes,
    taskType:    meta.taskType || 'generic',
    campaignId:  meta.campaignId || null,
    conversationId: meta.conversationId || null,
    supplierId: meta.supplierId || '',
    supplierConversationId: meta.supplierConversationId || '',
    supplierName: meta.supplierName || '',
    product: meta.product || '',
    inboundMessage: meta.inboundMessage || '',
    supplierReplyPreview: meta.supplierReplyPreview || meta.inboundMessage?.slice(0, 200) || '',
    replySent: meta.replySent || '',
    replyRound: meta.replyRound || 0,
    supplierReplyCanonical: !!meta.supplierReplyCanonical,
    tabLabel: meta.tabLabel || '',
    tabUrl: meta.tabUrl || ''
  };
  rows.push(row);
  saveQueue(rows);
  console.log(`[queue] Added: "${row.command.slice(0, 60)}" (${row.status})`);
  return row;
}

function supplierReplyRowsForConversation(conversationId) {
  if (!conversationId) return [];
  return loadQueue().filter(
    (r) => r.taskType === 'supplier_reply' && r.conversationId === conversationId && r.status !== 'Superseded'
  );
}

/** One stable queue row per supplier conversation (oldest canonical, or oldest row). */
function findCanonicalSupplierReplyRow(conversationId) {
  const rows = supplierReplyRowsForConversation(conversationId);
  if (!rows.length) return null;
  const marked = rows.find((r) => r.supplierReplyCanonical);
  if (marked) return marked;
  return rows.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))[0];
}

function hasPendingReplyForConversation(conversationId) {
  if (!conversationId) return false;
  return loadQueue().some(
    (r) =>
      r.taskType === 'supplier_reply' &&
      r.conversationId === conversationId &&
      (r.status === 'Pending' || r.status === 'Running')
  );
}

/** True when this exact inbound text is already Queued or Processing for the conversation. */
function isInboundAlreadyQueued(conversationId, inboundMessage) {
  const norm = String(inboundMessage || '').trim();
  if (!conversationId || !norm) return false;
  return loadQueue().some(
    (r) =>
      r.taskType === 'supplier_reply' &&
      r.conversationId === conversationId &&
      (r.status === 'Pending' || r.status === 'Running') &&
      String(r.inboundMessage || '').trim() === norm
  );
}

/**
 * After outreach, awaiting state lives in the conversation DB + watcher — not as Completed queue rows.
 * Queue items are only created when a supplier actually sends a message (upsertSupplierReplyItem).
 */
function ensureSupplierReplySlot() {
  return null;
}

/**
 * Append a new Pending supplier_reply queue row for each inbound message —
 * same lifecycle as a normal Jarvis command (Pending → Running → Completed).
 * One conversation may have many rows over time (one per distinct inbound message).
 */
function upsertSupplierReplyItem({
  conversationId,
  campaignId,
  supplierName,
  product,
  inboundMessage,
  supplierId,
  supplierConversationId
}) {
  if (!conversationId) return null;

  const preview = String(inboundMessage || '').slice(0, 200);
  const name = String(supplierName || 'Supplier').trim();
  const prod = String(product || 'product').trim();
  const inbound = String(inboundMessage || '').slice(0, 500);
  const inboundNorm = inbound.trim();
  const supId = String(supplierId || '').trim();
  const scid = supplierConversationId || `scid-${conversationId}`;

  const existing = supplierReplyRowsForConversation(conversationId);

  if (inboundNorm && isInboundAlreadyQueued(conversationId, inboundNorm)) {
    console.log('[queue] Skip — inbound already Queued/Processing for', conversationId);
    return null;
  }

  if (
    inboundNorm &&
    existing.some(
      (r) =>
        r.status === 'Completed' &&
        String(r.inboundMessage || '').trim() === inboundNorm &&
        (r.outcome === 'sent' || !!String(r.replySent || '').trim())
    )
  ) {
    console.log('[queue] Skip — already replied to this inbound for', conversationId);
    return null;
  }

  // Retire the outreach "awaiting reply" placeholder when the first real message arrives.
  const awaiting = existing.find(
    (r) =>
      r.supplierReplyCanonical &&
      r.status === 'Completed' &&
      !String(r.inboundMessage || '').trim()
  );
  if (awaiting) {
    updateQueueRow(awaiting.id, {
      status: 'Superseded',
      notes: (awaiting.notes || '') + ' [superseded — supplier replied, new queue item created]'
    });
  }

  const round =
    existing.filter((r) => String(r.inboundMessage || '').trim() && r.status === 'Completed').length + 1;
  const tabLabel = `reply: ${name} · ${prod}`;
  const queueId = `${Date.now()}-${conversationId.slice(-6)}`;

  const row = appendCommand(
    formatSupplierReplyCommand({
      supplierName: name,
      product: prod,
      conversationId,
      supplierId: supId
    }),
    supplierReplyTrackingNotes({
      conversationId,
      supplierId: supId,
      supplierConversationId: scid,
      product: prod,
      inboundMessage: inbound,
      phase: 'received'
    }),
    {
      id: queueId,
      taskType: 'supplier_reply',
      conversationId,
      campaignId: campaignId || null,
      supplierId: supId,
      supplierConversationId: scid,
      supplierName: name,
      product: prod,
      inboundMessage: inbound,
      supplierReplyPreview: preview,
      supplierReplyCanonical: false,
      replyRound: round,
      tabLabel,
      status: 'Pending'
    }
  );
  console.log(
    `[queue] New supplier reply #${row.id} conv:${conversationId} sup:${supId || '—'} (round ${round})`
  );
  return row;
}

/** @deprecated Use upsertSupplierReplyItem — kept for compatibility. */
function appendSupplierReplyItem(args) {
  return upsertSupplierReplyItem(args);
}

function getPendingCommands() {
  const pending = loadQueue().filter((r) => {
    if (r.status !== 'Pending') return false;
    // Supplier reply tasks need an inbound message — never process empty placeholders.
    if (r.taskType === 'supplier_reply' && !String(r.inboundMessage || '').trim()) return false;
    return true;
  });
  // Supplier replies first — independent per conversation, must not wait behind browse/search.
  pending.sort((a, b) => {
    const aReply = a.taskType === 'supplier_reply' ? 0 : 1;
    const bReply = b.taskType === 'supplier_reply' ? 0 : 1;
    if (aReply !== bReply) return aReply - bReply;
    return new Date(a.createdAt) - new Date(b.createdAt);
  });
  return pending;
}

function hasRunningCommand() {
  return loadQueue().some(r => r.status === 'Running');
}

function getRunningQueueRow() {
  return loadQueue().find((r) => r.status === 'Running') || null;
}

/** Pause watcher only during search/outreach — not while a supplier_reply is Processing. */
function shouldPauseWatcherForOutreach() {
  const running = getRunningQueueRow();
  if (running) return running.taskType !== 'supplier_reply';
  try {
    const { readRpaBusy, isRpaBusy } = require('./rpa-busy');
    if (!isRpaBusy()) return false;
    const busy = readRpaBusy();
    return busy?.taskType !== 'supplier_reply';
  } catch {
    return false;
  }
}

/** Reset queue rows stuck in Running (e.g. poller died mid-command). */
function resetStuckRunning(maxAgeMs = 3 * 60 * 1000) {
  const rows = loadQueue();
  let n = 0;
  for (const r of rows) {
    if (r.status !== 'Running' || !r.startedAt) continue;
    const age = Date.now() - new Date(r.startedAt).getTime();
    if (age > maxAgeMs) {
      r.status = 'Pending';
      r.startedAt = '';
      r.notes = 'reset — previous run stuck';
      n++;
    }
  }
  if (n) saveQueue(rows);
  return n;
}

function updateQueueRow(id, patch) {
  const rows = loadQueue();
  const row  = rows.find(r => r.id === id);
  if (!row) return null;
  const next = { ...patch };
  if (next.status && next.status !== row.status) {
    if (!canTransitionStatus(row.status, next.status)) {
      console.warn(`[queue] Blocked invalid transition #${id}: ${row.status} → ${next.status}`);
      delete next.status;
    } else if (next.status === 'Completed' || next.status === 'Failed') {
      next.completedAt = next.completedAt || new Date().toISOString();
    } else if (next.status === 'Running') {
      next.startedAt = next.startedAt || new Date().toISOString();
    }
  }
  Object.assign(row, next);
  saveQueue(rows);
  return row;
}

function updateStatus(id, status, notes = '', extra = {}) {
  const rows = loadQueue();
  const row  = rows.find(r => r.id === id);
  if (!row) return;
  if (!canTransitionStatus(row.status, status)) {
    console.warn(`[queue] Blocked invalid transition #${id}: ${row.status} → ${status}`);
    return;
  }
  row.status = status;
  if (status === 'Running') row.startedAt = new Date().toISOString();
  if (status === 'Completed' || status === 'Failed') {
    row.completedAt = new Date().toISOString();
    if (notes) row.notes = notes;
  }
  Object.assign(row, extra);
  saveQueue(rows);
  console.log(`[queue] #${id} → ${status}`);
}

/** Supersede rows that were marked Completed without ever entering Processing (no startedAt). */
function repairPrematureCompletedRows() {
  const rows = loadQueue();
  let n = 0;
  for (const r of rows) {
    if (r.status !== 'Completed' && r.status !== 'Failed') continue;
    if (r.startedAt) continue;
    r.status = 'Superseded';
    r.notes = (r.notes || '') + ' [repaired — must be Queued → Processing → Completed]';
    n++;
  }
  if (n) saveQueue(rows);
  return n;
}

function isQueueEnabled() { return true; } // always enabled (local file)

module.exports = {
  appendCommand,
  appendSupplierReplyItem,
  upsertSupplierReplyItem,
  ensureSupplierReplySlot,
  findCanonicalSupplierReplyRow,
  supplierReplyRowsForConversation,
  hasPendingReplyForConversation,
  isInboundAlreadyQueued,
  formatSupplierReplyCommand,
  supplierReplyTrackingNotes,
  getPendingCommands,
  hasRunningCommand,
  getRunningQueueRow,
  shouldPauseWatcherForOutreach,
  resetStuckRunning,
  repairPrematureCompletedRows,
  canTransitionStatus,
  updateStatus,
  updateQueueRow,
  loadQueue,
  saveQueue,
  isQueueEnabled
};
