/**
 * Conversation engine data access layer.
 */
const crypto = require('crypto');
const { getDb, nowIso, newId } = require('../db');

const CONV_STATUSES = [
  'INITIALIZING',
  'WAITING_REPLY',
  'REPLY_RECEIVED',
  'AI_PROCESSING',
  'RESPONDING',
  'REPLY_SENT',
  'DEAL_CLOSED',
  'FAILED'
];

function hashBody(text) {
  return crypto.createHash('sha256').update(String(text || '').trim().toLowerCase()).digest('hex').slice(0, 32);
}

function createCampaign({ userCommand, product, buyerIntent, goal, sourceTaskId }) {
  const db = getDb();
  const id = newId('camp');
  const t = nowIso();
  db.prepare(
    `INSERT INTO campaigns (id, user_command, product, buyer_intent_json, goal, status, source_task_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)`
  ).run(
    id,
    userCommand,
    product || '',
    JSON.stringify(buyerIntent || {}),
    goal || 'quotation',
    sourceTaskId || null,
    t,
    t
  );
  deactivateOtherCampaigns(id);
  return getCampaign(id);
}

/** Only the latest outreach campaign stays active — older ones pause watcher noise. */
function deactivateOtherCampaigns(keepId) {
  const db = getDb();
  const t = nowIso();
  db.prepare(
    `UPDATE campaigns SET status = 'paused', updated_at = ? WHERE status = 'active' AND id != ?`
  ).run(t, keepId);
}

function getCampaign(id) {
  const row = getDb().prepare('SELECT * FROM campaigns WHERE id = ?').get(id);
  if (!row) return null;
  return {
    ...row,
    buyerIntent: JSON.parse(row.buyer_intent_json || '{}')
  };
}

function upsertSupplier({ name, companyName, listingUrl, profileUrl, rankScore, metadata }) {
  const db = getDb();
  const existing = listingUrl
    ? db.prepare('SELECT * FROM suppliers WHERE listing_url = ?').get(listingUrl)
    : null;
  if (existing) return existing;

  const id = newId('sup');
  const t = nowIso();
  db.prepare(
    `INSERT INTO suppliers (id, platform, name, company_name, listing_url, profile_url, rank_score, metadata_json, created_at)
     VALUES (?, 'alibaba', ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    name || 'Supplier',
    companyName || '',
    listingUrl || '',
    profileUrl || '',
    rankScore != null ? rankScore : null,
    JSON.stringify(metadata || {}),
    t
  );
  return db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id);
}

function createConversation({ campaignId, supplierId, chatUrl, threadKey, status, initialMessage }) {
  const db = getDb();
  const id = newId('conv');
  const t = nowIso();
  const st = status || 'INITIALIZING';
  db.prepare(
    `INSERT INTO conversations (
      id, campaign_id, supplier_id, platform_thread_key, chat_url, status,
      next_action, progress_json, goal_met, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, '{}', 0, ?, ?)`
  ).run(id, campaignId, supplierId, threadKey || '', chatUrl || '', st, 'wait', t, t);

  if (initialMessage) {
    addMessage({
      conversationId: id,
      direction: 'outbound',
      senderType: 'buyer',
      body: initialMessage
    });
    db.prepare(
      `UPDATE conversations SET last_ai_msg_at = ?, updated_at = ? WHERE id = ?`
    ).run(t, t, id);
  }

  return getConversation(id);
}

function getConversation(id) {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT c.*, s.name AS supplier_name, s.company_name, s.listing_url,
              camp.product AS campaign_product, camp.user_command
       FROM conversations c
       JOIN suppliers s ON s.id = c.supplier_id
       JOIN campaigns camp ON camp.id = c.campaign_id
       WHERE c.id = ?`
    )
    .get(id);
  if (!row) return null;
  return mapConversationRow(row);
}

function mapConversationRow(row) {
  if (!row) return null;
  return {
    ...row,
    progress: JSON.parse(row.progress_json || '{}')
  };
}

