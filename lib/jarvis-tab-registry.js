/**
 * Registry of Chrome tabs created by queue commands — never auto-close these.
 */
const fs = require('fs');
const path = require('path');

const REG_FILE = path.join(__dirname, '..', '.jarvis-chrome-tabs.json');

function queryFromSearchUrl(url) {
  const m = String(url || '').match(/SearchText=([^&]+)/i);
  if (!m) return '';
  try {
    return decodeURIComponent(m[1].replace(/\+/g, ' ')).trim();
  } catch {
    return m[1].replace(/\+/g, ' ').trim();
  }
}

function loadRegistry() {
  try {
    if (!fs.existsSync(REG_FILE)) return [];
    return JSON.parse(fs.readFileSync(REG_FILE, 'utf8')).tabs || [];
  } catch {
    return [];
  }
}

function saveRegistry(tabs) {
  fs.writeFileSync(REG_FILE, JSON.stringify({ tabs, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
}

function tabKey(url, overrideKey) {
  if (overrideKey) return String(overrideKey);
  const q = queryFromSearchUrl(url);
  if (q) return `search:${q.toLowerCase()}`;
  return String(url || '')
    .split('?')[0]
    .toLowerCase();
}

function registerQueueTab({ queueId, url, label, command, key }) {
  if (!url && !key) return;
  const tabs = loadRegistry();
  const tabKeyVal = tabKey(url, key);
  const row = {
    queueId: queueId || '',
    url,
    label: label || queryFromSearchUrl(url) || '',
    command: command || '',
    key: tabKeyVal,
    registeredAt: new Date().toISOString()
  };
  const idx = tabs.findIndex((t) => t.key === tabKeyVal);
  if (idx >= 0) tabs[idx] = { ...tabs[idx], ...row };
  else tabs.push(row);
  saveRegistry(tabs);
  console.log('[tab-registry] Registered:', row.label || key);
}

function isRegisteredTabUrl(url, registryKey) {
  const key = tabKey(url, registryKey);
  if (!key) return false;
  return loadRegistry().some((t) => t.key === key || (t.url && t.url === url));
}

function listRegisteredTabs() {
  return loadRegistry();
}

module.exports = {
  registerQueueTab,
  isRegisteredTabUrl,
  listRegisteredTabs,
  tabKey
};
