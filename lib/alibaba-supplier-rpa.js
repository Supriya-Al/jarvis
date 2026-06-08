/**
 * Alibaba search → top suppliers → chat → collect emails → quotation (Playwright RPA).
 */
const { humanClick, humanFillVisible, humanDelay } = require('./playwright-stealth');
const { detectCaptchaOrBlock } = require('./website-login-rpa');
const { trySolveAlibabaSlideCaptcha } = require('./alibaba-slide-captcha');
const { ensureAlibabaUnblocked } = require('./alibaba-captcha-recover');
const { ensureAlibabaChatSession } = require('./alibaba-chat-session');
const { isAlibabaListingUrl } = require('./supplier-tab-manager');
const { absorbNewTabIntoPage, collapseToSingleTab, recoverWorkPage } = require('./rpa-chrome-tabs');
const { rankListings, scrapeAlibabaSearchListings } = require('./alibaba-listing-rank');
const {
  buildInitialRfqMessage,
  mergeBuyerIntent,
  resolveProductForChat,
  chatNegotiationEnabled,
  formatMessageForAlibabaChat
} = require('./rfq-buyer-safe-profile');
const { runChatNegotiationLoop } = require('./alibaba-chat-negotiation');

const CHAT_OPEN_LABELS = [
  'Chat now',
  'Contact supplier',
  'Send inquiry',
  'Chat',
  'Inquiry',
  'Contact',
  'Message supplier',
  'Start chat'
];

const RFQ_ALREADY_SENT_RE = /interested in .+ for bulk order/gi;

function buildRfqChatMessage(query, userCommand = '', intent = null) {
  const merged = mergeBuyerIntent(intent || {}, userCommand, query);
  return buildInitialRfqMessage(merged, query, userCommand);
}

/** Real supplier emails only — not Alibaba system addresses. */
function isSupplierEmail(email, loginEmail = '') {
  const e = String(email || '').toLowerCase().trim();
  if (!e || !e.includes('@')) return false;
  if (e === String(loginEmail || '').toLowerCase()) return false;
  if (/@alibaba\.com$/i.test(e)) return false;
  if (/@service\.alibaba\.com$/i.test(e)) return false;
  if (/buyer_help|help@|noreply|no-reply|mailer-daemon|english\.trans/i.test(e)) return false;
  return true;
}

function normalizeListingUrl(href, base = 'https://www.alibaba.com') {
  if (!href || /^javascript:/i.test(href) || /^#/i.test(href)) return null;
  try {
    const u = new URL(href, base);
    if (!/alibaba\.com/i.test(u.hostname)) return null;
    const path = u.pathname || '';
    if (
      /\/product-detail\//i.test(path) ||
      /\/offer\//i.test(path) ||
      /\/p-detail\//i.test(path) ||
      /\/product\//i.test(path)
    ) {
      u.hash = '';
      return u.href.split('?')[0] + (u.search ? u.search.split('&').slice(0, 3).join('&') : '');
    }
    if (/\/company_profile\//i.test(path) || /\/supplier\//i.test(path)) {
      return u.href;
    }
  } catch (_) {}
  return null;
}

/** First-N listing URLs in DOM order (fallback when ranking has no data). */
async function collectListingUrlsDomOrder(page, maxCount) {
  const max = Math.min(Math.max(maxCount, 1), 8);
  const urls = [];
  const seen = new Set();

  const selectors = [
    'a[href*="/product-detail/"]',
    'a[href*="/offer/"]',
    'a[href*="/p-detail/"]',
    'a.organic-offer-title-link',
    '.J-offer-wrapper a[href]',
    '[class*="search-card"] a[href]',
    '[class*="offer-wrapper"] a[href]'
  ];

  for (const sel of selectors) {
    if (urls.length >= max) break;
    const loc = page.locator(sel);
    const n = await loc.count().catch(() => 0);
    for (let i = 0; i < Math.min(n, 40) && urls.length < max; i++) {
      const href = await loc.nth(i).getAttribute('href').catch(() => null);
      const normalized = normalizeListingUrl(href);
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        urls.push(normalized);
      }
    }
  }

  if (urls.length < max) {
    const html = await page.content().catch(() => '');
    const re = /href="([^"]*(?:product-detail|\/offer\/)[^"]*)"/gi;
    let m;
    while ((m = re.exec(html)) && urls.length < max) {
      const normalized = normalizeListingUrl(m[1].replace(/&amp;/g, '&'));
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        urls.push(normalized);
      }
    }
  }

  return urls.slice(0, max);
}

function rankingEnabled() {
  return String(process.env.RPA_RANK_BY_QUALITY || '1').trim() !== '0';
}

function formatListingRankLog(row, rank) {
  const price =
    row.priceUsd != null ? `US $${row.priceUsd.toFixed(2)}` : 'price n/a';
  const rating = row.rating != null ? `${row.rating}/5` : 'rating n/a';
  const reviews = row.reviewCount != null ? `${row.reviewCount} reviews` : 'reviews n/a';
  const score = row.score?.total != null ? row.score.total.toFixed(2) : '—';
  return (
    `#${rank} score ${score} | ${rating} | ${reviews} | ${price} | ` +
    (row.title || row.url).slice(0, 55)
  );
}

/**
 * Pick top suppliers by composite score: ratings (40%), reviews (30%), affordable price (30%).
 * Falls back to DOM order if ranking disabled or scrape returns nothing useful.
 */
async function collectTopAlibabaListingUrls(page, maxCount = 3, log = () => {}) {
  const max = Math.min(Math.max(maxCount, 1), 8);

  if (!rankingEnabled()) {
    log('Listing pick: DOM order (RPA_RANK_BY_QUALITY=0)');
    return collectListingUrlsDomOrder(page, max).then((urls) =>
      urls.map((url) => ({ url, rankMeta: null }))
    );
  }

  const scanLimit = parseInt(process.env.RPA_LISTING_SCAN_LIMIT || '25', 10) || 25;
  await humanDelay(800, 1500);

  let candidates = await scrapeAlibabaSearchListings(page, scanLimit);
  const withSignals = candidates.filter(
    (c) => c.rating != null || c.reviewCount != null || c.priceUsd != null
  );

  if (candidates.length < max) {
    const fallbackUrls = await collectListingUrlsDomOrder(page, Math.max(scanLimit, max));
    const seen = new Set(candidates.map((c) => c.url));
    for (const url of fallbackUrls) {
      if (!seen.has(url)) {
        seen.add(url);
        candidates.push({ url, title: '', priceUsd: null, rating: null, reviewCount: null });
      }
    }
  }

  if (!withSignals.length && candidates.length) {
    log(
      `Listing pick: no rating/price on cards — using first ${max} search results (DOM order)`
    );
    return candidates.slice(0, max).map((c, i) => ({
      url: c.url,
      rankMeta: { rank: i + 1, fallback: true }
    }));
  }

  const ranked = rankListings(candidates, max);
  log(`Listing pick: ranked top ${ranked.length} of ${candidates.length} scanned (rating + reviews + price)`);
  ranked.forEach((row, i) => log('  ' + formatListingRankLog(row, i + 1)));

  return ranked.map((row, i) => ({
    url: row.url,
    rankMeta: {
      rank: i + 1,
      score: row.score?.total,
      rating: row.rating,
      reviewCount: row.reviewCount,
      priceUsd: row.priceUsd,
      title: row.title
    }
  }));
}

async function clickFirstVisibleLabel(page, labels, timeout, log) {
  for (const label of labels) {
    try {
      const re = new RegExp(`^${label}$`, 'i');
      const btn = page.getByRole('button', { name: re }).first();
      if (await btn.isVisible({ timeout: 1500 }).catch(() => false)) {
        await humanClick(page, btn, timeout);
        log('Clicked button: ' + label);
        return true;
      }
      const link = page.getByText(re).first();
      if (await link.isVisible({ timeout: 1500 }).catch(() => false)) {
        await humanClick(page, link, timeout);
        log('Clicked: ' + label);
        return true;
      }
    } catch (_) {}
  }
  return false;
}

async function isAlibabaChatPanelOpen(page) {
  return page
    .locator(
      'text=/You may want to ask|Type a message|Send inquiry|Messages\\s*\\(/i'
    )
    .first()
    .isVisible({ timeout: 2000 })
    .catch(() => false);
}

