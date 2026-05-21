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
const { launchStealthBrowser, humanClick, humanDelay } = require('../lib/playwright-stealth');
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
  const credentials = {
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
  const junk = /^(noreply|no-reply|support@facebook|mailer-daemon|.*@alibaba\.com$)/i;
  const loginEmail = getLoginCredentials().email.toLowerCase();
  return [...new Set((text.match(re) || []).filter((e) => !junk.test(e) && e.toLowerCase() !== loginEmail))];
}

async function sendQuotation(sellerEmail, sellerName) {
  const res = await axios.post(
    `${JARVIS_BASE}/api/rfq/send-quotation`,
    { email: sellerEmail, message: command, sellerName: sellerName || 'Seller' },
    { timeout: 60000 }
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

  try {
    if (getSiteAuthStartUrl(plan.site, authMode)) {
      console.log(
        '[1/5] Open',
        plan.siteName,
        isNewUserAuthMode(authMode) ? 'homepage → signup' : 'homepage → login',
        '→',
        siteStart
      );
      page = await prepareWorkflowBrowser(context, page, siteStart, (m) => console.log('[browser]', m), {
        forceNavigate: true
      });
    } else {
      console.log('[1/5] Open', plan.homeUrl);
      page = await prepareWorkflowBrowser(context, page, plan.homeUrl, (m) => console.log('[browser]', m));
      await humanDelay(2000, 3500);
    }

    console.log(
      '[2/5] Auto auth:',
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

    if (!(await detectLoggedIn(page)) && (await needsManualAuthIntervention(page, loginResult))) {
      const otp = await detectAlibabaOtpMode(page);
      console.log(
        otp
          ? '[auth] OTP detected — complete verification in Chrome'
          : '[auth] Manual step needed (CAPTCHA, email verify, or Rules Center)'
      );

      if (pauseMode) {
        const onReg = /union_reg|login\.alibaba\.com\/reg/i.test(page.url() || '');
        console.log(
          onReg
            ? '\n>>> PAUSE: If the signup form is filled, click "Create Account" in Chrome (or finish CAPTCHA), then press Enter…'
            : '\n>>> PAUSE: Complete OTP / CAPTCHA / login in Chrome, then press Enter…'
        );
        console.log('>>> JARVIS will close Rules Center tabs and open your product search next.');
        await new Promise((r) => process.stdin.once('data', r));
        page = await ensureWorkflowPage(context, page, (m) => console.log('[browser]', m));
        console.log('[browser] Active tab:', (page.url() || '').slice(0, 70));
        loginResult = await resumeAuthAfterManual(page, {
          siteId: plan.site,
          authMode,
          timeout: 10000
        });
        console.log('[auth after manual]', JSON.stringify(loginResult));
      } else {
        const waited = await waitForManualAuthComplete(page, {
          maxMs: 180000,
          log: (m) => console.log(m)
        });
        if (!waited.ok) {
          console.log('[auth] Timed out waiting — re-run with --pause or complete OTP faster.');
        } else {
          loginResult = { ok: true, action: 'manual_auth_complete' };
        }
        if (!(await detectLoggedIn(page))) {
          loginResult = await resumeAuthAfterManual(page, {
            siteId: plan.site,
            authMode,
            timeout: 10000
          });
        }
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

    console.log('[3/5] Product search:', plan.query, '→', plan.searchUrl);
    if (plan.site === 'alibaba') {
      page = await goToAlibabaProductSearch(page, context, plan.searchUrl, (m) =>
        console.log('[search]', m)
      );
    } else {
      page = await safeNavigate(page, context, plan.searchUrl, (m) => console.log('[search]', m));
      await page.bringToFront().catch(() => {});
    }
    await page.waitForTimeout(5000);
    console.log(
      '[search] Chrome should show "' + plan.query + '" products (URL contains trade/search or SearchText=)'
    );

    if (pauseMode) {
      console.log('\n>>> PAUSE: Check product listings above, then open a seller / chat if you want, press Enter...');
      await new Promise((r) => process.stdin.once('data', r));
    } else {
      for (const text of [
        'Contact supplier',
        'Chat now',
        'Chat',
        'Inquiry',
        'Send inquiry',
        'Contact',
        'View details'
      ]) {
        try {
          const link = page.getByText(new RegExp(text, 'i')).first();
          if (await link.isVisible({ timeout: 2000 }).catch(() => false)) {
            await humanClick(page, link, 5000);
            await humanDelay(2500, 4000);
            break;
          }
        } catch (_) {}
      }
    }

    console.log('[4/5] Collect email');
    const html = await page.content();
    let emails = extractEmails(html);
    const profileUrl = page.url();
    if (!emails.length && profileUrl.startsWith('http')) {
      try {
        const enriched = await enrichProfile(profileUrl);
        if (enriched.email) emails = [enriched.email];
        console.log('[enrich-profile]', enriched.email || 'none');
      } catch (e) {
        console.warn('[enrich-profile]', e.message);
      }
    }
    console.log('[emails found]', emails.slice(0, 5).join(', ') || 'none');

    if (emails[0]) {
      console.log('[5/5] Send quotation to', emails[0]);
      try {
        const sent = await sendQuotation(emails[0], plan.siteName);
        console.log('[quotation]', JSON.stringify(sent.sendResult || sent, null, 2));
      } catch (e) {
        console.error('[quotation failed]', e.response?.data || e.message);
      }
    } else {
      console.log('[5/5] No seller email yet — use --pause and open supplier profile.');
    }

    if (headed) {
      console.log('\nBrowser open 45s for review…');
      await page.waitForTimeout(45000);
    }
  } finally {
    if (context) await context.close();
  }

  console.log('\n[DONE]');
  clearCredentialOverride();
}

run().catch((e) => {
  clearCredentialOverride();
  console.error(e);
  process.exit(1);
});
