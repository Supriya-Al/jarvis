/**
 * Ensure better-sqlite3 native binary exists for the current Node major version.
 * Node 24+ on Windows has no prebuild — use Node 22 via npm run / rpa-start.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const modDir = path.join(root, 'node_modules', 'better-sqlite3');
const prebuild = path.join(root, 'node_modules', 'prebuild-install', 'bin.js');

function hasBinary() {
  try {
    require('better-sqlite3');
    return true;
  } catch (_) {
    return false;
  }
}

if (hasBinary()) {
  process.exit(0);
}

if (!fs.existsSync(prebuild) || !fs.existsSync(modDir)) {
  process.exit(0);
}

console.log('[postinstall] Downloading better-sqlite3 prebuild for Node', process.version);
const r = spawnSync(process.execPath, [prebuild], { cwd: modDir, stdio: 'inherit' });
process.exit(r.status === 0 && hasBinary() ? 0 : 0);
