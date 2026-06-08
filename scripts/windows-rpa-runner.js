/**
 * Windows desktop RPA — Playwright (all websites, auto sign-in).
 *
 *   node scripts/windows-rpa-runner.js --headed "IndiaMART workflow login search water bottles send quotation"
 *   node scripts/windows-rpa-runner.js --headed --pause
 * Stealth: real Chrome, human-like input, saved session (lib/playwright-stealth.js)
 *
 * Credentials: real-time voice only (email, first/last name, password in command) unless RPA_VOICE_ONLY=0
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');

const RPA_ENV_JSON = path.join(__dirname, '..', '.jarvis-rpa-env.json');
if (fs.existsSync(RPA_ENV_JSON)) {
  try {
    const j = JSON.parse(fs.readFileSync(RPA_ENV_JSON, 'utf8'));
    if (j.RPA_LOGIN_EMAIL) process.env.RPA_LOGIN_EMAIL = String(j.RPA_LOGIN_EMAIL).trim();
    if (j.RPA_LOGIN_PASSWORD) process.env.RPA_LOGIN_PASSWORD = String(j.RPA_LOGIN_PASSWORD).trim();
  } catch (_) {}
}

const RPA_CMD_FILE = path.join(__dirname, '..', '.jarvis-rpa-command.txt');
const ROOT = path.join(__dirname, '..');
const { writeReport, clearReport } = require('../lib/rpa-task-result');

const axios = require('axios');
const { buildUiPathWorkflowPlan } = require('../lib/uipath-workflow');
const {
  detectAuthModeFromCommand,
  isNewUserAuthMode,
  resolveAuthMode,
  authModeDescription
} = require('../lib/website-rpa-workflow');
const { launchStealthBrowser, humanDelay, warmHomepageBehavior } = require('../lib/playwright-stealth');
const { closeUnneededTabs, collapseToSingleTab, recoverWorkPage, labelJarvisTab } = require('../lib/rpa-chrome-tabs');
const {
  runTopSuppliersOutreach,
  buildRfqChatMessage,
  wantsFullSupplierOutreach,
  isSupplierEmail
} = require('../lib/alibaba-supplier-rpa');
const { parseIntentFallback } = require('../rfq/rfq-pipeline');
const { chatNegotiationEnabled, mergeBuyerIntent } = require('../lib/rfq-buyer-safe-profile');
const { step, ok, fail, info, summaryBox } = require('../lib/rpa-step-log');
const { isSiteRegistered, loadSiteState } = require('../lib/rpa-account-state');
const {
  parseVoiceCredentials,
  stripCredentialsFromCommand,
  hasVoiceCredentials
} = require('../lib/voice-credentials');
const { loadVoiceSession, saveVoiceSession } = require('../lib/voice-session');
const {
  autoLoginOrRegisterPlaywright,
  loginOnlyPlaywright,
  autoRegisterPlaywright,
  completeSignInAfterPause,
  detectAlibabaLoginError,
  detectLoggedIn,
  detectLoggedInAnyTab,
  alibabaRetryGlitchAndContinue,
  prepareWorkflowBrowser,
  ensureWorkflowPage,
  safeNavigate,
  goToAlibabaProductSearch,
  isAlibabaRulesCenter,
  escapeAlibabaRulesCenter,
  needsManualAuthIntervention,
  waitForManualAuthComplete,
  resumeAuthAfterManual,
  detectAlibabaOtpMode,
  detectCaptchaOrBlock,
  tryAutoAlibabaAuthSteps,
  detectAlibabaSessionConfirm,
  getSiteAuthStartUrl,
  SITE_LOGIN_URLS,
  SITE_REGISTER_URLS,
  getLoginCredentials,
  setCredentialOverride,
  clearCredentialOverride,
  setVoiceOnlyMode
} = require('../lib/website-login-rpa');

const args = process.argv.slice(2);
const headed = args.includes('--headed') || args.includes('--pause');
const pauseMode = args.includes('--pause');
const fromFile = args.includes('--from-file');
const profileDir =
  process.env.RPA_CHROME_PROFILE_DIR ||
  path.join(__dirname, '..', '.jarvis-rpa-chrome-profile');
let command = args.filter((a) => !a.startsWith('--')).join(' ').trim() ||
  'Alibaba workflow login search water bottle suppliers chat collect email send quotation';

let rawVoiceCommand = command;
if (fromFile && fs.existsSync(RPA_CMD_FILE)) {
  rawVoiceCommand = fs.readFileSync(RPA_CMD_FILE, 'utf8').trim();
  command = rawVoiceCommand;
  console.log('[RPA] Command loaded from file (', command.length, 'chars)');
}

async function safePageDelay(context, page, ms, pinPage) {
  if (pinPage) {
    if (pinPage.isClosed()) {
      throw new Error('Task tab was closed — restart with: npm run rpa-start');
    }
    page = pinPage;
  } else {
    page = recoverWorkPage(context, page, (m) => console.log('[browser]', m));
  }
  if (!page) throw new Error('No browser tab available');
  await page.waitForTimeout(ms);
  return page;
}

async function fetchVoiceSessionFromServer() {
  if (!JARVIS_BASE) return null;
  try {
    const res = await axios.get(`${JARVIS_BASE}/api/jarvis/voice-session`, { timeout: 15000 });
    return res.data;
  } catch {
    return null;
  }
}

async function applyVoiceCredentials() {
  const remote = await fetchVoiceSessionFromServer();
  const session = loadVoiceSession();
  const fromPhrase = parseVoiceCredentials(command);
  const envCreds = {
    email: (process.env.RPA_LOGIN_EMAIL || '').trim(),
    password: (process.env.RPA_LOGIN_PASSWORD || '').trim()
  };
  const credentials = {
    ...(session?.credentials || {}),
    ...(remote?.credentials || {}),
    ...fromPhrase,
    ...envCreds
  };
  if (!credentials.password?.trim() && envCreds.password) credentials.password = envCreds.password;
  if (!credentials.email?.trim() && envCreds.email) credentials.email = envCreds.email;
  if (remote?.command && !stripCredentialsFromCommand(command)) {
    command = remote.command;
    rawVoiceCommand = remote.command;
  }
  if (hasVoiceCredentials(credentials)) {
    setCredentialOverride(credentials);
    const clean = stripCredentialsFromCommand(command) || session?.command;
    if (clean) command = clean;
    const authMode = resolveAuthMode(
      rawVoiceCommand || command,
      remote?.authMode || session?.authMode || 'auto'
    );
    saveVoiceSession({ command, credentials, authMode });
    console.log('[voice] Using credentials from speech/session:', credentials.email);
    if (!credentials.password) {
      console.warn('[voice] WARNING: password is empty — set RPA_LOGIN_PASSWORD in .env');
    }
    console.log('[voice] Auth mode:', authMode, '—', authModeDescription(authMode));
    if (credentials.firstName) {
      console.log('[voice] Name:', credentials.firstName, credentials.lastName || '');
    }
    return true;
  }
  return false;
}

const JARVIS_BASE = (process.env.JARVIS_PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, '');

function extractEmails(text) {
  const re = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  const loginEmail = getLoginCredentials().email.toLowerCase();
  return [...new Set((text.match(re) || []).filter((e) => isSupplierEmail(e, loginEmail)))];
}

async function sendQuotation(sellerEmail, sellerName, product) {
  const res = await axios.post(
    `${JARVIS_BASE}/api/rfq/send-quotation`,
    {
      email: sellerEmail,
      message: command,
      sellerName: sellerName || 'Seller',
      rpaFast: true,
      product: product || 'water bottle'
    },
    { timeout: 25000 }
  );
  return res.data;
}

async function enrichProfile(url) {
  const res = await axios.post(`${JARVIS_BASE}/api/rfq/enrich-profile`, { url }, { timeout: 90000 });
  return res.data;
}

async function run() {
  setVoiceOnlyMode(process.env.RPA_VOICE_ONLY !== '0');
  const hasVoice = await applyVoiceCredentials();
  if (!hasVoice) {
    console.error(
      '[voice] Required: speak or type credentials in the command, e.g.\n' +
        '  email you@gmail.com first name supriya last name AL password YourPass Alibaba workflow login search water bottles\n' +
        'Or run from phone first (saves to server), then same JARVIS_PUBLIC_URL on PC.'
    );
    process.exit(1);
  }
  const creds = getLoginCredentials();
  if (!creds.email || !creds.password) {
    console.error('[voice] Missing email or password in real-time credentials.');
    process.exit(1);
  }

  console.log('[JARVIS Windows RPA] Command:', command.slice(0, 120));
  console.log('[login] Using', creds.email.replace(/(.{2}).+(@.+)/, '$1***$2'));
  if (creds.firstName) {
    console.log('[register] Name:', creds.firstName, creds.lastName);
  }
  const plan = buildUiPathWorkflowPlan(command, { jarvisBaseUrl: JARVIS_BASE });
  const authMode = resolveAuthMode(
    rawVoiceCommand || command,
    plan.authMode || loadVoiceSession()?.authMode || 'auto'
  );
  console.log('[plan]', plan.summary);
  console.log('[auth]', authMode, '—', authModeDescription(authMode));
  console.log('[site]', plan.siteName, '| search:', plan.searchUrl);
  if (authMode === 'login') {
    console.log('[account] Voice said LOGIN — skipping registration');
  } else if (isNewUserAuthMode(authMode)) {
    console.log('[account] Voice said SIGNUP — new account flow, then login');
  } else if (isSiteRegistered(plan.site)) {
    console.log('[account] Auto: already registered — login only:', loadSiteState(plan.site)?.registeredAt);
  } else {
    console.log('[account] Auto: first run — register once, then login on future runs');
  }

  let playwright;
  try {
    playwright = require('playwright');
  } catch {
    console.error('\nRun: npm install playwright && npx playwright install chromium\n');
    process.exit(1);
  }

  console.log('[stealth] Real Chrome + anti-bot profile (human-like clicks/typing)');
  const siteStart = getSiteAuthStartUrl(plan.site, authMode) || plan.homeUrl;

  const { context: stealthCtx, page: stealthPage } = await launchStealthBrowser(playwright, {
    profileDir,
    headed: headed || pauseMode,
    startUrl: siteStart
  });
  const context = stealthCtx;
  let page = stealthPage;
  const taskTab = page;
  const queueMode = process.env.RPA_FROM_QUEUE === '1';
  const queueSearchOnly =
    queueMode &&
    plan.site === 'alibaba' &&
    process.env.RPA_FORCE_OUTREACH !== '1' &&
    !wantsFullSupplierOutreach(command) &&
    !wantsFullSupplierOutreach(rawVoiceCommand);
  let keepBrowserOpen = process.env.RPA_KEEP_BROWSER_OPEN !== '0';
  let outreachReport = null;

  try {
    if (queueSearchOnly) {
      console.log('[queue] Search-only — NEW tab for "' + plan.query + '" (will not reuse other tabs)');
      await taskTab.bringToFront().catch(() => {});
      page = taskTab;
    } else if (getSiteAuthStartUrl(plan.site, authMode)) {
      console.log(
        '[1/7] Open',
        plan.siteName,
        isNewUserAuthMode(authMode) ? 'homepage → signup' : 'homepage → login',
        '→',
        siteStart
      );
      page = await prepareWorkflowBrowser(context, page, siteStart, (m) => console.log('[browser]', m), {
        forceNavigate: true
      });
    } else {
      console.log('[1/7] Open', plan.homeUrl);
      page = await prepareWorkflowBrowser(context, page, plan.homeUrl, (m) => console.log('[browser]', m));
      await humanDelay(2000, 3500);
    }

    const authTimeout =
      parseInt(process.env.RPA_LOGIN_TIMEOUT_MS || '', 10) ||
      (queueMode ? 120000 : 10000);

    let loginResult;
    const sessionCheck = await detectLoggedInAnyTab(context, plan.site);
    if (sessionCheck.loggedIn && sessionCheck.page) {
      if (queueSearchOnly) {
        page = taskTab;
        await page.bringToFront().catch(() => {});
        console.log('[2/7] Logged in — using NEW task tab for "' + plan.query + '" (not switching to old tabs)');
      } else {
        page = sessionCheck.page;
        await page.bringToFront().catch(() => {});
        console.log('[2/7] Already logged in on existing Chrome tab — skipping auto login');
      }
      loginResult = { ok: true, action: 'session_restored', url: page.url() };
    } else if (await detectLoggedIn(page, plan.site)) {
      console.log('[2/7] Already logged in — skipping auto login');
      loginResult = { ok: true, action: 'session_restored', url: page.url() };
    } else {
      console.log(
        '[2/7] Auto auth:',
        isNewUserAuthMode(authMode) ? 'signup → login (RPA)' : 'login (RPA)',
        '— fully automatic in queue mode (timeout',
        authTimeout / 1000,
        's)'
      );
      try {
        loginResult = await autoLoginOrRegisterPlaywright(page, {
          siteId: plan.site,
          timeout: authTimeout,
          authMode,
          command,
          deferLoginAfterRegister: false
        });
      } catch (loginErr) {
        page = queueSearchOnly ? taskTab : recoverWorkPage(context, page, (m) => console.log('[browser]', m));
        console.warn('[auth] Login threw:', loginErr.message);
        loginResult = { ok: false, reason: 'login_exception', message: loginErr.message };
      }
    }
    loginResult.siteId = plan.site;
    console.log('[auth result]', JSON.stringify(loginResult));

    if (!(await detectLoggedIn(page)) && plan.site === 'alibaba') {
      if (await detectAlibabaSessionConfirm(page)) {
        console.log('[auth] Auto-clicking "Continue as" Yes…');
      }
      await tryAutoAlibabaAuthSteps(page, 10000, (m) => console.log('[auth]', m));
      if (await detectLoggedIn(page, plan.site)) {
        loginResult = { ok: true, action: 'session_confirm', url: page.url() };
        console.log('[auth] Logged in after session confirm');
      }
    }

    if (!(await detectLoggedIn(page)) && (await needsManualAuthIntervention(page, loginResult))) {
      const otp = await detectAlibabaOtpMode(page);
      console.log(
        otp
          ? '[auth] OTP detected — complete verification in Chrome'
          : '[auth] Waiting for CAPTCHA / OTP / email verify (auto-polling, no Enter needed)…'
      );

      const authWaitMs =
        parseInt(process.env.RPA_AUTH_WAIT_MS || '', 10) || (queueMode ? 360000 : 180000);
      console.log('[auth] RPA auto-wait up to', Math.round(authWaitMs / 1000), 's (no Enter needed)');
      const waited = await waitForManualAuthComplete(page, {
        maxMs: authWaitMs,
        siteId: plan.site,
        timeout: 15000,
        log: (m) => console.log(m)
      });
      if (!waited.ok && plan.site === 'alibaba') {
        const { alibabaRecoverFromGlitch } = require('../lib/website-login-rpa');
        console.log('[auth] Extended glitch recovery (RPA)…');
        await alibabaRecoverFromGlitch(page, 15000, (m) => console.log('[auth]', m), {
          maxAttempts: 12,
          refillLogin: true
        });
      }
      if (!waited.ok && !(await detectLoggedIn(page, plan.site))) {
        console.log('[auth] Auto-wait finished — RPA continuing (will retry login if needed).');
      }
      if (await detectLoggedIn(page, plan.site)) {
        loginResult = { ok: true, action: 'auth_auto_complete', url: page.url() };
      } else if (!(await detectLoggedIn(page))) {
        page = queueSearchOnly
          ? taskTab
          : await ensureWorkflowPage(context, page, (m) => console.log('[browser]', m));
        loginResult = await resumeAuthAfterManual(page, {
          siteId: plan.site,
          authMode,
          timeout: 10000
        });
        console.log('[auth after wait]', JSON.stringify(loginResult));
      }

      if (pauseMode && !queueMode && process.env.RPA_NO_STDIN_PAUSE !== '1' && !(await detectLoggedIn(page, plan.site))) {
        const onReg = /union_reg|login\.alibaba\.com\/reg/i.test(page.url() || '');
        console.log(
          onReg
            ? '\n>>> PAUSE (optional): Finish signup/CAPTCHA in Chrome, then press Enter…'
            : '\n>>> PAUSE (optional): Finish OTP/CAPTCHA in Chrome, then press Enter…'
        );
        await new Promise((r) => process.stdin.once('data', r));
        page = await ensureWorkflowPage(context, page, (m) => console.log('[browser]', m));
        loginResult = await resumeAuthAfterManual(page, {
          siteId: plan.site,
          authMode,
          timeout: 10000
        });
        console.log('[auth after Enter]', JSON.stringify(loginResult));
      }
    } else if (!loginResult.ok) {
      page = await safePageDelay(context, page, 4000, queueSearchOnly ? taskTab : null);
    } else {
      page = await safePageDelay(context, page, 2000, queueSearchOnly ? taskTab : null);
    }

    page = queueSearchOnly ? taskTab : await ensureWorkflowPage(context, page, (m) => console.log('[browser]', m));
    if (queueSearchOnly) {
      await page.bringToFront().catch(() => {});
    } else if (process.env.RPA_FROM_QUEUE === '1') {
      page = await closeUnneededTabs(context, page, {
        log: (m) => console.log('[browser]', m),
        preserveSupplierTabs: true
      });
    }
    if (plan.site === 'alibaba' && isAlibabaRulesCenter(page)) {
      console.log('[browser] Closing stuck Rules Center before product search');
      page = await escapeAlibabaRulesCenter(page, context, (m) => console.log('[browser]', m));
    }

    if (!(await detectLoggedIn(page)) && (await detectAlibabaLoginError(page))) {
      console.error(
        '[auth] Still not logged in (wrong password or account not created). Fix in Chrome or use signup and login.'
      );
    }

    if (plan.site === 'alibaba' && !queueSearchOnly) {
      console.log('[search] Warm-up on homepage before search (reduces unusual-traffic CAPTCHA)…');
      page = await ensureWorkflowPage(context, page, (m) => console.log('[browser]', m));
      await warmHomepageBehavior(page);
      await humanDelay(2000, 3500);
    }

    page = queueSearchOnly ? taskTab : page;
    await page.bringToFront().catch(() => {});

    console.log('[3/7] Product search:', plan.query, '→', plan.searchUrl);
    let searchOk = false;
    let searchFinalUrl = '';
    let listingsVisible = false;
    if (plan.site === 'alibaba') {
      const searchPage = queueSearchOnly ? taskTab : page;
      const searchResult = await goToAlibabaProductSearch(searchPage, context, plan.searchUrl, (m) =>
        console.log('[search]', m)
      );
      page = searchResult.page || searchPage;
      searchOk = !!searchResult.searchOk;
      searchFinalUrl = searchResult.finalUrl || page.url() || '';
      listingsVisible = !!searchResult.listingsVisible;
      if (await detectCaptchaOrBlock(page)) {
        const { trySolveAlibabaSlideCaptcha } = require('../lib/alibaba-slide-captcha');
        console.log('[search] Unusual traffic — auto slide verify…');
        await trySolveAlibabaSlideCaptcha(page, (m) => console.log('[search]', m));
        const { verifyAlibabaSearchResult } = require('../lib/website-login-rpa');
        const retry = await verifyAlibabaSearchResult(page, plan.query, (m) => console.log('[search]', m));
        searchOk = retry.searchOk;
        searchFinalUrl = retry.finalUrl || searchFinalUrl;
        listingsVisible = retry.listingsVisible;
      }
    } else {
      page = await safeNavigate(page, context, plan.searchUrl, (m) => console.log('[search]', m));
      await page.bringToFront().catch(() => {});
      searchOk = true;
      searchFinalUrl = page.url() || plan.searchUrl;
    }
    await safePageDelay(context, page, 5000, queueSearchOnly ? taskTab : null);
    if (await detectCaptchaOrBlock(page)) {
      const blockUrl = page.url();
      console.error(
        '[search] Alibaba blocked this session (unusual traffic / captcha). Complete verification in Chrome and rerun.'
      );
      throw new Error(`alibaba_unusual_traffic_block:${blockUrl}`);
    }
    if (plan.site === 'alibaba' && !searchOk) {
      const { verifyAlibabaSearchResult } = require('../lib/website-login-rpa');
      const finalCheck = await verifyAlibabaSearchResult(page, plan.query, (m) => console.log('[search]', m));
      searchOk = finalCheck.searchOk;
      searchFinalUrl = finalCheck.finalUrl || searchFinalUrl;
      listingsVisible = finalCheck.listingsVisible;
    }
    if (plan.site === 'alibaba' && !searchOk) {
      throw new Error(
        `alibaba_search_not_completed: no results for "${plan.query}" (url: ${(searchFinalUrl || page.url() || '').slice(0, 100)})`
      );
    }
    console.log(
      '[search] Chrome should show "' + plan.query + '" products (URL contains trade/search or SearchText=)'
    );
    await labelJarvisTab(page, `search: ${plan.query}`);

    if (process.env.RPA_FROM_QUEUE === '1') {
      try {
        const { registerQueueTab } = require('../lib/jarvis-tab-registry');
        registerQueueTab({
          queueId: process.env.RPA_QUEUE_ROW_ID || '',
          url: searchFinalUrl || page.url() || plan.searchUrl,
          label: plan.query,
          command
        });
      } catch (_) {}
    }

    const { isBrowserAutomationIntent } = require('../lib/natural-workflow-intent');
    // Force outreach when called from queue poller (RPA_FORCE_OUTREACH=1) or when command has chat keywords
    const doFullOutreach =
      plan.site === 'alibaba' &&
      (process.env.RPA_FORCE_OUTREACH === '1' ||
        wantsFullSupplierOutreach(command) ||
        wantsFullSupplierOutreach(rawVoiceCommand));

    let collectedEmails = [];

    if (doFullOutreach && plan.site === 'alibaba') {
      const maxSuppliers = plan.maxSuppliers || parseInt(process.env.RPA_TOP_SUPPLIERS || '3', 10) || 3;
      const buyerIntent = mergeBuyerIntent(parseIntentFallback(command), command, plan.query);
      step(4, 7, `Contact top ${maxSuppliers} suppliers — WATCH CHROME for chat typing`);
      if (chatNegotiationEnabled()) {
        info('Chat-until-quote ON: auto-reply qty/spec/shipping — no personal phone or home address');
      } else {
        info('Each supplier: open product → Chat now → type message → Send (set RPA_CHAT_UNTIL_QUOTE=1 for follow-up)');
      }
      let outreach;
      try {
        outreach = await runTopSuppliersOutreach(page, context, {
          maxSuppliers,
          searchUrl: plan.searchUrl,
          query: plan.query,
          command,
          intent: buyerIntent,
          loginEmail: creds.email,
          message: buildRfqChatMessage(plan.query, command, buyerIntent),
          enrichProfile,
          log: (m) => console.log('[outreach]', m)
        });
      } catch (e) {
        console.error('[outreach] Fatal error:', e.message);
        outreach = { ok: false, reason: e.message, suppliers: [], emails: [] };
      }
      outreachReport = outreach;
      collectedEmails = outreach.emails || [];
      page = await collapseToSingleTab(context, page, (m) => console.log('[browser]', m));
      page = recoverWorkPage(context, page, (m) => console.log('[browser]', m));
      console.log('[outreach] suppliers tried:', outreach.listingsTried || 0);
      console.log('[outreach] emails:', collectedEmails.join(', ') || 'none');
      for (const s of outreach.suppliers || []) {
        console.log(
          '[outreach] ',
          (s.listingUrl || s.url || '').slice(0, 70),
          '| chat:',
          s.chat?.reason || 'n/a',
          '| quote:',
          s.quotationReceived ? 'YES' : 'pending',
          '| emails:',
          (s.emails || []).join(',') || 'none'
        );
      }
    } else {
      // Browse-only mode: search results are visible in Chrome — no chat attempted
      step(4, 7, `Browse mode — showing "${plan.query}" products in Chrome`);
      info('Say "chat with suppliers about ' + plan.query + '" or "get quotation for ' + plan.query + '" to start supplier outreach');
    }

    if (!collectedEmails.length) {
      console.log('[5/7] Collect email from current page');
      page = recoverWorkPage(context, page, (m) => console.log('[browser]', m));
      if (!page || page.isClosed()) {
        console.warn('[5/7] No live tab — skipping email scrape');
      } else {
        const html = await page.content().catch(() => '');
        collectedEmails = extractEmails(html);
        const profileUrl = page.url();
        if (!collectedEmails.length && profileUrl.startsWith('http')) {
          try {
            const enriched = await enrichProfile(profileUrl);
            if (enriched.email) collectedEmails = [enriched.email];
            console.log('[enrich-profile]', enriched.email || 'none');
          } catch (e) {
            console.warn('[enrich-profile]', e.message);
          }
        }
      }
    } else {
      console.log('[5/7] Emails from supplier chats:', collectedEmails.join(', '));
    }

    step(6, 7, 'Quotation email (real supplier addresses only)');
    const realEmails = collectedEmails.filter((e) => isSupplierEmail(e, creds.email));
    if (!realEmails.length) {
      info('No supplier email found on page — chat RFQ is the main channel');
      info('Ignored Alibaba system addresses (Buyer_Help@service.alibaba.com, etc.)');
    }
    let sentCount = 0;
    for (let i = 0; i < Math.min(realEmails.length, 3); i++) {
      const em = realEmails[i];
      const sup =
        outreachReport?.suppliers?.[i]?.supplierName || `${plan.siteName} supplier ${i + 1}`;
      try {
        info(`Sending SMTP quotation to ${em}…`);
        const sent = await sendQuotation(em, sup, plan.query);
        ok(`Email sent to ${em}`);
        sentCount++;
      } catch (e) {
        fail(`Email to ${em}: ${e.response?.data?.error || e.message}`);
      }
      page = recoverWorkPage(context, page, (m) => console.log('[browser]', m));
      if (page && !page.isClosed()) await page.waitForTimeout(1500);
    }
    step(7, 7, 'Done — review in Chrome');
    if (!sentCount) {
      info('Website chat is where suppliers reply; email only when a real address is visible');
    }

    page = recoverWorkPage(context, page, (m) => console.log('[browser]', m));
    const finalPageUrl = page && !page.isClosed() ? page.url() : '';
    const rfqMsg = buildRfqChatMessage(plan.query, command);
    const report = {
      success: true,
      searchOk: plan.site === 'alibaba' ? searchOk : true,
      listingsVisible,
      finalUrl: searchFinalUrl || finalPageUrl || '',
      taskKind: doFullOutreach ? 'outreach' : 'browse',
      finishedAt: new Date().toISOString(),
      query: plan.query,
      searchUrl: plan.searchUrl,
      tabLabel: plan.query,
      tabUrl: searchFinalUrl || finalPageUrl || plan.searchUrl,
      quotationEmailsSent: sentCount,
      rfqChatMessage: rfqMsg,
      suppliers: (outreachReport?.suppliers || []).map((s) => ({
        supplierName: s.supplierName,
        listingUrl: s.listingUrl,
        pageUrl: s.url,
        rankMeta: s.rankMeta || null,
        messageSent: s.messageSent || s.chat?.messageSent,
        chatStatus: s.chat?.reason,
        quotationReceived: !!s.quotationReceived,
        quotation: s.quotation || s.negotiation?.quotation || null,
        negotiationTurns: s.negotiation?.turns?.length ?? 0,
        chatSnippets: s.chatSnippets || s.chat?.chatSnippets || [],
        emails: s.emails || []
      }))
    };
    // Add allEmails summary for queue poller
    report.allEmails = [...new Set(
      (outreachReport?.suppliers || []).flatMap(s => s.emails || []).filter(Boolean)
    )];
    writeReport(ROOT, report);

    const campaignId = (process.env.RPA_CAMPAIGN_ID || '').trim();
    if (campaignId && doFullOutreach && outreachReport) {
      try {
        const { persistOutreachResults } = require('../lib/conversation-engine/persist-outreach');
        const pr = persistOutreachResults(campaignId, outreachReport);
        info(`Conversation engine: ${pr.created || 0} active thread(s) — supplier replies will appear on /queue`);
      } catch (e) {
        console.warn('[conversation] Persist outreach failed:', e.message);
      }
    }

    const summaryLines = [
      `Search: ${plan.query}`,
      `Suppliers contacted: ${report.suppliers.length}`,
      `Chat sent: ${report.suppliers.filter((s) => s.chatStatus === 'message_sent').length}`,
      `Emails sent: ${sentCount}`,
      `Report: .jarvis-rpa-session-report.json`
    ];
    summaryBox(summaryLines);
    for (const s of report.suppliers) {
      const st = s.chatStatus === 'message_sent' ? '✓ CHAT SENT' : '✗ ' + (s.chatStatus || 'failed');
      console.log(`  ${st} | ${s.supplierName || 'Supplier'}`);
      console.log(`    Message: ${(s.messageSent || '').slice(0, 90)}…`);
    }

    if (keepBrowserOpen) {
      console.log('\n>>> Chrome stays OPEN so you can read supplier chats (Messages panel on the right).');
      await page.bringToFront().catch(() => {});
      if (process.env.RPA_FROM_QUEUE === '1') {
        if (doFullOutreach) {
          await labelJarvisTab(page, `outreach: ${plan.query}`);
          page = await collapseToSingleTab(context, page, (m) => console.log('[browser]', m));
          console.log('>>> Queue outreach done — supplier tab kept; search tabs preserved.');
        } else {
          await labelJarvisTab(page, `search: ${plan.query}`);
          page = await closeUnneededTabs(context, page, {
            log: (m) => console.log('[browser]', m),
            preserveSupplierTabs: true
          });
          const n = context.pages().filter((p) => !p.isClosed()).length;
          console.log('>>> Queue search done —', n, 'tab(s) open (one tab per queue command).');
          for (const p of context.pages()) {
            if (p.isClosed()) continue;
            const t = await p.title().catch(() => '');
            console.log('    Tab:', t.slice(0, 50), '|', (p.url() || '').slice(0, 60));
          }
        }
        console.log('\n[DONE]');
        process.exit(0);
      } else if (process.stdin.isTTY) {
        console.log('>>> Review conversations, then close Chrome yourself or press Enter in this terminal to end JARVIS RPA.');
        await new Promise((r) => process.stdin.once('data', r));
      } else {
        const reviewMs = parseInt(process.env.RPA_REVIEW_MS || '600000', 10);
        console.log('[review] Waiting', Math.round(reviewMs / 60000), 'min before auto-close (set RPA_KEEP_BROWSER_OPEN=0 to close immediately)');
        await page.waitForTimeout(reviewMs);
        keepBrowserOpen = false;
      }
    } else if (headed) {
      const reviewMs = parseInt(process.env.RPA_REVIEW_MS || '120000', 10);
      console.log('\nBrowser open', Math.round(reviewMs / 1000), 's for review…');
      await page.waitForTimeout(reviewMs);
    }
  } finally {
    const cdpAttached = process.env.RPA_CHROME_DEBUG_PORT && process.env.RPA_FROM_QUEUE === '1';
    if (context && !keepBrowserOpen && !cdpAttached) {
      await context.close();
    } else if (keepBrowserOpen || cdpAttached) {
      console.log('[browser] Chrome left open — tabs kept for queue commands.');
    }
  }

  console.log('\n[DONE]');
  clearCredentialOverride();
}

run().catch((e) => {
  clearCredentialOverride();
  console.error(e);
  const msg = e.message || String(e);
  try {
    writeReport(ROOT, {
      success: false,
      searchOk: false,
      failureReason: msg.slice(0, 400),
      finishedAt: new Date().toISOString()
    });
  } catch (_) {}
  process.exit(1);
});
