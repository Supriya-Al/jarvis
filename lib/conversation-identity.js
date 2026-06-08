/**
 * Verify Alibaba chat tab matches the intended supplier + campaign product.
 */
const { humanDelay, humanClick } = require('./playwright-stealth');

function normalizeName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Listing-page chrome scraped as supplier name (e.g. "Company overview"). */
function isInvalidSupplierDisplayName(name) {
  const n = String(name || '').trim().toLowerCase();
  if (!n || n.length < 3) return true;
  const bad = [
    /^company overview$/i,
    /^about this product/i,
    /^product descriptions/i,
    /^product description/i,
    /^verified manufacturers/i,
    /^other recommendations/i,
    /^key attributes/i,
    /^supplier$/i,
    /^overview$/i
  ];
  if (bad.some((re) => re.test(n))) return true;
  if (isInvalidMessengerContactName(n)) return true;
  if (/^company$/i.test(n)) return true;
  return false;
}

/** Company segment from outreach thread key `rep|company` or company-only key. */
function companyFromThreadKey(threadKey) {
  const parts = String(threadKey || '')
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return '';
  const companyish = (p) => /ltd|co\.|company|factory|trading|garment|industrial|textile|footwear/i.test(p);
  if (parts.length >= 2) {
    const companyPart =
      parts.find((p) => companyish(p) && !isInvalidSupplierDisplayName(p)) ||
      parts.find((p) => !isInvalidMessengerContactName(p) && !isInvalidSupplierDisplayName(p) && p.length >= 8) ||
      parts[parts.length - 1];
    if (companyPart && !isInvalidSupplierDisplayName(companyPart)) {
      return companyPart.replace(/\b\w/g, (c) => c.toUpperCase()).replace(/Co\.,Ltd/gi, 'Co., Ltd.');
    }
  }
  const single = parts[0];
  if (companyish(single) && !isInvalidSupplierDisplayName(single)) return single;
  return '';
}

/** Best supplier label for messenger sidebar matching. */
function effectiveSupplierName(conv) {
  const progress = conv?.progress || {};
  const candidates = [
    conv?.supplier_name,
    conv?.company_name,
    progress.supplierName,
    companyFromThreadKey(conv?.platform_thread_key),
    companyFromThreadKey(progress.platformThreadKey),
    companyFromThreadKey(conv?.threadKey)
  ];
  for (const c of candidates) {
    const n = String(c || '').trim();
    if (n.length >= 5 && !isInvalidSupplierDisplayName(n)) return n;
  }
  return String(conv?.supplier_name || conv?.company_name || '').trim();
}

/** UI / listing labels scraped by mistake — not a real Alibaba contact name. */
function isInvalidMessengerContactName(name) {
  const n = String(name || '').trim().toLowerCase();
  if (!n || n.length < 2) return true;
  const bad = [
    /^about this product/i,
    /^product descriptions/i,
    /^product description/i,
    /^verified manufacturers/i,
    /^messages$/i,
    /^user name$/i,
    /^local time$/i,
    /^business card$/i,
    /^search contacts/i,
    /^send inquiry/i,
    /^chat now/i,
    /^type a message/i,
    /^other recommendations/i,
    /^key attributes/i
  ];
  return bad.some((re) => re.test(n));
}

/** Use for thread matching — ignore poisoned contact names from listing UI. */
function effectiveContactName(name) {
  const n = String(name || '').trim();
  return isInvalidMessengerContactName(n) ? '' : n;
}

