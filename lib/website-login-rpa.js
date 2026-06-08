/**
 * Universal website sign-in / register RPA steps (Playwright + UiPath hints).
 * Works across B2B and e-commerce sites — not Alibaba-only.
 */

const { humanClick, humanFill, humanDelay } = require('./playwright-stealth');
const { trySolveAlibabaSlideCaptcha, isSlideCaptchaVisible } = require('./alibaba-slide-captcha');
const {
  isSiteRegistered,
  markSiteRegistered,
  loadSiteState
} = require('./rpa-account-state');

const SIGN_IN_LABELS = [
  'Sign in',
  'Log in',
  'Login',
  'Sign In',
  'Log In',
  'My Account',
  'Account'
];

const REGISTER_LABELS = [
  'Sign up',
  'Sign Up',
  'Register',
  'Create account',
  'Create Account',
  'Join free',
  'Join now',
  'Join Free',
  'Create your account',
  'New account'
];

const REGISTER_SUBMIT_LABELS = [
  'Register',
  'Sign up',
  'Sign Up',
  'Create account',
  'Create Account',
  'Join',
  'Join now',
  'Submit',
  'Agree and register',
  'Create your account'
];

const FIRST_NAME_SELECTORS = [
  'input[name="firstName"]',
  'input[name="first_name"]',
  'input[name*="first" i][name*="name" i]',
  'input[id*="first" i][id*="name" i]',
  'input[placeholder*="first name" i]',
  'input[placeholder*="First name" i]',
  'input[aria-label*="first name" i]',
  'input[autocomplete="given-name"]'
];

const LAST_NAME_SELECTORS = [
  'input[name="lastName"]',
  'input[name="last_name"]',
  'input[name*="last" i][name*="name" i]',
  'input[id*="last" i][id*="name" i]',
  'input[placeholder*="last name" i]',
  'input[placeholder*="Last name" i]',
  'input[aria-label*="last name" i]',
  'input[autocomplete="family-name"]'
];

const FULL_NAME_SELECTORS = [
  'input[name*="fullname" i]',
  'input[name="name"]:not([name*="email" i])',
  'input[placeholder*="full name" i]',
  'input[autocomplete="name"]'
];

const EMAIL_CONTINUE_LABELS = [
  'Continue with email',
  'Sign in with email',
  'Email',
  'Use email',
  'Continue with Email'
];

const SUBMIT_LABELS = [
  'Sign in',
  'Log in',
  'Login',
  'Submit',
  'Continue',
  'Next',
  'Sign In',
  'Verify'
];

const COOKIE_LABELS = ['Accept', 'Accept all', 'I agree', 'Got it', 'Allow all', 'OK'];

/** Never click OAuth — "Continue" alone would match "Continue with Google". */
const SOCIAL_LOGIN_PATTERN = /google|facebook|linkedin|apple|twitter|wechat|oauth/i;

const EMAIL_SELECTORS = [
  'input[type="email"]',
  'input[name="email"]',
  'input[name*="email" i]',
  'input[id*="email" i]',
  'input[placeholder*="email" i]',
  'input[autocomplete="email"]',
  'input[autocomplete="username"]'
];

const MOBILE_SELECTORS = [
  'input[type="tel"]',
  'input[name*="mobile" i]',
  'input[name*="phone" i]',
  'input[placeholder*="mobile" i]',
  'input[placeholder*="phone" i]',
  'input[autocomplete="tel"]'
];

const PASSWORD_SELECTORS = [
  'input[type="password"]',
  'input[name*="password" i]',
  'input[id*="password" i]',
  'input[placeholder*="password" i]',
  'input[autocomplete="current-password"]',
  'input[autocomplete="new-password"]',
  'input[data-testid*="password" i]',
  'input[aria-label*="password" i]'
];

const PASSWORD_REVEAL_LABELS = [
  'Next',
  'Continue',
  'Sign in with password',
  'Sign in with Password',
  'Use password',
  'Password',
  'Sign in with Email',
  'Continue with email'
];

/** Per-site extra clicks before email (optional). */
const SITE_LOGIN_URLS = {
  alibaba: 'https://login.alibaba.com/newlogin/icbuLogin.htm',
  indiamart: 'https://www.indiamart.com/login/',
  'made-in-china': 'https://login.made-in-china.com/sign-in/',
  amazon: 'https://www.amazon.in/ap/signin',
  flipkart: 'https://www.flipkart.com/account/login',
  ebay: 'https://signin.ebay.com/signin/',
  generic: null
};

/** Register URLs when different from login (optional). */
const SITE_REGISTER_URLS = {
  alibaba:
    'https://login.alibaba.com/reg/union_reg.htm?_regfrom=ICBU_UNION_REG&_lang=en_US',
  indiamart: 'https://www.indiamart.com/registration/',
  'made-in-china': 'https://login.made-in-china.com/sign-up/',
  amazon: 'https://www.amazon.in/ap/register',
  flipkart: 'https://www.flipkart.com/account/signup',
  ebay: 'https://signup.ebay.com/pa/crte',
  generic: null
};

const ALIBABA_PASSWORD_LOGIN_LABELS = [
  'Other ways to sign in',
  'Sign in with a password',
  'Sign in with password',
  'Use password',
  'Password',
  'Continue with email',
  'Sign in with Email'
];

const SITE_LOGIN_EXTRAS = {
  alibaba: ALIBABA_PASSWORD_LOGIN_LABELS,
  indiamart: ['Sign In', 'Buyer Login', 'Continue with Email'],
  'made-in-china': ['Sign In', 'Email'],
  amazon: ['Sign in', 'Hello, sign in', 'Continue'],
  flipkart: ['Login', 'Email'],
  ebay: ['Sign in', 'Continue to sign in'],
  generic: []
};

/** Real-time credentials from voice (no .env merge when active). */
let _credentialOverride = null;
let _voiceOnlyMode = process.env.RPA_VOICE_ONLY === '1';

function setCredentialOverride(creds) {
  _credentialOverride = creds && typeof creds === 'object' ? creds : null;
  if (_credentialOverride?.email || _credentialOverride?.password) {
    if (process.env.RPA_VOICE_ONLY !== '0') _voiceOnlyMode = true;
  }
}

function clearCredentialOverride() {
  _credentialOverride = null;
  _voiceOnlyMode = process.env.RPA_VOICE_ONLY === '1';
}

function setVoiceOnlyMode(on) {
  _voiceOnlyMode = !!on;
}

function isVoiceOnlyMode() {
  return _voiceOnlyMode;
}

function buildCredsFromSource(src) {
  const email = (src.email || '').trim();
  const password = (src.password || '').trim();
  const firstName = (src.firstName || '').trim();
  const lastName = (src.lastName || '').trim();
  const displayName =
    [firstName, lastName].filter(Boolean).join(' ') ||
    (email.includes('@') ? email.split('@')[0].replace(/[._]/g, ' ') : 'Jarvis User');
  return {
    email,
    password,
    firstName: firstName || displayName.split(/\s+/)[0] || 'User',
    lastName: lastName || displayName.split(/\s+/).slice(1).join(' ') || 'Account',
    displayName,
    fromVoice: !!src.fromVoice
  };
}

function getLoginCredentials() {
  if (_credentialOverride) {
    return buildCredsFromSource({ ..._credentialOverride, fromVoice: true });
  }
  if (_voiceOnlyMode) {
    return buildCredsFromSource({ fromVoice: true });
  }
  return buildCredsFromSource({
    email: process.env.RPA_LOGIN_EMAIL || process.env.RFQ_SMTP_USER,
    password: process.env.RPA_LOGIN_PASSWORD,
    firstName: process.env.RPA_LOGIN_FIRST_NAME,
    lastName: process.env.RPA_LOGIN_LAST_NAME,
    fromVoice: false
  });
}

async function fillByPlaceholderOrLabel(page, pattern, value, timeout) {
  const locators = [
    () => page.getByPlaceholder(pattern).first(),
    () => page.getByLabel(pattern).first(),
    () => page.getByRole('textbox', { name: pattern }).first()
  ];
  for (const getLoc of locators) {
    try {
      const loc = getLoc();
      if (await loc.isVisible({ timeout: 2000 }).catch(() => false)) {
        return humanFill(page, loc, value, timeout);
      }
    } catch (_) {}
  }
  return false;
}

async function fillRegistrationNames(page, creds, timeout) {
  let filled = 0;

  if (await fillByPlaceholderOrLabel(page, /first\s*name/i, creds.firstName, timeout)) filled++;
  if (await fillByPlaceholderOrLabel(page, /last\s*name/i, creds.lastName, timeout)) filled++;

  if (
    (await fillFirstVisible(page, FIRST_NAME_SELECTORS, creds.firstName, timeout)) ||
    (await fillInAllFrames(page, FIRST_NAME_SELECTORS, creds.firstName, timeout))
  ) {
    filled++;
  }
  if (
    (await fillFirstVisible(page, LAST_NAME_SELECTORS, creds.lastName, timeout)) ||
    (await fillInAllFrames(page, LAST_NAME_SELECTORS, creds.lastName, timeout))
  ) {
    filled++;
  }
  if (filled < 2) {
    const full =
      (await fillFirstVisible(page, FULL_NAME_SELECTORS, creds.displayName, timeout)) ||
      (await fillInAllFrames(page, FULL_NAME_SELECTORS, creds.displayName, timeout));
    if (full) filled++;
  }
  return filled > 0;
}

/** Alibaba "Set up your account" (first name, last name, password, Confirm). */
async function completeSetupAccountIfPresent(page, opts = {}) {
  const creds = getLoginCredentials();
  const timeout = opts.timeout || 10000;
  const log = opts.log || ((m) => console.log('[setup-account]', m));

  const isSetup = await page
    .getByText(/set up your account/i)
    .first()
    .isVisible({ timeout: 2500 })
    .catch(() => false);
  if (!isSetup) return { ok: false, skipped: true };

  log(`Filling first="${creds.firstName}" last="${creds.lastName}"`);

  await fillByPlaceholderOrLabel(page, /first\s*name/i, creds.firstName, timeout);
  await humanDelay(400, 800);
  await fillByPlaceholderOrLabel(page, /last\s*name/i, creds.lastName, timeout);
  await fillRegistrationNames(page, creds, timeout);

  try {
    const passField = page.getByPlaceholder(/create a password|password/i).first();
    if (await passField.isVisible({ timeout: 1500 }).catch(() => false)) {
      const v = await passField.inputValue().catch(() => '');
      if (!v || v.length < 4) {
        await humanFill(page, passField, creds.password, timeout);
        log('Setup password filled');
      }
    }
  } catch (_) {}

  await humanDelay(600, 1200);
  await clickFirstVisibleText(page, ['Confirm'], timeout, { exact: true, excludeSocial: true });
  await humanDelay(2500, 4000);
  log('Clicked Confirm on setup account');
  return { ok: true, firstName: creds.firstName, lastName: creds.lastName };
}

function persistRegistration(siteId, email, log) {
  markSiteRegistered(siteId, email);
  log(`Saved one-time registration for ${siteId} — future runs use login/session only`);
}

/**
 * Voice-driven auth: register (new user) | login (existing) | auto (saved state).
 * CAPTCHA / OTP still need you (--pause) on first login.
 */
async function autoLoginOrRegisterPlaywright(page, opts = {}) {
  const siteId = opts.siteId || 'generic';
  const creds = getLoginCredentials();
  const authMode = opts.authMode || 'auto';
  const log = (msg) => console.log(`[auth/${siteId}]`, msg);
  const registered = isSiteRegistered(siteId);
  const saved = loadSiteState(siteId);

  log(`Auth mode from voice: ${authMode}${authMode === 'auto' && registered ? ' (saved: registered)' : ''}`);

  if (await detectLoggedIn(page)) {
    log('Already signed in (saved Chrome session)');
    if (!registered) persistRegistration(siteId, creds.email, log);
    return { ok: true, action: 'already_logged_in', url: page.url(), authMode };
  }

  if (authMode === 'login') {
    log('Existing user — login only (skip registration)');
    let result = await siteLoginOnly(page, siteId, creds, opts.timeout || 10000, log);
    const setup = await completeSetupAccountIfPresent(page, { timeout: opts.timeout, log });
    if (setup.ok) {
      if (!registered) persistRegistration(siteId, creds.email, log);
      return {
        ok: true,
        setupAccount: true,
        action: 'setup_account',
        url: page.url(),
        authMode: 'login',
        mode: 'login_only'
      };
    }
    if (result.ok || result.reason === 'captcha_required') {
      if (result.ok && !registered) persistRegistration(siteId, creds.email, log);
      return { ...result, action: result.action || 'login', authMode: 'login', mode: 'login_only' };
    }
    if (await detectLoggedIn(page)) {
      if (!registered) persistRegistration(siteId, creds.email, log);
      return { ok: true, action: 'session_restored', url: page.url(), authMode: 'login', mode: 'login_only' };
    }
    return { ...result, authMode: 'login', mode: 'login_only' };
  }

  if (authMode === 'signup' || authMode === 'register') {
    log('New user — RPA will create account and log in automatically');
    const regLog = (msg) => console.log(`[register/${siteId}]`, msg);

    if (opts.deferLoginAfterRegister) {
      let reg =
        siteId === 'alibaba'
          ? await alibabaIcbuRegister(page, creds, opts.timeout || 12000, regLog)
          : await autoRegisterPlaywright(page, opts);
      return {
        ok: reg.ok,
        partial: !reg.ok,
        needsPause: !reg.ok || reg.needsPause,
        reason: reg.reason || 'register_pending',
        authMode: 'signup',
        mode: 'new_user',
        message: reg.message
      };
    }

    const result = await siteNewUserRegisterAndLogin(
      page,
      siteId,
      creds,
      opts.timeout || 12000,
      regLog
    );

    if (result.ok) persistRegistration(siteId, creds.email, log);
    return { ...result, authMode: 'signup', mode: 'new_user' };
  }

  if (registered) {
    log(`Account registered on ${saved?.registeredAt || 'prior run'} — automatic login only`);
    let result;
    try {
      result = await autoSignInPlaywright(page, { ...opts, allowRegister: false });
    } catch (e) {
      log('Login error (recovering): ' + e.message);
      result = { ok: false, reason: 'login_exception', message: e.message };
    }
    const setup = await completeSetupAccountIfPresent(page, { timeout: opts.timeout, log });
    if (setup.ok) {
      result = { ok: true, setupAccount: true, action: 'setup_account', url: page.url() };
    }
    if (result.ok || result.reason === 'captcha_required') {
      return { ...result, action: result.action || 'login', mode: 'returning' };
    }
    if (await detectLoggedIn(page)) {
      return { ok: true, action: 'session_restored', url: page.url(), mode: 'returning' };
    }
    return { ...result, mode: 'returning' };
  }

  log('First time on this site — register once (then stored for automatic login)');
  let reg = await autoRegisterPlaywright(page, opts);
  if (reg.ok) {
    persistRegistration(siteId, creds.email, log);
    return { ...reg, action: 'register', mode: 'first_time' };
  }

  let result = await autoSignInPlaywright(page, { ...opts, allowRegister: false });
  let setup = await completeSetupAccountIfPresent(page, { timeout: opts.timeout, log });
  if (setup.ok) {
    persistRegistration(siteId, creds.email, log);
    return {
      ok: true,
      setupAccount: true,
      action: 'setup_account',
      url: page.url(),
      mode: 'first_time'
    };
  }

  if (result.ok) {
    persistRegistration(siteId, creds.email, log);
    return { ...result, action: 'login', mode: 'first_time' };
  }
  if (result.reason === 'captcha_required' || result.reason === 'captcha_or_block') {
    return { ...result, mode: 'first_time', hint: 'Complete CAPTCHA/setup, press Enter — registration will be saved' };
  }

  if (await detectAccountExistsOnPage(page)) {
    log('Account exists — login and save state');
    result = await autoSignInPlaywright(page, { ...opts, allowRegister: false });
    setup = await completeSetupAccountIfPresent(page, { timeout: opts.timeout, log });
    if (result.ok || setup.ok) persistRegistration(siteId, creds.email, log);
    return { ...result, action: 'login_existing_account', mode: 'first_time' };
  }

  if (reg.reason === 'email_verification' || reg.reason === 'captcha_required') {
    return { ...reg, mode: 'first_time' };
  }

  return { ...result, registerAttempt: reg.reason || 'register_failed', mode: 'first_time' };
}