function normalizeThreadKey(company, rep) {
  const { effectiveContactName, isInvalidSupplierDisplayName } = require('./conversation-identity');
  let c = String(company || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .slice(0, 80);
  let r = effectiveContactName(rep)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .slice(0, 60);
  if (isInvalidSupplierDisplayName(c)) c = '';
  if (r && c) return `${r}|${c}`;
  return r || c || '';
}

function normalizeThreadKeyFromIdentity(identity = {}) {
  return normalizeThreadKey(identity.companyLine || '', identity.contactName || '');
}

async function extractSupplierCompanyFromPage(page) {
  const { isInvalidSupplierDisplayName } = require('./conversation-identity');
  const selectors = [
    '[class*="company-name"]',
    'a[href*="company_profile"]',
    '[class*="supplier-name"]',
    '[class*="store-name"]',
    'h1'
  ];
  for (const sel of selectors) {
    try {
      const t = (await page.locator(sel).first().innerText().catch(() => '')).trim();
      if (t.length > 2 && t.length < 120 && !/alibaba\.com/i.test(t) && !isInvalidSupplierDisplayName(t)) {
        return t;
      }
    } catch (_) {}
  }
  return '';
}

async function extractChatRepName(page) {
  const selectors = [
    '[class*="contact-name"]',
    '[class*="chat-header"] [class*="name"]',
    '[class*="im-contact"] [class*="name"]',
    '[class*="header"] h1',
    '[class*="header"] h2'
  ];
  for (const sel of selectors) {
    try {
      const t = (await page.locator(sel).first().innerText().catch(() => '')).trim();
      if (t.length > 1 && t.length < 80 && !/messages|local time/i.test(t)) return t.split('\n')[0].trim();
    } catch (_) {}
  }
  const body = await page.locator('body').innerText().catch(() => '');
  const m = body.match(/([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s*\n\s*Local Time/i);
  if (m) return m[1].trim();
  return '';
}

async function countRfqAlreadyInChat(page) {
  const snippets = await scrapeAlibabaChatVisible(page);
  const body = snippets.join('\n');
  const matches = body.match(RFQ_ALREADY_SENT_RE) || [];
  if (matches.length) return matches.length;
  const full = (await page.locator('body').innerText().catch(() => '')).slice(0, 12000);
  return (full.match(RFQ_ALREADY_SENT_RE) || []).length;
}

async function isMessageAlreadyInChat(page, message, opts = {}) {
  const core = String(message || '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .slice(0, 50);
  if (!core) return false;

  if (opts.conv) {
    const verify = await verifyWebliteThread(page, opts.conv, opts.log || (() => {}));
    if (!verify.ok) return false;
    const structured = await scrapeWebliteMessenger(page, opts.conv, opts.log || (() => {}), {
      skipFocus: true
    });
    const hay = structured.map((s) => s.text).join(' ').toLowerCase();
    if (hay.includes(core)) return true;
    return false;
  }

  const snippets = await scrapeAlibabaChatVisible(page);
  const hay = snippets.join(' ').toLowerCase();
  if (hay.includes(core)) return true;
  const full = (await page.locator('body').innerText().catch(() => '')).toLowerCase();
  return full.includes(core);
}

async function isChatInputEmpty(input) {
  try {
    const tag = await input.evaluate((el) => el.tagName.toLowerCase()).catch(() => '');
    if (tag === 'textarea' || tag === 'input') {
      const v = (await input.inputValue().catch(() => '')).trim();
      return v.length < 3;
    }
    const t = (await input.innerText().catch(() => '')).trim();
    return t.length < 3;
  } catch (_) {
    return true;
  }
}

/** Resolve Playwright page/frame that owns a locator (for Send in iframes). */
function ownerPageForLocator(locator) {
  try {
    const frame = locator.frame?.();
    return frame || locator.page?.() || locator;
  } catch (_) {
    return locator;
  }
}

/** One send action: messenger Send button, Enter only if text still in box. */
async function clickMessengerSendOnce(page, input, timeout, log) {
  const owner = ownerPageForLocator(input);
  const pagesToTry = [owner, page];
  for (const ctx of pagesToTry) {
    if (!ctx) continue;
    const tries = [
      () => ctx.locator('button').filter({ hasText: /^Send$/i }).last(),
      () => ctx.getByRole('button', { name: /^Send$/i }).last(),
      () => ctx.locator('[class*="send"] button, .send-btn, button.send').last()
    ];
    for (const get of tries) {
      try {
        const btn = get();
        if (!(await btn.isVisible({ timeout: 2000 }).catch(() => false))) continue;
        await humanClick(page, btn, timeout);
        log('Clicked messenger Send');
        await humanDelay(2500, 4000);
        if (await isChatInputEmpty(input)) return { ok: true, method: 'send_button' };
      } catch (_) {}
    }
  }
  for (const frame of page.frames()) {
    if (/google\.|about:blank/.test(frame.url() || '')) continue;
    try {
      const btn = frame.getByRole('button', { name: /^Send$/i }).last();
      if (!(await btn.isVisible({ timeout: 1500 }).catch(() => false))) continue;
      await btn.click({ timeout });
      log('Clicked Send in chat iframe');
      await humanDelay(2500, 4000);
      if (await isChatInputEmpty(input)) return { ok: true, method: 'iframe_send_button' };
    } catch (_) {}
  }
  const stillFull = !(await isChatInputEmpty(input));
  if (stillFull) {
    try {
      await input.press('Enter');
      log('Sent via Enter (Send button did not clear input)');
      await humanDelay(2500, 4000);
      if (await isChatInputEmpty(input)) return { ok: true, method: 'enter' };
    } catch (_) {}
  }
  return { ok: false, method: 'none' };
}

async function getWebliteFrame(page) {
  return page.frames().find((f) => /onetalk\.alibaba\.com\/message/i.test(f.url() || '')) || null;
}

/** Weblite iframe or standalone message.alibaba.com page. */
async function getMessengerContext(page) {
  const frame = await getWebliteFrame(page);
  if (frame) return { target: frame, mode: 'iframe' };
  const url = page.url() || '';
  if (/message\.alibaba\.com/i.test(url)) return { target: page, mode: 'page' };
  return null;
}

function companyFocusTokens(supplierName) {
  const stop = new Set([
    'ltd',
    'llc',
    'inc',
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
    'manufacturing',
    'furniture',
    'stationery',
    'shoes',
    'footwear'
  ]);
  const cityOnly = new Set([
    'foshan',
    'guangzhou',
    'shanghai',
    'beijing',
    'shenzhen',
    'ningbo',
    'dongguan',
    'hefei',
    'zhejiang',
    'xiamen',
    'xuzhou',
    'fujian',
    'changzhou',
    'yiwu',
    'jiangsu',
    'shaoxing',
    'ninghai'
  ]);
  const tokens = [
    ...new Set(
      String(supplierName || '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length > 3 && !stop.has(t))
    )
  ].sort((a, b) => b.length - a.length);
  const specific = tokens.filter((t) => !cityOnly.has(t));
  return specific.length ? specific : tokens;
}

function scoreSidebarRowText(text, expectedContact, companyTokens, supplierName) {
  const low = String(text || '').toLowerCase();
  let score = 0;
  const { effectiveContactName } = require('./conversation-identity');
  const contact = effectiveContactName(expectedContact);

  if (/\[unread\]|\bunread\b/i.test(text)) score += 30;

  if (contact.length >= 3 && low.includes(contact.toLowerCase())) score += 100;

  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const companyLine = lines.slice(1).join(' ').toLowerCase() || lines.join(' ').toLowerCase();

  let tokenHits = 0;
  let strongHits = 0;
  for (const t of companyTokens) {
    if (t.length < 4) continue;
    if (companyLine.includes(t) || low.includes(t)) {
      tokenHits++;
      if (t.length >= 7) strongHits++;
    }
  }

  if (strongHits >= 1) score += 45 + strongHits * 12;
  else if (tokenHits >= 2) score += 40;
  else if (tokenHits === 1 && companyTokens[0]?.length >= 6) score += 28;
  else if (!contact && tokenHits < 1) return 0;

  const supplierTokens = companyFocusTokens(supplierName).filter((t) => t.length >= 6);
  const supplierHit = supplierTokens.some((t) => companyLine.includes(t) || low.includes(t));
  if (supplierTokens.length && !supplierHit && !contact) return 0;

  return score;
}

function scoreWebliteInboxRow(thread, conv) {
  const progress = conv.progress || {};
  const { effectiveContactName, effectiveSupplierName } = require('./conversation-identity');
  const contactName = effectiveContactName(progress.contactName || progress.contactPerson || '');
  const supplier = effectiveSupplierName(conv);
  const tokens = companyFocusTokens(supplier);
  const hay = String(thread.fullText || thread.contactName + ' ' + thread.companyLine || '').toLowerCase();
  return scoreSidebarRowText(hay, contactName, tokens, supplier);
}

/** Collect inbox rows from left/right sidebar only — never the center chat panel. */
async function listWebliteInboxThreads(target) {
  return target.evaluate(() => {
    const w = window.innerWidth || 1200;
    const h = window.innerHeight || 900;
    const noise = /^(messages$|inbox$|search contacts$|all chats$|verified manufacturers$)/i;

    const sidebarSide = (rect) => {
      if (rect.width < 65 || rect.height < 32 || rect.height > 145) return null;
      if (rect.top < 45 || rect.bottom > h - 15) return null;
      if (rect.left >= w * 0.55) return 'right';
      if (rect.left < w * 0.35) return 'left';
      return null;
    };

    const results = [];
    const seen = new Set();
    const tryEl = (el) => {
      const rect = el.getBoundingClientRect();
      if (!sidebarSide(rect)) return;
      const lines = (el.innerText || '')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length < 1) return;
      const contactName = lines[0] || '';
      if (noise.test(contactName)) return;
      const fullText = lines.join(' ').slice(0, 220);
      const key = fullText.toLowerCase().slice(0, 90);
      if (seen.has(key)) return;
      seen.add(key);
      const companyLine =
        lines.find(
          (l) =>
            l !== contactName &&
            /ltd|co\.|company|factory|trading|furniture|shoes|textile|import|export|stationery|footwear/i.test(l)
        ) ||
        lines[1] ||
        '';
      results.push({
        index: results.length,
        contactName,
        companyLine,
        fullText,
        top: rect.top,
        left: rect.left
      });
    };

    const selectors = [
      '[class*="session-item"]',
      '[class*="contact-item"]',
      '[class*="conversation-item"]',
      '[class*="conv-item"]',
      '[class*="session-list"] [class*="item"]',
      '[class*="contact-list"] [class*="item"]',
      '[class*="session-list"] > *',
      '[class*="contact-list"] > *'
    ];
    for (const sel of selectors) {
      document.querySelectorAll(sel).forEach(tryEl);
    }
    if (results.length < 2) {
      document.querySelectorAll('div, li, a').forEach(tryEl);
    }
    results.sort((a, b) => a.top - b.top);
    return results.slice(0, 60);
  });
}

async function scrollWebliteInboxSidebar(target, direction = 'down') {
  return target.evaluate((dir) => {
    const w = window.innerWidth || 1200;
    const inSidebar = (r) => r.left >= w * 0.52 || r.left < w * 0.28;
    const lists = document.querySelectorAll(
      '[class*="session-list"], [class*="contact-list"], [class*="conversation-list"], [class*="inbox-list"]'
    );
    for (const el of lists) {
      const r = el.getBoundingClientRect();
      if (!inSidebar(r)) continue;
      if (el.scrollHeight <= el.clientHeight + 20) continue;
      el.scrollTop += dir === 'down' ? 300 : -300;
      return true;
    }
    for (const el of document.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (!inSidebar(r)) continue;
      if (r.width < 90 || r.height < 180) continue;
      if (el.scrollHeight <= el.clientHeight + 20) continue;
      el.scrollTop += dir === 'down' ? 300 : -300;
      return true;
    }
    return false;
  }, direction);
}

/** Click a sidebar inbox row using Playwright (React UI needs real pointer events). */
async function clickWebliteSidebarThread(target, thread, conv, page) {
  const viewport = page.viewportSize() || { width: 1400, height: 900 };
  const w = viewport.width;
  const progress = conv.progress || {};
  const { effectiveContactName } = require('./conversation-identity');
  const expectedContact = effectiveContactName(
    progress.contactName || progress.contactPerson || thread.contactName || ''
  );
  const { effectiveSupplierName } = require('./conversation-identity');
  const companyTokens = companyFocusTokens(effectiveSupplierName(conv));
  const rowSel =
    '[class*="session-item"], [class*="contact-item"], [class*="conversation-item"], [class*="conv-item"]';

  const rows = target.locator(rowSel);
  const count = await rows.count().catch(() => 0);
  let bestIdx = -1;
  let bestScore = 0;
  let bestText = '';

  for (let i = 0; i < count; i++) {
    const row = rows.nth(i);
    const box = await row.boundingBox().catch(() => null);
    if (!box) continue;
    const inSidebar = box.x >= w * 0.55 || box.x < w * 0.35;
    if (!inSidebar) continue;
    if (box.height < 28 || box.height > 150 || box.width < 60) continue;

    const text = (await row.innerText().catch(() => '')).trim();
    if (text.length < 5) continue;
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    const companyLine = lines.slice(1).join(' ').toLowerCase();
    const strongToken = companyTokens.find((t) => t.length >= 6 && companyLine.includes(t));
    const score = scoreSidebarRowText(text, expectedContact, companyTokens, effectiveSupplierName(conv));
    if (score < 40) continue;
    if (expectedContact && score < 100) continue;
    if (!expectedContact && !strongToken) continue;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
      bestText = text.slice(0, 100);
    }
  }

  if (bestIdx < 0 || bestScore < 40) {
    return { ok: false, reason: 'no_sidebar_row', score: bestScore };
  }

  const row = rows.nth(bestIdx);
  const before = await getWebliteActiveThreadIdentity(page);
  await row.scrollIntoViewIfNeeded().catch(() => {});
  await humanDelay(250, 450);

  try {
    await row.click({ timeout: 10000, clickCount: 1 });
  } catch (_) {
    const box = await row.boundingBox().catch(() => null);
    if (!box) return { ok: false, reason: 'click_failed', score: bestScore };
    await page.mouse.click(box.x + box.width / 2, box.y + Math.min(box.height / 2, 24));
  }

  await humanDelay(800, 1200);
  try {
    await row.click({ timeout: 5000 });
  } catch (_) {}

  for (let attempt = 0; attempt < 12; attempt++) {
    await humanDelay(350, 650);
    const after = await getWebliteActiveThreadIdentity(page);
    const header = after.headerText || after.contactName || '';
    if (header && header !== (before.headerText || before.contactName || '')) {
      return { ok: true, score: bestScore, clicked: bestText, switched: true };
    }
    const { namesMatch } = require('./conversation-identity');
    if (expectedContact && namesMatch(expectedContact, expectedContact, header)) {
      return { ok: true, score: bestScore, clicked: bestText, switched: true };
    }
    if (namesMatch(conv.supplier_name, conv.company_name, header)) {
      return { ok: true, score: bestScore, clicked: bestText, switched: true };
    }
  }

  return { ok: true, score: bestScore, clicked: bestText, switched: false };
}

async function searchWebliteInboxContact(target, page, needle) {
  const term = String(needle || '').trim();
  if (term.length < 3) return { ok: false, reason: 'no_contact' };

  const viewport = page.viewportSize() || { width: 1400, height: 900 };
  const w = viewport.width;
  const inputs = target.locator('input[placeholder*="search" i], input[type="search"], input');
  const count = await inputs.count().catch(() => 0);

  for (let i = 0; i < count; i++) {
    const input = inputs.nth(i);
    const box = await input.boundingBox().catch(() => null);
    if (!box) continue;
    if (box.x < w * 0.42 && box.x > w * 0.3) continue;
    const ph = ((await input.getAttribute('placeholder').catch(() => '')) || '').toLowerCase();
    if (!ph.includes('search') && !ph.includes('contact') && box.x < w * 0.45) continue;
    try {
      await input.click({ timeout: 3000 });
      await input.fill('');
      await input.fill(term);
      await input.press('Enter');
      await humanDelay(1500, 2500);
      return { ok: true, method: 'search_input' };
    } catch (_) {}
  }
  return { ok: false, reason: 'no_search_box' };
}

async function getWebliteActiveThreadIdentity(page) {
  const ctx = await getMessengerContext(page);
  if (!ctx) return { headerText: '', contactName: '', companyLine: '' };
  return ctx.target.evaluate(() => {
    const picks = [];
    const w = window.innerWidth || 1200;
    const inChatHeader = (el) => {
      const rect = el.getBoundingClientRect();
      if (rect.left >= w * 0.55 || rect.left < w * 0.22) return false;
      if (rect.top > 380) return false;
      return rect.left > w * 0.22 && rect.left < w * 0.85;
    };
    const detail =
      document.querySelector('[class*="message-detail"]') ||
      document.querySelector('[class*="chat-detail"]') ||
      document.querySelector('[class*="conversation-detail"]') ||
      document.querySelector('[class*="im-detail"]');
    const scopes = detail ? [detail] : [document.body];
    const sels = [
      '[class*="contact-name"]',
      '[class*="chat-header"] [class*="name"]',
      '[class*="detail-header"] [class*="name"]',
      '[class*="message-detail"] [class*="name"]',
      '[class*="im-contact"]',
      '[class*="company-name"]',
      '[class*="shop-name"]',
      '.im-contact-name'
    ];
    for (const scope of scopes) {
      for (const sel of sels) {
        scope.querySelectorAll(sel).forEach((el) => {
          if (!inChatHeader(el)) return;
          const t = (el.innerText || '').trim();
          if (t && t.length > 2 && t.length < 150) picks.push(t);
        });
      }
    }
    const body = (detail || document.body)?.innerText || '';
    const local = body.match(/([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s*\n\s*Local Time/i);
    if (local) picks.push(local[1].trim());
    const companyFromBody = body
      .split('\n')
      .map((l) => l.trim())
      .find((l) => /ltd|co\.|company|factory|trading|import|export|furniture|textile/i.test(l) && l.length < 120);
    if (companyFromBody) picks.push(companyFromBody);
    const unique = [...new Set(picks)];
    const headerText = unique.join(' | ');
    const companyLine =
      unique.find((t) => /ltd|co\.|company|factory|trading|import|export/i.test(t)) || unique[1] || '';
    return {
      headerText,
      contactName: unique[0] || '',
      companyLine
    };
  });
}

async function verifyWebliteThread(page, conv, log, opts = {}) {
  const logFn = opts.quiet ? () => {} : log || (() => {});
  const { namesMatch, effectiveContactName, effectiveSupplierName } = require('./conversation-identity');
  const progress = conv.progress || {};
  const contactName = effectiveContactName(progress.contactName || progress.contactPerson || '');
  const supplierName = effectiveSupplierName(conv);
  const id = await getWebliteActiveThreadIdentity(page);
  const combined = [id.headerText, id.companyLine, id.contactName].filter(Boolean).join(' | ');
  const header = combined || id.headerText || '';

  if (contactName && namesMatch(contactName, contactName, header)) {
    return { ok: true, identity: header.slice(0, 200), matched: 'contact' };
  }
  if (namesMatch(supplierName, conv.company_name || supplierName, header)) {
    return { ok: true, identity: header.slice(0, 200), matched: 'company' };
  }

  const tokens = companyFocusTokens(supplierName).filter((t) => t.length >= 5);
  const hay = header.toLowerCase();
  const hits = tokens.filter((t) => hay.includes(t));
  if (hits.some((t) => t.length >= 7)) {
    return { ok: true, identity: header.slice(0, 200), matched: 'token:' + hits[0] };
  }
  if (hits.length >= 2) {
    return { ok: true, identity: header.slice(0, 200), matched: 'tokens' };
  }

  logFn(
    'Weblite identity mismatch — expected:',
    supplierName,
    contactName ? '(' + contactName + ')' : '',
    '| open thread:',
    header.slice(0, 80)
  );
  return {
    ok: false,
    reason: 'wrong_weblite_thread',
    expected: supplierName,
    seen: header.slice(0, 200)
  };
}

/** Minimal conv shape for outreach — same verify/focus rules as follow-up replies. */
function pseudoConvForOutreach({ supplierName, companyName, contactName }) {
  const name = String(supplierName || companyName || '').trim();
  return {
    supplier_name: name,
    company_name: String(companyName || supplierName || '').trim(),
    progress: { contactName: String(contactName || '').trim() }
  };
}

/**
 * Before initial outreach send: focus the listing supplier in Messenger sidebar
 * and block send if the open thread is a different company (e.g. furniture vs shirt).
 */
async function ensureOutreachThreadFocused(page, targets, log) {
  const logFn = log || (() => {});
  const conv = pseudoConvForOutreach(targets);
  const supplierName = conv.supplier_name;
  if (!supplierName || supplierName.length < 3) {
    return { ok: true, skipped: true, reason: 'no_supplier_name' };
  }

  let verify = await verifyWebliteThread(page, conv, logFn, { quiet: true });
  if (verify.ok) {
    return { ok: true, verified: true, identity: verify.identity, matched: verify.matched };
  }

  logFn(
    'Outreach: wrong thread open — expected',
    supplierName.slice(0, 50),
    '| saw:',
    (verify.seen || '').slice(0, 60)
  );

  const ctx = await getMessengerContext(page);
  if (!ctx) {
    const { extractChatIdentity, namesMatch } = require('./conversation-identity');
    const id = await extractChatIdentity(page);
    if (namesMatch(supplierName, conv.company_name, id.headerText)) {
      return { ok: true, verified: true, identity: id.headerText.slice(0, 200), matched: 'listing_embed' };
    }
    return {
      ok: false,
      reason: 'wrong_weblite_thread',
      expected: supplierName,
      seen: id.headerText.slice(0, 200)
    };
  }

  const target = ctx.target;
  let threads = await listWebliteInboxThreads(target);
  let ranked = threads
    .map((t) => ({ thread: t, score: scoreWebliteInboxRow(t, conv) }))
    .filter((r) => r.score >= 40)
    .sort((a, b) => b.score - a.score);

  let hit = await tryFocusWebliteCandidates(target, page, conv, ranked.slice(0, 6), logFn);
  if (hit) {
    return { ok: true, verified: true, identity: hit.identity, matched: hit.matched };
  }

  for (let scroll = 0; scroll < 2 && ranked.length; scroll++) {
    logFn('Outreach: scrolling inbox for', supplierName.slice(0, 40));
    await scrollWebliteInboxSidebar(target, 'down');
    await humanDelay(600, 1000);
    threads = await listWebliteInboxThreads(target);
    ranked = threads
      .map((t) => ({ thread: t, score: scoreWebliteInboxRow(t, conv) }))
      .filter((r) => r.score >= 40)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4);
    hit = await tryFocusWebliteCandidates(target, page, conv, ranked, logFn);
    if (hit) {
      return { ok: true, verified: true, identity: hit.identity, matched: hit.matched };
    }
  }

  const contactName = conv.progress.contactName || '';
  const searchTerms = [
    contactName,
    ...companyFocusTokens(supplierName).filter((t) => t.length >= 6)
  ].filter(Boolean);
  for (const term of searchTerms.slice(0, 3)) {
    const searched = await searchWebliteInboxContact(target, page, term);
    if (!searched.ok) continue;
    threads = await listWebliteInboxThreads(target);
    ranked = threads
      .map((t) => ({ thread: t, score: scoreWebliteInboxRow(t, conv) }))
      .filter((r) => r.score >= 40)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4);
    hit = await tryFocusWebliteCandidates(target, page, conv, ranked, logFn);
    if (hit) {
      return { ok: true, verified: true, identity: hit.identity, matched: hit.matched };
    }
  }

  verify = await verifyWebliteThread(page, conv, logFn);
  if (verify.ok) {
    return { ok: true, verified: true, identity: verify.identity, matched: verify.matched };
  }
  return {
    ok: false,
    reason: verify.reason || 'wrong_weblite_thread',
    expected: supplierName,
    seen: verify.seen
  };
}

function persistDiscoveredContactName(conv, contactName, logFn) {
  const { isInvalidMessengerContactName } = require('./conversation-identity');
  const name = String(contactName || '').trim();
  if (!name || name.length > 60 || isInvalidMessengerContactName(name)) return;
  if (/company|ltd|factory|recommendations|attributes/i.test(name)) return;
  const progress = conv.progress || {};
  if (progress.contactName) return;
  try {
    const conversation = require('./conversation-engine');
    conversation.updateConversationStatus(conv.id, conv.status, {
      progress: { ...progress, contactName: name }
    });
    conv.progress = { ...progress, contactName: name };
    logFn('Saved contactName:', name);
  } catch (_) {}
}

async function waitForWebliteThread(page, conv, log, maxAttempts = 5) {
  for (let i = 0; i < maxAttempts; i++) {
    const verify = await verifyWebliteThread(page, conv, log, { quiet: i < maxAttempts - 1 });
    if (verify.ok) return verify;
    if (i < maxAttempts - 1) await humanDelay(700, 1200);
  }
  return verifyWebliteThread(page, conv, log);
}

async function tryFocusWebliteCandidates(target, page, conv, ranked, logFn) {
  for (const { thread, score } of ranked) {
    const clicked = await clickWebliteSidebarThread(target, thread, conv, page);
    if (!clicked.ok) {
      logFn('Sidebar click miss for', thread.contactName || thread.companyLine, clicked.reason || '');
      continue;
    }
    logFn('Clicked sidebar row:', clicked.clicked, '(score', clicked.score + ')');
    if (thread.contactName && thread.contactName.length >= 3) {
      persistDiscoveredContactName(conv, thread.contactName, logFn);
      conv.progress = { ...(conv.progress || {}), contactName: thread.contactName };
    }
    await humanDelay(2000, 3200);
    const verify = await waitForWebliteThread(page, conv, logFn);
    if (verify.ok) {
      persistDiscoveredContactName(conv, thread.contactName, logFn);
      logFn(
        'Weblite thread focused:',
        thread.contactName || thread.companyLine,
        '(score',
        score + ')'
      );
      return { ok: true, verified: true, matched: thread.contactName || thread.companyLine, identity: verify.identity };
    }
  }
  return null;
}

/** @deprecated Use clickWebliteSidebarThread */
async function clickWebliteInboxRow(target, thread, conv, page) {
  const pg = page || target.page?.() || target;
  const r = await clickWebliteSidebarThread(target, thread, conv, pg);
  return !!r.ok;
}

/** Click the correct supplier thread inside Alibaba Messenger (onetalk iframe). */
async function focusWebliteThread(page, conv, log) {
  const logFn = log || (() => {});
  const dedicatedReply = process.env.RPA_SUPPLIER_REPLY_QUEUE === '1';
  if (!dedicatedReply) {
    const { ensureAlibabaMessengerPage } = require('./supplier-tab-manager');
    page = await ensureAlibabaMessengerPage(page.context(), logFn);
  }
  await page.bringToFront().catch(() => {});
  await humanDelay(1500, 2500);

  let ctx = await getMessengerContext(page);
  if (!ctx) return { ok: false, reason: 'no_messenger_context' };

  let target = ctx.target;
  let frame = ctx.mode === 'iframe' ? target : null;
  let threads = await listWebliteInboxThreads(target);
  const ranked = threads
    .map((t) => ({ thread: t, score: scoreWebliteInboxRow(t, conv) }))
    .filter((r) => r.score >= 40)
    .sort((a, b) => b.score - a.score);

  const { effectiveSupplierName } = require('./conversation-identity');
  const supplierLabel = effectiveSupplierName(conv);
  logFn(
    'Messenger inbox:',
    threads.length,
    'thread(s); best score',
    ranked[0]?.score || 0,
    'for',
    supplierLabel
  );

  const attempts = ranked.length ? ranked.slice(0, 6) : [];

  let hit = await tryFocusWebliteCandidates(target, page, conv, attempts, logFn);
  if (hit) return { ...hit, frame };

  for (let scroll = 0; scroll < 3 && ranked.length; scroll++) {
    logFn('Scrolling inbox to find', supplierLabel);
    await scrollWebliteInboxSidebar(target, 'down');
    await humanDelay(600, 1000);
    threads = await listWebliteInboxThreads(target);
    const moreRanked = threads
      .map((t) => ({ thread: t, score: scoreWebliteInboxRow(t, conv) }))
      .filter((r) => r.score >= 40)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4);
    hit = await tryFocusWebliteCandidates(target, page, conv, moreRanked, logFn);
    if (hit) return { ...hit, frame };
  }

  const progress = conv.progress || {};
  const contactName = progress.contactName || progress.contactPerson || '';
  const searchTerms = [
    contactName,
    ...companyFocusTokens(supplierLabel).filter((t) => t.length >= 6)
  ].filter(Boolean);

  for (const term of searchTerms) {
    logFn('Trying inbox search for', term.slice(0, 40));
    const searched = await searchWebliteInboxContact(target, page, term);
    if (!searched.ok) continue;
    threads = await listWebliteInboxThreads(target);
    const searchRanked = threads
      .map((t) => ({ thread: t, score: scoreWebliteInboxRow(t, conv) }))
      .filter((r) => r.score >= 40)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4);
    hit = await tryFocusWebliteCandidates(target, page, conv, searchRanked, logFn);
    if (hit) return { ...hit, frame };
  }

  const tokens = companyFocusTokens(supplierLabel).sort((a, b) => b.length - a.length);
  const labels = [contactName, ...tokens.filter((t) => t.length >= 6)].filter(Boolean);

  for (const label of labels) {
    const safe = String(label).slice(0, 48);
    if (safe.length < 3) continue;
    const pseudoThread = { contactName: safe, companyLine: '', fullText: safe };
    const clicked = await clickWebliteSidebarThread(target, pseudoThread, conv, page);
    if (!clicked.ok) continue;
    await humanDelay(2000, 3200);
    const verify = await waitForWebliteThread(page, conv, logFn);
    if (verify.ok) {
      logFn('Weblite thread focused via token:', label.slice(0, 40));
      return { ok: true, verified: true, matched: label, frame, identity: verify.identity };
    }
  }

  return { ok: false, reason: 'weblite_thread_not_found', frame };
}

/** Scrape chat lines from onetalk.alibaba.com messenger iframe (where replies actually live). */
async function scrapeWebliteMessenger(page, conv, log, opts = {}) {
  const logFn = log || (() => {});
  let frame;
  if (!opts.skipFocus) {
    const focused = await focusWebliteThread(page, conv, logFn);
    if (!focused.ok || !focused.verified) return [];
    const ctx = await getMessengerContext(page);
    frame = ctx?.target;
  } else {
    const ctx = await getMessengerContext(page);
    frame = ctx?.target;
  }
  if (!frame) return [];

  const lines = await frame.evaluate(() => {
    const noise =
      /^(messages$|type a message|send inquiry|verified manufacturers|search contacts|local time|business card)/i;
    const out = [];
    const active =
      document.querySelector('[class*="message-detail"]') ||
      document.querySelector('[class*="chat-detail"]') ||
      document.querySelector('[class*="conversation-detail"]') ||
      document.querySelector('[class*="im-detail"]') ||
      document.querySelector('[class*="message-container"]');
    const root = active || document.body;

    const selectors = [
      '[class*="message-item"]',
      '[class*="msg-item"]',
      '[class*="bubble"]',
      '[class*="msg-content"]',
      '[class*="msgContent"]',
      '[class*="message-content"]',
      '[class*="im-message"]'
    ];
    for (const sel of selectors) {
      root.querySelectorAll(sel).forEach((el) => {
        const t = (el.innerText || '').trim().replace(/\s+/g, ' ');
        if (t.length >= 15 && t.length < 2000 && !noise.test(t)) out.push(t);
      });
    }
    if (out.length < 2) {
      const body = root.innerText || '';
      const blocks = body.split(/\n(?=[A-Z][^\n]{10,80}\n)/);
      for (const block of blocks) {
        const t = block.trim().replace(/\s+/g, ' ');
        if (t.length >= 25 && t.length < 2000 && !noise.test(t)) out.push(t);
      }
    }
    return [...new Set(out)].slice(0, 40);
  });

  logFn('Weblite scrape:', lines.length, 'line(s)');
  return (lines || []).map((text) => ({ text, direction: 'unknown' }));
}

async function scrapeAlibabaChatFromPanel(page) {
  const lines = await page.evaluate(() => {
    const noise =
      /^(₹|moq:|other recommendations|key attributes|ratings|lead time|customization options|chat now|send inquiry|type a message)/i;
    const isMsg = (t) => t.length >= 12 && t.length <= 1500 && !noise.test(t.trim());

    const results = [];
    const roots = new Set();

    const input =
      document.querySelector('textarea.send-textarea') ||
      document.querySelector('#J_IM_MessageInput') ||
      document.querySelector('textarea[placeholder*="message" i]');
    if (input) {
      let el = input;
      for (let i = 0; i < 14 && el; i++) {
        roots.add(el);
        el = el.parentElement;
      }
    }

    document
      .querySelectorAll(
        '[class*="message-list"], [class*="im-message"], [class*="chat-content"], [class*="im-chat"], [class*="talk-list"]'
      )
      .forEach((el) => roots.add(el));

    for (const root of roots) {
      if (!root || !root.querySelectorAll) continue;
      root.querySelectorAll('[class*="message"], [class*="bubble"], [class*="msg-content"], [class*="msgContent"]').forEach((el) => {
        const t = (el.innerText || '').trim().replace(/\s+/g, ' ');
        if (isMsg(t)) results.push(t);
      });
    }

    if (results.length < 2 && input) {
      let box = input.closest('[class*="im"], [class*="chat"], [class*="message"]') || input.parentElement;
      for (let i = 0; i < 10 && box; i++) {
        const blocks = [...box.querySelectorAll('div, p, span')]
          .map((el) => (el.innerText || '').trim().replace(/\s+/g, ' '))
          .filter(isMsg);
        blocks.forEach((t) => results.push(t));
        box = box.parentElement;
      }
    }

    return [...new Set(results)].slice(0, 40);
  });
  return lines || [];
}

async function scrapeAlibabaChatVisible(page) {
  const panelLines = await scrapeAlibabaChatFromPanel(page).catch(() => []);
  if (panelLines.length >= 2) {
    return [...new Set(panelLines)].slice(0, 30);
  }

  // Try structured selectors first (product-page inline chat panel)
  const selectors = [
    '[class*="message-list"] [class*="message"]',
    '[class*="im-chat"]',
    '[class*="chat-content"]',
    '[class*="message-body"]',
    '.message-item',
    // Alibaba Messenger (message.alibaba.com) specific
    '[class*="msg-content"]',
    '[class*="bubble"]',
    '[class*="msgContent"]',
    '[class*="chatMsg"]',
    '[class*="conversation"] [class*="content"]',
    '[class*="im-message"]',
    '[class*="talk-message"]',
    '[class*="message-text"]',
    '[class*="TextContent"]',
    '[class*="text-content"]'
  ];

  const lines = [];
  for (const sel of selectors) {
    try {
      const loc = page.locator(sel);
      const n = await loc.count().catch(() => 0);
      for (let i = 0; i < Math.min(n, 30); i++) {
        const t = (await loc.nth(i).innerText().catch(() => '')).trim();
        if (t.length > 2 && t.length < 800) lines.push(t.replace(/\s+/g, ' '));
      }
    } catch (_) {}
  }

  // Robust fallback: extract all meaningful text from page body via evaluate
  if (lines.length === 0) {
    try {
      const extracted = await page.evaluate(() => {
        const results = [];
        // Walk all text nodes looking for chat bubbles / message paragraphs
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
        let node = walker.nextNode();
        while (node) {
          const el = node;
          const tag = el.tagName?.toLowerCase();
          if (['script', 'style', 'svg', 'path', 'input', 'textarea'].includes(tag)) {
            node = walker.nextNode();
            continue;
          }
          const cls = (el.className || '').toString().toLowerCase();
          const isMsgEl =
            /msg|bubble|chat|message|content|text|talk|convers/i.test(cls) &&
            !el.querySelector('[class*="msg"],[class*="bubble"],[class*="message"]');
          if (isMsgEl) {
            const txt = (el.innerText || '').trim().replace(/\s+/g, ' ');
            if (txt.length > 3 && txt.length < 800) results.push(txt);
          }
          node = walker.nextNode();
        }
        return [...new Set(results)].slice(0, 30);
      });
      lines.push(...(extracted || []));
    } catch (_) {}
  }

  return [...new Set(lines)].slice(0, 30);
}

async function resetChatPanelForNewListing(page, log) {
  await page.keyboard.press('Escape').catch(() => {});
  await humanDelay(600, 1100);
  log('Reset chat panel for new product page');
}

async function isValidChatInput(el) {
  try {
    const meta = await el.evaluate((node) => ({
      placeholder: (node.getAttribute('placeholder') || '').toLowerCase(),
      aria: (node.getAttribute('aria-label') || '').toLowerCase(),
      cls: (node.className || '').toString().toLowerCase(),
      tag: node.tagName?.toLowerCase() || ''
    }));
    const blob = meta.placeholder + ' ' + meta.aria + ' ' + meta.cls;
    if (/search alibaba|header-tab|header-tab-shade|search-input|searchtext/i.test(blob)) return false;
    if (meta.placeholder && /\bsearch\b/.test(meta.placeholder)) return false;
    return true;
  } catch (_) {
    return false;
  }
}

async function findVisibleChatInput(getLocator) {
  try {
    const el = getLocator();
    if (!(await el.isVisible({ timeout: 2000 }).catch(() => false))) return null;
    if (!(await isValidChatInput(el))) return null;
    return el;
  } catch (_) {
    return null;
  }
}

async function findChatInputOnPage(page) {
  const weblite = await getWebliteFrame(page);
  if (weblite) {
    const webliteSelectors = [
      'textarea[placeholder*="message" i]',
      'textarea[placeholder*="Type" i]',
      'textarea.send-textarea',
      '[contenteditable="true"]',
      'textarea',
      '[role="textbox"]'
    ];
    for (const sel of webliteSelectors) {
      try {
        const el = weblite.locator(sel).first();
        if (await el.isVisible({ timeout: 1200 }).catch(() => false)) {
          if (await isValidChatInput(el)) return el;
        }
      } catch (_) {}
    }
  }

  const tries = [
    () => page.locator('textarea.send-textarea').first(),
    () => page.locator('#J_IM_MessageInput, #im-input-textarea').first(),
    () => page.locator('textarea[placeholder*="Please enter your message" i]').first(),
    () => page.locator('textarea[placeholder*="Type" i]').first(),
    () => page.locator('textarea[placeholder*="message" i]').first(),
    () => page.locator('[class*="im-input"] textarea, [class*="im-write"] textarea').first(),
    () => page.locator('[class*="send"] textarea, [class*="im"] textarea').first(),
    () => page.locator('textarea[placeholder*="inquiry" i]').first(),
    () => page.locator('[class*="message-input"] textarea, [class*="chat-input"] textarea').first(),
    () => page.locator('[class*="InputArea"] textarea, [class*="input-area"] textarea').first(),
    () => page.locator('[role="textbox"]').first(),
    () =>
      page
        .locator(
          'div[contenteditable="true"][class*="im"], div[contenteditable="true"][class*="chat"], div[contenteditable="true"][class*="send"]'
        )
        .first()
  ];
  for (const get of tries) {
    const el = await findVisibleChatInput(get);
    if (el) return el;
  }

  const frameSelectors = [
    'textarea.send-textarea',
    '#J_IM_MessageInput',
    'textarea[placeholder*="message" i]',
    'textarea[placeholder*="Type" i]',
    'textarea[placeholder*="Please enter" i]',
    '[class*="message-input"] textarea',
    '[class*="chat-input"] textarea',
    '[class*="InputArea"] textarea',
    '[class*="im-input"] textarea',
    'div[contenteditable="true"]',
    '[role="textbox"]',
    'textarea'
  ];
  for (const frame of page.frames()) {
    const fu = frame.url() || '';
    if (/google\.|about:blank|doubleclick|googlesyndication/.test(fu)) continue;
    for (const sel of frameSelectors) {
      try {
        const el = frame.locator(sel).first();
        if (await el.isVisible({ timeout: 600 }).catch(() => false)) {
          if (await isValidChatInput(el)) return el;
        }
      } catch (_) {}
    }
  }
  return null;
}

async function findChatInput(page) {
  return findChatInputOnPage(page);
}

/** Poll all open tabs/frames until chat input appears (after Chat now). */
async function findChatInputAnywhere(context, log) {
  const logFn = log || (() => {});
  for (let attempt = 0; attempt < 10; attempt++) {
    for (const p of context.pages()) {
      if (p.isClosed()) continue;
      const input = await findChatInputOnPage(p);
      if (input) {
        logFn('Chat input found on: ' + (p.url() || '').slice(0, 70));
        return { input, page: p };
      }
    }
    await humanDelay(1200, 1800);
  }
  return null;
}

/** Send in an already-open messenger (no Chat now click). */
async function sendMessageInOpenChat(page, message, timeout, log) {
  const safeText = formatMessageForAlibabaChat(message);
  const input = await findChatInput(page);
  if (!input) {
    log('Chat input not found for follow-up message');
    return { ok: false, reason: 'chat_input_not_found' };
  }
  const typed = await humanFillVisible(page, input, safeText, log);
  if (!typed) {
    try {
      await input.fill(safeText, { timeout: 15000 });
    } catch (e) {
      log('Follow-up type failed: ' + e.message);
      return { ok: false, reason: 'chat_type_failed' };
    }
  }
  await humanDelay(1200, 2000);
  const sendResult = await clickMessengerSendOnce(page, input, timeout, log);
  await humanDelay(3000, 5000);
  return { ok: sendResult.ok, reason: sendResult.ok ? 'message_sent' : 'send_failed', sendMethod: sendResult.method };
}

/** Fallback: fill and submit Alibaba's "Send Inquiry" / "Contact Supplier" form. */
async function tryInquiryFormFallback(page, message, timeout, log) {
  try {
    // Look for inquiry form textarea (modal or inline RFQ form)
    const formSelectors = [
      'textarea[name*="message" i]',
      'textarea[placeholder*="What are you looking" i]',
      'textarea[placeholder*="describe" i]',
      'textarea[placeholder*="requirement" i]',
      'textarea[placeholder*="detail" i]',
      '.inquiry-form textarea',
      '.rfq-form textarea',
      '[class*="inquiry"] textarea',
      '[class*="rfq"] textarea',
      'form textarea'
    ];
    let formInput = null;
    for (const sel of formSelectors) {
      try {
        const el = page.locator(sel).first();
        if (await el.isVisible({ timeout: 2000 }).catch(() => false)) {
          formInput = el;
          log('Found inquiry form input: ' + sel);
          break;
        }
      } catch (_) {}
    }
    if (!formInput) return { ok: false, reason: 'inquiry_form_not_found' };

    const safeText = formatMessageForAlibabaChat(message);
    await formInput.fill(safeText, { timeout: 10000 });
    await humanDelay(800, 1500);

    // Submit the form
    const submitSelectors = [
      'button[type="submit"]',
      'button:has-text("Send")',
      'button:has-text("Submit")',
      'button:has-text("Send Inquiry")',
      'input[type="submit"]'
    ];
    for (const sel of submitSelectors) {
      try {
        const btn = page.locator(sel).first();
        if (await btn.isVisible({ timeout: 2000 }).catch(() => false)) {
          await humanClick(page, btn, timeout);
          log('Inquiry form submitted via: ' + sel);
          await humanDelay(2000, 3000);
          return { ok: true, reason: 'inquiry_form_submitted', messageSent: message, chatSnippets: [] };
        }
      } catch (_) {}
    }
    return { ok: false, reason: 'inquiry_submit_not_found' };
  } catch (e) {
    log('Inquiry form fallback error: ' + e.message);
    return { ok: false, reason: 'inquiry_form_error' };
  }
}

async function openAlibabaChatAndSendMessage(page, message, timeout, log, opts = {}) {
  const messagedThreads = opts.messagedThreads;
  await humanDelay(1500, 2800);

  // Listen for new tabs/popups BEFORE clicking chat button
  const context = page.context();
  let chatPage = page;
  const urlBefore = page.url();
  const newPagePromise = context.waitForEvent('page', { timeout: 8000 }).catch(() => null);
  const popupPromise = page.waitForEvent('popup', { timeout: 8000 }).catch(() => null);

  let opened = await clickFirstVisibleLabel(page, CHAT_OPEN_LABELS, timeout, log);
  if (!opened) {
    for (const re of [/chat now/i, /contact supplier/i, /send inquiry/i, /inquiry/i]) {
      try {
        const el = page.getByText(re).first();
        if (await el.isVisible({ timeout: 2000 }).catch(() => false)) {
          await humanClick(page, el, timeout);
          opened = true;
          log('Opened chat via text: ' + re.source);
          break;
        }
      } catch (_) {}
    }
  }
  if (!opened) {
    log('Chat button not found on listing');
    return { ok: false, reason: 'chat_button_not_found' };
  }

  // Wait briefly then check what happened
  await humanDelay(1500, 2500);

  // Check popup first (window.open), then new tab, then same-page navigation
  const popup = await popupPromise;
  const newTab = popup || (await newPagePromise);
  if (newTab) {
    log('Chat opened in new window/tab — switching to it');
    await newTab.waitForLoadState('domcontentloaded').catch(() => {});
    await humanDelay(2000, 3500);
    chatPage = newTab;
    if (opts.reuseListingTab !== false && chatPage !== page) {
      await absorbNewTabIntoPage(page, chatPage, log);
      chatPage = page;
    } else if (chatPage !== page && isAlibabaListingUrl(page.url())) {
      log('Keeping chat tab only — closing listing tab');
      await page.close().catch(() => {});
    }
  } else if (page.url() !== urlBefore && /message|chat|im\./i.test(page.url())) {
    log('Chat navigated current page to: ' + page.url());
    await humanDelay(2000, 3000);
    chatPage = page;
  } else {
    // Inline chat panel on same page — wait for it to render
    await humanDelay(2000, 3500);
  }

  let input = await findChatInput(chatPage);
  if (!input) {
    await humanDelay(2000, 3000);
    input = await findChatInput(chatPage);
  }
  // Fallback: check original page if we switched to a new one
  if (!input && chatPage !== page) {
    input = await findChatInput(page);
    if (input) { chatPage = page; log('Chat input found on original page'); }
  }
  if (!input) {
    // Scroll down — chat panel may be below the fold
    await chatPage.evaluate(() => window.scrollBy(0, 400)).catch(() => {});
    await humanDelay(1500, 2000);
    input = await findChatInput(chatPage);
  }
  if (!input) {
    // Try inquiry/RFQ form fallback (Contact Supplier modal)
    log('Chat input not found — trying inquiry form fallback');
    const inquiryResult = await tryInquiryFormFallback(chatPage, message, timeout, log);
    if (inquiryResult.ok) {
      opts._activeChatPage = chatPage;
      return inquiryResult;
    }
    return { ok: false, reason: 'chat_input_not_found', partial: true };
  }

  // Update page reference in opts for negotiation loop
  opts._activeChatPage = chatPage;

  const rep = await extractChatRepName(chatPage);
  const company = opts.companyName || (await extractSupplierCompanyFromPage(chatPage));
  const threadKey = normalizeThreadKey(company, rep);

  const threadFocus = await ensureOutreachThreadFocused(
    chatPage,
    { supplierName: company, companyName: company, contactName: rep },
    log
  );
  if (!threadFocus.ok) {
    log(
      'Blocked outreach send — wrong supplier thread:',
      threadFocus.expected || company,
      '| open:',
      (threadFocus.seen || '').slice(0, 80)
    );
    return {
      ok: false,
      reason: 'wrong_weblite_thread',
      expected: threadFocus.expected || company,
      seen: threadFocus.seen,
      threadKey,
      partial: true
    };
  }
  if (threadFocus.matched && threadFocus.matched !== 'listing_embed') {
    log('Outreach thread verified:', (threadFocus.identity || company).slice(0, 80));
  }

  if (threadKey && messagedThreads?.has(threadKey)) {
    log('Skip duplicate — already messaged this supplier: ' + threadKey);
    return {
      ok: true,
      reason: 'duplicate_thread_skipped',
      skipped: true,
      threadKey,
      chatSnippets: await scrapeAlibabaChatVisible(chatPage)
    };
  }

  const priorCount = await countRfqAlreadyInChat(chatPage);
  if (priorCount >= 1 || (await isMessageAlreadyInChat(chatPage, message))) {
    log('RFQ already in chat — not sending again');
    if (threadKey && messagedThreads) messagedThreads.add(threadKey);
    return {
      ok: true,
      reason: 'message_already_in_chat',
      skipped: true,
      threadKey,
      chatSnippets: await scrapeAlibabaChatVisible(chatPage)
    };
  }

  const outbound = formatMessageForAlibabaChat(message);
  const typed = await humanFillVisible(chatPage, input, outbound, log);
  if (!typed) {
    log('Could not fill chat — trying paste fallback');
    try {
      await input.fill(outbound, { timeout: 15000 });
    } catch (e) {
      log('Chat type failed: ' + e.message);
      return { ok: false, reason: 'chat_type_failed' };
    }
  }
  await humanDelay(1200, 2000);

  const sendResult = await clickMessengerSendOnce(chatPage, input, timeout, log);
  const sent = sendResult.ok;
  if (threadKey && messagedThreads && sent) messagedThreads.add(threadKey);

  await humanDelay(4000, 6000);
  const chatSnippets = await scrapeAlibabaChatVisible(chatPage);
  return {
    ok: sent,
    reason: sent ? 'message_sent' : 'send_button_not_found',
    partial: !sent,
    messageSent: message,
    threadKey,
    contactName: rep || '',
    sendMethod: sendResult.method,
    chatSnippets
  };
}

function extractEmailsFromText(text, loginEmail = '') {
  const re = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  return [...new Set((text.match(re) || []).filter((e) => isSupplierEmail(e, loginEmail)))];
}

/**
 * Visit one listing: open chat, send RFQ message, scrape emails from page.
 */
async function processOneAlibabaSupplier(page, context, listingUrl, opts = {}) {
  const log = opts.log || (() => {});
  const timeout = opts.timeout || 10000;
  const message =
    opts.message || buildRfqChatMessage(opts.query, opts.command, opts.intent);
  const loginEmail = opts.loginEmail || '';

  log('Opening supplier: ' + listingUrl.slice(0, 85));
  let workPage = recoverWorkPage(context, page, log);
  if (!workPage) {
    workPage = await context.newPage();
    log('New tab for supplier listing');
  }
  page = workPage;
  await resetChatPanelForNewListing(page, log);

  try {
    await page.goto(listingUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.bringToFront().catch(() => {});
  } catch (e) {
    log('Listing navigation failed: ' + e.message);
    return { ok: false, url: listingUrl, reason: 'nav_failed', emails: [], activePage: page };
  }

  if (await detectCaptchaOrBlock(page)) {
    log('CAPTCHA on listing — auto slide verify…');
    const slide = await trySolveAlibabaSlideCaptcha(page, log);
    if (!slide.ok && (await detectCaptchaOrBlock(page))) {
      log('Slide verify failed — skipping this supplier');
      return { ok: false, url: listingUrl, reason: 'captcha', emails: [] };
    }
  }

  const companyName =
    (await extractSupplierCompanyFromPage(page)) ||
    (opts.companyName || '');
  const chatOpts = {
    messagedThreads: opts.messagedThreads,
    companyName,
    reuseListingTab: opts.reuseListingTab !== false
  };
  const chatResult = await openAlibabaChatAndSendMessage(page, message, timeout, log, chatOpts);
  let activeChatPage = chatOpts._activeChatPage || page;
  activeChatPage = recoverWorkPage(context, activeChatPage, log) || activeChatPage;
  page = activeChatPage;

  // Single-message mode: send once, wait briefly, collect whatever the supplier replies.
  // No automatic back-and-forth replies are sent.
  let negotiation = null;
  if (chatResult.ok && !chatResult.skipped && chatResult.reason === 'message_sent') {
    const waitMs = parseInt(process.env.RPA_CHAT_INITIAL_WAIT_MS || '35000', 10) || 35000;
    log(`Quotation request sent. Waiting ${Math.round(waitMs / 1000)}s for supplier reply…`);
    await humanDelay(waitMs * 0.9, waitMs * 1.05);
    const snippets = await scrapeAlibabaChatVisible(activeChatPage);
    const { detectQuotationInSnippets, extractQuotationSummary } = require('./alibaba-chat-negotiation');
    const quotationReceived = detectQuotationInSnippets(snippets);
    const quotation = quotationReceived ? extractQuotationSummary(snippets) : null;
    if (quotationReceived) log('Quotation details detected in supplier reply.');
    else log('Supplier reply collected (no full quotation yet — check Alibaba chat).');
    negotiation = { ok: true, quotationReceived, quotation, snippets, turns: [] };
    chatResult.negotiation = negotiation;
    if (quotationReceived) {
      chatResult.reason = 'quotation_received';
      chatResult.quotation = quotation;
    }
  }

  const html = await activeChatPage.content().catch(() => '');
  const emails = extractEmailsFromText(html, loginEmail);
  let contactName = '';
  try {
    const { extractChatIdentity, effectiveContactName } = require('./conversation-identity');
    const id = await extractChatIdentity(activeChatPage);
    const header = effectiveContactName((id.headerText || '').split('|')[0].trim());
    if (header && header.length < 60) contactName = header;
  } catch (_) {}
  if (!contactName && chatResult.contactName) {
    const { effectiveContactName } = require('./conversation-identity');
    contactName = effectiveContactName(chatResult.contactName);
  }
  const { isInvalidSupplierDisplayName } = require('./conversation-identity');
  const supplierName =
    (companyName && !isInvalidSupplierDisplayName(companyName) ? companyName : '') ||
    (await extractSupplierCompanyFromPage(activeChatPage).catch(() => '')) ||
    '';

  return {
    ok: chatResult.ok || emails.length > 0,
    url: activeChatPage.url(),
    chatUrl: activeChatPage.url(),
    listingUrl,
    rankMeta: opts.rankMeta || null,
    chat: chatResult,
    messageSent: message,
    chatSnippets: negotiation?.snippets || chatResult.chatSnippets || [],
    negotiation,
    quotationReceived: !!negotiation?.quotationReceived,
    quotation: negotiation?.quotation || chatResult.quotation || null,
    emails,
    activePage: activeChatPage.isClosed() ? page : activeChatPage,
    supplierName: supplierName || companyName || (await page.title().catch(() => 'Supplier')),
    contactName
  };
}

/**
 * Full outreach: top N listings → chat → collect emails.
 */
async function runTopSuppliersOutreach(page, context, opts = {}) {
  const log = opts.log || (() => {});
  let maxSuppliers = opts.maxSuppliers || parseInt(process.env.RPA_TOP_SUPPLIERS || '3', 10) || 3;
  const cmd = String(opts.command || '').toLowerCase();
  if (/\bwith supplier about\b|\bwith a supplier\b|\bone supplier\b/i.test(cmd)) {
    maxSuppliers = 1;
    log('Single-supplier command — contacting 1 supplier');
  }
  const searchUrl = opts.searchUrl || page.url();
  const query = opts.query || 'suppliers';
  const intent = mergeBuyerIntent(opts.intent || {}, opts.command, query);
  const message = opts.message || buildRfqChatMessage(query, opts.command, intent);
  const loginEmail = opts.loginEmail || '';
  const enrichProfile = opts.enrichProfile;
  const results = [];

  page = recoverWorkPage(context, page, log);
  if (!page) {
    page = await context.newPage();
    log('Opened fresh tab for supplier outreach');
    if (searchUrl && /^https?:/i.test(searchUrl)) {
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
      await humanDelay(2000, 3500);
    }
  }

  if (await detectCaptchaOrBlock(page)) {
    log('Search blocked by CAPTCHA — auto slide verify…');
    await trySolveAlibabaSlideCaptcha(page, log);
    if (await detectCaptchaOrBlock(page)) {
      return { ok: false, reason: 'captcha', suppliers: [], emails: [] };
    }
  }

  // Collect a larger pool (2x target) so skipped suppliers don't reduce the final count
  const poolSize = maxSuppliers * 2;
  const listingRows = await collectTopAlibabaListingUrls(page, poolSize, log);
  const listings = listingRows.map((r) => (typeof r === 'string' ? r : r.url));
  log(`Found ${listings.length} listing(s) — contacting top ${maxSuppliers} suppliers`);

  if (!listings.length) {
    return { ok: false, reason: 'no_listings', suppliers: [], emails: [] };
  }

  const allEmails = new Set();
  const messagedThreads = new Set();
  let successfulContacts = 0;
  // Single-tab strategy: track which page is active and reuse it across all suppliers.
  let activePage = recoverWorkPage(context, page, log) || page;

  for (let i = 0; i < listings.length; i++) {
    if (successfulContacts >= maxSuppliers) break; // goal reached

    activePage = recoverWorkPage(context, activePage, log);
    if (!activePage) {
      activePage = await context.newPage();
      log('Opened new tab — previous tab was closed');
      if (searchUrl) {
        await activePage.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
        await humanDelay(2000, 3000);
      }
    }

    const rankMeta = listingRows[i]?.rankMeta;
    if (rankMeta?.score != null) {
      log(
        `Rank #${rankMeta.rank}: score ${Number(rankMeta.score).toFixed(2)} | ` +
          `rating ${rankMeta.rating ?? 'n/a'} | reviews ${rankMeta.reviewCount ?? 'n/a'} | ` +
          `price ${rankMeta.priceUsd != null ? '$' + rankMeta.priceUsd : 'n/a'}`
      );
    }
    log(`\n── Supplier ${successfulContacts + 1} of ${maxSuppliers} (single tab, watch Chrome) ──`);
    let one;
    try {
      one = await processOneAlibabaSupplier(activePage, context, listings[i], {
        log,
        message,
        query,
        command: opts.command,
        intent,
        loginEmail,
        messagedThreads,
        rankMeta,
        reuseListingTab: true,
        timeout: opts.timeout || 10000
      });
    } catch (e) {
      log('Supplier error (continuing): ' + e.message);
      one = {
        ok: false,
        url: listings[i],
        listingUrl: listings[i],
        reason: 'exception',
        error: e.message,
        chat: { ok: false, reason: e.message }
      };
      activePage = recoverWorkPage(context, null, log);
      if (!activePage) {
        activePage = await context.newPage();
        if (searchUrl) {
          await activePage.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
        }
      }
    }
    results.push(one);

    // Update the active page to whatever tab is still open after this supplier
    if (one.activePage && !one.activePage.isClosed()) {
      activePage = one.activePage;
    } else {
      const openPages = context.pages().filter(p => !p.isClosed());
      if (openPages.length) activePage = openPages[openPages.length - 1];
    }

    // Count as successful if message was sent (not skipped due to captcha/error)
    if (one.ok || one.chat?.ok || one.chat?.reason === 'message_sent') {
      successfulContacts++;
      log(`Contact ${successfulContacts}/${maxSuppliers} successful.`);
    } else {
      log(`Supplier skipped (${one.reason || one.chat?.reason || 'failed'}) — trying next…`);
    }

    for (const e of one.emails || []) {
      if (isSupplierEmail(e, loginEmail)) allEmails.add(e);
    }

    if (!one.emails?.length && enrichProfile && one.url?.startsWith('http')) {
      try {
        const enriched = await enrichProfile(one.url);
        if (enriched?.email) {
          allEmails.add(enriched.email);
          one.emails = [enriched.email];
          one.enriched = true;
          log('Enriched email: ' + enriched.email);
        }
      } catch (e) {
        log('Enrich failed: ' + e.message);
      }
    }

    const keepOpen = process.env.RPA_KEEP_BROWSER_OPEN !== '0';
    const isLast = successfulContacts >= maxSuppliers || i === listings.length - 1;
    if (!isLast && searchUrl) {
      // Navigate the SAME active tab back to search results (single-tab strategy)
      try {
        await activePage.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 90000 });
        await humanDelay(2000, 3500);
      } catch (_) {
        await activePage.goBack().catch(() => {});
        await humanDelay(2000, 3000);
      }
    } else if (isLast && keepOpen) {
      log('Last supplier chat left on screen — browser will stay open for review');
      await humanDelay(2000, 3000);
    }
  }

  activePage = recoverWorkPage(context, activePage, log);
  if (activePage) {
    await collapseToSingleTab(context, activePage, log);
  }

  return {
    ok: results.some((r) => r.ok) || allEmails.size > 0,
    suppliers: results,
    emails: [...allEmails],
    listingsTried: listings.length,
    rankingEnabled: rankingEnabled()
  };
}

