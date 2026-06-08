/**
 * Run one conversation-processor cycle (no interval). Useful when workers are stopped.
 * node scripts/process-conv-jobs-once.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadRpaCredsIntoEnv } = require('../lib/load-rpa-creds');
loadRpaCredsIntoEnv();

const conversation = require('../lib/conversation-engine');
const { resetStuckRunning } = require('../lib/local-queue');

conversation.ensureConversationDb();
resetStuckRunning();
conversation.resetStuckConversationJobs(600000);

const { spawnSync } = require('child_process');
const path = require('path');
const ROOT = path.join(__dirname, '..');

const jobs = conversation.getPendingJobs(20).filter((j) => j.job_type === 'RPA_REPLY');
if (!jobs.length) {
  console.log('[once] No pending RPA_REPLY jobs.');
  process.exit(0);
}

for (const job of jobs) {
  if (!conversation.claimJob(job.id)) continue;
  const conv = conversation.getConversation(job.conversation_id);
  const reply = (conv?.progress || {}).pendingReply;
  if (!reply) {
    conversation.completeJob(job.id, conv?.status === 'WAITING_REPLY', 'no pendingReply');
    continue;
  }
  console.log('[once] Sending →', conv.supplier_name);
  const result = spawnSync(
    process.execPath,
    [path.join(__dirname, 'conversation-rpa-reply.js'), '--id', conv.id],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, RPA_CONV_MODE: '1', RPA_AUTO_SLIDE_CAPTCHA: '1' },
      timeout: 10 * 60 * 1000
    }
  );
  const code = result.status ?? 1;
  if (code === 0) {
    conversation.updateConversationStatus(conv.id, 'WAITING_REPLY', {
      nextAction: 'watch',
      failureReason: ''
    });
    conversation.enqueueJob({
      conversationId: conv.id,
      jobType: 'WATCH',
      priority: 70,
      scheduledAt: new Date(Date.now() + 120000).toISOString()
    });
    conversation.completeJob(job.id, true);
    console.log('[once] OK:', conv.supplier_name);
  } else {
    conversation.completeJob(job.id, false, 'exit ' + code);
    console.log('[once] FAILED:', conv.supplier_name, 'exit', code);
    if (String(result.stderr || '').trim()) console.log(result.stderr.slice(-300));
  }
}
console.log('[once] Done.');
