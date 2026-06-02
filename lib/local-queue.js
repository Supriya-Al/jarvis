/**
 * Local file-based command queue — no Google API needed.
 * Stores commands in .jarvis-queue.json in the project root.
 */
const fs   = require('fs');
const path = require('path');

const QUEUE_FILE = path.join(__dirname, '..', '.jarvis-queue.json');

function loadQueue() {
  try {
    if (!fs.existsSync(QUEUE_FILE)) return [];
    return JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8')) || [];
  } catch { return []; }
}

function saveQueue(rows) {
  fs.writeFileSync(QUEUE_FILE, JSON.stringify(rows, null, 2), 'utf8');
}

function appendCommand(command, notes = '') {
  const rows = loadQueue();
  const id   = Date.now().toString();
  const row  = {
    id,
    command:     String(command).trim(),
    status:      'Pending',
    createdAt:   new Date().toISOString(),
    startedAt:   '',
    completedAt: '',
    notes
  };
  rows.push(row);
  saveQueue(rows);
  console.log(`[queue] Added: "${row.command.slice(0, 60)}"`);
  return row;
}

function getPendingCommands() {
  return loadQueue().filter(r => r.status === 'Pending');
}

function hasRunningCommand() {
  return loadQueue().some(r => r.status === 'Running');
}

function updateStatus(id, status, notes = '') {
  const rows = loadQueue();
  const row  = rows.find(r => r.id === id);
  if (!row) return;
  row.status = status;
  if (status === 'Running')               row.startedAt   = new Date().toISOString();
  if (status === 'Completed' || status === 'Failed') {
    row.completedAt = new Date().toISOString();
    if (notes) row.notes = notes;
  }
  saveQueue(rows);
  console.log(`[queue] #${id} → ${status}`);
}

function isQueueEnabled() { return true; } // always enabled (local file)

module.exports = { appendCommand, getPendingCommands, hasRunningCommand, updateStatus, loadQueue, isQueueEnabled };
