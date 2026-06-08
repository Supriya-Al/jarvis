/**
 * JARVIS RPA Queue Poller — local file-based, no Google API needed.
 * Polls every 8 seconds, runs one command at a time in a VISIBLE CMD window.
 *
 * Chrome is launched INDEPENDENTLY (outside Playwright) so it survives
 * process.exit(0) — all tasks share one Chrome window via CDP tabs.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const { spawnSync } = require('child_process');
const path  = require('path');
const fs    = require('fs');
const { ensureChromeCdp } = require('../lib/ensure-chrome-cdp');

const {
  getPendingCommands,
  hasRunningCommand,
  getRunningQueueRow,
  updateStatus,
  loadQueue,
  saveQueue,
  resetStuckRunning,
  repairPrematureCompletedRows,
  supplierReplyTrackingNotes
} = require('../lib/local-queue');
const { saveVoiceSession, loadVoiceSession } = require('../lib/voice-session');
const { stripCredentialsFromCommand }        = require('../lib/voice-credentials');
const { wantsFullSupplierOutreach }          = require('../lib/alibaba-supplier-rpa');
const { validateReport, readReport, reportPath } = require('../lib/rpa-task-result');
const { markRpaBusy, clearRpaBusy } = require('../lib/rpa-busy');

const POLL_MS         = 8_000;
const CDP_PORT        = 9222;
const ROOT            = path.join(__dirname, '..');
const CMD_FILE        = path.join(ROOT, '.jarvis-rpa-command.txt');
const CREDS_FILE      = path.join(ROOT, '.jarvis-rpa-env.json');
const BAT_FILE        = path.join(ROOT, '.jarvis-queue-run.bat');
const SHARED_PROFILE  = path.join(ROOT, '.jarvis-rpa-chrome-profile');

function log(...a) { console.log('[queue-poller]', new Date().toLocaleTimeString('en-IN'), ...a); }

/** Ensure Chrome is running with CDP before each task */
async function ensureChromeRunning() {
  const ok = await ensureChromeCdp({
    port: CDP_PORT,
    profileDir: SHARED_PROFILE,
    maxWaitMs: 45000,
    log: (...a) => log(...a)
  });
  if (!ok) {
    log('ERROR: Chrome did not start on port', CDP_PORT, '— close all Chrome, then restart queue-poller');
  }
}

