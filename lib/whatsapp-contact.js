/**
 * Extract and normalize WhatsApp-capable phone numbers from supplier data / HTML.
 */

/** Pull digits from wa.me / api.whatsapp.com / whatsapp: links in page HTML. */
function collectWhatsAppFromHtml(html) {
  const found = new Set();
  const h = String(html || '');

  const addDigits = (raw) => {
    const digits = String(raw || '').replace(/\D/g, '');
    if (digits.length >= 10 && digits.length <= 15) found.add(digits);
  };

  let m;
  const waMeRe = /(?:wa\.me|api\.whatsapp\.com\/send)\/(\d{10,15})/gi;
  while ((m = waMeRe.exec(h)) !== null) addDigits(m[1]);

  const waQueryRe = /[?&]phone=(\d{10,15})/gi;
  while ((m = waQueryRe.exec(h)) !== null) addDigits(m[1]);

  const waProtoRe = /whatsapp:\/\/send\?phone=(\d{10,15})/gi;
  while ((m = waProtoRe.exec(h)) !== null) addDigits(m[1]);

  const labeledRe =
    /whatsapp[^0-9]{0,24}(?:\+?\d{1,3}[\s.-]?)?([6-9]\d{9}|\d{10,14})/gi;
  while ((m = labeledRe.exec(h)) !== null) addDigits(m[1]);

  return [...found];
}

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
    if (d.startsWith('91') && d.length === 12) return d;
    if (d.startsWith('86') && d.length >= 12) return d;
    return d;
  }
  return null;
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

/** Set supplier.whatsapp (E.164 digits) from explicit field, wa links, or phone list. */
function resolveSupplierWhatsApp(supplier) {
  const url = supplier.url || supplier.website || '';
  const candidates = [];

  if (supplier.whatsapp) candidates.push(supplier.whatsapp);
  for (const p of supplier.whatsappsFound || []) candidates.push(p);
  if (supplier.phone) candidates.push(supplier.phone);
  for (const p of supplier.phonesFound || []) candidates.push(p);

  const seen = new Set();
  for (const raw of candidates) {
    const e164 = toWhatsAppE164Digits(raw, url);
    if (!e164 || seen.has(e164)) continue;
    seen.add(e164);
    supplier.whatsapp = e164;
    supplier.whatsappDisplay = formatWhatsAppDisplay(e164);
    return supplier;
  }

  supplier.whatsapp = null;
  supplier.whatsappDisplay = null;
  return supplier;
}

function mergeWhatsAppFromHtml(supplier, html) {
  const fromPage = collectWhatsAppFromHtml(html);
  if (!fromPage.length) return supplier;
  supplier.whatsappsFound = [...new Set([...(supplier.whatsappsFound || []), ...fromPage])];
  return resolveSupplierWhatsApp(supplier);
}

module.exports = {
  collectWhatsAppFromHtml,
  toWhatsAppE164Digits,
  formatWhatsAppDisplay,
  resolveSupplierWhatsApp,
  mergeWhatsAppFromHtml
};
