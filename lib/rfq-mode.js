/**
 * RFQ discovery speed: fast (default local) vs full (Gemini + email hunts).
 *
 * RFQ_FULL=1     → full mode
 * RFQ_FULL=0     → fast mode
 * RFQ_FAST=1     → fast mode (overrides Render default)
 * On Render      → full mode by default (no env needed)
 */
function rfqFastMode() {
  const full = String(process.env.RFQ_FULL || '').trim();
  const fast = String(process.env.RFQ_FAST || '').trim();
  if (full === '1') return false;
  if (full === '0' || fast === '1') return true;
  if (process.env.RENDER || process.env.RENDER_EXTERNAL_URL || process.env.RENDER_URL) {
    return false;
  }
  return true;
}

function rfqModeLabel() {
  return rfqFastMode() ? 'fast' : 'full';
}

module.exports = { rfqFastMode, rfqModeLabel };
