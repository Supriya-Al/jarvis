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

const RPA_CMD_FILE = path.join(__dirname, '..', '.jarvis-rpa-command.txt');

const axios = require('axios');
const { buildUiPathWorkflowPlan } = require('../lib/uipath-workflow');
const {
  detectAuthModeFromCommand,
  isNewUserAuthMode,
  resolveAuthMode,
  authModeDescription
} = require('../lib/website-rpa-workflow');
const { launchStealthBrowser, humanDelay, warmHomepageBehavior } = require('../lib/playwright-stealth');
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
    ...envCreds,
    ...(remote?.credentials || {}),
    ...(session?.credentials || {}),
    ...fromPhrase
  };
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
  let keepBrowserOpen = process.env.RPA_KEEP_BROWSER_OPEN !== '0';
  let outreachReport = null;

  try {
    if (getSiteAuthStartUrl(plan.site, authMode)) {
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

    console.log(
      '[2/7] Auto auth:',
      isNewUserAuthMode(authMode) ? 'signup → login (RPA)' : 'login (RPA)',
      '— pause only if OTP/CAPTCHA appears'
    );
    let loginResult = await autoLoginOrRegisterPlaywright(page, {
      siteId: plan.site,
      timeout: 10000,
      authMode,
      command,
      deferLoginAfterRegister: false
    });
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

      const waited = await waitForManualAuthComplete(page, {
        maxMs: 180000,
        siteId: plan.site,
        timeout: 10000,
        log: (m) => console.log(m)
      });
      if (!waited.ok) {
        console.log('[auth] Timed out — complete OTP/CAPTCHA in Chrome and re-run.');
      } else {
        loginResult = { ok: true, action: 'manual_auth_complete' };
      }
      if (!(await detectLoggedIn(page))) {
        page = await ensureWorkflowPage(context, page, (m) => console.log('[browser]', m));
        loginResult = await resumeAuthAfterManual(page, {
          siteId: plan.site,
          authMode,
          timeout: 10000
        });
        console.log('[auth after wait]', JSON.stringify(loginResult));
      }

      if (pauseMode && !(await detectLoggedIn(page, plan.site))) {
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
      await page.waitForTimeout(4000);
    } else {
      await page.waitForTimeout(2000);
    }

    page = await ensureWorkflowPage(context, page, (m) => console.log('[browser]', m));
    if (plan.site === 'alibaba' && isAlibabaRulesCenter(page)) {
      console.log('[browser] Closing stuck Rules Center before product search');
      page = await escapeAlibabaRulesCenter(page, context, (m) => console.log('[browser]', m));
    }

    if (!(await detectLoggedIn(page)) && (await detectAlibabaLoginError(page))) {
      console.error(
        '[auth] Still not logged in (wrong password or account not created). Fix in Chrome or use signup and login.'
      );
    }

    if (plan.site === 'alibaba') {
      console.log('[search] Warm-up on homepage before search (reduces unusual-traffic CAPTCHA)…');
      page = await ensureWorkflowPage(context, page, (m) => console.log('[browser]', m));
      await warmHomepageBehavior(page);
      await humanDelay(2000, 3500);
    }

    console.log('[3/7] Product search:', plan.query, '→', plan.searchUrl);
    if (plan.site === 'alibaba') {
      page = await goToAlibabaProductSearch(page, context, plan.searchUrl, (m) =>
        console.log('[search]', m)
      );
      if (await detectCaptchaOrBlock(page)) {
        const { trySolveAlibabaSlideCaptcha } = require('../lib/alibaba-slide-captcha');
        console.log('[search] Unusual traffic — auto slide verify…');
        await trySolveAlibabaSlideCaptcha(page, (m) => console.log('[search]', m));
      }
    } else {
      page = await safeNavigate(page, context, plan.searchUrl, (m) => console.log('[search]', m));
      await page.bringToFront().catch(() => {});
    }
    await page.waitForTimeout(5000);
    if (await detectCaptchaOrBlock(page)) {
      const blockUrl = page.url();
      console.error(
        '[search] Alibaba blocked this session (unusual traffic / captcha). Complete verification in Chrome and rerun.'
      );
      throw new Error(`alibaba_unusual_traffic_block:${blockUrl}`);
    }
    console.log(
      '[search] Chrome should show "' + plan.query + '" products (URL contains trade/search or SearchText=)'
    );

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
      const outreach = await runTopSuppliersOutreach(page, context, {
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
      outreachReport = outreach;
      collectedEmails = outreach.emails || [];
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
      const html = await page.content();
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
      await page.waitForTimeout(1500);
    }
    step(7, 7, 'Done — review in Chrome');
    if (!sentCount) {
      info('Website chat is where suppliers reply; email only when a real address is visible');
    }

    const reportPath = path.join(__dirname, '..', '.jarvis-rpa-session-report.json');
    const rfqMsg = buildRfqChatMessage(plan.query, command);
    const report = {
      finishedAt: new Date().toISOString(),
      query: plan.query,
      searchUrl: plan.searchUrl,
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
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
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
        // Queue mode: force-exit immediately so the terminal closes and queue updates.
        // On Windows, Chrome (child process) survives parent Node.js exit — stays open.
        console.log('>>> Queue mode: terminal closing now. Chrome stays open — close it yourself when done.');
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
    if (context && !keepBrowserOpen) await context.close();
    else if (keepBrowserOpen) console.log('[browser] Left open — close Chrome when finished reviewing chats.');
  }

  console.log('\n[DONE]');
  clearCredentialOverride();
}

run().catch((e) => {
  clearCredentialOverride();
  console.error(e);
  process.exit(1);
});
