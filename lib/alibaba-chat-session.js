/**
 * Alibaba messenger "Login Exception" — click Confirm to refresh chat session.
 */
const { humanDelay } = require('./playwright-stealth');

async function isVisibleInContexts(page, pattern) {
  const contexts = [page, ...page.frames()];
  for (const ctx of contexts) {
    try {
      const el = ctx.locator(pattern).first();
      if (await el.isVisible({ timeout: 800 }).catch(() => false)) return true;
    } catch (_) {}
  }
  return false;
}

async function detectAlibabaChatLoginException(page) {
  return (
    (await isVisibleInContexts(page, 'text=/login exception/i')) ||
    (await isVisibleInContexts(page, 'text=/change in the current login status/i')) ||
    (await isVisibleInContexts(page, 'text=/refresh the chat window/i'))
  );
}

async function clickConfirmViaDom(page, log) {
  const logFn = log || (() => {});
  try {
    const clicked = await page.evaluate(() => {
      function walk(root, out) {
        if (!root) return;
        const sel = root.querySelectorAll
          ? root.querySelectorAll('button, a, span, div[role="button"]')
          : [];
        for (const n of sel) {
          const t = (n.innerText || n.textContent || '').trim();
          if (/^confirm$/i.test(t)) out.push(n);
        }
        if (root.querySelectorAll) {
          root.querySelectorAll('*').forEach((el) => {
            if (el.shadowRoot) walk(el.shadowRoot, out);
          });
        }
      }
      const hits = [];
      walk(document, hits);
      for (const el of hits) {
        const r = el.getBoundingClientRect();
        if (r.width > 20 && r.height > 10 && r.top >= 0 && r.left >= 0) {
          el.click();
          return true;
        }
      }
      return false;
    });
    if (clicked) logFn('[chat-session] Clicked Confirm via DOM scan');
    return clicked;
  } catch (_) {
    return false;
  }
}

async function clickConfirmInContexts(page, timeout, log) {
  const logFn = log || (() => {});
  const contexts = [page, ...page.frames()];

  for (const ctx of contexts) {
    try {
      const btn = ctx.getByRole('button', { name: /^confirm$/i }).first();
      if (await btn.isVisible({ timeout: 1200 }).catch(() => false)) {
        await btn.click({ timeout: timeout || 10000, force: true });
        logFn('[chat-session] Clicked Confirm (role=button)');
        await humanDelay(2500, 4000);
        return true;
      }
    } catch (_) {}
    try {
      const btn = ctx.locator('button, a, span').filter({ hasText: /^confirm$/i }).first();
      if (await btn.isVisible({ timeout: 800 }).catch(() => false)) {
        await btn.click({ timeout: 8000, force: true });
        logFn('[chat-session] Clicked Confirm (text match)');
        await humanDelay(2500, 4000);
        return true;
      }
    } catch (_) {}
  }

  if (await clickConfirmViaDom(page, logFn)) {
    await humanDelay(2500, 4000);
    return true;
  }
  return false;
}

/**
 * Dismiss chat login exception popup only (does not run full site re-login).
 */
async function ensureAlibabaChatSession(page, log, opts = {}) {
  const logFn = log || (() => {});

  if (!(await detectAlibabaChatLoginException(page))) {
    return { ok: true };
  }

  logFn('[chat-session] Login Exception — clicking Confirm…');
  let clicked = await clickConfirmInContexts(page, opts.timeout || 12000, logFn);

  if (!clicked) {
    const box = await page
      .locator('text=/login exception/i')
      .first()
      .boundingBox()
      .catch(() => null);
    if (box) {
      await page.mouse.click(box.x + box.width * 0.85, box.y + box.height * 0.88);
      logFn('[chat-session] Clicked Confirm area (coordinate fallback)');
      clicked = true;
      await humanDelay(2500, 4000);
    }
  }

  if (await detectAlibabaChatLoginException(page)) {
    logFn('[chat-session] Reloading tab after login exception');
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
    await humanDelay(3000, 5000);
    if (await detectAlibabaChatLoginException(page)) {
      await clickConfirmInContexts(page, opts.timeout || 12000, logFn);
    }
  }

  const ok = !(await detectAlibabaChatLoginException(page));
  return { ok, reason: ok ? undefined : 'login_exception_manual_confirm' };
}

module.exports = {
  detectAlibabaChatLoginException,
  ensureAlibabaChatSession,
  clickConfirmInContexts,
  clickConfirmViaDom
};