/**
 * Returns true ONLY when the user explicitly asks for chat/quotation outreach.
 * A simple "open" or "search" command should only browse — not auto-send messages.
 */
function wantsFullSupplierOutreach(command) {
  const t = String(command || '').toLowerCase();

  // Keywords that alone are enough to trigger supplier chat/quotation workflow
  const CHAT_KEYWORDS = /\b(chat|quot(ation|e|ing)?|rfq|inquiry|inquir|get\s+price|contact\s+supplier|message\s+supplier|send\s+message|outreach)\b/i;

  // Extra keywords that need a supplier/platform target to trigger
  const SOFT_CONTACT = /\b(communicat|talk|message|contact)\b/i;
  const hasSupplierTarget =
    /\bsuppli(er|ers|y)?\b|\bsell(er|ers)?\b|\bvend(or|ors)?\b/i.test(t);
  const hasPlatformTarget = /\b(alibaba|indiamart|amazon)\b/i.test(t);

  return (
    CHAT_KEYWORDS.test(t) ||
    (SOFT_CONTACT.test(t) && (hasSupplierTarget || hasPlatformTarget)) ||
    /\b(full\s+)?(?:rpa\s+)?automation\b/i.test(t) ||
    /\bsend\s+(rfq|inquiry|quotation|message)\b/i.test(t)
  );
}

