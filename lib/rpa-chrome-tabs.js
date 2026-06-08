/**
 * Chrome tab rules for queue RPA.
 * Default outreach uses a single working tab; set RPA_KEEP_ALL_TABS=1 to keep extras.
 */

function isAlibabaChatTabUrl(url) {
  return /message\.alibaba|im\.alibaba|onetalk\.alibaba|msg\.alibaba|\/message\//i.test(
    String(url || '')
  );
}

function isAlibabaListingTabUrl(url) {
  return /alibaba\.com.*\/(product-detail|offer|p-detail|product\/)/i.test(String(url || ''));
}

function isSupplierConversationTabUrl(url) {
  const u = String(url || '');
  if (!u || isJunkTabUrl(u) || isCaptchaBlockUrl(u)) return false;
  if (!/alibaba\.com/i.test(u)) return false;
  return isAlibabaChatTabUrl(u) || isAlibabaListingTabUrl(u);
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

/** Prior queue tasks — keep these open (search results). */
function isPreservedTaskTabUrl(url) {
  return /SearchText=|trade\/search|search\/page/i.test(String(url || ''));
}

/** Tabs opened by mistake during login/nav (not a real task result). */
function isSideEffectTabUrl(url) {
  const u = String(url || '').toLowerCase();
  return (
    /manufacturer|directory|rulechannel|seller\.alibaba|passport\.alibaba|login\.alibaba\.com/i.test(
      u
    ) && !isPreservedTaskTabUrl(u)
  );
}

/**
 * @param {import('playwright').BrowserContext} context
 * @param {import('playwright').Page} taskPage
 * @param {Function|{ log?: Function, preserveSupplierTabs?: boolean }} logOrOpts
 */
async function closeUnneededTabs(context, taskPage, logOrOpts) {
  const opts =
    typeof logOrOpts === 'object' && logOrOpts !== null && !logOrOpts.call
      ? logOrOpts
      : { log: logOrOpts };
  const logFn = typeof opts.log === 'function' ? opts.log : () => {};
  const preserveSupplierTabs = opts.preserveSupplierTabs !== false;
  let closed = 0;
  for (const p of [...context.pages()]) {
    if (p === taskPage) continue;
    const u = p.url() || '';
    if (preserveSupplierTabs && isSupplierConversationTabUrl(u)) continue;
    if (isPreservedTaskTabUrl(u)) continue;
    try {
      const { isRegisteredTabUrl } = require('./jarvis-tab-registry');
      if (isRegisteredTabUrl(u)) continue;
    } catch (_) {}
    if (isJunkTabUrl(u) || isCaptchaBlockUrl(u) || isSideEffectTabUrl(u)) {
      await p.close().catch(() => {});
      closed++;
    }
  }
  if (closed) logFn('Closed ' + closed + ' junk tab(s) — kept supplier + search tabs');
  if (taskPage) await taskPage.bringToFront().catch(() => {});
  return taskPage;
}

/** Close blank/captcha/junk only — keep every search + supplier tab open. */
async function closeJunkTabsOnly(context, frontPage, logOrOpts) {
  const logFn =
    typeof logOrOpts === 'function'
      ? logOrOpts
      : typeof logOrOpts?.log === 'function'
        ? logOrOpts.log
        : () => {};
  let isRegistered = () => false;
  try {
    isRegistered = require('./jarvis-tab-registry').isRegisteredTabUrl;
  } catch (_) {}
  let closed = 0;
  for (const p of [...context.pages()]) {
    const u = p.url() || '';
    if (isPreservedTaskTabUrl(u) || isSupplierConversationTabUrl(u) || isRegistered(u)) continue;
    if (isJunkTabUrl(u) || isCaptchaBlockUrl(u) || isSideEffectTabUrl(u)) {
      await p.close().catch(() => {});
      closed++;
    }
  }
  if (closed) logFn('Closed ' + closed + ' junk tab(s) — kept command search tabs');
  const front = recoverWorkPage(context, frontPage, logFn);
  if (front) await front.bringToFront().catch(() => {});
  return front;
}

/** Set Chrome tab title so each queue command is easy to find (sticky on Alibaba). */
async function labelJarvisTab(page, label) {
  if (!page || page.isClosed()) return;
  const text = String(label || 'task')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 72);
  await page
    .evaluate((t) => {
      const want = `[JARVIS] ${t}`;
      document.title = want;
      if (window.__jarvisTitleObs) return;
      const fix = () => {
        if (!document.title.startsWith('[JARVIS]')) document.title = want;
      };
      const titleEl = document.querySelector('title');
      if (titleEl) {
        window.__jarvisTitleObs = new MutationObserver(fix);
        window.__jarvisTitleObs.observe(titleEl, { childList: true, characterData: true, subtree: true });
      }
      setInterval(fix, 3000);
    }, text)
    .catch(() => {});
}

