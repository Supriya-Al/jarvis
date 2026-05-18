/**
 * WhatsApp RFQ verification modes.
 *
 * RFQ_WHATSAPP_TRY_PHONE=1  → wa.me from listing call numbers (must confirm in UI)
 * RFQ_WHATSAPP_TRY_PHONE=0  → only WhatsApp links found on the supplier page
 * Unset on Render          → verified-only (safe default)
 * Unset locally            → try-phone allowed (demo)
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