/** Follow-up AI reply: focus correct thread, then send (no duplicate skip). */
async function replyInSupplierChat(page, message, timeout, log, opts = {}) {
  const logFn = log || (() => {});
  let chatPage = page;
  await page.bringToFront().catch(() => {});
  await humanDelay(800, 1500);

  const session = await ensureAlibabaChatSession(page, logFn);
  if (!session.ok && session.reason === 'not_logged_in') {
    return { ok: false, reason: 'alibaba_login_required' };
  }

  if (opts.conv) {
    const focus = await focusWebliteThread(page, opts.conv, logFn);
    if (!focus.ok || !focus.verified) {
      return { ok: false, reason: focus.reason || 'weblite_thread_not_found' };
    }
    const verify = await verifyWebliteThread(page, opts.conv, logFn);
    if (!verify.ok) {
      return { ok: false, reason: 'wrong_weblite_thread', seen: verify.seen };
    }
  }

  let input = await findChatInput(chatPage);
  if (input) {
    logFn('Chat already open — sending on same tab');
  } else if (opts.conv) {
    logFn('Messenger mode — waiting for chat input in focused thread…');
    const context = page.context();
    for (let i = 0; i < 12; i++) {
      input = await findChatInput(chatPage);
      if (input) break;
      const found = await findChatInputAnywhere(context, logFn);
      if (found) {
        chatPage = found.page;
        input = found.input;
        break;
      }
      await humanDelay(1200, 1800);
    }
    if (!input) {
      return { ok: false, reason: 'messenger_input_not_found' };
    }
  } else {
    if (!(await ensureAlibabaUnblocked(page, logFn, { maxAttempts: 2 }))) {
      return { ok: false, reason: 'alibaba_captcha_block' };
    }

    logFn('Opening supplier chat for follow-up reply…');
    const context = page.context();
    const listingPage = page;
    const urlBefore = page.url();
    const newPagePromise = context.waitForEvent('page', { timeout: 8000 }).catch(() => null);
    const popupPromise = page.waitForEvent('popup', { timeout: 8000 }).catch(() => null);

    let opened = await clickFirstVisibleLabel(page, CHAT_OPEN_LABELS, timeout, logFn);
    if (!opened) {
      for (const re of [/chat now/i, /contact supplier/i, /send inquiry/i, /chat with supplier/i]) {
        try {
          const el = page.getByText(re).first();
          if (await el.isVisible({ timeout: 2000 }).catch(() => false)) {
            await humanClick(page, el, timeout);
            opened = true;
            logFn('Opened chat: ' + re.source);
            break;
          }
        } catch (_) {}
      }
    }
    if (!opened) {
      return { ok: false, reason: 'chat_button_not_found' };
    }

    await ensureAlibabaChatSession(page, logFn);
    await humanDelay(1500, 2500);
    const popup = await popupPromise;
    const newTab = popup || (await newPagePromise);
    if (newTab) {
      await newTab.waitForLoadState('domcontentloaded').catch(() => {});
      await newTab.waitForURL(/message|im\.|chat|inquiry/i, { timeout: 15000 }).catch(() => {});
      await humanDelay(2000, 3500);
      chatPage = newTab;
      if (process.env.RPA_CONV_MODE === '1' && chatPage !== listingPage) {
        await absorbNewTabIntoPage(listingPage, chatPage, logFn);
        chatPage = listingPage;
      } else if (chatPage !== listingPage && isAlibabaListingUrl(listingPage.url())) {
        logFn('Keeping chat tab only — closing listing tab');
        await listingPage.close().catch(() => {});
      }
    } else if (/message|chat|im\./i.test(page.url() || '') && page.url() !== urlBefore) {
      chatPage = page;
      await humanDelay(2000, 3000);
    } else {
      await humanDelay(2000, 3500);
    }

    await ensureAlibabaChatSession(chatPage, logFn);
    await chatPage.evaluate(() => window.scrollBy(0, 500)).catch(() => {});
    const found = await findChatInputAnywhere(context, logFn);
    if (found) {
      chatPage = found.page;
      input = found.input;
    } else {
      input = await findChatInput(chatPage);
      if (!input) {
        await humanDelay(2000, 3000);
        input = await findChatInput(chatPage);
      }
    }
  }

  if (!input) {
    logFn('No chat input — trying inquiry form');
    const fallback = await tryInquiryFormFallback(chatPage, message, timeout, logFn);
    return { ...fallback, chatPageUrl: chatPage.url() };
  }

  if (opts.conv) {
    const preVerify = await verifyWebliteThread(chatPage, opts.conv, logFn);
    if (!preVerify.ok) {
      return { ok: false, reason: 'wrong_weblite_thread_before_send', seen: preVerify.seen };
    }
  }

  if (await isMessageAlreadyInChat(chatPage, message, { conv: opts.conv, log: logFn })) {
    if (!opts.conv) {
      logFn('Skip send — same message already in chat');
      return { ok: true, reason: 'duplicate_message_skipped', chatPageUrl: chatPage.url() };
    }
    logFn('Message text found in verified thread — treating as already sent');
    return { ok: true, reason: 'duplicate_message_verified', chatPageUrl: chatPage.url() };
  }

  const sent = await sendMessageInOpenChat(chatPage, message, timeout, logFn);
  return { ...sent, chatPageUrl: chatPage.url() };
}

