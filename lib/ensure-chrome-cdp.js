/**
 * Shared Chrome remote-debugging (port 9222) for queue RPA.
 */
const http = require('http');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const DEFAULT_PORT = 9222;

function isChromeCdpReady(port = DEFAULT_PORT) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/json/version`, (res) => {
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(2000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

function findChromeExe() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA + '\\Google\\Chrome\\Application\\chrome.exe',
    process.env.PROGRAMFILES + '\\Google\\Chrome\\Application\\chrome.exe'
  ];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch (_) {}
  }
  return 'chrome';
}

/** Stop Chrome processes that lock the JARVIS profile (PowerShell — no wmic needed). */
async function killChromeUsingProfile(profileDir, log) {
  const logFn = log || (() => {});
  const script = path.join(__dirname, '..', 'scripts', 'kill-jarvis-chrome.ps1');
  let killed = 0;
  try {
    const { execSync } = require('child_process');
    const out = execSync(
      `powershell -NoProfile -ExecutionPolicy Bypass -File "${script}" -ProfileDir "${path.resolve(profileDir)}"`,
      { encoding: 'utf8', windowsHide: true, timeout: 25000 }
    );
    const m = out.match(/killed=(\d+)/);
    killed = m ? parseInt(m[1], 10) : 0;
  } catch (e) {
    logFn('killChromeUsingProfile:', (e.stderr || e.message || '').toString().slice(0, 120));
  }
  if (killed) {
    logFn('Stopped', killed, 'Chrome process(es) using JARVIS profile');
    await new Promise((r) => setTimeout(r, 1500));
  }
  return killed;
}

function launchChromeWithCdp(port, profileDir) {
  const exe = findChromeExe();
  fs.mkdirSync(profileDir, { recursive: true });
  const child = spawn(
    exe,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-infobars',
      '--remote-allow-origins=*'
    ],
    { detached: true, stdio: 'ignore', windowsHide: false }
  );
  child.unref();
  return exe;
}

/**
 * Wait until Chrome answers on the debug port; launch Chrome if needed.
 */
async function ensureChromeCdp(opts = {}) {
  const port = opts.port || parseInt(process.env.RPA_CHROME_DEBUG_PORT || String(DEFAULT_PORT), 10);
  const profileDir =
    opts.profileDir || path.join(__dirname, '..', '.jarvis-rpa-chrome-profile');
  const maxWaitMs = opts.maxWaitMs || 30000;
  const log = opts.log || (() => {});

  if (await isChromeCdpReady(port)) {
    log('Chrome CDP ready on port', port);
    return true;
  }

  if (opts.restart !== false) {
    await killChromeUsingProfile(profileDir, log);
  }

  log('Starting Chrome with remote debugging on port', port, '…');
  launchChromeWithCdp(port, profileDir);

  const step = 500;
  for (let t = 0; t < maxWaitMs; t += step) {
    await new Promise((r) => setTimeout(r, step));
    if (await isChromeCdpReady(port)) {
      log('Chrome CDP ready on port', port, 'after', t + step, 'ms');
      return true;
    }
  }

  if (!opts._retriedAfterKill) {
    log('Chrome did not open — retrying after clearing profile lock…');
    await killChromeUsingProfile(profileDir, log);
    return ensureChromeCdp({ ...opts, _retriedAfterKill: true, restart: false });
  }

  return false;
}

module.exports = {
  DEFAULT_PORT,
  isChromeCdpReady,
  ensureChromeCdp,
  launchChromeWithCdp,
  findChromeExe,
  killChromeUsingProfile
};
