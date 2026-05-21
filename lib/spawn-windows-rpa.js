/**
 * Start Windows RPA in a visible CMD window.
 * Voice command is written to a file (no shell quoting issues with email: or @).
 */
const fs = require('fs');
const { spawn } = require('child_process');
const path = require('path');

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

  fs.writeFileSync(cmdPath, cmd, 'utf8');

  const bat = [
    '@echo off',
    'title JARVIS RPA',
    `cd /d "${root}"`,
    `set JARVIS_PUBLIC_URL=${base}`,
    'set RPA_VOICE_ONLY=1',
    'echo.',
    'echo === JARVIS Alibaba RPA ===',
    'echo Chrome will open. RPA: auto signup+login+search. Press Enter ONLY if OTP/CAPTCHA appears.',
    'echo.',
    'node scripts\\windows-rpa-runner.js --headed --pause --from-file',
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
