/**
 * Latest voice-provided credentials for Windows RPA (phone → PC via server file).
 */

const fs = require('fs');
const path = require('path');

const SESSION_PATH =
  process.env.RPA_VOICE_SESSION_FILE ||
  path.join(__dirname, '..', '.jarvis-voice-session.json');

function saveVoiceSession({ command, credentials, authMode }) {
  const payload = {
    command: command || '',
    credentials: credentials || {},
    authMode: authMode || 'auto',
    savedAt: new Date().toISOString()
  };
  fs.mkdirSync(path.dirname(SESSION_PATH), { recursive: true });
  fs.writeFileSync(SESSION_PATH, JSON.stringify(payload, null, 2), 'utf8');
  return payload;
}

function loadVoiceSession(maxAgeMs = 30 * 24 * 3600000) { // 30 days
  try {
    const data = JSON.parse(fs.readFileSync(SESSION_PATH, 'utf8'));
    if (maxAgeMs > 0 && data.savedAt) {
      const age = Date.now() - new Date(data.savedAt).getTime();
      if (age > maxAgeMs) return null;
    }
    return data;
  } catch {
    return null;
  }
}

module.exports = { SESSION_PATH, saveVoiceSession, loadVoiceSession };
