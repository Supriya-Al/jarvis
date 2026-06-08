/**
 * Recover from Alibaba "unusual traffic" / slide captcha during RPA.
 */
const { humanDelay, warmHomepageBehavior } = require('./playwright-stealth');
const { detectCaptchaOrBlock } = require('./website-login-rpa');
const { trySolveAlibabaSlideCaptcha } = require('./alibaba-slide-captcha');

const ALIBABA_HOME = 'https://www.alibaba.com/';

async function ensureAlibabaUnblocked(page, log, opts = {}) {
  const logFn = log || (() => {});
  const maxAttempts = opts.maxAttempts || 3;

  for (let i = 0; i < maxAttempts; i++) {
    if (!(await detectCaptchaOrBlock(page))) return true;

    logFn('[captcha] Alibaba block detected — auto slide verify (' + (i + 1) + '/' + maxAttempts + ')');
    const slide = await trySolveAlibabaSlideCaptcha(page, logFn);
    await humanDelay(2000, 4000);

    if (slide.ok && !(await detectCaptchaOrBlock(page))) {
      logFn('[captcha] Block cleared');
      return true;
    }

    if (opts.warmHomeOnFail && i === 0) {
      logFn('[captcha] Warm-up on homepage, then retry…');
      await page.goto(ALIBABA_HOME, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
      await warmHomepageBehavior(page);
      await humanDelay(3000, 5000);
      if (opts.retryUrl) {
        await page.goto(opts.retryUrl, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
        await humanDelay(2500, 4000);
      }
    }
  }

  return !(await detectCaptchaOrBlock(page));
}

module.exports = { ensureAlibabaUnblocked, ALIBABA_HOME };
