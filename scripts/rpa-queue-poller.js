/**
 * JARVIS RPA Queue Poller — local file-based, no Google API needed.
 * Polls every 8 seconds, runs one command at a time in a VISIBLE CMD window.
 *
 * Chrome is launched INDEPENDENTLY (outside Playwright) so it survives
 * process.exit(0) — all tasks share one Chrome window via CDP tabs.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const { spawnSync, spawn } = require('child_process');
const http  = require('http');
const path  = require('path');
const fs    = require('fs');

const { getPendingCommands, hasRunningCommand, updateStatus } = require('../lib/local-queue');
const { saveVoiceSession, loadVoiceSession } = require('../lib/voice-session');
const { stripCredentialsFromCommand }        = require('../lib/voice-credentials');
const { wantsFullSupplierOutreach }          = require('../lib/alibaba-supplier-rpa');

const POLL_MS         = 8_000;
const CDP_PORT        = 9222;
const ROOT            = path.join(__dirname, '..');
const CMD_FILE        = path.join(ROOT, '.jarvis-rpa-command.txt');
const REPORT_FILE     = path.join(ROOT, '.jarvis-rpa-session-report.json');
const BAT_FILE        = path.join(ROOT, '.jarvis-queue-run.bat');
const SHARED_PROFILE  = path.join(ROOT, '.jarvis-rpa-chrome-profile');

function log(...a) { console.log('[queue-poller]', new Date().toLocaleTimeString('en-IN'), ...a); }

/** Check if Chrome debug port is reachable */
function isChromeRunning() {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${CDP_PORT}/json/version`, (res) => {
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1500, () => { req.destroy(); resolve(false); });
  });
}

/** Find Chrome executable on Windows */
function findChromeExe() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA + '\\Google\\Chrome\\Application\\chrome.exe',
    process.env.PROGRAMFILES + '\\Google\\Chrome\\Application\\chrome.exe',
  ];
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch (_) {}
  }
  return 'chrome'; // fallback — hope it's in PATH
}

/** Launch Chrome independently so it survives our process exiting */
async function launchChromeIndependent() {
  const exe = findChromeExe();
  fs.mkdirSync(SHARED_PROFILE, { recursive: true });
  log(`Launching independent Chrome on port ${CDP_PORT}…`);
  const child = spawn(exe, [
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${SHARED_PROFILE}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-infobars',
    'https://www.alibaba.com/'
  ], { detached: true, stdio: 'ignore', windowsHide: false });
  child.unref(); // fully detach — Chrome keeps running even if this process exits

  // Wait up to 15s for Chrome to be ready
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 500));
    if (await isChromeRunning()) { log('Chrome ready on port', CDP_PORT); return true; }
  }
  log('Chrome did not start in time — will try CDP anyway');
  return false;
}

/** Ensure Chrome is running before each task */
async function ensureChromeRunning() {
  if (await isChromeRunning()) {
    log('Chrome already running on port', CDP_PORT);
    return;
  }
  await launchChromeIndependent();
}

async function runCommand(row) {
  const { id, command } = row;
  log(`Starting #${id}: "${command.slice(0, 70)}"`);
  updateStatus(id, 'Running');

  const clean = stripCredentialsFromCommand(command) || command;
  fs.writeFileSync(CMD_FILE, clean, 'utf8');

  // Ensure env credentials are in session
  const session  = loadVoiceSession() || {};
  const envEmail = (process.env.RPA_LOGIN_EMAIL || '').trim();
  const envPass  = (process.env.RPA_LOGIN_PASSWORD || '').trim();
  if (envEmail && envPass && !session?.credentials?.email) {
    saveVoiceSession({ command: clean, credentials: { email: envEmail, password: envPass }, authMode: 'auto' });
  }

  if (fs.existsSync(REPORT_FILE)) fs.unlinkSync(REPORT_FILE);

  // Make sure Chrome is open (independent process, survives task exit)
  await ensureChromeRunning();

  const wantsChat = wantsFullSupplierOutreach(clean);
  log(`Mode: ${wantsChat ? 'SUPPLIER CHAT (contact 3 suppliers)' : 'BROWSE (show products only)'}`);

  const base = (process.env.JARVIS_PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, '');
  const bat = [
    '@echo off',
    `title JARVIS RPA — ${clean.slice(0, 40)}`,
    `cd /d "${ROOT}"`,
    `set JARVIS_PUBLIC_URL=${base}`,
    'set RPA_VOICE_ONLY=0',
    'set RPA_AUTO_SLIDE_CAPTCHA=1',
    wantsChat ? 'set RPA_FORCE_OUTREACH=1' : 'set RPA_FORCE_OUTREACH=0',
    'set RPA_FROM_QUEUE=1',
    `set RPA_CHROME_DEBUG_PORT=${CDP_PORT}`,
    `set RPA_CHROME_PROFILE_DIR=${SHARED_PROFILE}`,
    ...(envEmail ? [`set RPA_LOGIN_EMAIL=${envEmail}`] : []),
    ...(envPass  ? [`set RPA_LOGIN_PASSWORD=${envPass}`] : []),
    'echo.',
    'echo === JARVIS Alibaba RPA ===',
    wantsChat
      ? 'echo Mode: SUPPLIER CHAT — contacting 3 suppliers'
      : 'echo Mode: BROWSE — showing products in existing Chrome tab',
    'echo.',
    'node scripts\\windows-rpa-runner.js --headed --from-file',
    'echo.',
    'echo Task done — this window closing automatically.'
  ].join('\r\n');
  fs.writeFileSync(BAT_FILE, bat, 'utf8');

  let exitCode = 0;
  let notes    = 'ok';
  try {
    const result = spawnSync('cmd.exe', ['/c', BAT_FILE], {
      cwd: ROOT,
      windowsHide: false,
      timeout: 30 * 60 * 1000,
      env: { ...process.env }
    });
    // status can be null on abnormal termination; don't treat that as success.
    exitCode = typeof result.status === 'number' ? result.status : 1;
    if (result.signal) {
      exitCode = 1;
      notes = `Process terminated by signal: ${result.signal}`;
    }
    if (exitCode !== 0) {
      const stderr = (result.stderr || '').toString().trim();
      const stdout = (result.stdout || '').toString().trim();
      const hint = (stderr || stdout || '').slice(0, 220);
      notes = hint ? `Runner failed (${exitCode}): ${hint}` : `Runner failed with exit code ${exitCode}`;
    }
    if (result.error) throw result.error;
  } catch (e) {
    exitCode = 1;
    notes = `Error: ${(e.message || '').slice(0, 200)}`;
    log('RPA error:', notes);
  }

  try {
    if (exitCode === 0 && fs.existsSync(REPORT_FILE)) {
      const r = JSON.parse(fs.readFileSync(REPORT_FILE, 'utf8'));
      const n = (r.suppliers || []).filter(s => s.chatStatus === 'message_sent').length;
      notes = `Contacted ${n} supplier(s).`;
    }
  } catch (_) {}

  updateStatus(id, exitCode === 0 ? 'Completed' : 'Failed', notes);
  log(`#${id} done.`);
}

async function poll() {
  try {
    if (hasRunningCommand()) { log('Already running — waiting…'); return; }
    const pending = getPendingCommands();
    if (!pending.length) { log('No pending commands.'); return; }
    await runCommand(pending[0]);
  } catch (e) { log('Poll error:', e.message); }
}

log('Queue Poller started — every', POLL_MS / 1000, 'sec');
poll();
setInterval(poll, POLL_MS);