/** Open messenger on listing page when chat input is not visible (for watcher). */
async function ensureSupplierChatOpen(page, timeout, log) {
  const logFn = log || (() => {});
  await ensureAlibabaChatSession(page, logFn, { timeout: timeout || 12000 });
  if (await findChatInput(page)) return { ok: true, page };
  const context = page.context();
  const urlBefore = page.url();
  const newPagePromise = context.waitForEvent('page', { timeout: 8000 }).catch(() => null);
  const popupPromise = page.waitForEvent('popup', { timeout: 8000 }).catch(() => null);
  const opened = await clickFirstVisibleLabel(page, CHAT_OPEN_LABELS, timeout || 10000, logFn);
  if (!opened) return { ok: false, reason: 'chat_button_not_found', page };
  await humanDelay(1500, 2500);
  const popup = await popupPromise;
  const newTab = popup || (await newPagePromise);
  let chatPage = page;
  if (newTab) {
    await newTab.waitForLoadState('domcontentloaded').catch(() => {});
    await newTab.waitForURL(/message|im\.|chat|inquiry/i, { timeout: 15000 }).catch(() => {});
    await humanDelay(2000, 3000);
    chatPage = newTab;
    if (process.env.RPA_CONV_MODE === '1' && chatPage !== page) {
      await absorbNewTabIntoPage(page, chatPage, logFn);
      chatPage = page;
    } else if (chatPage !== page && isAlibabaListingUrl(page.url())) {
      await page.close().catch(() => {});
    }
  } else if (/message|chat|im\./i.test(page.url() || '') && page.url() !== urlBefore) {
    chatPage = page;
  }
  if (await findChatInput(chatPage)) return { ok: true, page: chatPage };
  return { ok: false, reason: 'chat_input_not_found', page: chatPage };
}

module.exports = {
  buildRfqChatMessage,
  sendMessageInOpenChat,
  replyInSupplierChat,
  findChatInput,
  ensureSupplierChatOpen,
  collectTopAlibabaListingUrls,
  openAlibabaChatAndSendMessage,
  scrapeAlibabaChatVisible,
  scrapeAlibabaChatFromPanel,
  scrapeWebliteMessenger,
  focusWebliteThread,
  verifyWebliteThread,
  getWebliteFrame,
  getMessengerContext,
  companyFocusTokens,
  listWebliteInboxThreads,
  scoreWebliteInboxRow,
  getWebliteActiveThreadIdentity,
  normalizeThreadKeyFromIdentity,
  ensureOutreachThreadFocused,
  pseudoConvForOutreach,
  processOneAlibabaSupplier,
  runTopSuppliersOutreach,
  wantsFullSupplierOutreach,
  extractEmailsFromText,
  isSupplierEmail
};
