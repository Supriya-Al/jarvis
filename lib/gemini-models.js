/** Gemini models that work on the Generative Language API (2025+). */
const GEMINI_MODELS_WORKING = Object.freeze([
  'gemini-2.5-flash',
  'gemini-2.0-flash',
  'gemini-flash-latest',
  'gemini-2.5-flash-lite'
]);

const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

function geminiModelsToTry(primary) {
  const p = String(primary || DEFAULT_GEMINI_MODEL).trim();
  const out = [];
  if (p && !GEMINI_MODELS_WORKING.includes(p)) out.push(p);
  for (const m of GEMINI_MODELS_WORKING) {
    if (!out.includes(m)) out.push(m);
  }
  if (!out.length) return [...GEMINI_MODELS_WORKING];
  return out;
}

module.exports = {
  GEMINI_MODELS_WORKING,
  DEFAULT_GEMINI_MODEL,
  geminiModelsToTry
};
