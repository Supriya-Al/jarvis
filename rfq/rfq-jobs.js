/** In-memory RFQ background jobs (survives until server restart). */
const jobs = new Map();
const MAX_JOBS = 40;

function pruneJobs() {
  if (jobs.size <= MAX_JOBS) return;
  const sorted = [...jobs.entries()].sort((a, b) => (a[1].startedAt || 0) - (b[1].startedAt || 0));
  while (jobs.size > MAX_JOBS && sorted.length) {
    jobs.delete(sorted.shift()[0]);
  }
}

function startRfqJob(userMessage, runPipeline) {
  const id = `rfq-job-${Date.now()}`;
  const job = {
    id,
    status: 'running',
    stage: 'starting',
    startedAt: Date.now(),
    userMessage: String(userMessage || '').slice(0, 500),
    result: null,
    error: null
  };
  jobs.set(id, job);
  pruneJobs();

  (async () => {
    const t0 = Date.now();
    console.log('[RFQ job] started', id);
    try {
      job.stage = 'searching';
      const result = await runPipeline(userMessage);
      job.status = 'done';
      job.stage = 'complete';
      job.result = result;
      job.finishedAt = Date.now();
      console.log('[RFQ job] done', id, '|', Math.round((job.finishedAt - t0) / 1000) + 's');
    } catch (e) {
      job.status = 'error';
      job.stage = 'failed';
      job.error = e.message || String(e);
      job.finishedAt = Date.now();
      console.error('[RFQ job] failed', id, '|', Math.round((job.finishedAt - t0) / 1000) + 's |', job.error);
    }
  })();

  return id;
}

function getRfqJob(id) {
  return jobs.get(id) || null;
}

module.exports = { startRfqJob, getRfqJob };
