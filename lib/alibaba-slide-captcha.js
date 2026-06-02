/**
 * Alibaba "Please slide to verify" — human-like drag automation (NC / baxia slider).
 * Set RPA_AUTO_SLIDE_CAPTCHA=0 to disable. Not 100% reliable (anti-bot may fail).
 */
const { humanDelay } = require('./playwright-stealth');

const SLIDE_HANDLE_SELECTORS = [
  '#nc_1_n1z',
  '[id^="nc_"][id$="_n1z"]',
  '.nc_iconfont.btn_ok',
  '.btn_slide',
  '.slidetounlock .handler',
  '[class*="slide-verify"] [class*="btn"]',
  '[class*="slider"] .handler'
];

const SLIDE_TRACK_SELECTORS = [
  '.nc_scale',
  '.nc-container .nc_scale',
  '.slidetounlock',
  '[class*="slide-verify"]',
  '[id^="nc_"]'
];

function autoSlideEnabled() {
  return process.env.RPA_AUTO_SLIDE_CAPTCHA !== '0';
}

async function isSlideCaptchaVisible(page) {
  const textHit = await page
    .locator('text=/unusual traffic|please slide to verify|slide to verify|drag the slider/i')
    .first()
    .isVisible({ timeout: 1200 })
    .catch(() => false);
  if (textHit) return true;

  const contexts = [page, ...page.frames()];
  for (const ctx of contexts) {
    for (const sel of SLIDE_HANDLE_SELECTORS) {
      const el = ctx.locator(sel).first();
      if (await el.isVisible({ timeout: 600 }).catch(() => false)) return true;
    }
  }
  return false;
}

async function findSliderPair(page) {
  const contexts = [page, ...page.frames()];
  for (const ctx of contexts) {
    for (const hSel of SLIDE_HANDLE_SELECTORS) {
      const handle = ctx.locator(hSel).first();
      if (!(await handle.isVisible({ timeout: 800 }).catch(() => false))) continue;

      let track = null;
      for (const tSel of SLIDE_TRACK_SELECTORS) {
        const t = ctx.locator(tSel).first();
        if (await t.isVisible({ timeout: 400 }).catch(() => false)) {
          track = t;
          break;
        }
      }
      if (!track) {
        const parent = handle.locator('xpath=ancestor::*[contains(@class,"nc") or contains(@class,"slide")]').first();
        if (await parent.isVisible({ timeout: 400 }).catch(() => false)) track = parent;
      }
      return { handle, track: track || handle, ctx };
    }
  }
  return null;
}

/** Drag slider left → right with stepped mouse movement. */
async function dragSliderHuman(page, pair, log) {
  const { handle, track } = pair;
  const hBox = await handle.boundingBox();
  if (!hBox) return false;

  let tBox = await track.boundingBox().catch(() => null);
  if (!tBox) tBox = hBox;

  const startX = hBox.x + hBox.width * 0.5;
  const startY = hBox.y + hBox.height * 0.5;
  const endX = tBox.x + tBox.width - hBox.width * 0.35;
  const distance = Math.max(endX - startX, 40);

  log(`Slide drag ~${Math.round(distance)}px`);

  await handle.scrollIntoViewIfNeeded().catch(() => {});
  await humanDelay(400, 900);
  await page.mouse.move(startX, startY, { steps: 4 });
  await humanDelay(150, 350);
  await page.mouse.down();
  await humanDelay(80, 200);

  const steps = 28 + Math.floor(Math.random() * 12);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    const x = startX + distance * ease + (Math.random() - 0.5) * 2;
    const y = startY + (Math.random() - 0.5) * 3;
    await page.mouse.move(x, y, { steps: 1 });
    await page.waitForTimeout(18 + Math.floor(Math.random() * 45));
  }

  await humanDelay(100, 250);
  await page.mouse.up();
  await humanDelay(2000, 3500);
  return true;
}

/**
 * Attempt automated slide verify (up to 3 tries).
 * @returns {{ ok: boolean, reason?: string, attempts: number }}
 */
async function trySolveAlibabaSlideCaptcha(page, log = console.log) {
  if (!autoSlideEnabled()) {
    return { ok: false, reason: 'disabled', attempts: 0 };
  }
  if (!(await isSlideCaptchaVisible(page))) {
    return { ok: true, reason: 'not_visible', attempts: 0 };
  }

  const logFn = typeof log === 'function' ? log : () => {};
  logFn('[captcha] Alibaba slide verify detected — auto-drag…');

  for (let attempt = 1; attempt <= 3; attempt++) {
    const pair = await findSliderPair(page);
    if (!pair) {
      logFn('[captcha] Slider handle not found (attempt ' + attempt + ')');
      await page.waitForTimeout(1500);
      continue;
    }

    await dragSliderHuman(page, pair, logFn);
    await page.waitForTimeout(1500);

    const still = await isSlideCaptchaVisible(page);
    if (!still) {
      logFn('[captcha] Slide verify passed (attempt ' + attempt + ')');
      return { ok: true, reason: 'solved', attempts: attempt };
    }

    logFn('[captcha] Slide retry ' + attempt + '/3');
    await humanDelay(800, 1500);
  }

  return { ok: false, reason: 'slide_failed', attempts: 3 };
}

module.exports = {
  autoSlideEnabled,
  isSlideCaptchaVisible,
  trySolveAlibabaSlideCaptcha,
  findSliderPair,
  dragSliderHuman
};
