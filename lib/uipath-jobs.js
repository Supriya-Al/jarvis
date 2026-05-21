/** In-memory UiPath job status (for Orchestrator / robot callbacks). */
const jobs = new Map();

function createUiPathJob(command, plan, meta = {}) {
  const id = `uipath-${Date.now()}`;
  const creds = meta.credentials || null;
  const job = {
    id,
    command: String(command || '').slice(0, 500),
    plan,
    credentials: creds
      ? {
          email: creds.email,
          firstName: creds.firstName,
          lastName: creds.lastName
        }
      : null,
    status: 'queued',
    stage: 'queued',
    sellerEmail: null,
    profileUrl: null,
    error: null,
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
  jobs.set(id, job);
  return job;
}

function getUiPathJob(id) {
  return jobs.get(id) || null;
}

function updateUiPathJob(id, patch) {
  const job = jobs.get(id);
  if (!job) return null;
  Object.assign(job, patch, { updatedAt: Date.now() });
  return job;
}

module.exports = { createUiPathJob, getUiPathJob, updateUiPathJob };
