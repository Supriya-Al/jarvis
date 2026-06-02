/**
 * Alibaba search → top suppliers → chat → collect emails → quotation (Playwright RPA).
 */
const { humanClick, humanFillVisible, humanDelay } = require('./playwright-stealth');
const { detectCaptchaOrBlock } = require('./website-login-rpa');
const { trySolveAlibabaSlideCaptcha } = require('./alibaba-slide-captcha');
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
  const c = String(company || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .slice(0, 80);
  const r = String(rep || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .slice(0, 60);
  if (r && c) return `${r}|${c}`;
  return r || c || '';
}

async function extractSupplierCompanyFromPage(page) {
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
      if (t.length > 2 && t.length < 120 && !/alibaba\.com/i.test(t)) return t;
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

async function isMessageAlreadyInChat(page, message) {
  const core = String(message || '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .slice(0, 50);
  if (!core) return false;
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

/** One send action: messenger Send button, Enter only if text still in box. */
async function clickMessengerSendOnce(page, input, timeout, log) {
  const tries = [
    () => page.locator('button').filter({ hasText: /^Send$/i }).last(),
    () => page.getByRole('button', { name: /^Send$/i }).last(),
    () => page.locator('[class*="send"] button, .send-btn, button.send').last()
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

async function scrapeAlibabaChatVisible(page) {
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

async function findChatInput(page) {
  const tries = [
    () => page.locator('textarea.send-textarea').first(),
    () => page.locator('textarea[placeholder*="Please enter your message" i]').first(),
    () => page.locator('textarea[placeholder*="Type" i]').first(),
    () => page.locator('textarea[placeholder*="message" i]').first(),
    () => page.locator('[class*="send"] textarea, [class*="im"] textarea').first(),
    () => page.locator('textarea[placeholder*="inquiry" i]').first(),
    // Alibaba Messenger specific
    () => page.locator('[class*="message-input"] textarea, [class*="chat-input"] textarea').first(),
    () => page.locator('[class*="InputArea"] textarea, [class*="input-area"] textarea').first(),
    () => page.locator('div[contenteditable="true"][class*="im"], div[contenteditable="true"][class*="chat"]').first(),
    () => page.locator('[contenteditable="true"]').first()
  ];
  for (const get of tries) {
    try {
      const el = get();
      if (await el.isVisible({ timeout: 2000 }).catch(() => false)) return el;
    } catch (_) {}
  }
  for (const frame of page.frames()) {
    for (const sel of ['textarea', '[contenteditable="true"]']) {
      try {
        const el = frame.locator(sel).first();
        if (await el.isVisible({ timeout: 1200 }).catch(() => false)) return el;
      } catch (_) {}
    }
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
  await resetChatPanelForNewListing(page, log);
  try {
    await page.goto(listingUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.bringToFront().catch(() => {});
  } catch (e) {
    log('Listing navigation failed: ' + e.message);
    return { ok: false, url: listingUrl, reason: 'nav_failed', emails: [] };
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
  const chatOpts = { messagedThreads: opts.messagedThreads, companyName };
  const chatResult = await openAlibabaChatAndSendMessage(page, message, timeout, log, chatOpts);
  // Use the active chat page (may be a new tab opened by Alibaba)
  const activeChatPage = chatOpts._activeChatPage || page;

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
  let supplierName = '';
  try {
    supplierName = (
      (await page.locator('text=/^Market Union|Co\\., Ltd\\.|Company/i').first().textContent().catch(() => '')) ||
      (await page.locator('[class*="company"]').first().textContent().catch(() => '')) ||
      ''
    ).trim().slice(0, 120);
  } catch (_) {}

  return {
    ok: chatResult.ok || emails.length > 0,
    url: activeChatPage.url(),
    listingUrl,
    rankMeta: opts.rankMeta || null,
    chat: chatResult,
    messageSent: message,
    chatSnippets: negotiation?.snippets || chatResult.chatSnippets || [],
    negotiation,
    quotationReceived: !!negotiation?.quotationReceived,
    quotation: negotiation?.quotation || chatResult.quotation || null,
    emails,
    supplierName: supplierName || (await page.title().catch(() => 'Supplier'))
  };
}

/**
 * Full outreach: top N listings → chat → collect emails.
 */
async function runTopSuppliersOutreach(page, context, opts = {}) {
  const log = opts.log || (() => {});
  const maxSuppliers = opts.maxSuppliers || parseInt(process.env.RPA_TOP_SUPPLIERS || '3', 10) || 3;
  const searchUrl = opts.searchUrl || page.url();
  const query = opts.query || 'suppliers';
  const intent = mergeBuyerIntent(opts.intent || {}, opts.command, query);
  const message = opts.message || buildRfqChatMessage(query, opts.command, intent);
  const loginEmail = opts.loginEmail || '';
  const enrichProfile = opts.enrichProfile;
  const results = [];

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

  for (let i = 0; i < listings.length; i++) {
    if (successfulContacts >= maxSuppliers) break; // goal reached

    const rankMeta = listingRows[i]?.rankMeta;
    if (rankMeta?.score != null) {
      log(
        `Rank #${rankMeta.rank}: score ${Number(rankMeta.score).toFixed(2)} | ` +
          `rating ${rankMeta.rating ?? 'n/a'} | reviews ${rankMeta.reviewCount ?? 'n/a'} | ` +
          `price ${rankMeta.priceUsd != null ? '$' + rankMeta.priceUsd : 'n/a'}`
      );
    }
    log(`\n── Supplier ${successfulContacts + 1} of ${maxSuppliers} (watch Chrome) ──`);
    const one = await processOneAlibabaSupplier(page, context, listings[i], {
      log,
      message,
      query,
      command: opts.command,
      intent,
      loginEmail,
      messagedThreads,
      rankMeta,
      timeout: opts.timeout || 10000
    });
    results.push(one);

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
    const isLast = i === listings.length - 1;
    if (i < listings.length - 1 && searchUrl) {
      try {
        await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 90000 });
        await humanDelay(2000, 3500);
      } catch (_) {
        await page.goBack().catch(() => {});
        await humanDelay(2000, 3000);
      }
    } else if (isLast && keepOpen) {
      log('Last supplier chat left on screen — browser will stay open for review');
      await humanDelay(2000, 3000);
    }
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

module.exports = {
  buildRfqChatMessage,
  sendMessageInOpenChat,
  collectTopAlibabaListingUrls,
  openAlibabaChatAndSendMessage,
  scrapeAlibabaChatVisible,
  processOneAlibabaSupplier,
  runTopSuppliersOutreach,
  wantsFullSupplierOutreach,
  extractEmailsFromText,
  isSupplierEmail
};