async function runSupplierReply(row) {
  const { id, conversationId } = row;
  if (!conversationId) {
    updateStatus(id, 'Failed', 'Missing conversationId on supplier_reply row');
    return;
  }
  const fullRow = loadQueue().find((r) => r.id === id) || row;
  const conversation = require('../lib/conversation-engine');
  conversation.ensureConversationDb();
  const resolved = conversation.resolveConversationForQueueItem({
    conversationId,
    supplierId: fullRow.supplierId || row.supplierId,
    supplierConversationId: fullRow.supplierConversationId || row.supplierConversationId
  });
  if (!resolved.ok) {
    updateStatus(
      id,
      'Failed',
      `Invalid queue IDs: ${resolved.reason || 'resolve_failed'} (conv:${conversationId})`
    );
    return;
  }
  log(
    `Supplier reply #${id} → conv:${conversationId} sup:${resolved.supplierId || '—'} scid:${resolved.supplierConversationId || '—'}`
  );
  updateStatus(
    id,
    'Running',
    supplierReplyTrackingNotes({
      conversationId,
      supplierId: fullRow.supplierId,
      product: fullRow.product,
      phase: 'processing'
    })
  );

  await ensureChromeRunning();
  await new Promise((r) => setTimeout(r, 1000));

  if (fs.existsSync(reportPath(ROOT))) fs.unlinkSync(reportPath(ROOT));

  let exitCode = 0;
  let notes = '';
  try {
    const result = spawnSync(
      process.execPath,
      [
        path.join(__dirname, 'queue-supplier-reply.js'),
        '--queue-id', id,
        '--conversation-id', conversationId
      ],
      {
        cwd: ROOT,
        windowsHide: false,
        timeout: 15 * 60 * 1000,
        env: {
          ...process.env,
          RPA_QUEUE_ROW_ID: id,
          RPA_CONVERSATION_ID: conversationId,
          RPA_SUPPLIER_ID: resolved.supplierId || fullRow.supplierId || '',
          RPA_SUPPLIER_CONVERSATION_ID:
            resolved.supplierConversationId || fullRow.supplierConversationId || `scid-${conversationId}`,
          RPA_FROM_QUEUE: '1',
          RPA_SUPPLIER_REPLY_QUEUE: '1',
          RPA_NO_STDIN_PAUSE: '1',
          RPA_CHROME_DEBUG_PORT: String(CDP_PORT),
          RPA_CHROME_PROFILE_DIR: SHARED_PROFILE,
          RPA_AUTO_SLIDE_CAPTCHA: '1'
        },
        encoding: 'utf8',
        maxBuffer: 2 * 1024 * 1024
      }
    );
    exitCode = typeof result.status === 'number' ? result.status : 1;
    if (exitCode !== 0) {
      const hint = [(result.stdout || ''), (result.stderr || '')].join('\n').slice(-300);
      notes = hint ? `Reply failed (${exitCode}): ${hint.slice(-220)}` : `Reply failed with exit ${exitCode}`;
    }
  } catch (e) {
    exitCode = 1;
    notes = `Error: ${(e.message || '').slice(0, 200)}`;
  }

  const report = readReport(ROOT);
  if (exitCode === 0) {
    const validation = validateReport(report, { taskType: 'supplier_reply' });
    if (!validation.ok) {
      exitCode = 1;
      notes = validation.notes;
    } else {
      notes = validation.notes;
    }
  } else if (!notes && report?.failureReason) {
    notes = report.failureReason.slice(0, 220);
  }

  const outcome =
    report?.outcome ||
    (report?.dealClosed ? 'deal_closed' : report?.waited ? 'waiting' : report?.skipped ? 'skipped' : report?.replySent ? 'sent' : '');
  const phaseByOutcome = {
    sent: 'sent',
    waiting: 'waiting',
    skipped: 'skipped',
    deal_closed: 'deal_closed'
  };
  const replySent = outcome === 'sent' ? String(report?.replySent || row.replySent || '').trim() : '';
  const doneNotes =
    exitCode === 0
      ? notes ||
        supplierReplyTrackingNotes({
          conversationId,
          supplierId: fullRow.supplierId || row.supplierId,
          product: fullRow.product || row.product,
          inboundMessage: report?.skipReason || report?.notes || '',
          phase: phaseByOutcome[outcome] || 'processed'
        })
      : notes;
  updateStatus(id, exitCode === 0 ? 'Completed' : 'Failed', doneNotes, {
    replySent,
    outcome: outcome || (exitCode === 0 ? 'unknown' : 'failed'),
    skipReason: report?.skipReason || '',
    replyRound: row.replyRound || report?.replyRound,
    supplierReplyPreview:
      fullRow.inboundMessage?.slice(0, 200) ||
      row.inboundMessage?.slice(0, 200) ||
      fullRow.supplierReplyPreview ||
      row.supplierReplyPreview
  });
  log(`#${id} supplier reply done.`);
}

async function runCommand(row) {
  markRpaBusy({
    queueId: row.id,
    taskType: row.taskType || 'generic',
    command: String(row.command || '').slice(0, 100)
  });
  try {
    if (row.taskType === 'supplier_reply') {
      return await runSupplierReply(row);
    }
    return await runOutreachOrBrowse(row);
  } finally {
    clearRpaBusy();
  }
}

