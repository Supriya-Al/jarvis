require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { getDb } = require('../lib/db');
const db = getDb();
console.log('=== Running jobs ===');
console.log(JSON.stringify(db.prepare("SELECT * FROM conversation_queue WHERE status = 'Running'").all(), null, 2));
console.log('\n=== Failed jobs (recent) ===');
for (const f of db.prepare("SELECT id, job_type, status, error, attempts, started_at, completed_at, conversation_id FROM conversation_queue WHERE status = 'Failed' ORDER BY completed_at DESC LIMIT 15").all()) {
  console.log(f.job_type, '|', f.error, '| attempts', f.attempts, '|', f.conversation_id);
}
console.log('\n=== Pending ===');
console.log(db.prepare("SELECT id, job_type, scheduled_at, conversation_id FROM conversation_queue WHERE status = 'Pending'").all());
