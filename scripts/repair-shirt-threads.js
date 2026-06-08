/**
 * Repair shirt campaign: bad contact names + cross-contaminated messages.
 * node scripts/repair-shirt-threads.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const db = require('../lib/db').getDb();
const conversation = require('../lib/conversation-engine');
const {
  isInvalidMessengerContactName,
  isContactNameOnlyStub,
  isInvalidSupplierDisplayName,
  companyFromThreadKey
} = require('../lib/conversation-identity');
const { isLikelyListingPageNoise } = require('../lib/alibaba-chat-negotiation');

conversation.ensureConversationDb();

const camp = db
  .prepare(
    `SELECT id FROM campaigns WHERE product LIKE '%shirt%' ORDER BY created_at DESC LIMIT 1`
  )
  .get();
if (!camp) {
  console.log('No shirt campaign');
  process.exit(0);
}

const convs = db
  .prepare(
    `SELECT c.id, c.progress_json, c.platform_thread_key, s.id AS supplier_id, s.name AS supplier_name
     FROM conversations c
     JOIN suppliers s ON s.id = c.supplier_id
     WHERE c.campaign_id = ?`
  )
  .all(camp.id);

let fixedContacts = 0;
let fixedSuppliers = 0;
let deletedMsgs = 0;

for (const conv of convs) {
  const progress = JSON.parse(conv.progress_json || '{}');
  const threadKey = conv.platform_thread_key || progress.platformThreadKey || '';
  if (isInvalidSupplierDisplayName(conv.supplier_name)) {
    const fixedName = companyFromThreadKey(threadKey);
    if (fixedName) {
      db.prepare('UPDATE suppliers SET name = ?, company_name = ? WHERE id = ?').run(
        fixedName,
        fixedName,
        conv.supplier_id
      );
      const cleanKey = fixedName.toLowerCase();
      db.prepare('UPDATE conversations SET platform_thread_key = ? WHERE id = ?').run(cleanKey, conv.id);
      progress.supplierName = fixedName;
      progress.platformThreadKey = cleanKey;
      conversation.updateConversationStatus(conv.id, 'WAITING_REPLY', { progress });
      fixedSuppliers++;
      console.log('Fixed supplier name:', conv.supplier_name, '->', fixedName);
      conv.supplier_name = fixedName;
    }
  } else if (threadKey && /\|/.test(threadKey)) {
    const companyOnly = companyFromThreadKey(threadKey);
    if (companyOnly) {
      const cleanKey = companyOnly.toLowerCase();
      db.prepare('UPDATE conversations SET platform_thread_key = ? WHERE id = ?').run(cleanKey, conv.id);
      progress.platformThreadKey = cleanKey;
      conversation.updateConversationStatus(conv.id, conv.status || 'WAITING_REPLY', { progress });
      console.log('Cleaned thread key for', conv.supplier_name, '->', cleanKey);
    }
  }
  if (isInvalidMessengerContactName(progress.contactName)) {
    delete progress.contactName;
    conversation.updateConversationStatus(conv.id, 'WAITING_REPLY', { progress });
    fixedContacts++;
    console.log('Cleared bad contactName for', conv.supplier_name);
  }

  const msgs = db
    .prepare('SELECT id, direction, body FROM messages WHERE conversation_id = ?')
    .all(conv.id);

  const supplierLow = String(conv.supplier_name || '').toLowerCase();
  const contactSignatures = [
    { token: 'kevin jiang', owners: ['manchu', 'shenzhen'] },
    { token: 'lucky wang', owners: ['duchang'] },
    { token: 'melody sun', owners: ['hucai'] }
  ];

  for (const m of msgs) {
    const body = String(m.body || '');
    let remove = false;
    if (m.direction === 'inbound' && isContactNameOnlyStub(body)) remove = true;
    if (m.direction === 'inbound' && isLikelyListingPageNoise(body)) remove = true;
    for (const { token, owners } of contactSignatures) {
      if (!new RegExp(token, 'i').test(body)) continue;
      if (!owners.some((o) => supplierLow.includes(o))) remove = true;
    }
    if (
      m.direction === 'inbound' &&
      /\$6\.77 per item|blank moq|lank moq|shipment going/i.test(body) &&
      !/manchu|shenzhen/i.test(supplierLow)
    ) {
      remove = true;
    }
    if (m.direction === 'outbound' && /we need 50 units of shirt/i.test(body) && !/manchu|shenzhen/i.test(supplierLow)) {
      remove = true;
    }
    if (remove) {
      db.prepare('DELETE FROM messages WHERE id = ?').run(m.id);
      deletedMsgs++;
      console.log('Deleted stray inbound for', conv.supplier_name, ':', body.slice(0, 50));
    }
  }

  conversation.updateConversationStatus(conv.id, 'WAITING_REPLY', {
    progress: {
      ...JSON.parse(
        db.prepare('SELECT progress_json FROM conversations WHERE id = ?').get(conv.id).progress_json ||
          '{}'
      ),
      lastQueuedInboundHash: ''
    }
  });
}

console.log(
  'Repair done —',
  fixedSuppliers,
  'supplier(s) fixed,',
  fixedContacts,
  'contact(s) fixed,',
  deletedMsgs,
  'message(s) removed'
);
