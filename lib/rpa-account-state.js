/**
 * One-time registration per site — after success, only login/session reuse runs.
 * Stored in .jarvis-rpa-account-state.json (gitignored).
 */

const fs = require('fs');
const path = require('path');

const STATE_PATH =
  process.env.RPA_ACCOUNT_STATE_FILE ||
  path.join(__dirname, '..', '.jarvis-rpa-account-state.json');

function readAll() {
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  } catch {
    return { sites: {} };
  }
}

function writeAll(data) {
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify(data, null, 2), 'utf8');
}

function loadSiteState(siteId) {
  const id = String(siteId || 'generic').toLowerCase();
  return readAll().sites[id] || null;
}

function isSiteRegistered(siteId) {
  return !!loadSiteState(siteId)?.registered;
}

function markSiteRegistered(siteId, email) {
  const id = String(siteId || 'generic').toLowerCase();
  const data = readAll();
  data.sites = data.sites || {};
  data.sites[id] = {
    registered: true,
    email: email || '',
    registeredAt: new Date().toISOString()
  };
  writeAll(data);
  return data.sites[id];
}

function clearSiteState(siteId) {
  const id = String(siteId || 'generic').toLowerCase();
  const data = readAll();
  if (data.sites?.[id]) delete data.sites[id];
  writeAll(data);
}

module.exports = {
  STATE_PATH,
  loadSiteState,
  isSiteRegistered,
  markSiteRegistered,
  clearSiteState
};
