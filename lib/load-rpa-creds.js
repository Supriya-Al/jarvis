/**
 * Load Alibaba RPA credentials from .jarvis-rpa-env.json into process.env.
 */
const fs = require('fs');
const path = require('path');

const CREDS_FILE = path.join(__dirname, '..', '.jarvis-rpa-env.json');

function loadRpaCredsIntoEnv() {
  try {
    if (!fs.existsSync(CREDS_FILE)) return false;
    const data = JSON.parse(fs.readFileSync(CREDS_FILE, 'utf8')) || {};
    const email = data.RPA_LOGIN_EMAIL || data.ALIBABA_EMAIL;
    const password = data.RPA_LOGIN_PASSWORD || data.ALIBABA_PASSWORD;
    if (email) {
      process.env.RPA_LOGIN_EMAIL = process.env.RPA_LOGIN_EMAIL || email;
      process.env.ALIBABA_EMAIL = process.env.ALIBABA_EMAIL || email;
    }
    if (password) {
      process.env.RPA_LOGIN_PASSWORD = process.env.RPA_LOGIN_PASSWORD || password;
      process.env.ALIBABA_PASSWORD = process.env.ALIBABA_PASSWORD || password;
    }
    if (data.GEMINI_API_KEY && !process.env.GEMINI_API_KEY) {
      process.env.GEMINI_API_KEY = data.GEMINI_API_KEY;
    }
    return !!(email && password);
  } catch (_) {
    return false;
  }
}

module.exports = { loadRpaCredsIntoEnv, CREDS_FILE };
