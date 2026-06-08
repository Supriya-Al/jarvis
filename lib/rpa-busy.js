/**
 * Cross-process lock so watcher/reply scripts never steal tabs during queue outreach.
 */
const fs = require('fs');
const path = require('path');

const BUSY_FILE = path.join(__dirname, '..', '.jarvis-rpa-busy.json');
const STALE_MS = 40 * 60 * 1000;

function markRpaBusy(meta = {}) {
  fs.writeFileSync(
    BUSY_FILE,
    JSON.stringify({
      pid: process.pid,
      since: new Date().toISOString(),
      ...meta
    }),
    'utf8'
  );
}

function clearRpaBusy() {
  try {
    if (fs.existsSync(BUSY_FILE)) fs.unlinkSync(BUSY_FILE);
  } catch (_) {}
}

function readRpaBusy() {
  try {
    if (!fs.existsSync(BUSY_FILE)) return null;
    return JSON.parse(fs.readFileSync(BUSY_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function isRpaBusy() {
  const row = readRpaBusy();
  if (!row?.since) return false;
  const age = Date.now() - new Date(row.since).getTime();
  if (age > STALE_MS) {
    clearRpaBusy();
    return false;
  }
  return true;
}

module.exports = { markRpaBusy, clearRpaBusy, isRpaBusy, readRpaBusy };