/** Extract SearchText= value from Alibaba search URL. */
function queryFromSearchUrl(url) {
  const m = String(url || '').match(/SearchText=([^&]+)/i);
  if (!m) return '';
  try {
    return decodeURIComponent(m[1].replace(/\+/g, ' ')).trim();
  } catch {
    return m[1].replace(/\+/g, ' ').trim();
  }
}

/** Close every tab except keepPage — only when RPA_FORCE_SINGLE_TAB=1. Otherwise keep queue search tabs. */
async function collapseToSingleTab(context, keepPage, logOrOpts) {
  if (process.env.RPA_FORCE_SINGLE_TAB !== '1') {
    return closeJunkTabsOnly(context, keepPage, logOrOpts);
  }
  if (process.env.RPA_KEEP_ALL_TABS === '1' || process.env.RPA_FROM_QUEUE === '1') {
    return closeJunkTabsOnly(context, keepPage, logOrOpts);
  }
  const logFn =
    typeof logOrOpts === 'function'
      ? logOrOpts
      : typeof logOrOpts?.log === 'function'
        ? logOrOpts.log
        : () => {};
  keepPage = recoverWorkPage(context, keepPage, logFn);
  if (!keepPage) return null;
  let closed = 0;
  for (const p of [...context.pages()]) {
    if (p === keepPage || p.isClosed()) continue;
    await p.close().catch(() => {});
    closed++;
  }
  if (closed) logFn('Single-tab mode — closed ' + closed + ' extra tab(s)');
  await keepPage.bringToFront().catch(() => {});
  return keepPage;
}

/** Return a live page — recover from context if the current one was closed. */
function recoverWorkPage(context, page, log) {
  const logFn = typeof log === 'function' ? log : () => {};
  if (page && !page.isClosed()) return page;
  const open = (context?.pages() || []).filter((p) => !p.isClosed());
  if (open.length) {
    const p = open[open.length - 1];
    logFn('Recovered working tab: ' + (p.url() || '').slice(0, 70));
    return p;
  }
  return null;
}

/** Navigate workPage to newTab URL, then close newTab (Alibaba "Chat now" popup). */
async function absorbNewTabIntoPage(workPage, newTab, log) {
  const logFn = log || (() => {});
  if (!newTab || newTab === workPage || workPage.isClosed()) return workPage;
  const chatUrl = newTab.url() || '';
  if (chatUrl && !/^about:blank/i.test(chatUrl)) {
    await workPage.goto(chatUrl, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  }
  await newTab.close().catch(() => {});
  logFn('Merged chat popup into working tab');
  return workPage;
}

module.exports = {
  isJunkTabUrl,
  isCaptchaBlockUrl,
  isPreservedTaskTabUrl,
  isSideEffectTabUrl,
  isSupplierConversationTabUrl,
  closeUnneededTabs,
  closeJunkTabsOnly,
  collapseToSingleTab,
  labelJarvisTab,
  queryFromSearchUrl,
  absorbNewTabIntoPage,
  recoverWorkPage
};
