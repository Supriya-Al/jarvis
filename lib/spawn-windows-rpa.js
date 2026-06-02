/**
 * Start Windows RPA in a visible CMD window.
 * Voice command is written to a file (no shell quoting issues with email: or @).
 * Credentials are saved to the voice session separately so they are not embedded in the command.
 */
const fs = require('fs');
const { spawn } = require('child_process');
const path = require('path');
const { parseVoiceCredentials, stripCredentialsFromCommand, hasVoiceCredentials } = require('./voice-credentials');
const { loadVoiceSession, saveVoiceSession } = require('./voice-session');

let lastSpawnAt = 0;
const COOLDOWN_MS = 12000;

const COMMAND_FILE = '.jarvis-rpa-command.txt';
const BAT_FILE = '.jarvis-run-once.bat';

function spawnWindowsRpa(command) {
  if (process.platform !== 'win32') {
    return { ok: false, reason: 'not_windows' };
  }
  const cmd = String(command || '').trim();
  if (!cmd) return { ok: false, reason: 'empty_command' };

  const now = Date.now();
  if (now - lastSpawnAt < COOLDOWN_MS) {
    return { ok: false, reason: 'cooldown', retryAfterMs: COOLDOWN_MS - (now - lastSpawnAt) };
  }
  lastSpawnAt = now;

  const root = path.join(__dirname, '..');
  const base = (process.env.JARVIS_PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, '');
  const cmdPath = path.join(root, COMMAND_FILE);
  const batPath = path.join(root, BAT_FILE);

  // Separate credentials from the action command before writing to file
  const parsed = parseVoiceCredentials(cmd);
  const cleanCmd = stripCredentialsFromCommand(cmd) || cmd;

  const existing = loadVoiceSession() || {};
  const existingCreds = existing.credentials || {};

  // Use voice-parsed creds if present, else fall back to session, else fall back to .env
  const envCreds = {
    email: (process.env.RPA_LOGIN_EMAIL || '').trim(),
    password: (process.env.RPA_LOGIN_PASSWORD || '').trim()
  };
  const mergedCreds = {
    ...envCreds,
    ...existingCreds,
    ...(hasVoiceCredentials(parsed) ? parsed : {})
  };

  if (hasVoiceCredentials(mergedCreds)) {
    saveVoiceSession({
      command: cleanCmd,
      credentials: mergedCreds,
      authMode: existing.authMode || 'auto'
    });
    if (hasVoiceCredentials(parsed)) {
      console.log('[spawn-windows-rpa] Credentials extracted & saved to session separately');
    } else if (hasVoiceCredentials(envCreds) && !hasVoiceCredentials(existingCreds)) {
      console.log('[spawn-windows-rpa] Using stored .env credentials');
    }
  }

  fs.writeFileSync(cmdPath, cleanCmd, 'utf8');

  const bat = [
    '@echo off',
    'title JARVIS RPA',
    `cd /d "${root}"`,
    `set JARVIS_PUBLIC_URL=${base}`,
    'set RPA_VOICE_ONLY=0',
    ...(envCreds.email ? [`set RPA_LOGIN_EMAIL=${envCreds.email}`] : []),
    ...(envCreds.password ? [`set RPA_LOGIN_PASSWORD=${envCreds.password}`] : []),
    'echo.',
    'echo === JARVIS Alibaba RPA ===',
    'echo Chrome stays OPEN after run — review supplier chats, then press Enter here.',
    'echo.',
    'node scripts\\windows-rpa-runner.js --headed --from-file',
    'echo.',
    'pause'
  ].join('\r\n');
  fs.writeFileSync(batPath, bat, 'utf8');

  const child = spawn('cmd.exe', ['/c', batPath], {
    cwd: root,
    detached: true,
    stdio: 'ignore',
    windowsHide: false
  });
  child.unref();

  console.log('[spawn-windows-rpa] CMD window via', BAT_FILE);
  return { ok: true, pid: child.pid, visible: true };
}

module.exports = { spawnWindowsRpa };
