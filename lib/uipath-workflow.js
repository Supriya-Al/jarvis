/**
 * UiPath / desktop RPA export for the JARVIS B2B website workflow.
 * Maps the same logical steps as mobile Tasker, as UiPath-friendly activities.
 */

const { buildWebsiteWorkflowPlan, isWebsiteWorkflowIntent } = require('./website-rpa-workflow');

/** UiPath activity hints (use in Studio: Modern / Classic per your template). */
const UIPATH_ACTIVITIES = {
  open_browser: 'Open Browser → Navigate',
  wait: 'Delay',
  type_into: 'Type Into',
  click: 'Click',
  get_text: 'Get Text / Extract data',
  if_element_exists: 'Element Exists → If',
  http_request: 'HTTP Request (JARVIS APIs)',
  send_mail: 'Optional — prefer JARVIS POST /api/rfq/send-quotation'
};

function buildUiPathWorkflowPlan(command, options = {}) {
  const base = buildWebsiteWorkflowPlan(command);
  const voiceOnly = options.voiceOnly === true;
  const email = (
    options.email ||
    (voiceOnly ? '' : process.env.RPA_LOGIN_EMAIL || process.env.RFQ_SMTP_USER || '')
  ).trim();
  const password = (options.password || (voiceOnly ? '' : process.env.RPA_LOGIN_PASSWORD || '')).trim();
  const firstName = (options.firstName || (voiceOnly ? '' : process.env.RPA_LOGIN_FIRST_NAME || '')).trim();
  const lastName = (options.lastName || (voiceOnly ? '' : process.env.RPA_LOGIN_LAST_NAME || '')).trim();
  const jarvisBase = (options.jarvisBaseUrl || process.env.JARVIS_PUBLIC_URL || '').replace(/\/$/, '');

  const uipathSteps = [
    {
      order: 1,
      id: 'open_site',
      activity: UIPATH_ACTIVITIES.open_browser,
      url: base.homeUrl,
      description: `Open ${base.siteName} in Chrome/Edge`,
      uipathHints: ['Use Chrome profile with saved session if possible', 'Maximize window']
    },
    {
      order: 2,
      id: 'login_or_register',
      activity: 'If + Click + Type Into',
      description: 'Log in with stored credentials; if Sign up shown, register then log in',
      credentials: {
        email: email || '(from voice command)',
        firstName: firstName || '(from voice command)',
        lastName: lastName || '(from voice command)',
        password: password ? '***' : '(from voice command)'
      },
      selectors: {
        signIn: ['Sign in', 'Log in', 'Login'],
        signUp: ['Sign up', 'Register', 'Create account'],
        emailField: ['input[type=email]', 'Email'],
        passwordField: ['input[type=password]', 'Password']
      },
      uipathHints: [
        'Use Credential Manager or In Arguments from Orchestrator',
        'Human-in-the-loop for OTP/CAPTCHA (Present Form or manual queue)'
      ]
    },
    {
      order: 3,
      id: 'search',
      activity: UIPATH_ACTIVITIES.open_browser,
      url: base.searchUrl,
      description: `Search: ${base.query}`,
      uipathHints: ['Or Type Into search box + Enter if direct URL blocked']
    },
    {
      order: 4,
      id: 'open_seller',
      activity: UIPATH_ACTIVITIES.click,
      description: 'Open first relevant supplier / product listing',
      selectors: {
        alibaba: ['Contact supplier', 'Chat now', 'product card link'],
        indiamart: ['View Mobile Number', 'Contact Supplier', 'company link'],
        generic: ['supplier', 'company', 'product']
      }
    },
    {
      order: 5,
      id: 'open_chat',
      activity: UIPATH_ACTIVITIES.click + UIPATH_ACTIVITIES.type_into,
      description: 'Open seller chat and send RFQ message',
      message:
        options.chatMessage ||
        'Hello, we are interested in your products. Please share your best quotation and MOQ. Thank you.'
    },
    {
      order: 6,
      id: 'collect_email',
      activity: UIPATH_ACTIVITIES.get_text,
      description: 'Extract seller email from chat or company profile page',
      uipathHints: [
        'Regex for email on page',
        `Or HTTP GET ${jarvisBase}/api/rfq/enrich-profile with profileUrl`
      ]
    },
    {
      order: 7,
      id: 'send_quotation',
      activity: UIPATH_ACTIVITIES.http_request,
      description: 'Send quotation email via JARVIS server (SMTP)',
      http: {
        method: 'POST',
        url: `${jarvisBase}/api/rfq/send-quotation`,
        body: {
          email: '{{sellerEmail}}',
          message: command,
          sellerName: '{{sellerName}}'
        }
      },
      uipathHints: ['Set sellerEmail from previous step variable']
    }
  ];

  return {
    ...base,
    runtime: 'uipath',
    uipathVersion: '2023.10+',
    activities: UIPATH_ACTIVITIES,
    uipathSteps,
    orchestration: {
      triggerFromJarvis: `${jarvisBase}/api/jarvis/uipath/start`,
      reportStatus: `${jarvisBase}/api/jarvis/uipath/status`,
      credentialsEnv: ['RPA_LOGIN_EMAIL', 'RPA_LOGIN_PASSWORD', 'RFQ_SMTP_USER', 'RFQ_SMTP_PASS']
    },
    limitations: [
      'Alibaba may show CAPTCHA / unusual traffic — use attended robot or slow delays',
      'OTP/SMS verification requires human step in UiPath Action Center',
      'Selectors differ per site — maintain one UiPath project per platform or use dynamic selectors'
    ]
  };
}

module.exports = {
  UIPATH_ACTIVITIES,
  buildUiPathWorkflowPlan,
  isWebsiteWorkflowIntent
};
