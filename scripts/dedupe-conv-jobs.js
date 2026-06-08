const { getDb } = require('../lib/db');
const db = getDb();
const dups = db
  .prepare(
    `SELECT conversation_id, COUNT(*) AS n FROM conversation_queue
     WHERE job_type = 'RPA_REPLY' AND status = 'Pending'
     GROUP BY conversation_id HAVING n > 1`
  )
  .all();
for (const d of dups) {
  const rows = db
    .prepare(
      `SELECT id FROM conversation_queue
       WHERE conversation_id = ? AND job_type = 'RPA_REPLY' AND status = 'Pending'
       ORDER BY priority ASC, scheduled_at ASC`
    )
    .all(d.conversation_id);
  for (let i = 1; i < rows.length; i++) {
    db.prepare(
      `UPDATE conversation_queue SET status = 'Failed', error = 'duplicate removed', completed_at = datetime('now') WHERE id = ?`
    ).run(rows[i].id);
  }
  console.log('Deduped', d.conversation_id);
}
console.log('Done');