/** Load conversation by stored queue IDs — primary path for supplier reply RPA. */
function resolveConversationForQueueItem({ conversationId, supplierId, supplierConversationId }) {
  const convId = String(conversationId || '').trim();
  if (!convId) return { ok: false, reason: 'missing_conversation_id' };

  const conv = getConversation(convId);
  if (!conv) return { ok: false, reason: 'conversation_not_found', conversationId: convId };

  const storedSupplierId = String(conv.supplier_id || conv.progress?.supplierId || '').trim();
  const queueSupplierId = String(supplierId || '').trim();
  if (queueSupplierId && storedSupplierId && queueSupplierId !== storedSupplierId) {
    return {
      ok: false,
      reason: 'supplier_id_mismatch',
      conversationId: convId,
      expectedSupplierId: storedSupplierId,
      gotSupplierId: queueSupplierId,
      conv
    };
  }

  const expectedScid = conv.progress?.supplierConversationId || `scid-${convId}`;
  const queueScid = String(supplierConversationId || '').trim();
  if (queueScid && queueScid !== expectedScid) {
    return {
      ok: false,
      reason: 'supplier_conversation_id_mismatch',
      conversationId: convId,
      expectedSupplierConversationId: expectedScid,
      gotSupplierConversationId: queueScid,
      conv
    };
  }

  return {
    ok: true,
    conv,
    supplierId: storedSupplierId || queueSupplierId,
    supplierConversationId: expectedScid
  };
}

function listConversations(filters = {}) {
  const db = getDb();
  let sql = `SELECT c.*, s.name AS supplier_name, s.listing_url, camp.product AS campaign_product
             FROM conversations c
             JOIN suppliers s ON s.id = c.supplier_id
             JOIN campaigns camp ON camp.id = c.campaign_id`;
  const params = [];
  if (filters.status) {
    sql += ' WHERE c.status = ?';
    params.push(filters.status);
  } else if (filters.activeOnly) {
    sql += ` WHERE c.status NOT IN ('DEAL_CLOSED', 'FAILED')`;
  }
  sql += ' ORDER BY c.updated_at DESC LIMIT ?';
  params.push(filters.limit || 200);
  return db.prepare(sql).all(...params).map((row) => ({
    ...row,
    progress: JSON.parse(row.progress_json || '{}')
  }));
}

function addTimelineEntry(conversationId, entryType, summary, detail = {}) {
  return addEvent({
    conversationId,
    eventType: entryType,
    payload: { summary, ...detail }
  });
}

function updateConversationStatus(id, status, extra = {}) {
  const db = getDb();
  const prev = getConversation(id);
  const t = nowIso();
  const fields = ['status = ?', 'updated_at = ?'];
  const params = [status, t];
  if (extra.nextAction != null) {
    fields.push('next_action = ?');
    params.push(extra.nextAction);
  }
  if (extra.failureReason != null) {
    fields.push('failure_reason = ?');
    params.push(extra.failureReason);
  }
  if (extra.goalMet != null) {
    fields.push('goal_met = ?');
    params.push(extra.goalMet ? 1 : 0);
  }
  if (extra.progress != null) {
    fields.push('progress_json = ?');
    params.push(JSON.stringify(extra.progress));
  }
  if (extra.chatUrl != null) {
    fields.push('chat_url = ?');
    params.push(extra.chatUrl);
  }
  if (extra.lastSupplierMsgAt != null) {
    fields.push('last_supplier_msg_at = ?');
    params.push(extra.lastSupplierMsgAt);
  }
  if (extra.lastAiMsgAt != null) {
    fields.push('last_ai_msg_at = ?');
    params.push(extra.lastAiMsgAt);
  }
  if (extra.lastWatcherCheckAt != null) {
    fields.push('last_watcher_check_at = ?');
    params.push(extra.lastWatcherCheckAt);
  }
  params.push(id);
  db.prepare(`UPDATE conversations SET ${fields.join(', ')} WHERE id = ?`).run(...params);
  if (prev && prev.status !== status) {
    addTimelineEntry(id, 'STATUS_CHANGE', `${prev.status} → ${status}`, {
      from: prev.status,
      to: status,
      nextAction: extra.nextAction || prev.next_action
    });
  }
  return getConversation(id);
}

