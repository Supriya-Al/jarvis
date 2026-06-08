/**
 * Lightweight Gemini client for background workers (conversation AI).
 */
const axios = require('axios');

const DEFAULT_MODEL = 'gemini-2.5-flash';

function getApiKey() {
  return (process.env.GEMINI_API_KEY || '').trim();
}

function extractText(data) {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts.map((p) => p.text || '').join('').trim();
}

async function generateText(userText, systemPrompt, opts = {}) {
  const key = getApiKey();
  if (!key) return { ok: false, error: 'GEMINI_API_KEY missing' };

  const model = (process.env.GEMINI_MODEL || DEFAULT_MODEL).trim();
  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}` +
    ':generateContent?key=' + encodeURIComponent(key);

  const payload = {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents: [{ role: 'user', parts: [{ text: String(userText || '') }] }],
    generationConfig: {
      temperature: opts.temperature != null ? opts.temperature : 0.35,
      maxOutputTokens: opts.maxOutputTokens != null ? opts.maxOutputTokens : 1024
    }
  };

  try {
    const res = await axios.post(url, payload, {
      headers: { 'Content-Type': 'application/json' },
      validateStatus: () => true,
      timeout: 60000
    });
    if (res.status !== 200) {
      return { ok: false, error: `Gemini HTTP ${res.status}` };
    }
    const text = extractText(res.data);
    if (!text) return { ok: false, error: 'empty response' };
    return { ok: true, text, model };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
}

module.exports = { generateText, getApiKey };
