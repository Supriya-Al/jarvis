/**
 * Extract and normalize WhatsApp-capable phone numbers from supplier data / HTML.
 * Only numbers from real WhatsApp links are marked verified — IndiaMART call
 * numbers are kept as phone only (many are not registered on WhatsApp).
 */

function normalizeIndianDigits(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length === 10 && /^[6-9]\d{9}$/.test(d)) return d;
  if (d.length === 12 && d.startsWith('91') && /^[6-9]/.test(d.slice(2))) return d.slice(2);
  if (d.length === 11 && d.startsWith('0') && /^[6-9]/.test(d.slice(1))) return d.slice(1);
  return null;
}

/** E.164 digits only (no +), e.g. 919876543210 */
function toWhatsAppE164Digits(raw, supplierUrl) {
  const url = String(supplierUrl || '');
  const inDigits = normalizeIndianDigits(raw);
  if (inDigits) return `91${inDigits}`;

  const d = String(raw || '').replace(/\D/g, '');
  if (!d || d.length < 10) return null;

  if (d.length === 10 && /^[6-9]/.test(d)) return `91${d}`;
  if (d.length >= 11 && d.length <= 15) {
    if (/made-in-china|alibaba/i.test(url) && d.startsWith('86')) return d;
    if (d.startsWith('91') && d.length === 12 && /^[6-9]/.test(d.slice(2))) return d;
    if (d.startsWith('86') && d.length >= 12) return d;
    return d;
  }
  return null;
}

function isValidWhatsAppE164(e164) {
  const d = String(e164 || '').replace(/\D/g, '');
  if (!d) return false;
  if (d.startsWith('91') && d.length === 12) return /^[6-9]/.test(d.slice(2));
  if (d.startsWith('86') && d.length >= 12) return /^1[3-9]/.test(d.slice(2));
  return d.length >= 10 && d.length <= 15;
}

function formatWhatsAppDisplay(e164Digits) {
  const d = String(e164Digits || '').replace(/\D/g, '');
  if (!d) return null;
  if (d.startsWith('91') && d.length === 12) {
    return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
  }
  if (d.startsWith('86') && d.length >= 12) {
    return `+86 ${d.slice(2)}`;
  }
  return `+${d}`;
}

/**
 * Numbers taken only from wa.me / api.whatsapp.com / whatsapp: URLs on the page.
 * Do not guess from generic "phone" fields — those often fail in WhatsApp.
 */
