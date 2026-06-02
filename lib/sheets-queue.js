/**
 * Google Sheets command queue for JARVIS RPA.
 * Sheet columns: ID | Command | Status | Created At | Started At | Completed At | Notes
 * Statuses: Pending → Running → Completed / Failed
 */
const { google } = require('googleapis');
const fs = require('fs');
const path = require('path');

const SHEET_NAME = 'JARVIS Queue';
const HEADER = ['ID', 'Command', 'Status', 'Created At', 'Started At', 'Completed At', 'Notes'];
const SHEET_ID_FILE = path.join(__dirname, '..', '.jarvis-sheet-id.json');

// ── Auth ─────────────────────────────────────────────────────────────────────

function getTokenPath() {
  return process.env.GOOGLE_TOKEN_PATH || path.join(__dirname, '..', 'token.json');
}

function getAuth() {
  const tokenPath = getTokenPath();
  if (!fs.existsSync(tokenPath)) return null;
  let token;
  try { token = JSON.parse(fs.readFileSync(tokenPath, 'utf8')); } catch { return null; }
  const auth = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI || 'http://localhost:3000/auth/callback'
  );
  auth.setCredentials(token);
  return auth;
}

function getSheetsClient() {
  const auth = getAuth();
  if (!auth) throw new Error('Google auth not ready — visit /auth/google first');
  return google.sheets({ version: 'v4', auth });
}


// ── Spreadsheet ID persistence ────────────────────────────────────────────────

function loadSheetId() {
  const fromEnv = (process.env.JARVIS_QUEUE_SPREADSHEET_ID || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const d = JSON.parse(fs.readFileSync(SHEET_ID_FILE, 'utf8'));
    return d.spreadsheetId || null;
  } catch { return null; }
}

function saveSheetId(spreadsheetId) {
  fs.writeFileSync(SHEET_ID_FILE, JSON.stringify({ spreadsheetId }, null, 2), 'utf8');
}

// ── Spreadsheet bootstrap ─────────────────────────────────────────────────────

async function createSpreadsheet() {
  // Use Sheets API directly — no Drive API needed
  const sheets = getSheetsClient();
  const res = await sheets.spreadsheets.create({
    requestBody: {
      properties: { title: 'JARVIS Command Queue' },
      sheets: [{
        properties: { title: SHEET_NAME }
      }]
    }
  });
  const id = res.data.spreadsheetId;
  const url = `https://docs.google.com/spreadsheets/d/${id}/edit`;
  saveSheetId(id);
  return { spreadsheetId: id, url };
}

async function ensureSheetTab(sheets, spreadsheetId) {
  const meta = await sheets.spreadsheets.get({ spreadsheetId });
  const exists = meta.data.sheets.some(s => s.properties.title === SHEET_NAME);
  if (!exists) {
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: { requests: [{ addSheet: { properties: { title: SHEET_NAME } } }] }
    });
  }
  // Always ensure header row exists
  const headerRes = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${SHEET_NAME}!A1:G1`
  });
  const firstRow = (headerRes.data.values || [])[0] || [];
  if (!firstRow.length || firstRow[0] !== 'ID') {
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${SHEET_NAME}!A1:G1`,
      valueInputOption: 'RAW',
      requestBody: { values: [HEADER] }
    });
  }
}

// ── Queue operations ──────────────────────────────────────────────────────────

async function setupQueue() {
  let spreadsheetId = loadSheetId();
  let url = spreadsheetId
    ? `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`
    : null;

  if (!spreadsheetId) {
    const created = await createSpreadsheet();
    spreadsheetId = created.spreadsheetId;
    url = created.url;
    console.log('[sheets-queue] Created new spreadsheet:', url);
  }

  const sheets = getSheetsClient();
  await ensureSheetTab(sheets, spreadsheetId);
  return { spreadsheetId, url };
}

async function appendCommand(command, notes = '') {
  const spreadsheetId = loadSheetId();
  if (!spreadsheetId) throw new Error('Queue not set up — call /setup-queue first');

  const sheets = getSheetsClient();
  await ensureSheetTab(sheets, spreadsheetId);

  const id = Date.now().toString();
  const now = new Date().toISOString();
  const row = [id, String(command).trim(), 'Pending', now, '', '', notes];

  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${SHEET_NAME}!A:G`,
    valueInputOption: 'RAW',
    requestBody: { values: [row] }
  });

  console.log(`[sheets-queue] Queued: "${String(command).slice(0, 60)}"`);
  return { id, command, status: 'Pending', createdAt: now };
}

async function getAllRows() {
  const spreadsheetId = loadSheetId();
  if (!spreadsheetId) return [];

  const sheets = getSheetsClient();
  let res;
  try {
    res = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${SHEET_NAME}!A:G`
    });
  } catch { return []; }

  const rows = res.data.values || [];
  if (rows.length <= 1) return [];

  return rows.slice(1).map((row, i) => ({
    rowIndex: i + 2, // 1-based, offset by header
    id:          row[0] || '',
    command:     row[1] || '',
    status:      row[2] || 'Pending',
    createdAt:   row[3] || '',
    startedAt:   row[4] || '',
    completedAt: row[5] || '',
    notes:       row[6] || ''
  }));
}

async function getPendingCommands() {
  const rows = await getAllRows();
  return rows.filter(r => r.status === 'Pending');
}

async function hasRunningCommand() {
  const rows = await getAllRows();
  return rows.some(r => r.status === 'Running');
}

async function updateRowStatus(rowIndex, status, notes = '') {
  const spreadsheetId = loadSheetId();
  if (!spreadsheetId) return;

  const sheets = getSheetsClient();
  const now = new Date().toISOString();

  const updates = [
    { range: `${SHEET_NAME}!C${rowIndex}`, values: [[status]] }
  ];

  if (status === 'Running') {
    updates.push({ range: `${SHEET_NAME}!E${rowIndex}`, values: [[now]] });
  }
  if (status === 'Completed' || status === 'Failed') {
    updates.push({ range: `${SHEET_NAME}!F${rowIndex}`, values: [[now]] });
    if (notes) updates.push({ range: `${SHEET_NAME}!G${rowIndex}`, values: [[notes]] });
  }

  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId,
    requestBody: {
      valueInputOption: 'RAW',
      data: updates
    }
  });

  console.log(`[sheets-queue] Row ${rowIndex} → ${status}`);
}

function isQueueEnabled() {
  return loadSheetId() !== null;
}

module.exports = {
  setupQueue,
  appendCommand,
  getAllRows,
  getPendingCommands,
  hasRunningCommand,
  updateRowStatus,
  loadSheetId,
  isQueueEnabled
};