function addMessage({ conversationId, direction, senderType, body, platformMsgId, raw }) {
  const db = getDb();
  const trimmed = String(body || '').trim();
  if (!trimmed) return null;
  const bodyHash = hashBody(trimmed);
  const dup = db
    .prepare(
      'SELECT id FROM messages WHERE conversation_id = ? AND body_hash = ? AND direction = ?'
    )
    .get(conversationId, bodyHash, direction);
  if (dup) return null;

  const id = newId('msg');
  const t = nowIso();
  db.prepare(
    `INSERT INTO messages (id, conversation_id, direction, sender_type, body, body_hash, platform_msg_id, raw_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    conversationId,
    direction,
    senderType,
    trimmed,
    bodyHash,
    platformMsgId || null,
    raw ? JSON.stringify(raw) : null,
    t
  );
  return { id, conversationId, direction, body: trimmed, createdAt: t };
}

function getMessages(conversationId, limit = 50) {
  return getDb()
    .prepare(
      'SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC LIMIT ?'
    )
    .all(conversationId, limit);
}

function addEvent({ conversationId, eventType, payload }) {
  const db = getDb();
  const id = newId('evt');
  const t = nowIso();
  db.prepare(
    `INSERT INTO conversation_events (id, conversation_id, event_type, payload_json, processed, created_at)
     VALUES (?, ?, ?, ?, 0, ?)`
  ).run(id, conversationId, eventType, JSON.stringify(payload || {}), t);
  return { id, conversationId, eventType, createdAt: t };
}

function markEventProcessed(id) {
  getDb().prepare('UPDATE conversation_events SET processed = 1 WHERE id = ?').run(id);
}

function enqueueJob({ conversationId, jobType, priority, scheduledAt }) {
  const db = getDb();
  const id = newId('cjob');
  const t = scheduledAt || nowIso();
  db.prepare(
    `INSERT INTO conversation_queue (id, conversation_id, job_type, status, priority, attempts, max_attempts, scheduled_at)
     VALUES (?, ?, ?, 'Pending', ?, 0, 5, ?)`
  ).run(id, conversationId, jobType, priority != null ? priority : 100, t);
  return id;
}

function getPendingJobs(limit = 10) {
  const t = nowIso();
  return getDb()
    .prepare(
      `SELECT * FROM conversation_queue
       WHERE status = 'Pending' AND scheduled_at <= ?
       ORDER BY priority ASC, scheduled_at ASC
       LIMIT ?`
    )
    .all(t, limit);
}

function claimJob(id) {
  const db = getDb();
  const t = nowIso();
  const r = db
    .prepare(
      `UPDATE conversation_queue SET status = 'Running', started_at = ?, attempts = attempts + 1
       WHERE id = ? AND status = 'Pending'`
    )
    .run(t, id);
  return r.changes > 0;
}

function completeJob(id, ok, error) {
  const db = getDb();
  const t = nowIso();
  db.prepare(
    `UPDATE conversation_queue SET status = ?, completed_at = ?, error = ? WHERE id = ?`
  ).run(ok ? 'Completed' : 'Failed', t, error || null, id);
}

/** Put a claimed job back on the queue (e.g. deferred to next poll). */
function releaseJob(id, note) {
  const db = getDb();
  db.prepare(
    `UPDATE conversation_queue SET status = 'Pending', started_at = NULL, error = ?,
     attempts = CASE WHEN attempts > 0 THEN attempts - 1 ELSE 0 END
     WHERE id = ? AND status = 'Running'`
  ).run(note || null, id);
}

/** Reset jobs stuck in Running (crashed worker / hung RPA). */
function resetStuckConversationJobs(maxAgeMs = 10 * 60 * 1000) {
  const db = getDb();
  const cutoff = new Date(Date.now() - maxAgeMs).toISOString();
  const r = db.prepare(
    `UPDATE conversation_queue SET status = 'Pending', started_at = NULL, error = 'reset stale running'
     WHERE status = 'Running' AND started_at IS NOT NULL AND started_at < ?`
  ).run(cutoff);
  return r.changes;
}

function hasRunningConversationRpaJob() {
  return !!getDb()
    .prepare(
      `SELECT 1 AS n FROM conversation_queue WHERE status = 'Running' AND job_type = 'RPA_REPLY' LIMIT 1`
    )
    .get();
}

/** True when AI/RPA work is already queued or running for this conversation. */
function hasPendingConversationJob(conversationId, jobTypes = ['AI_ANALYZE', 'RPA_REPLY']) {
  if (!conversationId || !jobTypes.length) return false;
  const placeholders = jobTypes.map(() => '?').join(',');
  return !!getDb()
    .prepare(
      `SELECT 1 AS n FROM conversation_queue
       WHERE conversation_id = ? AND job_type IN (${placeholders})
         AND status IN ('Pending', 'Running')
       LIMIT 1`
    )
    .get(conversationId, ...jobTypes);
}

function getStats() {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT status, COUNT(*) AS n FROM conversations GROUP BY status`
    )
    .all();
  const stats = {};
  for (const s of CONV_STATUSES) stats[s] = 0;
  for (const r of rows) stats[r.status] = r.n;
  stats.ACTIVE = db
    .prepare(`SELECT COUNT(*) AS n FROM conversations WHERE status NOT IN ('DEAL_CLOSED','FAILED')`)
    .get().n;
  return stats;
}