/**
 * Playwright: register new account using RPA_LOGIN_EMAIL / RPA_LOGIN_PASSWORD.
 */
async function autoRegisterPlaywright(page, opts = {}) {
  const creds = getLoginCredentials();
  const { email, password } = creds;
  const siteId = opts.siteId || 'generic';
  const timeout = opts.timeout || 8000;

  if (!email || !password) {
    return { ok: false, reason: 'missing_credentials' };
  }

  const log = (msg) => console.log(`[register/${siteId}]`, msg);

  await dismissCookiesPlaywright(page, timeout);

  if (siteId === 'alibaba') {
    return alibabaIcbuRegister(page, creds, timeout, log);
  }

  const regUrl = SITE_REGISTER_URLS[siteId];
  if (regUrl) {
    try {
      await page.goto(regUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(2000);
      log('Opened register URL');
    } catch (e) {
      log('Register URL failed: ' + e.message);
    }
  }

  await clickFirstVisibleText(page, REGISTER_LABELS, timeout, { excludeSocial: true });
  await page.waitForTimeout(1500);

  if (await detectAccountExistsOnPage(page)) {
    return { ok: false, reason: 'account_exists' };
  }

  await fillRegistrationNames(page, creds, timeout);
  log(`Name: ${creds.firstName} ${creds.lastName}`);

  const emailOk =
    (await fillFirstVisible(page, EMAIL_SELECTORS, email, timeout)) ||
    (await fillInAllFrames(page, EMAIL_SELECTORS, email, timeout));
  if (!emailOk) {
    return { ok: false, reason: 'register_email_not_found' };
  }
  log('Register email entered');

  await fillAllPasswordFields(page, password, timeout);
  await acceptTermsIfPresent(page);
  await clickAlibabaRetryIfNeeded(page);

  await clickFirstVisibleText(page, REGISTER_SUBMIT_LABELS, timeout, { excludeSocial: true });
  await clickInAllFrames(page, 'Register', timeout, { excludeSocial: true });
  await page.waitForTimeout(5000);

  if (await detectEmailVerification(page)) {
    return {
      ok: false,
      reason: 'email_verification',
      partial: true,
      needsPause: true,
      message: 'Confirm the verification email in your inbox, then press Enter (--pause).'
    };
  }
  if (await detectCaptchaOrBlock(page)) {
    return { ok: false, reason: 'captcha_required', partial: true, needsPause: true };
  }
  if (await detectLoggedIn(page)) {
    log('Registration appears successful');
    return { ok: true, url: page.url(), registered: true };
  }
  if (await detectAccountExistsOnPage(page)) {
    return { ok: false, reason: 'account_exists' };
  }

  return { ok: false, reason: 'register_submit_unknown', partial: true };
}

async function detectAlibabaOtpMode(page) {
  const sendCode = await page
    .getByRole('button', { name: /^Send code$/i })
    .isVisible({ timeout: 1200 })
    .catch(() => false);
  const hasPass = await hasPasswordField(page);
  return sendCode && !hasPass;
}

async function detectAlibabaSlideCaptcha(page) {
  const sliderUi = page.locator(
    '#nc_1_n1z, .nc_scale, .nc-container, [class*="slider-verify"], [class*="slide-verify"], [id^="nc_"]'
  );
  if (await sliderUi.first().isVisible({ timeout: 800 }).catch(() => false)) return true;
  // Do not match signup legal copy ("By sliding to Continue with or Create My Account").
  return page
    .locator('text=/slide to verify|drag the slider|complete the security|security verification/i')
    .first()
    .isVisible({ timeout: 800 })
    .catch(() => false);
}

/** Scroll to bottom and click union_reg Create Account / Register (not header "Join for free"). */
async function clickAlibabaSignupSubmit(page, timeout, log) {
  await page
    .evaluate(() => {
      const candidates = [...document.querySelectorAll('button, input[type="submit"], [role="button"]')];
      const submit = candidates.find((el) =>
        /create\s*(my\s*)?account|agree and register|^register$|^submit$/i.test(
          (el.textContent || el.value || '').trim()
        )
      );
      if (submit) submit.scrollIntoView({ block: 'center', behavior: 'instant' });
      else window.scrollTo(0, document.body.scrollHeight);
    })
    .catch(() => {});
  await humanDelay(700, 1100);

  const labels = [
    'Create Account',
    'Create account',
    'Create My Account',
    'Agree and register',
    'Register',
    'Sign up',
    'Submit'
  ];
  for (const label of labels) {
    if (await clickFirstVisibleText(page, [label], timeout, { excludeSocial: true, exact: true })) {
      log('Signup submit: ' + label);
      return true;
    }
  }
  try {
    const roleBtn = page.getByRole('button', { name: /create\s*(my\s*)?account|agree and register/i }).last();
    if (await roleBtn.isVisible({ timeout: 2500 }).catch(() => false)) {
      await humanClick(page, roleBtn, timeout);
      log('Signup submit: role=button Create Account');
      return true;
    }
  } catch (_) {}
  try {
    const submitBtn = page.locator('button[type="submit"], input[type="submit"]').last();
    if (await submitBtn.isVisible({ timeout: 2500 }).catch(() => false)) {
      await humanClick(page, submitBtn, timeout);
      log('Signup submit: type=submit');
      return true;
    }
  } catch (_) {}
  return false;
}

/** New user: register with RPA, then login with RPA (same browser session). */
async function alibabaNewUserRegisterAndLogin(page, creds, timeout, log) {
  const regLog = (msg) => log(`[register] ${msg}`);
  let reg = await alibabaIcbuRegister(page, creds, timeout, regLog);

  if (reg.ok && (await detectLoggedIn(page))) {
    return { ...reg, action: 'register_and_login', authMode: 'register' };
  }

  if (reg.reason === 'account_exists') {
    regLog('Email already registered — logging in');
    const login = await alibabaIcbuSignIn(page, creds, timeout, log);
    return { ...login, action: 'login_existing', registerAttempt: 'account_exists', authMode: 'register' };
  }

  if (reg.reason === 'slide_captcha' || reg.reason === 'email_verification' || reg.needsPause) {
    return { ...reg, action: 'register_needs_manual', authMode: 'signup', mode: 'new_user' };
  }

  regLog('Step 2: Auto login after register');
  let login = await alibabaIcbuSignIn(page, creds, timeout, log);
  const setup = await completeSetupAccountIfPresent(page, { timeout, log });
  if (setup.ok) {
    return {
      ok: true,
      setupAccount: true,
      action: 'setup_after_register',
      url: page.url(),
      authMode: 'signup',
      registerAttempt: reg.reason
    };
  }
  if (login.ok || (await detectLoggedIn(page))) {
    return {
      ...login,
      action: 'register_and_login',
      authMode: 'signup',
      registerAttempt: reg.reason
    };
  }
  return {
    ...login,
    registerAttempt: reg.reason,
    authMode: 'signup',
    mode: 'new_user',
    partial: true,
    needsPause: login.needsPause || reg.needsPause
  };
}

const ALIBABA_HOME = 'https://www.alibaba.com/';

function getSiteAuthStartUrl(siteId, authMode) {
  // Open normal storefront first (Sign in / Join for free) — not deep signup/login URLs
  if (siteId === 'alibaba') return ALIBABA_HOME;
  if (siteId === 'flipkart') return 'https://www.flipkart.com/';
  if (authMode === 'signup' || authMode === 'register') {
    return SITE_REGISTER_URLS[siteId] || SITE_LOGIN_URLS[siteId] || null;
  }
  return SITE_LOGIN_URLS[siteId] || null;
}

async function alibabaGoToHomepage(page, timeout, log) {
  await dismissCookiesPlaywright(page, timeout);
  await page.goto(ALIBABA_HOME, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await humanDelay(2500, 4000);
  log('Alibaba homepage — use Sign in or Join for free in the header');
}

async function alibabaClickJoinFree(page, timeout, log) {
  const clicked = await alibabaForceClickText(
    page,
    /join for free|join free|sign up|create an account|start selling/i,
    timeout,
    log
  );
  if (clicked) await humanDelay(2500, 4000);
  return clicked;
}

async function alibabaClickSignIn(page, timeout, log) {
  const clicked = await alibabaForceClickText(page, /^sign in$/i, timeout, log);
  if (clicked) await humanDelay(2500, 4000);
  return clicked;
}

/** Union reg form: trade role + confirm password (screenshot errors). */
async function completeAlibabaSignupFormFields(page, creds, password, timeout, log) {
  await alibabaForceClickText(page, /^buyer$/i, timeout, log);
  await humanDelay(500, 900);

  const passLoc = page.locator('input[type="password"]');
  const n = await passLoc.count().catch(() => 0);
  for (let i = 0; i < Math.min(n, 3); i++) {
    const el = passLoc.nth(i);
    if (!(await el.isVisible({ timeout: 1000 }).catch(() => false))) continue;
    const v = await el.inputValue().catch(() => '');
    if (!v || v.length < 3) {
      await el.fill(password, { timeout }).catch(() => {});
      log('Filled password field ' + (i + 1));
    }
  }
  await fillByPlaceholderOrLabel(page, /confirm\s*password|re-enter|again/i, password, timeout);
}

function isFlipkartAuthPage(url) {
  return /flipkart\.com\/account\/(login|signup)/i.test(String(url || ''));
}

async function detectFlipkartOtp(page) {
  return page
    .locator('text=/enter otp|verify otp|one time password|otp sent|enter the otp/i')
    .first()
    .isVisible({ timeout: 1500 })
    .catch(() => false);
}

async function fillFlipkartIdentifier(page, creds, timeout, log) {
  const email = creds.email || '';
  const phone =
    creds.phone ||
    process.env.RPA_LOGIN_PHONE ||
    (email.includes('@') ? '' : email.replace(/\D/g, ''));
  const idSelectors = [...EMAIL_SELECTORS, ...MOBILE_SELECTORS];

  if (email.includes('@')) {
    if (await fillFirstVisible(page, idSelectors, email, timeout)) {
      log('Flipkart email/mobile entered');
      return true;
    }
  }
  if (phone && phone.length >= 10) {
    if (await fillFirstVisible(page, MOBILE_SELECTORS, phone.slice(-10), timeout)) {
      log('Flipkart mobile entered');
      return true;
    }
  }
  if (email && (await fillFirstVisible(page, idSelectors, email, timeout))) {
    log('Flipkart identifier entered');
    return true;
  }
  return false;
}

/** Flipkart new account signup (OTP may require manual step). */
async function flipkartRegister(page, creds, timeout, log) {
  const regUrl = SITE_REGISTER_URLS.flipkart;
  await dismissCookiesPlaywright(page, timeout);
  log('Opening Flipkart signup');
  try {
    await page.goto(regUrl, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await humanDelay(2000, 3500);
  } catch (e) {
    log('Signup URL failed: ' + e.message);
    return { ok: false, reason: 'register_url_failed' };
  }

  if (!(await fillFlipkartIdentifier(page, creds, timeout, log))) {
    return {
      ok: false,
      reason: 'register_email_not_found',
      partial: true,
      needsPause: true,
      message: 'Enter email or mobile on Flipkart signup, then press Enter in JARVIS terminal.'
    };
  }

  await clickFirstVisibleText(page, ['Continue', 'Next', 'Request OTP'], timeout, { excludeSocial: true });
  await humanDelay(2500, 4000);

  if (await detectFlipkartOtp(page)) {
    return {
      ok: false,
      reason: 'otp_required',
      partial: true,
      needsPause: true,
      message: 'Enter Flipkart OTP in Chrome, then press Enter in JARVIS terminal.'
    };
  }

  await fillRegistrationNames(page, creds, timeout);
  await fillAllPasswordFields(page, creds.password, timeout);
  await acceptTermsIfPresent(page);
  await clickFirstVisibleText(
    page,
    ['Sign up', 'Signup', 'Register', 'Create Account', 'Continue', 'Done'],
    timeout,
    { excludeSocial: true }
  );
  await humanDelay(4000, 6000);

  if (await detectFlipkartOtp(page)) {
    return { ok: false, reason: 'otp_required', partial: true, needsPause: true };
  }
  if (await detectEmailVerification(page)) {
    return { ok: false, reason: 'email_verification', partial: true, needsPause: true };
  }
  if (await detectCaptchaOrBlock(page)) {
    return { ok: false, reason: 'captcha_required', partial: true, needsPause: true };
  }
  if (await detectLoggedIn(page, 'flipkart')) {
    return { ok: true, url: page.url(), registered: true };
  }
  if (await detectAccountExistsOnPage(page)) {
    return { ok: false, reason: 'account_exists' };
  }
  return { ok: false, reason: 'register_submit_unknown', partial: true, needsPause: true };
}

/** Flipkart existing user login. */
async function flipkartSignIn(page, creds, timeout, log) {
  const loginUrl = SITE_LOGIN_URLS.flipkart;
  await dismissCookiesPlaywright(page, timeout);
  try {
    await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await humanDelay(2000, 3500);
    log('Opened Flipkart login');
  } catch (e) {
    log('Login URL failed: ' + e.message);
    return { ok: false, reason: 'login_url_failed' };
  }

  if (!(await fillFlipkartIdentifier(page, creds, timeout, log))) {
    return { ok: false, reason: 'email_field_not_found', partial: true };
  }

  await clickFirstVisibleText(page, ['Continue', 'Next', 'Request OTP', 'Login'], timeout, {
    excludeSocial: true
  });
  await humanDelay(2500, 4000);

  if (await detectFlipkartOtp(page)) {
    return {
      ok: false,
      reason: 'otp_required',
      partial: true,
      needsPause: true,
      message: 'Enter Flipkart OTP in Chrome, then press Enter in JARVIS terminal.'
    };
  }

  await revealPasswordStep(page, 'flipkart', timeout);
  await waitForPasswordField(page, 8000);
  const passOk =
    (await fillFirstVisible(page, PASSWORD_SELECTORS, creds.password, timeout)) ||
    (await fillAllPasswordFields(page, creds.password, timeout));
  if (passOk) {
    await clickFirstVisibleText(page, ['Login', 'Sign in', 'Continue'], timeout, { excludeSocial: true });
    await humanDelay(3500, 5000);
  }

  if (await detectLoggedIn(page, 'flipkart')) {
    return { ok: true, url: page.url(), action: 'login' };
  }
  if (await detectCaptchaOrBlock(page)) {
    return { ok: false, reason: 'captcha_required', partial: true, needsPause: true };
  }
  return {
    ok: false,
    reason: 'captcha_or_confirm',
    partial: true,
    needsPause: true,
    message: 'Complete Flipkart login or OTP in Chrome, then press Enter in JARVIS terminal.'
  };
}

async function flipkartNewUserRegisterAndLogin(page, creds, timeout, log) {
  let reg = await flipkartRegister(page, creds, timeout, log);
  if (reg.ok && (await detectLoggedIn(page, 'flipkart'))) {
    return { ...reg, action: 'register_and_login', authMode: 'register' };
  }
  if (reg.reason === 'account_exists') {
    log('Flipkart account exists — logging in');
    const login = await flipkartSignIn(page, creds, timeout, log);
    return { ...login, action: 'login_existing', registerAttempt: 'account_exists' };
  }
  if (reg.needsPause || reg.reason === 'otp_required') {
    return { ...reg, action: 'register_needs_manual', authMode: 'signup', mode: 'new_user' };
  }
  log('Flipkart: auto login after signup');
  const login = await flipkartSignIn(page, creds, timeout, log);
  if (login.ok || (await detectLoggedIn(page, 'flipkart'))) {
    return { ...login, action: 'register_and_login', registerAttempt: reg.reason, authMode: 'register' };
  }
  return { ...login, registerAttempt: reg.reason, authMode: 'signup', mode: 'new_user', partial: true };
}

async function genericNewUserRegisterAndLogin(page, siteId, creds, timeout, log) {
  const opts = { siteId, timeout };
  const reg = await autoRegisterPlaywright(page, opts);
  if (reg.ok && (await detectLoggedIn(page, siteId))) {
    return { ...reg, action: 'register_and_login', authMode: 'register' };
  }
  if (reg.reason === 'account_exists') {
    const login = await siteLoginOnly(page, siteId, creds, timeout, log);
    return { ...login, action: 'login_existing', registerAttempt: 'account_exists' };
  }
  if (reg.needsPause) {
    return { ...reg, action: 'register_needs_manual', authMode: 'signup', mode: 'new_user' };
  }
  log('Auto login after register');
  const login = await siteLoginOnly(page, siteId, creds, timeout, log);
  if (login.ok || (await detectLoggedIn(page, siteId))) {
    return { ...login, action: 'register_and_login', registerAttempt: reg.reason, authMode: 'register' };
  }
  return { ...login, registerAttempt: reg.reason, authMode: 'signup', mode: 'new_user', partial: true };
}

/** New user on any site: sign up → log in → caller runs task. */
async function siteNewUserRegisterAndLogin(page, siteId, creds, timeout, log) {
  if (siteId === 'alibaba') return alibabaNewUserRegisterAndLogin(page, creds, timeout, log);
  if (siteId === 'flipkart') return flipkartNewUserRegisterAndLogin(page, creds, timeout, log);
  return genericNewUserRegisterAndLogin(page, siteId, creds, timeout, log);
}

/** Existing user on any site: login only. */
async function siteLoginOnly(page, siteId, creds, timeout, log) {
  if (siteId === 'alibaba') return alibabaIcbuSignIn(page, creds, timeout, log);
  if (siteId === 'flipkart') return flipkartSignIn(page, creds, timeout, log);
  return autoSignInPlaywright(page, { siteId, allowRegister: false, timeout });
}

/** Force-click text (Alibaba uses spans/divs, not always button/link roles). */
async function alibabaForceClickText(page, pattern, timeout, log) {
  const re = pattern instanceof RegExp ? pattern : new RegExp(pattern, 'i');
  const tries = [
    () => page.getByText(re).first(),
    () => page.locator('a, button, span, div, p, li').filter({ hasText: re }).first(),
    () => page.locator('[class*="login"], [class*="sign"], [class*="other"]').filter({ hasText: re }).first()
  ];
  for (const getLoc of tries) {
    try {
      const el = getLoc();
      if (!(await el.isVisible({ timeout: 2500 }).catch(() => false))) continue;
      const t = await elementText(el);
      if (isSocialLoginText(t)) continue;
      await el.scrollIntoViewIfNeeded().catch(() => {});
      await humanDelay(200, 450);
      try {
        await humanClick(page, el, timeout);
      } catch (_) {
        await el.click({ timeout, force: true });
      }
      log('Clicked: ' + (t || re.source).slice(0, 50));
      return true;
    } catch (_) {}
  }
  for (const frame of page.frames()) {
    try {
      const el = frame.locator('a, button, span, div').filter({ hasText: re }).first();
      if (await el.isVisible({ timeout: 1500 }).catch(() => false)) {
        await el.click({ timeout, force: true });
        log('Clicked (frame): ' + re.source);
        return true;
      }
    } catch (_) {}
  }
  return false;
}

/** Alibaba default UI is OTP ("Send code") — switch to email + password first. */
async function alibabaSwitchToPasswordLogin(page, timeout, log) {
  if (await hasPasswordField(page)) return true;

  const step1 = [/other ways to sign in/i, /other sign[- ]?in options/i, /more options/i];
  for (const re of step1) {
    if (await alibabaForceClickText(page, re, timeout, log)) {
      await humanDelay(1200, 2200);
      break;
    }
  }

  const step2 = [
    /sign in with (?:a )?password/i,
    /password sign[- ]?in/i,
    /^password$/i,
    /use (?:your )?password/i,
    /email and password/i,
    /sign in with email/i
  ];
  for (const re of step2) {
    if (await alibabaForceClickText(page, re, timeout, log)) {
      await humanDelay(1000, 1800);
      if (await hasPasswordField(page)) return true;
    }
  }

  for (const label of ALIBABA_PASSWORD_LOGIN_LABELS) {
    const clicked = await clickFirstVisibleText(page, [label], timeout, { excludeSocial: true });
    if (clicked) {
      log('Switched login mode: ' + label);
      await humanDelay(900, 1600);
      if (await hasPasswordField(page)) return true;
    }
    await clickInAllFrames(page, label, timeout, { excludeSocial: true });
    await humanDelay(600, 1100);
    if (await hasPasswordField(page)) return true;
  }

  return await hasPasswordField(page);
}

async function findAlibabaEmailField(page) {
  const tries = [
    () => page.locator('input[name="account"]').first(),
    () => page.getByRole('textbox', { name: /email/i }).first(),
    () => page.locator('input[aria-label*="Email" i]').first(),
    () => page.locator('input[type="email"]').first()
  ];
  for (const getLoc of tries) {
    try {
      const el = getLoc();
      if (await el.isVisible({ timeout: 2000 }).catch(() => false)) return el;
    } catch (_) {}
  }
  return null;
}

async function fillAlibabaEmailRobust(page, email, timeout, log) {
  for (let attempt = 1; attempt <= 5; attempt++) {
    const emailField = await findAlibabaEmailField(page);
    if (!emailField) {
      await humanDelay(500, 900);
      continue;
    }
    try {
      await emailField.scrollIntoViewIfNeeded().catch(() => {});
      await emailField.click({ timeout, force: true });
      await humanDelay(180, 350);
      await emailField.fill('', { timeout: 2000 }).catch(() => {});
      await emailField.fill(email, { timeout });
      let ev = (await emailField.inputValue().catch(() => '')).trim();
      if (!ev || !ev.includes('@') || ev.toLowerCase() !== email.toLowerCase()) {
        await page.keyboard.press('Control+a').catch(() => {});
        await emailField.pressSequentially(email, { delay: 25 }).catch(() => {});
        ev = (await emailField.inputValue().catch(() => '')).trim();
      }
      if (ev && ev.includes('@') && ev.toLowerCase() === email.toLowerCase()) {
        log('Email verified in field (attempt ' + attempt + ')');
        return true;
      }
      log('Email mismatch after fill, retry ' + attempt + ' (' + ev.slice(0, 28) + ')');
    } catch (e) {
      log('Email fill attempt ' + attempt + ': ' + e.message);
    }
    await humanDelay(650, 1100);
  }
  return false;
}

async function findAlibabaPasswordField(page) {
  const tries = [
    () => page.getByLabel(/^Password$/i).first(),
    () => page.locator('input[aria-label="Password" i]').first(),
    () => page.locator('input.icbu-input[type="password"]').first(),
    () => page.locator('input[type="password"]').first(),
    () => page.getByPlaceholder(/^Password$/i).first(),
    () => page.locator('input.icbu-input[aria-label*="assword" i]').first(),
    () => page.locator('label:has-text("Password")').locator('..').locator('input').first(),
    () => page.locator('form input').nth(1)
  ];
  for (const getLoc of tries) {
    try {
      const el = getLoc();
      if (await el.isVisible({ timeout: 2000 }).catch(() => false)) return el;
    } catch (_) {}
  }
  return null;
}

async function alibabaPasswordHasValue(page, minLen = 3) {
  const el = await findAlibabaPasswordField(page);
  if (!el) return false;
  const v = await el.inputValue().catch(() => '');
  return !!(v && v.length >= minLen);
}

/** Alibaba often ignores humanFill — use fill + verify + retries. */
async function fillAlibabaPasswordRobust(page, password, timeout, log) {
  for (let attempt = 1; attempt <= 5; attempt++) {
    const passField = await findAlibabaPasswordField(page);
    if (!passField) {
      if (!isAlibabaRegisterUrl(page.url())) {
        await alibabaSwitchToPasswordLogin(page, timeout, log);
        await humanDelay(800, 1400);
      }
      continue;
    }
    try {
      await passField.scrollIntoViewIfNeeded().catch(() => {});
      await passField.click({ timeout, force: true });
      await humanDelay(200, 400);
      await passField.fill('', { timeout: 2000 }).catch(() => {});
      await passField.fill(password, { timeout });
      let pv = await passField.inputValue().catch(() => '');
      if (!pv || pv.length < 3) {
        await page.keyboard.press('Control+a').catch(() => {});
        await passField.pressSequentially(password, { delay: 35 });
        pv = await passField.inputValue().catch(() => '');
      }
      if (pv && pv.length >= 3) {
        log('Password verified in field (attempt ' + attempt + ')');
        return true;
      }
      try {
        await page.evaluate((pw) => {
          const inputs = document.querySelectorAll('input[type="password"]');
          for (const el of inputs) {
            el.focus();
            el.value = pw;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          }
        }, password);
        pv = await passField.inputValue().catch(() => '');
        if (pv && pv.length >= 3) {
          log('Password set via DOM (attempt ' + attempt + ')');
          return true;
        }
      } catch (_) {}
      log('Password empty after fill, retry ' + attempt);
    } catch (e) {
      log('Password fill attempt ' + attempt + ': ' + e.message);
    }
    await humanDelay(700, 1200);
  }
  return false;
}

async function isStillOnAlibabaLoginPage(page) {
  const u = page.url() || '';
  return /login\.alibaba\.com/i.test(u) && !/\/register/i.test(u);
}

/** "Continue as user@email.com?" — saved session; click Yes to proceed (no email field on page). */
async function detectAlibabaSessionConfirm(page) {
  return page
    .locator('text=/continue as\\s+/i')
    .first()
    .isVisible({ timeout: 2000 })
    .catch(() => false);
}

async function clickAlibabaSessionConfirmYes(page, timeout, log) {
  if (!(await detectAlibabaSessionConfirm(page))) return false;
  log('Alibaba session confirm — clicking Yes');

  const yesPatterns = [/^yes$/i, /^continue$/i, /^confirm$/i];
  for (const re of yesPatterns) {
    if (await alibabaForceClickText(page, re, timeout, log)) {
      await humanDelay(2500, 4500);
      if ((await detectLoggedIn(page, 'alibaba')) || !(await isStillOnAlibabaLoginPage(page))) {
        return true;
      }
    }
  }

  try {
    const btn = page.getByRole('button', { name: /^yes$/i }).first();
    if (await btn.isVisible({ timeout: 2500 }).catch(() => false)) {
      await humanClick(page, btn, timeout);
      await humanDelay(2500, 4500);
      return true;
    }
  } catch (_) {}

  for (const frame of page.frames()) {
    try {
      const btn = frame.getByRole('button', { name: /^yes$/i }).first();
      if (await btn.isVisible({ timeout: 1500 }).catch(() => false)) {
        await btn.click({ timeout, force: true });
        await humanDelay(2500, 4500);
        log('Clicked Yes (frame)');
        return true;
      }
    } catch (_) {}
  }

  return false;
}

/** Auto-click session confirm, slide CAPTCHA, glitch retry (no terminal Enter). */
async function tryAutoAlibabaAuthSteps(page, timeout, log) {
  let progressed = false;
  if (await isSlideCaptchaVisible(page)) {
    const slide = await trySolveAlibabaSlideCaptcha(page, log);
    if (slide.ok) progressed = true;
  }
  if (await detectAlibabaSessionConfirm(page)) {
    if (await clickAlibabaSessionConfirmYes(page, timeout, log)) progressed = true;
  }
  if (await detectAlibabaTemporaryGlitch(page)) {
    const gr = await alibabaRecoverFromGlitch(page, timeout, log);
    if (!gr.stillGlitch) progressed = true;
  }
  await clickAlibabaRetryIfNeeded(page);
  return progressed;
}

function isAlibabaRegisterUrl(url) {
  return /login\.alibaba\.com\/(?:reg\/|register)|union_reg/i.test(String(url || ''));
}

function isAlibabaRegisterStartUrl(url) {
  return isAlibabaRegisterUrl(url);
}

async function detectAlibabaLoginError(page) {
  return page
    .locator('text=/account name or password is incorrect|incorrect password|invalid credentials|does not exist/i')
    .first()
    .isVisible({ timeout: 2000 })
    .catch(() => false);
}

async function detectAlibabaTemporaryGlitch(page) {
  return page
    .locator('text=/temporary glitch|please try again|click to retry/i')
    .first()
    .isVisible({ timeout: 1500 })
    .catch(() => false);
}

function isQueueRpaMode() {
  return process.env.RPA_FROM_QUEUE === '1' || process.env.RPA_NO_STDIN_PAUSE === '1';
}

/** Re-fill credentials and click Continue/Sign in (queue RPA — no human step). */
async function alibabaRefillAndSubmitLogin(page, timeout, log) {
  const creds = getLoginCredentials();
  const email = (creds.email || process.env.RPA_LOGIN_EMAIL || '').trim();
  const password = (creds.password || process.env.RPA_LOGIN_PASSWORD || '').trim();
  if (!email || !password) return false;
  await alibabaSwitchToPasswordLogin(page, timeout, log);
  await humanDelay(800, 1400);
  const emailField = await findAlibabaEmailField(page);
  if (emailField) {
    await fillAlibabaEmailRobust(page, email, timeout, log);
    await humanDelay(600, 1000);
  }
  if (await hasPasswordField(page)) {
    await fillAlibabaPasswordRobust(page, password, timeout, log);
  } else {
    await clickFirstVisibleText(page, ['Continue', 'Next', 'Sign in'], timeout, {
      exact: true,
      excludeSocial: true
    });
    await humanDelay(900, 1600);
    await alibabaSwitchToPasswordLogin(page, timeout, log);
    await fillAlibabaPasswordRobust(page, password, timeout, log);
  }
  await clickAlibabaSubmitNotOtp(page, timeout, log);
  await humanDelay(3000, 5000);
  return true;
}

/** Alibaba anti-bot "temporary glitch" — wait, reload, retry, re-submit login (fully automatic in queue mode). */
async function alibabaRecoverFromGlitch(page, timeout, log, opts = {}) {
  const maxAttempts =
    opts.maxAttempts ||
    parseInt(process.env.RPA_GLITCH_RETRIES || '', 10) ||
    (isQueueRpaMode() ? 12 : 6);
  const refillLogin = opts.refillLogin !== false && isQueueRpaMode();

  for (let i = 1; i <= maxAttempts; i++) {
    if (await detectLoggedIn(page, 'alibaba')) return { ok: true, stillGlitch: false };

    const glitch = await detectAlibabaTemporaryGlitch(page);
    const badCreds = await detectAlibabaLoginError(page);
    if (!glitch && !badCreds) return { ok: true, stillGlitch: false };

    log('Alibaba glitch/error — RPA recovery ' + i + '/' + maxAttempts + ' (automatic)');

    if (await isSlideCaptchaVisible(page)) {
      log('Slide CAPTCHA visible during glitch — auto-solving…');
      await trySolveAlibabaSlideCaptcha(page, log);
      await humanDelay(2000, 3000);
      if (!(await detectAlibabaTemporaryGlitch(page)) && (await detectLoggedIn(page, 'alibaba'))) {
        return { ok: true, stillGlitch: false };
      }
    }

    await humanDelay(5000, 8000);

    if (i % 3 === 0 || i === 2) {
      log('Reloading login page to clear glitch…');
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
      await humanDelay(3000, 5000);
      await alibabaSwitchToPasswordLogin(page, timeout, log);
    }

    await clickAlibabaRetryIfNeeded(page);
    await alibabaForceClickText(page, /try again|retry|please try again|continue|sign in/i, timeout, log);

    if (await isSlideCaptchaVisible(page)) {
      await trySolveAlibabaSlideCaptcha(page, log);
      await humanDelay(2000, 3000);
    }

    if (refillLogin && (i % 2 === 0 || i >= 4)) {
      log('Re-filling login and submitting (RPA)…');
      await alibabaRefillAndSubmitLogin(page, timeout, log);
    } else {
      await clickAlibabaSubmitNotOtp(page, timeout, log);
    }
    await humanDelay(4000, 6000);

    if (await detectLoggedIn(page, 'alibaba')) return { ok: true, stillGlitch: false };
  }

  const stillGlitch = await detectAlibabaTemporaryGlitch(page);
  return { ok: !stillGlitch && (await detectLoggedIn(page, 'alibaba')), stillGlitch };
}

async function alibabaRetryGlitchAndContinue(page, timeout, log) {
  const r = await alibabaRecoverFromGlitch(page, timeout, log);
  return r.ok;
}

/** From homepage → Join for free (only use union_reg URL if header link fails). */
async function alibabaOpenNewUserSignup(page, timeout, log) {
  if (isAlibabaRulesCenter(page)) {
    page = await escapeAlibabaRulesCenter(page, page.context(), log);
  }

  if (!/www\.alibaba\.com\/?$/i.test((page.url() || '').replace(/\?.*$/, ''))) {
    await alibabaGoToHomepage(page, timeout, log);
  }

  if (await alibabaClickJoinFree(page, timeout, log)) {
    if (await findAlibabaEmailField(page)) return true;
  }

  log('Join for free not found — trying Sign in → Create account');
  await alibabaGoToHomepage(page, timeout, log);
  if (await alibabaClickSignIn(page, timeout, log)) {
    await alibabaForceClickText(page, /create an account|new to alibaba|join free/i, timeout, log);
    await humanDelay(2500, 4000);
    if (await findAlibabaEmailField(page)) return true;
  }

  log('Fallback: direct signup URL (homepage links failed)');
  try {
    await page.goto(SITE_REGISTER_URLS.alibaba, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await humanDelay(2500, 4000);
  } catch (e) {
    log('Signup URL failed: ' + e.message);
    return false;
  }
  return !!(await findAlibabaEmailField(page));
}

/**
 * New account: RPA fills registration form, submits, then caller runs login.
 */
async function alibabaIcbuRegister(page, creds, timeout, log) {
  const { email, password } = creds;

  log('New account: Alibaba homepage → Join for free');
  const opened = await alibabaOpenNewUserSignup(page, timeout, log);
  let emailField = await findAlibabaEmailField(page);
  if (!opened || !emailField) {
    await alibabaOpenNewUserSignup(page, timeout, log);
    emailField = await findAlibabaEmailField(page);
  }
  if (!emailField) {
    return {
      ok: false,
      reason: 'register_email_not_found',
      partial: true,
      needsPause: true,
      message: 'Could not open signup form. In Chrome click Join for free, then press Enter in JARVIS terminal.'
    };
  }
  await emailField.fill(email, { timeout });
  log('Register email: ' + email.slice(0, 22) + '…');

  const company =
    creds.company || `${creds.firstName || ''} ${creds.lastName || ''}`.trim() || 'Individual Buyer';
  await fillByPlaceholderOrLabel(page, /company\s*name|business\s*name/i, company, timeout);
  await fillByPlaceholderOrLabel(page, /telephone|phone|mobile/i, creds.phone || '9876543210', timeout);

  if (!(await hasPasswordField(page))) {
    await clickFirstVisibleText(page, ['Next', 'Continue', 'Agree and continue'], timeout, {
      excludeSocial: true
    });
    await humanDelay(2500, 4000);
  }

  await fillRegistrationNames(page, creds, timeout);
  const passOk = await fillAlibabaPasswordRobust(page, password, timeout, log);
  if (!passOk) {
    return { ok: false, reason: 'register_password_not_filled', partial: true, needsPause: true };
  }
  await completeAlibabaSignupFormFields(page, creds, password, timeout, log);

  await acceptTermsIfPresent(page);
  await clickAlibabaRetryIfNeeded(page);
  await clickFirstVisibleText(
    page,
    ['Register', 'Sign up', 'Sign Up', 'Create account', 'Join', 'Continue', 'Agree and register'],
    timeout,
    { excludeSocial: true }
  );
  await humanDelay(4000, 6000);

  const glitchRecover = await alibabaRecoverFromGlitch(page, timeout, log);
  if (glitchRecover.stillGlitch) {
    log('Glitch may need manual Continue — waiting 15s and retry once');
    await humanDelay(12000, 15000);
    await clickAlibabaSubmitNotOtp(page, timeout, log);
    await humanDelay(5000, 7000);
  }

  if (await detectAlibabaSlideCaptcha(page)) {
    return {
      ok: false,
      reason: 'slide_captcha',
      partial: true,
      needsPause: true,
      message: 'Slide the captcha in Chrome to continue registration, then press Enter in JARVIS terminal.'
    };
  }

  if (isAlibabaRulesCenter(page)) {
    log('Rules Center after register — closing it and logging in on main site');
    page = await escapeAlibabaRulesCenter(page, page.context(), log);
    const loginTry = await alibabaIcbuSignIn(page, creds, timeout, log);
    if (loginTry.ok || (await detectLoggedIn(page, 'alibaba'))) {
      return { ok: true, url: page.url(), registered: true, via: 'auto_login_after_register' };
    }
    return {
      ok: false,
      reason: 'rules_center',
      partial: true,
      needsPause: true,
      message:
        'Registration may be done. Press Enter in JARVIS terminal — search for your products will open next (Rules Center tab will close).'
    };
  }

  if (await detectEmailVerification(page)) {
    return {
      ok: false,
      reason: 'email_verification',
      partial: true,
      needsPause: true,
      message: 'Check your email inbox to verify, then press Enter in terminal.'
    };
  }
  if (await detectLoggedIn(page)) {
    log('Registration complete — signed in');
    return { ok: true, url: page.url(), registered: true };
  }
  if (await detectAccountExistsOnPage(page)) {
    return { ok: false, reason: 'account_exists' };
  }
  if (await detectAlibabaTemporaryGlitch(page)) {
    return {
      ok: false,
      reason: 'alibaba_glitch',
      partial: true,
      needsPause: true,
      registerStepDone: true,
      message:
        'Register form submitted but Alibaba shows "temporary glitch". In Chrome: wait 10 sec, click Continue (or complete CAPTCHA), then press Enter in JARVIS RPA terminal — login and search will continue.'
    };
  }
  return {
    ok: false,
    reason: 'register_submit_unknown',
    partial: true,
    needsPause: true,
    message: 'Finish registration on screen, then press Enter in terminal.'
  };
}

/** Pick a real tab (not about:blank) for search/navigation after login. */
function isAlibabaRulesCenter(pageOrUrl) {
  const u = typeof pageOrUrl === 'string' ? pageOrUrl : pageOrUrl?.url?.() || '';
  return /rulechannel\.alibaba\.com/i.test(u);
}

function isAlibabaProductSearchUrl(url) {
  return /alibaba\.com\/trade\/search|SearchText=/i.test(String(url || ''));
}

/** Remove empty about:blank tabs (Playwright opens these before goto). */
async function closeBlankTabs(context, keepPage, log) {
  const logFn = log || (() => {});
  let n = 0;
  for (const p of [...context.pages()]) {
    if (keepPage && p === keepPage) continue;
    const u = (p.url() || '').trim();
    if (!u || /^about:blank$/i.test(u)) {
      await p.close().catch(() => {});
      n++;
    }
  }
  if (n) logFn('Closed ' + n + ' blank tab(s)');
}

/** Use a real Alibaba tab — never leave user staring at about:blank. */
async function pickActiveAlibabaPage(context, preferPage, log) {
  const logFn = log || (() => {});

  // Queue: never switch to another tab — always work in this task's new tab.
  if (preferPage && process.env.RPA_FROM_QUEUE === '1') {
    const u = (preferPage.url() || '').trim();
    if (isAlibabaRulesCenter(preferPage)) {
      await preferPage.goto(ALIBABA_HOME, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch((e) => {
        logFn('Queue tab escape rules: ' + e.message);
      });
      await humanDelay(1500, 2500);
    } else if (!u || /^about:blank$/i.test(u)) {
      await preferPage.goto(ALIBABA_HOME, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch((e) => {
        logFn('Queue tab open home: ' + e.message);
      });
      await humanDelay(1500, 2500);
    }
    await preferPage.bringToFront().catch(() => {});
    logFn('Queue mode: this task tab only (not reusing other tabs)');
    return preferPage;
  }

  let best = null;
  let bestScore = -999;

  for (const p of context.pages()) {
    const u = p.url() || '';
    if (!u || /^about:blank$/i.test(u.trim())) continue;
    if (isAlibabaRulesCenter(p)) continue;
    const sc = scorePageUrl(u);
    if (sc > bestScore) {
      bestScore = sc;
      best = p;
    }
  }

  if (best) {
    await best.bringToFront().catch(() => {});
    return best;
  }

  if (preferPage) {
    const u = preferPage.url() || '';
    if (u && !/^about:blank$/i.test(u) && !isAlibabaRulesCenter(u)) {
      await preferPage.bringToFront().catch(() => {});
      return preferPage;
    }
  }

  logFn('No usable tab — opening Alibaba homepage');
  const page = await context.newPage();
  await page.goto(ALIBABA_HOME, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await page.bringToFront().catch(() => {});
  await humanDelay(1500, 2500);
  return page;
}

/** Close Rules Center tabs (legal docs — not shopping/register). */
async function closeAlibabaRulesCenterTabs(context, log) {
  const logFn = log || (() => {});
  let closed = 0;
  for (const p of [...context.pages()]) {
    if (isAlibabaRulesCenter(p.url())) {
      await p.close().catch(() => {});
      closed++;
    }
  }
  if (closed) logFn('Closed ' + closed + ' Rules Center tab(s)');
  return closed;
}

/** Leave rulechannel.alibaba.com — open www.alibaba.com on a clean tab. */
async function escapeAlibabaRulesCenter(page, context, log) {
  const logFn = log || (() => {});
  await closeAlibabaRulesCenterTabs(context, logFn);
  let fresh = page;
  const u = (page.url() || '').trim();
  if (process.env.RPA_FROM_QUEUE === '1' && page) {
    if (!u || /^about:blank$/i.test(u) || isAlibabaRulesCenter(u)) {
      await page.goto(ALIBABA_HOME, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch((e) => {
        logFn('escape navigate: ' + e.message);
      });
    }
    fresh = page;
  } else if (!u || /^about:blank$/i.test(u) || isAlibabaRulesCenter(u)) {
    fresh = await pickActiveAlibabaPage(context, page, logFn);
  }
  logFn('Left Rules Center → Alibaba homepage');
  await fresh.goto(ALIBABA_HOME, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch((e) => {
    logFn('escape navigate: ' + e.message);
  });
  await closeBlankTabs(context, fresh, logFn);
  await fresh.bringToFront().catch(() => {});
  await humanDelay(1500, 2500);
  return fresh;
}

function scorePageUrl(url) {
  const u = String(url || '').toLowerCase();
  if (!u || /^about:blank/.test(u)) return 0;
  if (isAlibabaRulesCenter(u)) return -100;
  let s = 1;
  if (u.includes('alibaba.com')) s += 10;
  if (isAlibabaProductSearchUrl(u)) s += 15;
  if (u.includes('login') || u.includes('register') || u.includes('/reg/')) s += 5;
  return s;
}

/** Close blank tabs; pick best tab; navigate to startUrl (fixes stuck about:blank). */
async function prepareWorkflowBrowser(context, page, startUrl, log, opts = {}) {
  const logFn = log || (() => {});

  // Never close the current task tab (queue opens fresh about:blank tabs per command).
  await closeBlankTabs(context, page, logFn);

  if (process.env.RPA_FROM_QUEUE === '1' && page) {
    logFn('Queue mode: staying on task tab');
    await page.bringToFront().catch(() => {});
  } else {
    page = await pickActiveAlibabaPage(context, page, logFn);
  }
  if (isAlibabaRulesCenter(page.url())) {
    page = await escapeAlibabaRulesCenter(page, context, logFn);
  }

  const target = startUrl || ALIBABA_HOME;
  const cur = (page.url() || '').trim();
  const force = opts.forceNavigate === true;
  const isBlank = !cur || /^about:blank$/i.test(cur);
  const shouldNav = force || isBlank || isAlibabaRulesCenter(cur) || scorePageUrl(cur) < 5;

  if (shouldNav && target) {
    logFn('Opening ' + target.slice(0, 60));
    await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch((e) => {
      logFn('Navigation failed: ' + e.message);
    });
    await humanDelay(1500, 2500);
  }

  await closeBlankTabs(context, page, logFn);
  await page.bringToFront().catch(() => {});
  return page;
}

async function ensureWorkflowPage(context, page, log) {
  const logFn = log || (() => {});
  await closeAlibabaRulesCenterTabs(context, logFn);
  if (page && isAlibabaRulesCenter(page.url())) {
    page = await escapeAlibabaRulesCenter(page, context, logFn);
  }
  return prepareWorkflowBrowser(context, page, null, logFn);
}

async function safeNavigate(page, context, url, log) {
  const logFn = log || (() => {});
  page = await prepareWorkflowBrowser(context, page, url, logFn, { forceNavigate: true });
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  } catch (e) {
    logFn('Retry navigation: ' + e.message);
    page = await prepareWorkflowBrowser(context, page, url, logFn, { forceNavigate: true });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  }
  await page.bringToFront().catch(() => {});
  const u = page.url() || '';
  logFn('Now at: ' + (u.slice(0, 80) || '(empty)'));
  return page;
}

async function alibabaHasProductListings(page) {
  return page
    .locator(
      '.organic-list-offer, .J-offer-wrapper, [class*="search-card"], [class*="product"], [data-content="product"]'
    )
    .first()
    .isVisible({ timeout: 2500 })
    .catch(() => false);
}

const {
  queryFromSearchUrl,
  isPreservedTaskTabUrl,
  isSupplierConversationTabUrl,
  isJunkTabUrl,
  isCaptchaBlockUrl,
  isSideEffectTabUrl
} = require('./rpa-chrome-tabs');
const { isRegisteredTabUrl } = require('./jarvis-tab-registry');

function normalizeSearchQuery(q) {
  return String(q || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function searchQueryMatchesPage(url, query, inputValue = '') {
  const want = normalizeSearchQuery(query);
  if (!want) return true;
  const fromUrl = normalizeSearchQuery(queryFromSearchUrl(url));
  if (fromUrl) {
    return fromUrl === want || fromUrl.includes(want) || want.includes(fromUrl);
  }
  const fromInput = normalizeSearchQuery(inputValue);
  if (fromInput) {
    return fromInput === want || fromInput.includes(want) || want.includes(fromInput);
  }
  return false;
}

/** Remove stale junk tabs only — NEVER close prior queue search tabs. */
async function closeOrphanSearchTabs(context, keepPage, logFn) {
  if (process.env.RPA_FROM_QUEUE !== '1') return;
  let closed = 0;
  for (const p of [...context.pages()]) {
    if (p === keepPage || p.isClosed()) continue;
    const u = p.url() || '';
    if (isPreservedTaskTabUrl(u) || isSupplierConversationTabUrl(u) || isRegisteredTabUrl(u)) continue;
    if (isJunkTabUrl(u) || isCaptchaBlockUrl(u) || isSideEffectTabUrl(u) || /manufacturer|directory/i.test(u)) {
      await p.close().catch(() => {});
      closed++;
      logFn('Closed junk tab: ' + u.slice(0, 72));
    }
  }
  if (closed) logFn('Junk cleanup — kept all prior queue search tabs');
}

/** True when search results page shows listings AND matches the requested query. */
async function verifyAlibabaSearchResult(page, query, log) {
  const logFn = log || (() => {});
  const q = String(query || '').trim();
  if (!page) return { searchOk: false, finalUrl: '', listingsVisible: false, blocked: false };

  if (await detectCaptchaOrBlock(page)) {
    logFn('Search verify: blocked by captcha / unusual traffic');
    return {
      searchOk: false,
      finalUrl: page.url() || '',
      listingsVisible: false,
      blocked: true
    };
  }

  const finalUrl = page.url() || '';
  const listingsVisible = await alibabaHasProductListings(page);
  const onSearchUrl = isAlibabaProductSearchUrl(finalUrl);
  let inputValue = '';
  try {
    const input = page
      .locator(
        'input[type="search"], input[name="SearchText"], #search-key, .header-tab-input-text input'
      )
      .first();
    inputValue = ((await input.inputValue().catch(() => '')) || '').trim();
  } catch (_) {}

  const queryMatch = searchQueryMatchesPage(finalUrl, q, inputValue);
  const searchOk =
    queryMatch && (listingsVisible || onSearchUrl) && !(await detectCaptchaOrBlock(page));

  logFn(
    searchOk
      ? `Search verify OK — query="${q}" listings=${listingsVisible} url=${finalUrl.slice(0, 70)}`
      : `Search verify FAILED — wanted "${q}" got url=${finalUrl.slice(0, 70)} input="${inputValue.slice(0, 40)}"`
  );
  return { searchOk, finalUrl, listingsVisible, blocked: false, queryMatch };
}

/** Type query in header search like a user (avoids direct /trade/search URL — fewer CAPTCHAs). */
async function alibabaSearchOnHomepage(page, query, timeout, logFn) {
  if (!query) return false;
  logFn('Homepage search (human-like): ' + query);
  try {
    const cur = page.url() || '';
    if (!/www\.alibaba\.com/i.test(cur) || /login\.alibaba|punish|captcha/i.test(cur)) {
      await page.goto(ALIBABA_HOME, { waitUntil: 'domcontentloaded', timeout: 90000 });
      await humanDelay(2800, 4500);
    }
    await dismissCookiesPlaywright(page, timeout);
    await humanDelay(800, 1500);

    const searchInput = page
      .locator(
        'input[type="search"], input[name="SearchText"], input[placeholder*="search" i], #search-key, .header-tab-input-text, .header-tab-shade-input input'
      )
      .first();
    if (!(await searchInput.isVisible({ timeout: 10000 }).catch(() => false))) {
      logFn('Search box not visible on homepage');
      return false;
    }
    await searchInput.click({ clickCount: 3 }).catch(() => {});
    await page.keyboard.press('Control+A').catch(() => {});
    await searchInput.fill('', { timeout: 3000 }).catch(() => {});
    await humanDelay(200, 400);
    await humanFill(page, searchInput, query, timeout);
    await humanDelay(400, 900);
    await searchInput.press('Enter');
    await humanDelay(5000, 8000);
    return (await alibabaHasProductListings(page)) || isAlibabaProductSearchUrl(page.url());
  } catch (e) {
    logFn('Homepage search failed: ' + e.message);
    return false;
  }
}

/** If Alibaba shows "unusual traffic", wait briefly then retry homepage search once. */
async function recoverAlibabaSearchFromCaptcha(page, query, timeout, logFn) {
  if (!(await detectCaptchaOrBlock(page))) return false;
  logFn('Alibaba anti-bot — auto slide verify, then retry search…');
  await trySolveAlibabaSlideCaptcha(page, logFn);
  if (await detectCaptchaOrBlock(page)) {
    await humanDelay(4000, 6000);
    await trySolveAlibabaSlideCaptcha(page, logFn);
  }
  if (await detectCaptchaOrBlock(page)) {
    logFn('Slide CAPTCHA still visible — retrying homepage search after short wait…');
  }
  await humanDelay(3000, 5000);
  try {
    await page.keyboard.press('Escape').catch(() => {});
    await humanDelay(500, 1000);
  } catch (_) {}
  return alibabaSearchOnHomepage(page, query, timeout, logFn);
}

/** Step 3: product search — homepage typing first; direct URL only as last resort. */
async function goToAlibabaProductSearch(page, context, searchUrl, log) {
  const logFn = log || (() => {});
  const timeout = 10000;
  const queryMatch = String(searchUrl || '').match(/SearchText=([^&]+)/i);
  const query = queryMatch ? decodeURIComponent(queryMatch[1].replace(/\+/g, ' ')) : '';

  await closeAlibabaRulesCenterTabs(context, logFn);
  if (process.env.RPA_FROM_QUEUE === '1' && page) {
    await closeOrphanSearchTabs(context, page, logFn);
    await page.bringToFront().catch(() => {});
    logFn('Queue mode: dedicated tab for search — ' + query);
  } else {
    await closeBlankTabs(context, null, logFn);
    page = await pickActiveAlibabaPage(context, page, logFn);
  }

  if (await isSlideCaptchaVisible(page)) {
    await trySolveAlibabaSlideCaptcha(page, logFn);
  }

  // Queue: ONLY direct search URL on the dedicated task tab — never homepage typing (wrong search box).
  if (process.env.RPA_FROM_QUEUE === '1' && query && searchUrl) {
    logFn('Queue: direct URL only for "' + query + '"');
    try {
      await page.bringToFront().catch(() => {});
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
      await humanDelay(4000, 6000);
      if (await isSlideCaptchaVisible(page)) {
        await trySolveAlibabaSlideCaptcha(page, logFn);
        await humanDelay(2000, 4000);
      }
      let directVerify = await verifyAlibabaSearchResult(page, query, logFn);
      if (!directVerify.searchOk) {
        logFn('Retry search URL once for "' + query + '"');
        await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
        await humanDelay(4000, 6000);
        directVerify = await verifyAlibabaSearchResult(page, query, logFn);
      }
      return {
        page,
        searchOk: directVerify.searchOk,
        query,
        finalUrl: directVerify.finalUrl || page.url(),
        listingsVisible: directVerify.listingsVisible,
        blocked: directVerify.blocked || false
      };
    } catch (e) {
      logFn('Direct search URL failed: ' + e.message);
      return { page, searchOk: false, query, finalUrl: page.url() || '', listingsVisible: false, blocked: false };
    }
  }

  let ok = false;

  if (query) {
    ok = await alibabaSearchOnHomepage(page, query, timeout, logFn);
    if (!ok && (await detectCaptchaOrBlock(page))) {
      ok = await recoverAlibabaSearchFromCaptcha(page, query, timeout, logFn);
    }
  }

  if (!ok && query && !(await detectCaptchaOrBlock(page))) {
    logFn('Fallback: direct search URL');
    try {
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
      await humanDelay(4000, 6000);
      const fb = await verifyAlibabaSearchResult(page, query, logFn);
      ok = fb.searchOk;
    } catch (e) {
      logFn('Direct search URL failed: ' + e.message);
    }
  }

  if (!ok && (await detectCaptchaOrBlock(page))) {
    logFn(
      'Search still blocked after auto slide attempts. Re-run once, or set RPA_CHROME_DEBUG_PORT=9222 to use your normal Chrome profile.'
    );
  }

  await page.bringToFront().catch(() => {});
  if (!(await alibabaHasProductListings(page))) {
    try {
      await page.waitForSelector(
        '.organic-list-offer, .J-offer-wrapper, [class*="search-card"], [class*="product"], [data-content="product"]',
        { timeout: 20000 }
      );
      logFn('Product listings visible');
    } catch (_) {
      logFn('Listings may still load — waiting…');
      await humanDelay(4000, 6000);
    }
  } else {
    logFn('Product listings visible');
  }

  logFn('Now at: ' + (page.url() || '').slice(0, 90));
  await page.bringToFront().catch(() => {});
  const verify = await verifyAlibabaSearchResult(page, query, logFn);
  return { page, searchOk: verify.searchOk, query, finalUrl: verify.finalUrl, listingsVisible: verify.listingsVisible, blocked: verify.blocked };
}

async function clickAlibabaSubmitNotOtp(page, timeout, log) {
  const sendCodeVisible = await page
    .getByRole('button', { name: /^Send code$/i })
    .isVisible({ timeout: 800 })
    .catch(() => false);
  if (sendCodeVisible && !(await hasPasswordField(page))) {
    log('Refusing to click Send code — need password login first');
    return false;
  }

  const labels = ['Continue', 'Sign in', 'Log in', 'Login', 'Submit'];
  for (const label of labels) {
    if (label === 'Continue' && sendCodeVisible && !(await hasPasswordField(page))) continue;
    if (label === 'Continue' && (await hasPasswordField(page))) {
      const passEl = await findAlibabaPasswordField(page);
      const pv = passEl ? await passEl.inputValue().catch(() => '') : '';
      if (!pv || pv.length < 3) {
        log('Skip Continue — password field is empty');
        continue;
      }
    }
    if (await clickFirstVisibleText(page, [label], timeout, { exact: true, excludeSocial: true })) {
      log('Submitted: ' + label);
      return true;
    }
    if (await clickInAllFrames(page, label, timeout, { exact: true, excludeSocial: true })) {
      log('Submitted (frame): ' + label);
      return true;
    }
  }
  return false;
}

/**
 * Alibaba icbuLogin.htm — avoid OTP "Send code"; use password login, then search workflow.
 */
async function alibabaIcbuSignIn(page, creds, timeout, log) {
  const { email, password } = creds;

  if (isAlibabaRulesCenter(page)) {
    page = await escapeAlibabaRulesCenter(page, page.context(), log);
  }

  if (!(await isStillOnAlibabaLoginPage(page))) {
    await alibabaGoToHomepage(page, timeout, log);
    if (!(await alibabaClickSignIn(page, timeout, log))) {
      log('Sign in link not found — opening login page');
      try {
        await page.goto(SITE_LOGIN_URLS.alibaba, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await humanDelay(1800, 3000);
      } catch (e) {
        log('Alibaba login URL failed: ' + e.message);
        return { ok: false, reason: 'login_url_failed' };
      }
    } else {
      log('Clicked Sign in from homepage');
    }
  } else {
    log('On Alibaba login page');
  }

  await clickAlibabaRetryIfNeeded(page);

  if (await detectAlibabaSessionConfirm(page)) {
    log('Saved session — confirming Continue as…');
    if (await clickAlibabaSessionConfirmYes(page, timeout, log)) {
      await humanDelay(2000, 3500);
      if (await detectLoggedIn(page, 'alibaba')) {
        return { ok: true, url: page.url(), action: 'session_confirm', emailFilled: false, passwordFilled: false };
      }
    }
  }

  await alibabaSwitchToPasswordLogin(page, timeout, log);
  await humanDelay(800, 1400);

  const emailField = await findAlibabaEmailField(page);
  if (!emailField) {
    if (await clickAlibabaSessionConfirmYes(page, timeout, log)) {
      await humanDelay(2500, 4000);
      if (await detectLoggedIn(page, 'alibaba')) {
        return { ok: true, url: page.url(), action: 'session_confirm', emailFilled: false, passwordFilled: false };
      }
    }
    return { ok: false, reason: 'email_field_not_found' };
  }

  try {
    await emailField.waitFor({ state: 'visible', timeout: 12000 });
    const emailOk = await fillAlibabaEmailRobust(page, email, timeout, log);
    if (!emailOk) {
      log('Email field failed: could not verify email value');
      return { ok: false, reason: 'email_field_not_found' };
    }
  } catch (e) {
    log('Email field failed: ' + e.message);
    return { ok: false, reason: 'email_field_not_found' };
  }

  await humanDelay(800, 1400);
  await clickAlibabaRetryIfNeeded(page);

  if (!password || password.length < 3) {
    log('No password in credentials — check .env RPA_LOGIN_PASSWORD or queue poller');
    return { ok: false, reason: 'missing_password', partial: true, needsPause: true };
  }

  await alibabaSwitchToPasswordLogin(page, timeout, log);
  await humanDelay(600, 1000);

  if (await detectAlibabaOtpMode(page)) {
    log('OTP/Send code screen — switching to password login');
    await alibabaSwitchToPasswordLogin(page, timeout, log);
    await humanDelay(1000, 1800);
  }

  // Password on same page as email — fill before any Continue (avoids "Cannot be empty").
  if (await hasPasswordField(page)) {
    const passOkSame = await fillAlibabaPasswordRobust(page, password, timeout, log);
    if (!passOkSame) {
      return {
        ok: false,
        reason: 'password_not_filled',
        partial: true,
        needsPause: true,
        message: 'Password did not fill on Alibaba login — check RPA_LOGIN_PASSWORD in .env'
      };
    }
  } else {
    await clickFirstVisibleText(page, ['Continue', 'Next'], timeout, { exact: true, excludeSocial: true });
    await humanDelay(900, 1600);
    await alibabaSwitchToPasswordLogin(page, timeout, log);
    await waitForPasswordField(page, 12000);
    if (!(await hasPasswordField(page))) {
      await alibabaForceClickText(page, /sign in with (?:a )?password/i, timeout, log);
      await humanDelay(400, 800);
    }
  }

  const passOk = (await alibabaPasswordHasValue(page))
    ? true
    : await fillAlibabaPasswordRobust(page, password, timeout, log);
  if (!passOk) {
    if (await detectCaptchaOrBlock(page)) {
      return { ok: false, reason: 'captcha_required', partial: true, needsPause: true };
    }
    return {
      ok: false,
      reason: 'password_not_filled',
      partial: true,
      needsPause: true,
      message:
        'Password did not stick on Alibaba login. Type password manually, click Continue, then press Enter in the terminal.'
    };
  }

  await humanDelay(500, 1100);
  await clickAlibabaRetryIfNeeded(page);
  if (!(await clickAlibabaSubmitNotOtp(page, timeout, log))) {
    log('No Continue button — try manual Continue');
  }
  await humanDelay(3000, 5000);

  // Auto-solve any CAPTCHA that appears immediately after submit
  if (await isSlideCaptchaVisible(page)) {
    log('Slide CAPTCHA after submit — auto-solving…');
    await trySolveAlibabaSlideCaptcha(page, log);
    await humanDelay(2000, 4000);
    // Re-click submit after CAPTCHA solve
    await clickAlibabaSubmitNotOtp(page, timeout, log);
    await humanDelay(3000, 5000);
  }

  await alibabaRetryGlitchAndContinue(page, timeout, log);

  if (await detectAlibabaTemporaryGlitch(page)) {
    log('Temporary glitch after login — RPA auto-recovering (no manual step)…');
    const rounds = isQueueRpaMode() ? 3 : 1;
    for (let r = 0; r < rounds; r++) {
      const gr = await alibabaRecoverFromGlitch(page, timeout, log, { refillLogin: true });
      if (!gr.stillGlitch && (await detectLoggedIn(page))) {
        return { ok: true, url: page.url(), emailFilled: true, passwordFilled: true };
      }
      await humanDelay(6000, 10000);
    }
    if (isQueueRpaMode()) {
      return {
        ok: false,
        reason: 'alibaba_glitch',
        partial: true,
        needsPause: false,
        emailFilled: true,
        passwordFilled: true,
        message: 'Alibaba temporary glitch — RPA will keep retrying login automatically.'
      };
    }
    return {
      ok: false,
      reason: 'alibaba_glitch',
      partial: true,
      needsPause: true,
      emailFilled: true,
      passwordFilled: true,
      message: 'Temporary glitch on Alibaba — RPA retrying.'
    };
  }

  if (await detectAlibabaLoginError(page)) {
    log('Alibaba rejected email/password');
    return {
      ok: false,
      reason: 'invalid_credentials',
      partial: true,
      needsPause: true,
      emailFilled: true,
      passwordFilled: true,
      message:
        'Wrong email or password, or account not created yet. Say "signup and login" for a new account, or fix password and press Enter in terminal.'
    };
  }

  if (await detectCaptchaOrBlock(page)) {
    // Try to auto-solve slide CAPTCHA before giving up
    if (await isSlideCaptchaVisible(page)) {
      log('Slide CAPTCHA after login submit — auto-solving…');
      const solved = await trySolveAlibabaSlideCaptcha(page, log);
      if (solved.ok) {
        await humanDelay(3000, 5000);
        // Re-click submit after solving
        await clickAlibabaSubmitNotOtp(page, timeout, log);
        await humanDelay(4000, 6000);
      }
    }
    // Check again after auto-solve attempt
    if (await detectCaptchaOrBlock(page)) {
      return {
        ok: false,
        reason: 'captcha_required',
        partial: true,
        needsPause: true,
        message: 'Complete CAPTCHA in Chrome, then press Enter in the terminal.'
      };
    }
  }

  const setup = await completeSetupAccountIfPresent(page, { timeout, log });
  if (setup.ok) {
    return { ok: true, url: page.url(), setupAccount: true, emailFilled: true, passwordFilled: true };
  }

  if (await detectLoggedIn(page)) {
    return { ok: true, url: page.url(), emailFilled: true, passwordFilled: true };
  }

  if ((await isStillOnAlibabaLoginPage(page)) && !(await alibabaPasswordHasValue(page, 3))) {
    log('Still on login page with empty password — not marking success');
    return {
      ok: false,
      reason: 'password_not_filled',
      partial: true,
      needsPause: true,
      emailFilled: true,
      passwordFilled: false
    };
  }

  if (await isStillOnAlibabaLoginPage(page) && (await alibabaPasswordHasValue(page, 3))) {
    log('On login page but password filled — may need CAPTCHA or second Continue');
    return {
      ok: false,
      reason: 'captcha_or_confirm',
      partial: true,
      needsPause: true,
      emailFilled: true,
      passwordFilled: true,
      message: 'Email and password are filled. Click Continue, complete CAPTCHA if shown, then press Enter in terminal.'
    };
  }

  return finishSignInSubmit(page, { siteId: 'alibaba', timeout, log });
}

/**
 * Playwright: full automatic sign-in attempt (register only if sign-in missing).
 * @param {import('playwright').Page} page
 * @param {{ siteId?: string, allowRegister?: boolean, timeout?: number }} opts
 */
async function autoSignInPlaywright(page, opts = {}) {
  const { email, password } = getLoginCredentials();
  const siteId = opts.siteId || 'generic';
  const timeout = opts.timeout || 8000;
  const allowRegister = opts.allowRegister !== false;

  if (!email || !password) {
    return {
      ok: false,
      reason: 'missing_credentials',
      message: isVoiceOnlyMode()
        ? 'Provide email, first name, last name, and password in your voice command'
        : 'Set RPA_LOGIN_EMAIL and RPA_LOGIN_PASSWORD in .env or use voice credentials'
    };
  }

  const log = (msg) => console.log(`[login/${siteId}]`, msg);

  if (siteId === 'alibaba') {
    return alibabaIcbuSignIn(page, { email, password }, timeout, log);
  }

  await dismissCookiesPlaywright(page, timeout);

  const loginUrl = SITE_LOGIN_URLS[siteId];
  if (loginUrl) {
    try {
      await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await humanDelay(1500, 2800);
      log('Opened dedicated login URL');
    } catch (e) {
      log('Login URL failed, trying header Sign in: ' + e.message);
    }
  }

  if (!loginUrl || !(await hasPasswordField(page))) {
    await clickFirstVisibleText(page, SIGN_IN_LABELS, timeout);
    await clickLoginLinks(page, timeout);
    if (!allowRegister) {
      /* skip register */
    } else if (!(await hasPasswordField(page))) {
      await clickFirstVisibleText(page, REGISTER_LABELS, timeout);
    }
    await page.waitForTimeout(2000);
  }

  await dismissCookiesPlaywright(page, timeout);

  const extras = SITE_LOGIN_EXTRAS[siteId] || SITE_LOGIN_EXTRAS.generic;
  const preEmailLabels =
    siteId === 'alibaba'
      ? ['Continue with email', 'Sign in with Email', 'Sign in with password']
      : [...EMAIL_CONTINUE_LABELS, ...extras];
  for (const label of preEmailLabels) {
    await clickFirstVisibleText(page, [label], 4000, { excludeSocial: true });
    await clickInAllFrames(page, label, timeout, { excludeSocial: true });
    await page.waitForTimeout(800);
  }

  let emailFilled =
    (await fillFirstVisible(page, EMAIL_SELECTORS, email, timeout)) ||
    (await fillInAllFrames(page, EMAIL_SELECTORS, email, timeout));
  if (!emailFilled) {
    return { ok: false, reason: 'email_field_not_found' };
  }
  log('Email entered');
  await humanDelay(800, 1600);
  await clickAlibabaRetryIfNeeded(page);

  await revealPasswordStep(page, siteId, timeout);
  const passwordReady = await waitForPasswordField(page, 12000);
  if (!passwordReady) {
    await revealPasswordStep(page, siteId, timeout);
    await waitForPasswordField(page, 8000);
  }

  let passFilled =
    (await fillFirstVisible(page, PASSWORD_SELECTORS, password, timeout)) ||
    (await fillInAllFrames(page, PASSWORD_SELECTORS, password, timeout));
  if (!passFilled) {
    passFilled = await typePasswordFallback(page, password);
  }
  if (!passFilled) {
    const googleOk = await tryGoogleOAuthSignIn(page.context(), email, password, log);
    if (googleOk) {
      await page.waitForTimeout(5000);
      return { ok: true, url: page.url(), via: 'google_oauth' };
    }
  }
  if (!passFilled) {
    if (await detectCaptchaOrBlock(page)) {
      return {
        ok: false,
        reason: 'captcha_required',
        partial: true,
        needsPause: true,
        message: 'Complete CAPTCHA on screen, then run with --pause or press Enter when done.'
      };
    }
    return { ok: false, reason: 'password_field_not_found', partial: true };
  }
  log('Password entered');

  const setup = await completeSetupAccountIfPresent(page, { timeout, log });
  if (setup.ok) {
    return { ok: true, url: page.url(), setupAccount: true, emailFilled: true, passwordFilled: true };
  }

  return finishSignInSubmit(page, { siteId, timeout, log });
}

/** Login only — used after register + pause for new users. */
async function loginOnlyPlaywright(page, opts = {}) {
  const siteId = opts.siteId || 'generic';
  const creds = getLoginCredentials();
  const timeout = opts.timeout || 10000;
  const log = (msg) => console.log(`[login/${siteId}]`, msg);

  if (await detectLoggedIn(page, siteId)) {
    return { ok: true, action: 'already_logged_in', url: page.url(), authMode: 'login' };
  }

  return siteLoginOnly(page, siteId, creds, timeout, log);
}

/**
 * Call after user completes CAPTCHA/OTP (--pause) when autoSignIn returned partial/captcha.
 */
async function completeSignInAfterPause(page, opts = {}) {
  const { email, password } = getLoginCredentials();
  const siteId = opts.siteId || 'generic';
  const timeout = opts.timeout || 10000;
  const log = (msg) => console.log(`[auth/${siteId}]`, msg);

  if (await detectLoggedIn(page)) {
    if (!isSiteRegistered(siteId)) persistRegistration(siteId, email, log);
    return { ok: true, action: 'already_logged_in', url: page.url() };
  }

  if (await detectCaptchaOrBlock(page)) {
    return { ok: false, reason: 'captcha_required', needsPause: true };
  }

  if (await detectEmailVerification(page)) {
    log('Complete email verification in inbox, then workflow continues');
  }

  await clickAlibabaRetryIfNeeded(page);
  if (siteId === 'alibaba') {
    await alibabaRecoverFromGlitch(page, timeout, log);
    if (await detectLoggedIn(page)) {
      persistRegistration(siteId, email, log);
      return { ok: true, action: 'logged_in_after_glitch', url: page.url() };
    }
  }

  const creds = getLoginCredentials();
  const setup = await completeSetupAccountIfPresent(page, { timeout, log });
  if (setup.ok) {
    persistRegistration(siteId, creds.email, log);
    return { ok: true, url: page.url(), action: 'setup_account_after_pause' };
  }

  const googleOk = await tryGoogleOAuthSignIn(page.context(), email, password, log);
  if (googleOk) {
    await page.waitForTimeout(4000);
    return { ok: true, url: page.url(), via: 'google_oauth' };
  }

  let passFilled =
    (await fillFirstVisible(page, PASSWORD_SELECTORS, password, timeout)) ||
    (await fillInAllFrames(page, PASSWORD_SELECTORS, password, timeout)) ||
    (await typePasswordFallback(page, password));

  if (!passFilled && email) {
    const emailMissing = !(await page.locator(EMAIL_SELECTORS.join(', ')).first().inputValue().catch(() => ''));
    if (emailMissing) {
      await fillFirstVisible(page, EMAIL_SELECTORS, email, timeout);
      await revealPasswordStep(page, siteId, timeout);
      await waitForPasswordField(page, 8000);
      passFilled =
        (await fillFirstVisible(page, PASSWORD_SELECTORS, password, timeout)) ||
        (await typePasswordFallback(page, password));
    }
  }

  if (!passFilled) {
    await fillAllPasswordFields(page, password, timeout);
    await clickFirstVisibleText(page, REGISTER_SUBMIT_LABELS, timeout, { excludeSocial: true });
    await page.waitForTimeout(3000);
    if (await detectLoggedIn(page)) {
      return { ok: true, action: 'register_after_pause', url: page.url() };
    }
    return { ok: false, reason: 'password_field_not_found', partial: true };
  }
  log('Password entered (after pause)');
  const done = await finishSignInSubmit(page, { siteId, timeout, log });
  if (done.ok || (await detectLoggedIn(page))) {
    persistRegistration(siteId, creds.email, log);
  }
  return done;
}

async function fillAllPasswordFields(page, password, timeout) {
  let filled = 0;
  for (const sel of PASSWORD_SELECTORS) {
    const loc = page.locator(sel);
    const n = await loc.count().catch(() => 0);
    for (let i = 0; i < Math.min(n, 4); i++) {
      const el = loc.nth(i);
      if (await el.isVisible({ timeout: 1000 }).catch(() => false)) {
        if (await fillLocator(el, password, timeout)) filled++;
      }
    }
  }
  for (const frame of page.frames()) {
    for (const sel of PASSWORD_SELECTORS) {
      const loc = frame.locator(sel);
      const n = await loc.count().catch(() => 0);
      for (let i = 0; i < Math.min(n, 4); i++) {
        const el = loc.nth(i);
        if (await el.isVisible({ timeout: 800 }).catch(() => false)) {
          if (await fillLocator(el, password, timeout)) filled++;
        }
      }
    }
  }
  return filled > 0;
}

async function acceptTermsIfPresent(page) {
  try {
    const terms = page.locator(
      'input[type="checkbox"]:near(:text("terms")), input[type="checkbox"]:near(:text("agree")), input[type="checkbox"]:near(:text("policy"))'
    );
    const n = await terms.count().catch(() => 0);
    for (let i = 0; i < Math.min(n, 3); i++) {
      const box = terms.nth(i);
      if (await box.isVisible({ timeout: 800 }).catch(() => false)) {
        const checked = await box.isChecked().catch(() => true);
        if (!checked) await box.check({ force: true }).catch(() => box.click({ force: true }));
      }
    }
  } catch (_) {}
  await clickFirstVisibleText(page, ['I agree', 'Agree', 'Accept terms'], 2000, { excludeSocial: false });
}

async function detectLoggedInAnyTab(context, siteId) {
  if (!context) return { loggedIn: false, page: null };
  const pages = (context.pages() || []).filter((p) => !p.isClosed());
  for (const p of pages) {
    try {
      if (await detectLoggedIn(p, siteId)) return { loggedIn: true, page: p };
    } catch (_) {}
  }
  return { loggedIn: false, page: pages[pages.length - 1] || null };
}

async function detectLoggedIn(page, siteId) {
  const url = page.url().toLowerCase();
  const sid =
    siteId ||
    (/flipkart\.com/i.test(url) ? 'flipkart' : /alibaba\.com/i.test(url) ? 'alibaba' : '');

  if (/flipkart\.com/i.test(url) || sid === 'flipkart') {
    if (isFlipkartAuthPage(url)) return false;
    if (await detectFlipkartOtp(page)) return false;
    if (!isFlipkartAuthPage(url) && !/\/account\/(login|signup)/i.test(url)) {
      const onOtpOrForm =
        (await detectFlipkartOtp(page)) ||
        ((await hasPasswordField(page)) &&
          (await page.locator('text=/login|sign in|request otp/i').first().isVisible({ timeout: 600 }).catch(() => false)));
      if (!onOtpOrForm) return true;
    }
  }

  if (/login|signin|sign-in|register|signup|passport|union_reg|rulechannel/i.test(url)) {
    return false;
  }
  const signInBtn = await page
    .getByRole('button', { name: /^Sign in$/i })
    .isVisible({ timeout: 800 })
    .catch(() => false);
  if (signInBtn) return false;
  const signedIn = await page
    .locator('text=/sign out|log out|logout|my alibaba|seller center|my account/i')
    .first()
    .isVisible({ timeout: 1200 })
    .catch(() => false);
  return signedIn;
}

const MANUAL_AUTH_REASONS = new Set([
  'captcha_required',
  'captcha_or_block',
  'captcha_or_confirm',
  'email_verification',
  'alibaba_glitch',
  'rules_center',
  'register_pending',
  'register_submit_unknown',
  'register_password_not_filled',
  'password_not_filled',
  'invalid_credentials',
  'auth_wait_timeout',
  'slide_captcha',
  'otp_required'
]);

/** True when user must complete OTP / CAPTCHA / email verify in the browser. */
async function needsManualAuthIntervention(page, loginResult = {}) {
  const siteId = loginResult.siteId || '';
  if (loginResult.ok && (await detectLoggedIn(page, siteId))) return false;
  if (
    loginResult.reason === 'email_field_not_found' &&
    (siteId === 'alibaba' || /login\.alibaba\.com/i.test(page.url() || '')) &&
    (await detectAlibabaSessionConfirm(page))
  ) {
    return false;
  }
  if (loginResult.needsPause) return true;
  if (MANUAL_AUTH_REASONS.has(loginResult.reason)) return true;
  if (await detectCaptchaOrBlock(page)) return true;
  if (await detectFlipkartOtp(page)) return true;
  if (await detectAlibabaOtpMode(page)) return true;
  if (await detectAlibabaSlideCaptcha(page)) return true;
  if (await detectEmailVerification(page)) return true;
  if (isAlibabaRulesCenter(page)) return true;
  if (await detectAlibabaTemporaryGlitch(page)) return true;
  if (await detectAlibabaLoginError(page)) return true;
  if (
    (siteId === 'alibaba' || /login\.alibaba\.com/i.test(page.url() || '')) &&
    (await detectAlibabaSessionConfirm(page))
  ) {
    return false;
  }
  if (!(await detectLoggedIn(page, siteId)) && (await isStillOnAlibabaLoginPage(page))) return true;
  if (/flipkart\.com/i.test(page.url() || '') && isFlipkartAuthPage(page.url())) return true;
  return false;
}

/**
 * Ensure Alibaba session before messenger/chat RPA (reply watcher, supplier reply queue).
 * Runs full icbu login when redirected to login.alibaba.com.
 */
async function ensureAlibabaLoggedIn(page, context, log, opts = {}) {
  const logFn = log || (() => {});
  const timeout =
    opts.timeout ||
    parseInt(process.env.RPA_LOGIN_TIMEOUT_MS || '', 10) ||
    120000;

  if (context) {
    const sessionCheck = await detectLoggedInAnyTab(context, 'alibaba');
    if (sessionCheck.loggedIn && sessionCheck.page) {
      await sessionCheck.page.bringToFront().catch(() => {});
      return { ok: true, page: sessionCheck.page };
    }
  }

  if (page && (await detectLoggedIn(page, 'alibaba'))) {
    return { ok: true, page };
  }

  const onLoginPage =
    page &&
    ((await isStillOnAlibabaLoginPage(page)) || /login\.alibaba\.com/i.test(page.url() || ''));

  if (!onLoginPage) {
    return { ok: true, page };
  }

  const creds = getLoginCredentials();
  if (!creds.email || !creds.password) {
    logFn('[login] Missing RPA_LOGIN_EMAIL / RPA_LOGIN_PASSWORD in .env');
    return { ok: false, reason: 'missing_password' };
  }

  logFn('[login] Alibaba sign-in required — filling email + password…');
  let result = await alibabaIcbuSignIn(page, creds, timeout, logFn);

  if (!result.ok || !(await detectLoggedIn(page, 'alibaba'))) {
    logFn('[login] Waiting for CAPTCHA / glitch recovery…');
    await waitForManualAuthComplete(page, {
      maxMs: timeout,
      log: logFn,
      siteId: 'alibaba',
      timeout
    });
    if (!(await detectLoggedIn(page, 'alibaba'))) {
      result = await alibabaRefillAndSubmitLogin(page, timeout, logFn);
    }
  }

  if (context) {
    const sessionCheck = await detectLoggedInAnyTab(context, 'alibaba');
    if (sessionCheck.loggedIn && sessionCheck.page) {
      await sessionCheck.page.bringToFront().catch(() => {});
      return { ok: true, page: sessionCheck.page };
    }
  }

  if (await detectLoggedIn(page, 'alibaba')) {
    return { ok: true, page };
  }

  return {
    ok: false,
    reason: result?.reason || 'alibaba_login_required',
    partial: true,
    needsPause: true
  };
}

/** Poll until logged in; auto-clicks "Continue as" Yes and glitch retry (no terminal Enter). */
async function waitForManualAuthComplete(page, opts = {}) {
  const maxMs = opts.maxMs || 180000;
  const log = opts.log || (() => {});
  const siteId = opts.siteId || '';
  const timeout = opts.timeout || 10000;
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    if (siteId === 'alibaba' || /alibaba\.com/i.test(page.url() || '')) {
      await tryAutoAlibabaAuthSteps(page, timeout, log);
    }
    if (await detectLoggedIn(page, opts.siteId)) return { ok: true, action: 'manual_auth_complete' };
    if (await isSlideCaptchaVisible(page)) {
      await trySolveAlibabaSlideCaptcha(page, log);
    }
    if (await detectCaptchaOrBlock(page) || (await detectAlibabaOtpMode(page))) {
      log('[auth] OTP/slide CAPTCHA — auto-solving or waiting…');
    } else {
      log('[auth] Waiting for login to finish…');
    }
    await page.waitForTimeout(2500);
  }
  return { ok: false, reason: 'auth_wait_timeout', needsPause: true };
}

/** After OTP/CAPTCHA: continue login and return auth result. */
async function resumeAuthAfterManual(page, opts = {}) {
  const siteId = opts.siteId || 'generic';
  const authMode = opts.authMode || 'login';
  const timeout = opts.timeout || 10000;
  const log = (msg) => console.log(`[auth/${siteId}]`, msg);

  if (siteId === 'alibaba') {
    await tryAutoAlibabaAuthSteps(page, timeout, log);
    await clickAlibabaRetryIfNeeded(page);
    await alibabaRetryGlitchAndContinue(page, timeout, log);
    if (await detectLoggedIn(page, siteId)) {
      return { ok: true, action: 'logged_in_after_session_confirm', url: page.url() };
    }
    if (isAlibabaRegisterUrl(page.url())) {
      log('Still on signup form — clicking Create Account');
      await clickAlibabaSignupSubmit(page, timeout, log);
      await humanDelay(4000, 6000);
    }
  }

  if (await detectLoggedIn(page, siteId)) {
    return { ok: true, action: 'logged_in_after_manual', url: page.url() };
  }

  const creds = getLoginCredentials();
  return siteLoginOnly(page, siteId, creds, timeout, log);
}

async function detectAccountExistsOnPage(page) {
  return page
    .locator(
      'text=/already (?:registered|exists|have an account)|account exists|email (?:is )?already|sign in instead|log in instead/i'
    )
    .first()
    .isVisible({ timeout: 1200 })
    .catch(() => false);
}

async function detectEmailVerification(page) {
  return page
    .locator('text=/verify your email|verification email|check your (?:inbox|email)|confirm your email/i')
    .first()
    .isVisible({ timeout: 1200 })
    .catch(() => false);
}

async function finishSignInSubmit(page, { timeout, log }) {
  await clickFirstVisibleText(page, SUBMIT_LABELS, timeout, { excludeSocial: true });
  await clickInAllFrames(page, 'Sign in', timeout, { excludeSocial: true });
  await page.waitForTimeout(6000);

  const url = page.url();
  if (await detectCaptchaOrBlock(page)) {
    return { ok: false, reason: 'captcha_or_block', url, needsPause: true };
  }

  log('Sign-in submitted');
  return { ok: true, url, emailFilled: true, passwordFilled: true };
}

async function detectAlibabaRetryError(page) {
  return page
    .getByText(/click to retry/i)
    .first()
    .isVisible({ timeout: 800 })
    .catch(() => false);
}

async function detectCaptchaOrBlock(page) {
  if (await detectAlibabaRetryError(page)) return true;

  const url = page.url().toLowerCase();
  if (/punish|captcha|baxia|x5sec|verify|challenge/i.test(url)) return true;

  const iframeCaptcha = await page
    .locator('iframe[src*="captcha" i], iframe[src*="punish" i], iframe#baxia-dialog-content')
    .first()
    .isVisible({ timeout: 800 })
    .catch(() => false);
  if (iframeCaptcha) return true;

  const textHit = await page
    .locator('text=/unusual traffic|captcha|verify you are human|slide to verify|security check/i')
    .first()
    .isVisible({ timeout: 800 })
    .catch(() => false);
  return textHit;
}

async function dismissCookiesPlaywright(page, timeout) {
  for (const label of COOKIE_LABELS) {
    try {
      const btn = page.getByRole('button', { name: new RegExp(`^${label}$`, 'i') }).first();
      if (await btn.isVisible({ timeout: 1500 }).catch(() => false)) {
        await btn.click({ timeout });
        await page.waitForTimeout(500);
      }
    } catch (_) {}
  }
}

async function elementText(el) {
  try {
    return ((await el.textContent()) || (await el.getAttribute('aria-label')) || '').trim();
  } catch (_) {
    return '';
  }
}

function isSocialLoginText(text) {
  return SOCIAL_LOGIN_PATTERN.test(text || '');
}

async function clickFirstVisibleText(page, labels, timeout, opts = {}) {
  const excludeSocial = opts.excludeSocial !== false;
  const exact = opts.exact === true;

  for (const label of labels) {
    const pattern = exact ? new RegExp(`^${label}$`, 'i') : new RegExp(label, 'i');

    for (const role of ['link', 'button']) {
      try {
        const loc = page.getByRole(role, { name: pattern });
        const n = await loc.count().catch(() => 0);
        for (let i = 0; i < Math.min(n, 8); i++) {
          const el = loc.nth(i);
          if (!(await el.isVisible({ timeout: 1500 }).catch(() => false))) continue;
          const text = await elementText(el);
          if (excludeSocial && isSocialLoginText(text)) continue;
          if (exact && !new RegExp(`^${label}$`, 'i').test(text)) continue;
          if (/^send code$/i.test(text)) continue;
          if (/membership agreement|rules list|rules center|free membership/i.test(text)) continue;
          await humanClick(page, el, timeout);
          return true;
        }
      } catch (_) {}
    }

    try {
      const text = page.getByText(new RegExp(`^${label}$`, 'i')).first();
      if (await text.isVisible({ timeout: 2000 }).catch(() => false)) {
        const t = await elementText(text);
        if (excludeSocial && isSocialLoginText(t)) continue;
        if (/^send code$/i.test(t)) continue;
        if (/membership agreement|rules list|rules center/i.test(t)) continue;
        await humanClick(page, text, timeout);
        return true;
      }
    } catch (_) {}

    if (/other ways|password/i.test(label)) {
      if (await alibabaForceClickText(page, new RegExp(label, 'i'), timeout, () => {})) return true;
    }
  }
  return false;
}

async function clickAlibabaRetryIfNeeded(page) {
  try {
    const retry = page.getByText(/click to retry/i).first();
    if (await retry.isVisible({ timeout: 1500 }).catch(() => false)) {
      await humanClick(page, retry, 5000);
      await humanDelay(1200, 2200);
      return true;
    }
  } catch (_) {}
  return false;
}

/** If Alibaba opened Google OAuth (Gmail account). */
async function tryGoogleOAuthSignIn(context, email, password, log) {
  if (!context) return false;
  for (const gp of context.pages()) {
    const url = gp.url();
    if (!/accounts\.google\.com/i.test(url)) continue;
    log('Google sign-in page detected — filling Gmail');
    try {
      const idField = gp.locator('#identifierId, input[type="email"]').first();
      if (await idField.isVisible({ timeout: 5000 }).catch(() => false)) {
        await idField.fill(email, { timeout: 8000 });
        await gp.getByRole('button', { name: /^Next$/i }).first().click({ timeout: 8000 });
        await gp.waitForTimeout(2500);
      }
      const passField = gp.locator('input[type="password"]').first();
      await passField.waitFor({ state: 'visible', timeout: 15000 }).catch(() => null);
      if (await passField.isVisible({ timeout: 3000 }).catch(() => false)) {
        await passField.fill(password, { timeout: 8000 });
        await gp.getByRole('button', { name: /^Next$/i }).first().click({ timeout: 8000 });
        await gp.waitForTimeout(4000);
        log('Google password submitted');
        return true;
      }
    } catch (e) {
      log('Google OAuth step failed: ' + e.message);
    }
  }
  return false;
}

async function isVisiblePasswordLocator(locator) {
  try {
    return await locator.isVisible({ timeout: 500 });
  } catch (_) {
    return false;
  }
}

async function findVisiblePasswordLocator(page) {
  for (const sel of PASSWORD_SELECTORS) {
    const main = page.locator(sel);
    const n = await main.count().catch(() => 0);
    for (let i = 0; i < Math.min(n, 6); i++) {
      const el = main.nth(i);
      if (await isVisiblePasswordLocator(el)) return el;
    }
  }
  for (const frame of page.frames()) {
    for (const sel of PASSWORD_SELECTORS) {
      const loc = frame.locator(sel);
      const n = await loc.count().catch(() => 0);
      for (let i = 0; i < Math.min(n, 6); i++) {
        const el = loc.nth(i);
        if (await isVisiblePasswordLocator(el)) return el;
      }
    }
  }
  return null;
}

async function hasPasswordField(page) {
  return !!(await findVisiblePasswordLocator(page));
}

async function waitForPasswordField(page, maxMs) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    if (await hasPasswordField(page)) return true;
    await page.waitForTimeout(400);
  }
  return false;
}

/** After email step — many sites (Alibaba, Amazon) show password only after Continue. */
async function revealPasswordStep(page, siteId, timeout) {
  await clickAlibabaRetryIfNeeded(page);

  const extras = SITE_LOGIN_EXTRAS[siteId] || [];
  const labels = [
    'Sign in with password',
    'Sign in with Password',
    ...extras.filter((l) => /password|email/i.test(l)),
    'Next'
  ];

  for (const label of labels) {
    await clickFirstVisibleText(page, [label], 3000, { excludeSocial: true });
    await clickInAllFrames(page, label, 3000, { excludeSocial: true });
    await page.waitForTimeout(600);
    if (await hasPasswordField(page)) return true;
  }

  try {
    const emailEl = page.locator('input[name="email"], ' + EMAIL_SELECTORS.join(', ')).first();
    if (await emailEl.isVisible({ timeout: 1000 }).catch(() => false)) {
      await emailEl.press('Enter').catch(() => {});
      await page.waitForTimeout(1200);
    }
  } catch (_) {}

  await clickAlibabaRetryIfNeeded(page);
  await clickFirstVisibleText(page, ['Continue'], 4000, { exact: true, excludeSocial: true });
  await clickInAllFrames(page, 'Continue', timeout, { exact: true, excludeSocial: true });
  await page.waitForTimeout(800);
  if (await hasPasswordField(page)) return true;

  await clickFirstVisibleText(page, ['Next', 'Sign in'], 3000, { exact: true, excludeSocial: true });
  return false;
}

async function typePasswordFallback(page, password) {
  const el = await findVisiblePasswordLocator(page);
  if (!el) return false;
  try {
    await humanFill(page, el, password, 3000);
    return true;
  } catch (_) {
    return false;
  }
}

async function clickLoginLinks(page, timeout) {
  const hrefs = ['login', 'signin', 'sign-in', 'passport', 'account'];
  for (const h of hrefs) {
    try {
      const link = page.locator(`a[href*="${h}" i]`).first();
      if (await link.isVisible({ timeout: 1500 }).catch(() => false)) {
        await link.click({ timeout });
        await page.waitForTimeout(1500);
        return true;
      }
    } catch (_) {}
  }
  return false;
}

async function fillLocator(page, el, value, timeout) {
  try {
    if (await humanFill(page, el, value, timeout)) return true;
    await el.fill(value, { timeout }).catch(() => {});
    return true;
  } catch (_) {
    return false;
  }
}

async function fillFirstVisible(page, selectors, value, timeout) {
  for (const sel of selectors) {
    try {
      const loc = page.locator(sel);
      const n = await loc.count().catch(() => 0);
      for (let i = 0; i < Math.min(n, 8); i++) {
        const el = loc.nth(i);
        if (await el.isVisible({ timeout: 1500 }).catch(() => false)) {
          if (await fillLocator(page, el, value, timeout)) return true;
        }
      }
    } catch (_) {}
  }
  return false;
}

async function fillInAllFrames(page, selectors, value, timeout) {
  for (const frame of page.frames()) {
    for (const sel of selectors) {
      try {
        const loc = frame.locator(sel);
        const n = await loc.count().catch(() => 0);
        for (let i = 0; i < Math.min(n, 8); i++) {
          const el = loc.nth(i);
          if (await el.isVisible({ timeout: 1200 }).catch(() => false)) {
            if (await fillLocator(page, el, value, timeout)) return true;
          }
        }
      } catch (_) {}
    }
  }
  return false;
}

async function clickInAllFrames(page, label, timeout, opts = {}) {
  const exact = opts.exact === true;
  const excludeSocial = opts.excludeSocial !== false;
  const pattern = exact ? new RegExp(`^${label}$`, 'i') : new RegExp(label, 'i');

  for (const frame of page.frames()) {
    try {
      const loc = frame.getByRole('button', { name: pattern });
      const n = await loc.count().catch(() => 0);
      for (let i = 0; i < Math.min(n, 6); i++) {
        const btn = loc.nth(i);
        if (!(await btn.isVisible({ timeout: 1000 }).catch(() => false))) continue;
        const text = await elementText(btn);
        if (excludeSocial && isSocialLoginText(text)) continue;
        if (exact && !new RegExp(`^${label}$`, 'i').test(text)) continue;
        await humanClick(page, btn, timeout);
        return true;
      }
    } catch (_) {}
  }
  return false;
}

module.exports = {
  SIGN_IN_LABELS,
  EMAIL_SELECTORS,
  PASSWORD_SELECTORS,
  detectAlibabaLoginError,
  detectAlibabaTemporaryGlitch,
  alibabaRecoverFromGlitch,
  alibabaRetryGlitchAndContinue,
  alibabaIcbuRegister,
  alibabaNewUserRegisterAndLogin,
  alibabaOpenNewUserSignup,
  prepareWorkflowBrowser,
  ensureWorkflowPage,
  safeNavigate,
  goToAlibabaProductSearch,
  verifyAlibabaSearchResult,
  isAlibabaProductSearchUrl,
  isAlibabaRulesCenter,
  closeAlibabaRulesCenterTabs,
  escapeAlibabaRulesCenter,
  getSiteAuthStartUrl,
  siteNewUserRegisterAndLogin,
  siteLoginOnly,
  flipkartRegister,
  flipkartSignIn,
  flipkartNewUserRegisterAndLogin,
  SITE_LOGIN_URLS,
  SITE_REGISTER_URLS,
  getLoginCredentials,
  setCredentialOverride,
  clearCredentialOverride,
  setVoiceOnlyMode,
  isVoiceOnlyMode,
  autoSignInPlaywright,
  autoRegisterPlaywright,
  autoLoginOrRegisterPlaywright,
  loginOnlyPlaywright,
  completeSetupAccountIfPresent,
  completeSignInAfterPause,
  needsManualAuthIntervention,
  waitForManualAuthComplete,
  resumeAuthAfterManual,
  detectCaptchaOrBlock,
  detectLoggedIn,
  detectLoggedInAnyTab,
  detectAlibabaOtpMode,
  detectAlibabaSlideCaptcha,
  trySolveAlibabaSlideCaptcha,
  detectAlibabaSessionConfirm,
  clickAlibabaSessionConfirmYes,
  tryAutoAlibabaAuthSteps,
  ensureAlibabaLoggedIn,
  alibabaRefillAndSubmitLogin,
  SITE_LOGIN_EXTRAS
};