function collectVerifiedWhatsAppFromHtml(html) {
  const found = new Set();
  const h = String(html || '');

  const addRaw = (raw) => {
    const e164 = toWhatsAppE164Digits(raw, '');
    if (e164 && isValidWhatsAppE164(e164)) found.add(e164);
  };

  let m;
  const waMePathRe = /(?:wa\.me\/|api\.whatsapp\.com\/send\/?\?[^"']*?phone=)(\d{10,15})/gi;
  while ((m = waMePathRe.exec(h)) !== null) addRaw(m[1]);

  const waMeRe = /(?:wa\.me|api\.whatsapp\.com\/send)\/(\d{10,15})/gi;
  while ((m = waMeRe.exec(h)) !== null) addRaw(m[1]);

  const waQueryRe = /[?&]phone=(\d{10,15})/gi;
  while ((m = waQueryRe.exec(h)) !== null) {
    if (/whatsapp|wa\.me/i.test(h.slice(Math.max(0, m.index - 80), m.index + 40))) {
      addRaw(m[1]);
    }
  }

  const waProtoRe = /whatsapp:\/\/send\?phone=(\d{10,15})/gi;
  while ((m = waProtoRe.exec(h)) !== null) addRaw(m[1]);

  const dataWaRe = /data-wa[_-]?number=["']?(\d{10,15})/gi;
  while ((m = dataWaRe.exec(h)) !== null) addRaw(m[1]);

  const indiamartWaRe =
    /(?:Send\s*(?:Enquiry\s*)?on\s*WhatsApp|whatsapp[_-]?btn|wtsp)[^"']{0,120}?(?:phone=|wa\.me\/)(\d{10,15})/gi;
  while ((m = indiamartWaRe.exec(h)) !== null) addRaw(m[1]);

  const jsonWaRe =
    /"(?:whatsapp(?:Number|No|Mobile)?|waNumber|wa_no|waMobile|wa_number)"\s*:\s*"?([+\d\s-]{10,18})"?/gi;
  while ((m = jsonWaRe.exec(h)) !== null) addRaw(m[1]);

  const onclickWaRe = /(?:window\.open|href)\s*=\s*["'][^"']*(?:wa\.me|api\.whatsapp\.com)[^"']*?(\d{10,15})/gi;
  while ((m = onclickWaRe.exec(h)) !== null) addRaw(m[1]);

  return [...found];
}

const { phoneFallbackEnabled } = require('./whatsapp-safety');

/** IndiaMART call/mobile as optional wa.me target (may show "not on WhatsApp"). */
function applyPhoneWhatsAppFallback(supplier) {
  if (supplier.whatsappVerified || !phoneFallbackEnabled()) return supplier;
  const url = supplier.url || supplier.website || '';
  const candidates = [supplier.phone, ...(supplier.phonesFound || [])].filter(Boolean);
  for (const raw of candidates) {
    const e164 = toWhatsAppE164Digits(raw, url);
    if (!e164 || !isValidWhatsAppE164(e164)) continue;
    supplier.whatsapp = e164;
    supplier.whatsappDisplay = formatWhatsAppDisplay(e164);
    supplier.whatsappVerified = false;
    supplier.whatsappTryOnly = true;
    return supplier;
  }
  return supplier;
}

/** Number from wa.me / WhatsApp button on the supplier page. */
function hasVerifiedBusinessWhatsApp(supplier) {
  return !!(supplier?.whatsapp && supplier.whatsappVerified);
}

function hasWhatsAppForRfq(supplier) {
  if (hasVerifiedBusinessWhatsApp(supplier)) return true;
  return phoneFallbackEnabled() && !!supplier.whatsappTryOnly && !!supplier.whatsapp;
}

/** @deprecated alias — verified link extraction only */
function collectWhatsAppFromHtml(html) {
  return collectVerifiedWhatsAppFromHtml(html);
}

/** Set supplier.whatsapp only from verified WhatsApp links — never from call-only phone. */
function resolveSupplierWhatsApp(supplier) {
  const url = supplier.url || supplier.website || '';
  const candidates = [...(supplier.whatsappsFound || [])];

  const seen = new Set();
  for (const raw of candidates) {
    const e164 = toWhatsAppE164Digits(raw, url);
    if (!e164 || !isValidWhatsAppE164(e164) || seen.has(e164)) continue;
    seen.add(e164);
    supplier.whatsapp = e164;
    supplier.whatsappDisplay = formatWhatsAppDisplay(e164);
    supplier.whatsappVerified = true;
    return supplier;
  }

  supplier.whatsapp = null;
  supplier.whatsappDisplay = null;
  supplier.whatsappVerified = false;
  supplier.whatsappTryOnly = false;
  return applyPhoneWhatsAppFallback(supplier);
}

function mergeWhatsAppFromHtml(supplier, html) {
  const fromPage = collectVerifiedWhatsAppFromHtml(html);
  if (!fromPage.length) return supplier;
  supplier.whatsappsFound = [...new Set([...(supplier.whatsappsFound || []), ...fromPage])];
  return resolveSupplierWhatsApp(supplier);
}

module.exports = {
  collectWhatsAppFromHtml,
  collectVerifiedWhatsAppFromHtml,
  toWhatsAppE164Digits,
  isValidWhatsAppE164,
  formatWhatsAppDisplay,
  phoneFallbackEnabled,
  whatsappSafetyMode: require('./whatsapp-safety').whatsappSafetyMode,
  applyPhoneWhatsAppFallback,
  hasVerifiedBusinessWhatsApp,
  hasWhatsAppForRfq,
  resolveSupplierWhatsApp,
  mergeWhatsAppFromHtml
};