function addAiAction({ conversationId, triggerEventId, model, input, output, decision }) {
  const db = getDb();
  const id = newId('ai');
  const t = nowIso();
  db.prepare(
    `INSERT INTO ai_actions (id, conversation_id, trigger_event_id, model, input_json, output_json, decision, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    conversationId,
    triggerEventId || null,
    model || '',
    JSON.stringify(input || {}),
    JSON.stringify(output || {}),
    decision || '',
    t
  );
  return id;
}

function getLatestActiveCampaignId() {
  const row = getDb()
    .prepare(`SELECT id FROM campaigns WHERE status = 'active' ORDER BY updated_at DESC LIMIT 1`)
    .get();
  return row?.id || null;
}

function getConversationsForWatcher() {
  const watchStatuses = [
    'WAITING_REPLY',
    'REPLY_RECEIVED',
    'AI_PROCESSING',
    'RESPONDING',
    'REPLY_SENT',
    'INITIALIZING',
    'DEAL_CLOSED'
  ];
  const params = [...watchStatuses];
  let sql = `SELECT c.*, s.name AS supplier_name, s.company_name, s.listing_url,
              camp.product AS campaign_product, camp.user_command, camp.goal AS campaign_goal
       FROM conversations c
       JOIN suppliers s ON s.id = c.supplier_id
       JOIN campaigns camp ON camp.id = c.campaign_id
       WHERE c.status IN (${watchStatuses.map(() => '?').join(',')})
         AND camp.status = 'active'`;
  // Default: watch every active campaign with open supplier chats.
  // Set CONV_WATCH_LATEST_ONLY=1 to only watch the most recently updated campaign.
  const latestOnly =
    process.env.CONV_WATCH_LATEST_ONLY === '1' && process.env.CONV_WATCH_ALL_CAMPAIGNS !== '1';
  if (latestOnly) {
    const latestCamp = getLatestActiveCampaignId();
    if (latestCamp) {
      sql += ' AND camp.id = ?';
      params.push(latestCamp);
    }
  }
  sql += ' ORDER BY c.updated_at ASC LIMIT 50';
  return getDb()
    .prepare(sql)
    .all(...params)
    .map(mapConversationRow);
}

function getConversationTimeline(conversationId, limit = 200) {
  const messages = getMessages(conversationId, limit).map((m) => ({
    kind: 'message',
    at: m.created_at,
    direction: m.direction,
    senderType: m.sender_type,
    body: m.body,
    id: m.id
  }));
  const events = getDb()
    .prepare(
      'SELECT * FROM conversation_events WHERE conversation_id = ? ORDER BY created_at ASC LIMIT ?'
    )
    .all(conversationId, limit)
    .map((e) => ({
      kind: 'event',
      at: e.created_at,
      eventType: e.event_type,
      payload: JSON.parse(e.payload_json || '{}'),
      id: e.id
    }));
  const aiRows = getDb()
    .prepare(
      'SELECT * FROM ai_actions WHERE conversation_id = ? ORDER BY created_at ASC LIMIT ?'
    )
    .all(conversationId, limit)
    .map((a) => ({
      kind: 'ai_action',
      at: a.created_at,
      decision: a.decision,
      model: a.model,
      output: JSON.parse(a.output_json || '{}'),
      id: a.id
    }));
  return [...messages, ...events, ...aiRows].sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

module.exports = {
  CONV_STATUSES,
  hashBody,
  createCampaign,
  deactivateOtherCampaigns,
  getLatestActiveCampaignId,
  getCampaign,
  upsertSupplier,
  createConversation,
  getConversation,
  resolveConversationForQueueItem,
  listConversations,
  updateConversationStatus,
  addMessage,
  getMessages,
  addEvent,
  markEventProcessed,
  enqueueJob,
  getPendingJobs,
  claimJob,
  completeJob,
  releaseJob,
  resetStuckConversationJobs,
  hasRunningConversationRpaJob,
  hasPendingConversationJob,
  getStats,
  getConversationsForWatcher,
  addAiAction,
  addTimelineEntry,
  getConversationTimeline,
  mapConversationRow
};
