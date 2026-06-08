/**
 * One Chrome tab for all supplier work — reuse open tabs, navigate in place.
 */
const { humanDelay } = require('./playwright-stealth');
const { closeJunkTabsOnly } = require('./rpa-chrome-tabs');

function pageHasWebliteFrame(page) {
  if (!page || page.isClosed()) return false;
  return (page.frames() || []).some((f) => /onetalk\.alibaba\.com\/message/i.test(f.url() || ''));
}

/** Any open tab that already embeds Alibaba Messenger (weblite iframe). */
function findPageWithWebliteMessenger(context) {
  for (const p of context.pages()) {
    if (!p.isClosed() && pageHasWebliteFrame(p)) return p;
  }
  return null;
}

/** Full Alibaba Messenger tab (message.alibaba.com) or embedded weblite iframe. */
function findPageWithAlibabaMessenger(context) {
  for (const p of context.pages()) {
    if (p.isClosed()) continue;
    const url = p.url() || '';
    if (/message\.alibaba\.com\/message/i.test(url)) return p;
  }
  return findPageWithWebliteMessenger(context);
}

const MESSENGER_HOME = 'https://message.alibaba.com/message/messenger.htm';

async function ensureAlibabaMessengerPage(context, log) {
  const logFn = log || (() => {});

  for (const p of context.pages()) {
    if (p.isClosed()) continue;
    const url = p.url() || '';
    if (/message\.alibaba\.com\/message/i.test(url)) {
      await p.bringToFront().catch(() => {});
      logFn('Using dedicated Alibaba Messenger tab');
      return p;
    }
  }

  logFn('Opening dedicated Messenger tab (does not touch outreach/search tabs)');
  let page;
  try {
    page = await context.newPage();
  } catch (e) {
    logFn('Could not open Messenger tab:', e.message);
    throw e;
  }
  await page.goto(MESSENGER_HOME, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await humanDelay(2500, 4000);
  await page.bringToFront().catch(() => {});
  return page;
}

function isMessengerTabUrl(url) {
  return /message\.alibaba\.com\/message/i.test(String(url || ''));
}

/** Keep one Alibaba Messenger inbox tab — close duplicate messenger tabs. */
async function closeDuplicateMessengerTabs(context, keepPage, log) {
  const logFn = log || (() => {});
  let closed = 0;
  for (const p of [...context.pages()]) {
    if (p === keepPage || p.isClosed()) continue;
    const u = p.url() || '';
    if (!isMessengerTabUrl(u) && !pageHasWebliteFrame(p)) continue;
    await p.close().catch(() => {});
    closed++;
  }
  if (closed) logFn('Closed ' + closed + ' duplicate Messenger tab(s) — one inbox only');
}

/**
 * Supplier-reply queue task: reuse the single shared Messenger tab (do not open a new tab per task).
 */
async function openDedicatedReplyTabForConversation(context, conv, opts = {}) {
  const logFn = opts.log || (() => {});
  const product =
    opts.product ||
    conv.progress?.campaignProduct ||
    conv.product ||
    'product';
  const label = `reply: ${conv.supplier_name || 'Supplier'} · ${product}`;
  logFn('Reply task — ' + label + ' (shared Messenger tab)');
  const page = await ensureAlibabaMessengerPage(context, logFn);
  await closeDuplicateMessengerTabs(context, page, logFn);
  try {
    const { labelJarvisTab } = require('./rpa-chrome-tabs');
    await labelJarvisTab(page, label);
  } catch (_) {}
  await page.bringToFront().catch(() => {});
  return { page, mode: 'messenger', label, dedicated: true };
}

/**
 * Page for conversation watcher — shared Messenger inbox (all threads visible).
 * Queue supplier replies use a dedicated tab per task when opts.dedicated or RPA_SUPPLIER_REPLY_QUEUE=1.
 */
async function getWatchPageForConversation(context, conv, logOrOpts) {
  const logFn = typeof logOrOpts === 'function' ? logOrOpts : logOrOpts?.log || (() => {});
  const dedicated =
    logOrOpts?.dedicated === true || process.env.RPA_SUPPLIER_REPLY_QUEUE === '1';
  if (dedicated) {
    return openDedicatedReplyTabForConversation(context, conv, {
      log: logFn,
      product: logOrOpts?.product
    });
  }
  const page = await ensureAlibabaMessengerPage(context, logFn);
  logFn('Watch via Alibaba Messenger inbox');
  return { page, mode: 'messenger' };
}

function isJunkTabUrl(url) {
  const u = (url || '').trim().toLowerCase();
  if (!u || /^about:blank/.test(u)) return true;
  if (/^chrome:\/\//.test(u) || /^edge:\/\//.test(u)) return true;
  if (/^https?:\/\/(www\.)?google\.com\/?(\?|$)/.test(u)) return true;
  return false;
}

function isCaptchaBlockUrl(url) {
  const u = String(url || '').toLowerCase();
  return /punish|captcha|_____tmd_____|slide/i.test(u);
}

function stripUrl(url) {
  try {
    const u = new URL(url);
    u.hash = '';
    return (u.origin + u.pathname).toLowerCase();
  } catch (_) {
    return String(url || '')
      .split('#')[0]
      .split('?')[0]
      .toLowerCase();
  }
}

function extractListingId(url) {
  const m = String(url || '').match(/(\d{10,})/);
  return m ? m[1] : null;
}

function isAlibabaChatUrl(url) {
  return /message\.alibaba|im\.alibaba|onetalk\.alibaba|msg\.alibaba|\/message\//i.test(
    String(url || '')
  );
}

function isAlibabaListingUrl(url) {
  return /alibaba\.com.*\/(product-detail|offer|p-detail|product\/)/i.test(String(url || ''));
}

function isSupplierConversationTabUrl(url) {
  const u = String(url || '');
  if (!u || isJunkTabUrl(u) || isCaptchaBlockUrl(u)) return false;
  if (!/alibaba\.com/i.test(u)) return false;
  return isAlibabaChatUrl(u) || isAlibabaListingUrl(u);
}

function urlsMatchSupplier(a, b) {
  if (!a || !b) return false;
  if (stripUrl(a) === stripUrl(b)) return true;
  const idA = extractListingId(a);
  const idB = extractListingId(b);
  return !!(idA && idB && idA === idB);
}

function getConversationTargetUrls(conv) {
  const progress = conv.progress || {};
  return [...new Set([conv.chat_url, conv.listing_url, progress.supplierTabUrl].filter(Boolean))];
}

/**
 * Find an open tab for this supplier (chat URL preferred over listing).
 */
function findSupplierTab(context, conv) {
  const targets = getConversationTargetUrls(conv);
  if (!targets.length) return null;

  const pages = context.pages().filter((p) => !p.isClosed());
  let chatTab = null;
  let listingTab = null;

  for (const p of pages) {
    const u = p.url() || '';
    if (!isSupplierConversationTabUrl(u)) continue;
    for (const t of targets) {
      if (!urlsMatchSupplier(u, t)) continue;
      if (isAlibabaChatUrl(u)) chatTab = p;
      else listingTab = p;
    }
  }
  return chatTab || listingTab || null;
}

/**
 * Close duplicate tabs for the same supplier; keep preferredPage.
 */
async function closeDuplicateSupplierTabs(context, conv, keepPage, log) {
  const logFn = log || (() => {});
  const targets = getConversationTargetUrls(conv);
  let closed = 0;
  for (const p of [...context.pages()]) {
    if (p === keepPage || p.isClosed()) continue;
    const u = p.url() || '';
    if (!targets.some((t) => urlsMatchSupplier(u, t))) continue;
    await p.close().catch(() => {});
    closed++;
  }
  if (closed) logFn('Closed ' + closed + ' duplicate tab(s) for ' + (conv.supplier_name || 'supplier'));
}

/**
 * Reuse supplier tab or open exactly one new tab for this conversation.
 */
async function getOrOpenSupplierTab(context, conv, opts = {}) {
  const logFn = opts.log || (() => {});
  const targets = getConversationTargetUrls(conv);
  const targetUrl = conv.chat_url || conv.listing_url;
  if (!targetUrl) {
    throw new Error('no_supplier_url');
  }

  let page = findSupplierTab(context, conv);
  if (page && !page.isClosed()) {
    logFn('Reusing supplier tab: ' + (page.url() || '').slice(0, 75));
    if (page.url() !== targetUrl && !urlsMatchSupplier(page.url(), targetUrl)) {
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
      await humanDelay(2000, 3500);
    }
    await page.bringToFront().catch(() => {});
    await closeDuplicateSupplierTabs(context, conv, page, logFn);
    return { page, reused: true };
  }

  const openPages = context.pages().filter((p) => !p.isClosed());
  page =
    openPages.find((p) => isAlibabaChatUrl(p.url() || '')) ||
    openPages.find((p) => /alibaba\.com/i.test(p.url() || '')) ||
    openPages[0];
  if (!page) {
    page = await context.newPage();
    logFn('Opening supplier tab: ' + targetUrl.slice(0, 75));
  } else {
    logFn('Single-tab mode — navigating existing tab to supplier');
  }
  await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await humanDelay(2000, 3500);
  page = await closeJunkTabsOnly(context, page, logFn);
  await closeDuplicateSupplierTabs(context, conv, page, logFn);
  return { page, reused: false };
}

/** Persist canonical tab URL on the conversation (chat URL wins). */
function pickCanonicalTabUrl(pageUrl, conv) {
  if (isAlibabaChatUrl(pageUrl)) return pageUrl;
  if (conv.chat_url && isAlibabaChatUrl(conv.chat_url)) return conv.chat_url;
  return pageUrl || conv.chat_url || conv.listing_url || '';
}

module.exports = {
  stripUrl,
  isAlibabaChatUrl,
  isAlibabaListingUrl,
  isSupplierConversationTabUrl,
  urlsMatchSupplier,
  getConversationTargetUrls,
  findSupplierTab,
  getOrOpenSupplierTab,
  getWatchPageForConversation,
  openDedicatedReplyTabForConversation,
  findPageWithWebliteMessenger,
  findPageWithAlibabaMessenger,
  ensureAlibabaMessengerPage,
  pageHasWebliteFrame,
  closeDuplicateSupplierTabs,
  closeDuplicateMessengerTabs,
  isMessengerTabUrl,
  pickCanonicalTabUrl
};
