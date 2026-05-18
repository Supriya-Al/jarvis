/**
 * WhatsApp RFQ safety — Render defaults to verified wa.me links only.
 *
 * RFQ_WHATSAPP_TRY_PHONE=1  → also build wa.me from IndiaMART call numbers (may be wrong)
 * RFQ_WHATSAPP_TRY_PHONE=0  → verified WhatsApp links on page only
 * Unset on Render          → same as 0 (verified only)
 * Unset locally            → 1 (try phone) for dev convenience
 */
function isOnRenderHost() {
  return !!(process.env.RENDER || process.env.RENDER_EXTERNAL_URL || process.env.RENDER_URL);
}

function phoneFallbackEnabled() {
  const explicit = String(process.env.RFQ_WHATSAPP_TRY_PHONE || '').trim();
  if (explicit === '1') return true;
  if (explicit === '0') return false;
  return !isOnRenderHost();
}

function whatsappSafetyMode() {
  return phoneFallbackEnabled() ? 'try-phone' : 'verified-only';
}

module.exports = { isOnRenderHost, phoneFallbackEnabled, whatsappSafetyMode };
