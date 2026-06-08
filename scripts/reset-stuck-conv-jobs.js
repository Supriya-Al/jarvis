/** Reset stuck Running conversation jobs. */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { getDb } = require('../lib/db');
const r = getDb()
  .prepare(
    `UPDATE conversation_queue SET status = 'Pending', started_at = NULL, error = 'reset stale running'
     WHERE status = 'Running'`
  )
  .run();
console.log('Reset running jobs:', r.changes);