async function runOutreachOrBrowse(row) {
  const { id, command } = row;
  const fullRow = loadQueue().find((r) => r.id === id) || row;
  log(`Starting #${id}: "${command.slice(0, 70)}"`);
  updateStatus(id, 'Running');

  const clean = stripCredentialsFromCommand(command) || command;
  fs.writeFileSync(CMD_FILE, clean, 'utf8');

  // Ensure env credentials are in session
  const session  = loadVoiceSession() || {};
  const envEmail = (process.env.RPA_LOGIN_EMAIL || '').trim();
  const envPass  = (process.env.RPA_LOGIN_PASSWORD || '').trim();
  if (envEmail && envPass) {
    saveVoiceSession({ command: clean, credentials: { email: envEmail, password: envPass }, authMode: 'auto' });
    fs.writeFileSync(
      CREDS_FILE,
      JSON.stringify({ RPA_LOGIN_EMAIL: envEmail, RPA_LOGIN_PASSWORD: envPass }, null, 0),
      'utf8'
    );
  }

  if (fs.existsSync(reportPath(ROOT))) fs.unlinkSync(reportPath(ROOT));

  // Make sure Chrome is open (independent process, survives task exit)
  await ensureChromeRunning();
  await new Promise((r) => setTimeout(r, 1000));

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
    'set RPA_NO_STDIN_PAUSE=1',
    'set RPA_LOGIN_TIMEOUT_MS=120000',
    'set RPA_AUTH_WAIT_MS=360000',
    'set RPA_GLITCH_RETRIES=12',
    `set RPA_CHROME_DEBUG_PORT=${CDP_PORT}`,
    `set RPA_CHROME_PROFILE_DIR=${SHARED_PROFILE}`,
    ...(envEmail ? [`set "RPA_LOGIN_EMAIL=${envEmail}"`] : []),
    ...(envPass ? [`set "RPA_LOGIN_PASSWORD=${envPass}"`] : []),
    ...(fullRow.campaignId ? [`set RPA_CAMPAIGN_ID=${fullRow.campaignId}`] : []),
    `set RPA_QUEUE_ROW_ID=${id}`,
    'echo.',
    'echo === JARVIS Alibaba RPA ===',
    wantsChat
      ? 'echo Mode: SUPPLIER CHAT — contacting 3 suppliers'
      : 'echo Mode: BROWSE — new tab in shared Chrome per command',
    'echo.',
    'node scripts\\windows-rpa-runner.js --headed --from-file',
    'set JARVIS_RPA_EXIT=%ERRORLEVEL%',
    'if not "%JARVIS_RPA_EXIT%"=="0" exit /b %JARVIS_RPA_EXIT%',
    'echo.',
    'echo Task done — this window closing automatically.',
    'exit /b 0'
  ].join('\r\n');
  fs.writeFileSync(BAT_FILE, bat, 'utf8');

  const startedMs = Date.now();
  let exitCode = 0;
  let notes    = '';
  let runnerLog = '';
  try {
    const result = spawnSync('cmd.exe', ['/c', BAT_FILE], {
      cwd: ROOT,
      windowsHide: false,
      timeout: 30 * 60 * 1000,
      env: { ...process.env },
      encoding: 'utf8',
      maxBuffer: 2 * 1024 * 1024
    });
    runnerLog = [(result.stdout || ''), (result.stderr || '')].join('\n').trim();
    // status can be null on abnormal termination; don't treat that as success.
    exitCode = typeof result.status === 'number' ? result.status : 1;
    if (result.signal) {
      exitCode = 1;
      notes = `Process terminated by signal: ${result.signal}`;
    }
    if (exitCode !== 0) {
      const hint = runnerLog.slice(-400) || '';
      if (/npm install playwright/i.test(hint)) {
        notes = 'Playwright not installed — run: npm install playwright && npx playwright install chromium';
      } else {
        notes = hint ? `Runner failed (${exitCode}): ${hint.slice(-220)}` : `Runner failed with exit code ${exitCode}`;
      }
    }
    if (result.error) throw result.error;
  } catch (e) {
    exitCode = 1;
    notes = `Error: ${(e.message || '').slice(0, 200)}`;
    log('RPA error:', notes);
  }

  const elapsedSec = Math.round((Date.now() - startedMs) / 1000);
  const report = readReport(ROOT);

  if (exitCode === 0) {
    const validation = validateReport(report, {
      wantsChat,
      taskType: fullRow.taskType
    });
    if (!validation.ok) {
      exitCode = 1;
      notes = validation.notes;
      if (/npm install playwright/i.test(runnerLog)) {
        notes = 'Playwright not installed — run: npm install playwright && npx playwright install chromium';
      } else if (elapsedSec < 12 && !wantsChat) {
        notes += ` (finished in ${elapsedSec}s — search likely did not run in Chrome)`;
      }
    } else {
      notes = validation.notes;
    }
  } else if (!notes && report?.failureReason) {
    notes = report.failureReason.slice(0, 220);
  }

  const replySent =
    report?.rfqChatMessage ||
    (report?.suppliers || []).map((s) => s.messageSent).filter(Boolean)[0] ||
    report?.replySent ||
    '';
  updateStatus(id, exitCode === 0 ? 'Completed' : 'Failed', notes || 'RPA failed', {
    replySent: wantsChat ? replySent : report?.replySent || '',
    tabLabel: report?.tabLabel || report?.query || fullRow.command?.replace(/^open alibaba search /i, '').trim() || '',
    tabUrl: report?.tabUrl || report?.finalUrl || ''
  });
  log(`#${id} done.`);
}

async function poll() {
  try {
    const stuckMs = parseInt(process.env.RPA_STUCK_QUEUE_MS || '600000', 10) || 600000;
    const reset = resetStuckRunning(stuckMs);
    if (reset) log('Reset', reset, 'stuck Running command(s) — RPA will retry automatically');
    const running = getRunningQueueRow();
    if (running) {
      if (running.taskType === 'supplier_reply') {
        log('Supplier reply processing — waiting for', running.id);
      } else {
        log('Outreach/search running — waiting for', running.id);
      }
      return;
    }
    const pending = getPendingCommands();
    if (!pending.length) { log('No pending commands.'); return; }
    await runCommand(pending[0]);
  } catch (e) { log('Poll error:', e.message); }
}

log('Queue Poller started — every', POLL_MS / 1000, 'sec');
const repaired = repairPrematureCompletedRows();
if (repaired) log('Repaired', repaired, 'premature Completed row(s)');
resetStuckRunning();
ensureChromeRunning().then(() => poll());
setInterval(poll, POLL_MS);