/** Sidebar ping with only name + timestamp — not a negotiable supplier message. */
function isContactNameOnlyStub(text) {
  const t = String(text || '').trim();
  if (t.length < 8 || t.length > 80) return false;
  return /^[a-z][a-z\s.'-]{1,40}\s+\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2}$/i.test(t);
}

function nameTokens(s) {
  const stop = new Set([
    'and',
    'the',
    'for',
    'ltd',
    'llc',
    'inc',
    'co',
    'company',
    'import',
    'export',
    'trading',
    'technology',
    'international',
    'group',
    'limited',
    'corp',
    'factory',
    'manufacturing'
  ]);
  return normalizeName(s)
    .split(' ')
    .filter((t) => t.length > 2 && !stop.has(t));
}

/** True if chat header text matches expected supplier / company. */
function namesMatch(expectedName, expectedCompany, chatHeaderText) {
  const header = normalizeName(chatHeaderText);
  if (!header) return false;
  const names = [expectedName, expectedCompany].filter(Boolean);
  for (const n of names) {
    const norm = normalizeName(n);
    if (!norm || norm.length < 3) continue;
    if (header.includes(norm) || norm.includes(header)) return true;
    const tokens = nameTokens(n);
    const hits = tokens.filter((t) => header.includes(t));
    if (tokens.length >= 2 && hits.length >= 2) return true;
    if (tokens.length === 1 && hits.length === 1 && tokens[0].length >= 5) return true;
  }
  return false;
}

async function extractChatIdentity(page) {
  const contexts = [page, ...page.frames()];
  for (const ctx of contexts) {
    try {
      const text = await ctx.evaluate(() => {
        const picks = [];
        const sels = [
          '[class*="contact-name"]',
          '[class*="chat-header"] [class*="name"]',
          '[class*="im-contact"]',
          '[class*="seller-name"]',
          '.im-contact-name',
          'h1',
          'h2'
        ];
        for (const sel of sels) {
          document.querySelectorAll(sel).forEach((el) => {
            const t = (el.innerText || '').trim();
            if (t && t.length > 2 && t.length < 120) picks.push(t);
          });
        }
        const body = (document.body?.innerText || '').slice(0, 4000);
        const local = body.match(/([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s*\n\s*Local Time/i);
        if (local) picks.push(local[1].trim());
        return [...new Set(picks)].slice(0, 8).join(' | ');
      });
      if (text && text.length > 2) return { headerText: text, source: 'dom' };
    } catch (_) {}
  }
  const body = await page.locator('body').innerText().catch(() => '');
  return { headerText: body.slice(0, 500), source: 'body' };
}

/**
 * Click the correct contact in Alibaba messenger sidebar when multiple threads exist.
 */
async function focusSupplierThread(page, conv, log) {
  const logFn = log || (() => {});
  const progress = conv.progress || {};
  const contactName = effectiveContactName(progress.contactName || progress.contactPerson || '');
  const target = contactName || effectiveSupplierName(conv) || '';
  if (!target) return { ok: true, skipped: true };

  const identity = await extractChatIdentity(page);
  const supplierName = effectiveSupplierName(conv);
  if (namesMatch(supplierName, conv.company_name || supplierName, identity.headerText)) {
    return { ok: true, matched: 'header' };
  }
  if (contactName && namesMatch(contactName, contactName, identity.headerText)) {
    return { ok: true, matched: 'contact_header' };
  }

  const tokens = nameTokens(target).slice(0, 4);
  if (!tokens.length) return { ok: true, skipped: true };

  for (const ctx of [page, ...page.frames()]) {
    try {
      for (const token of tokens) {
        const item = ctx.locator('[class*="contact"], [class*="conversation-item"], li').filter({
          hasText: new RegExp(token, 'i')
        }).first();
        if (await item.isVisible({ timeout: 1500 }).catch(() => false)) {
          await humanClick(page, item, 8000);
          logFn('Focused messenger thread: ' + token);
          await humanDelay(2000, 3500);
          const after = await extractChatIdentity(page);
          if (namesMatch(supplierName, conv.company_name || supplierName, after.headerText)) {
            return { ok: true, matched: 'sidebar' };
          }
        }
      }
    } catch (_) {}
  }

  return { ok: false, reason: 'supplier_thread_not_found', headerText: identity.headerText };
}

/**
 * Block scrape/send when tab is clearly the wrong supplier.
 */
async function verifyConversationBeforeAction(page, conv, log) {
  const logFn = log || (() => {});
  const progress = conv.progress || {};
  const listingUrl = conv.listing_url || progress.listingUrl || '';
  const listingId = listingUrl.match(/(\d{10,})/)?.[1];
  const pageId = (page.url() || '').match(/(\d{10,})/)?.[1];
  if (listingId && pageId && listingId === pageId) {
    logFn('Listing URL matches — correct supplier product/chat page');
    return {
      ok: true,
      identity: 'listing_url_match',
      product: conv.campaign_product,
      weakMatch: true
    };
  }

  const focus = await focusSupplierThread(page, conv, logFn);
  const identity = await extractChatIdentity(page);
  const supplierName = effectiveSupplierName(conv);
  const match = namesMatch(supplierName, conv.company_name || supplierName, identity.headerText);

  if (match) {
    return {
      ok: true,
      identity: identity.headerText.slice(0, 200),
      product: conv.campaign_product
    };
  }

  if (focus.ok && focus.matched) {
    return { ok: true, identity: identity.headerText.slice(0, 200) };
  }

  logFn(
    'Identity mismatch — expected:',
    supplierName,
    '| chat shows:',
    identity.headerText.slice(0, 80)
  );
  return {
    ok: false,
    reason: 'wrong_supplier_tab',
    expected: supplierName,
    seen: identity.headerText.slice(0, 200)
  };
}

module.exports = {
  normalizeName,
  namesMatch,
  isInvalidMessengerContactName,
  isInvalidSupplierDisplayName,
  companyFromThreadKey,
  effectiveSupplierName,
  effectiveContactName,
  isContactNameOnlyStub,
  extractChatIdentity,
  focusSupplierThread,
  verifyConversationBeforeAction
};
