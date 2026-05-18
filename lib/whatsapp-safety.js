/**
 * Demo / production toggle for wa.me from call numbers.
 * RFQ_WHATSAPP_TRY_PHONE=0 → verified WhatsApp links on page only
 * Default (unset or 1)     → also use IndiaMART call numbers for wa.me links
 */
function phoneFallbackEnabled() {
  return String(process.env.RFQ_WHATSAPP_TRY_PHONE || '1').trim() !== '0';
}

function whatsappSafetyMode() {
  return phoneFallbackEnabled() ? 'try-phone' : 'verified-only';
}

module.exports = { phoneFallbackEnabled, whatsappSafetyMode };
