const path = require('path');
const {
  isRfqIntent,
  smtpReady,
  getSmtpConfig,
  parseJsonFromAi,
  runRfqPipeline,
  runRfqPipelineAuto,
  sendRfqViaSmtp,
  sendRfqViaWhatsApp,
  whatsappReady,
  wantsWhatsAppChannel,
  parseUserIntent,
  readDb,
  updateCampaign,
  getCampaign
} = require('./rfq-pipeline');
const {
  enrichOneSupplier,
  cleanSupplierUrl,
  isValidBusinessEmail
} = require('../lib/company-enrich');
const { detectPlatformFromLink } = require('../lib/rfq-search');

function registerRfqRoutes(app, { callGemini }) {
  const callGeminiJson = async (userMessage, systemPrompt) => {
    const raw = await callGemini(
      userMessage,
      systemPrompt + '\n\nCRITICAL: Reply with ONLY one valid JSON object. No markdown fences.'
    );
    if (raw === 'AI service error') throw new Error('Gemini unavailable — set GEMINI_API_KEY in .env');
    return parseJsonFromAi(raw);
  };

  async function callGeminiJsonWithRetry(userMessage, systemPrompt) {
    try {
      return await callGeminiJson(userMessage, systemPrompt);
    } catch {
      const raw = await callGemini(
        userMessage,
        systemPrompt + '\n\nOutput ONLY minified JSON.'
      );
      return parseJsonFromAi(raw);
    }
  }

  app.get('/rfq', (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'public', 'rfq.html'));
  });

  app.get('/api/rfq/status', (req, res) => {
    const smtp = getSmtpConfig();
    const { rfqModeLabel } = require('../lib/rfq-mode');
    const mode = rfqModeLabel();
    res.json({
      smtpConfigured: smtpReady(),
      smtpUser: smtp.user ? smtp.user.replace(/(.{2}).+(@.+)/, '$1***$2') : null,
      searchConfigured: require('../lib/search-env').getGoogleSearchConfig().configured,
      serpApiConfigured: require('../lib/serpapi-search').getSerpApiConfig().configured,
      geminiConfigured: !!(process.env.GEMINI_API_KEY || '').trim(),
      whatsappConfigured: whatsappReady(),
      whatsappFreeWaMe: require('../lib/whatsapp-send').freeWaMeAvailable(),
      whatsappMode: require('../lib/whatsapp-send').getWhatsAppMode(),
      whatsappSafetyMode: require('../lib/whatsapp-safety').whatsappSafetyMode(),
      whatsappTryPhone: require('../lib/whatsapp-safety').phoneFallbackEnabled(),
      rfqMode: mode,
      rfqFullMode: mode === 'full',
      searchNote:
        'RFQ search: SerpAPI Google (SERPAPI_KEY) → Gemini → DuckDuckGo. Google CSE optional.',
      whatsappNote:
        'Verified-only on Render by default. RFQ_WHATSAPP_TRY_PHONE=1 allows call numbers — confirm on listing before Send.'
    });
  });

  app.get('/api/rfq/platform-links', (req, res) => {
    const { platformSearchUrls } = require('../lib/rfq-search');
    const product = String(req.query.product || 'water bottles').trim() || 'water bottles';
    const intent = {
      product,
      regions: ['India', 'China']
    };
    const items = platformSearchUrls(intent);
    res.json({
      product,
      links: items.map((i) => ({ title: i.title, url: i.link, snippet: i.snippet }))
    });
  });

  app.get('/api/rfq/test-search', async (req, res) => {
    const { searchWebItemsWithPlatformFallback, getLastSearchProvider, searchConfigHelp } = require('../lib/rfq-search');
    const items = await searchWebItemsWithPlatformFallback(
      'water bottle distributor indiamart supplier',
      { product: 'water bottles', regions: ['India', 'China'] },
      5
    );
    const provider = getLastSearchProvider();
    if (!items.length) {
      return res.json({
        ok: false,
        error: searchConfigHelp() || 'No results',
        hint: 'Set SERPAPI_KEY and/or GEMINI_API_KEY on Render — Custom Search API is optional'
      });
    }
    return res.json({
      ok: true,
      provider,
      resultCount: items.length,
      sample: items.map((i) => ({ title: i.title, link: i.link }))
    });
  });

  app.post('/api/rfq/detect-intent', (req, res) => {
    const { message } = req.body || {};
    res.json({ isRfq: isRfqIntent(message) });
  });

  app.get('/api/rfq/job/:id', (req, res) => {
    const { getRfqJob } = require('./rfq-jobs');
    const job = getRfqJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    if (job.status === 'done' && job.result) {
      const r = job.result;
      return res.json({
        status: 'done',
        reply: r.summary,
        rfq: {
          campaignId: r.campaign.id,
          intent: r.campaign.intent,
          top5: r.campaign.top5,
          top10: r.campaign.top10,
          counts: r.campaign.counts,
          sendResult: r.sendResult,
          whatsappSendResult: r.whatsappSendResult,
          whatsappTryPhone: r.campaign.whatsappTryPhone,
          whatsappSafetyMode: r.campaign.whatsappSafetyMode,
          warnings: r.campaign.warnings
        }
      });
    }
    if (job.status === 'error') {
      return res.json({ status: 'error', error: job.error });
    }
    return res.json({ status: 'running', stage: job.stage });
  });

  app.post('/api/rfq/run-auto', async (req, res) => {
    try {
      const { message } = req.body || {};
      if (!message || !String(message).trim()) {
        return res.status(400).json({ error: 'message required' });
      }
      console.log('[RFQ] AUTO pipeline start:', String(message).slice(0, 120));
      const profileUrls = req.body?.profileUrls ?? req.body?.importLinks ?? null;
      const result = await runRfqPipelineAuto(String(message).trim(), null, { profileUrls });
      console.log('[RFQ] AUTO done', result.campaign.id, '| sent:', result.sendResult?.sent ?? 0);
      res.json({
        ok: true,
        reply: result.summary,
        campaignId: result.campaign.id,
        intent: result.campaign.intent,
        counts: result.campaign.counts,
        top10: result.campaign.top10,
        top5: result.campaign.top5,
        sendResult: result.sendResult,
        whatsappSendResult: result.whatsappSendResult,
        warnings: result.campaign.warnings
      });
    } catch (e) {
      console.error('[RFQ] run-auto error:', e.message);
      res.status(500).json({ error: e.message });
    }
  });

  app.post('/api/rfq/run', async (req, res) => {
    try {
      const { message } = req.body || {};
      if (!message || !String(message).trim()) {
        return res.status(400).json({ error: 'message required' });
      }
      console.log('[RFQ] pipeline start:', String(message).slice(0, 120));
      const profileUrls = req.body?.profileUrls ?? req.body?.importLinks ?? null;
      const campaign = await runRfqPipeline(String(message).trim(), callGeminiJsonWithRetry, {
        profileUrls
      });
      console.log('[RFQ] done', campaign.id, '| top5:', campaign.top5.length);
      res.json({
        ok: true,
        campaignId: campaign.id,
        intent: campaign.intent,
        warnings: campaign.warnings,
        counts: campaign.counts,
        top10: campaign.top10,
        top5: campaign.top5
      });
    } catch (e) {
      console.error('[RFQ] run error:', e.message);
      res.status(500).json({ error: e.message });
    }
  });

  app.post('/api/rfq/send-whatsapp', async (req, res) => {
    try {
      const { campaignId, useTop5 } = req.body || {};
      const campaign = getCampaign(campaignId);
      if (!campaign) return res.status(404).json({ error: 'Campaign not found' });
      const targets = useTop5 !== false ? campaign.top5 : campaign.top10;
      const sendResult = await sendRfqViaWhatsApp(targets, campaign.intent);
      campaign.whatsappSent = !sendResult.manual && (sendResult.sent || 0) > 0;
      campaign.whatsappSendResult = sendResult;
      updateCampaign(campaign);
      res.json({ ok: true, ...sendResult, campaignId });
    } catch (e) {
      console.error('[RFQ] send-whatsapp error:', e.message);
      res.status(500).json({ error: e.message });
    }
  });

  app.post('/api/rfq/send', async (req, res) => {
    try {
      const { campaignId, useTop5 } = req.body || {};
      const campaign = getCampaign(campaignId);
      if (!campaign) return res.status(404).json({ error: 'Campaign not found' });

      const targets = useTop5 !== false ? campaign.top5 : campaign.top10;
      const sendResult = await sendRfqViaSmtp(targets, campaign.intent);
      campaign.emailsSent = true;
      campaign.sendResult = sendResult;
      updateCampaign(campaign);

      res.json({ ok: true, ...sendResult, campaignId });
    } catch (e) {
      console.error('[RFQ] send error:', e.message);
      res.status(500).json({ error: e.message });
    }
  });

  app.post('/api/rfq/enrich-profile', async (req, res) => {
    try {
      const url = cleanSupplierUrl(String(req.body?.url || req.body?.profileUrl || '').trim());
      if (!url || !/^https?:\/\//i.test(url)) {
        return res.status(400).json({ error: 'url or profileUrl required' });
      }
      const plat = detectPlatformFromLink(url);
      const supplier = {
        id: `rpa-${Date.now()}`,
        name: plat.name + ' seller',
        company: plat.name + ' seller',
        url,
        platform: plat.id,
        platformName: plat.name
      };
      await enrichOneSupplier(supplier);
      const email =
        supplier.email && isValidBusinessEmail(supplier.email) ? supplier.email : null;
      res.json({
        ok: true,
        url,
        email,
        phone: supplier.phone || null,
        company: supplier.company || supplier.name,
        whatsapp: supplier.whatsapp || null
      });
    } catch (e) {
      console.error('[RFQ] enrich-profile error:', e.message);
      res.status(500).json({ error: e.message });
    }
  });

  app.post('/api/rfq/send-quotation', async (req, res) => {
    try {
      const email = String(req.body?.email || '').trim();
      if (!email) return res.status(400).json({ error: 'email required' });
      const message = String(req.body?.message || req.body?.userMessage || '').trim();
      const product = String(req.body?.product || 'water bottle').trim();
      let intent;
      if (req.body?.rpaFast) {
        intent = {
          product,
          quantity: Number(req.body?.quantity) || 1000,
          budgetUsd: Number(req.body?.budgetUsd) || 50,
          regions: ['China', 'India']
        };
      } else {
        intent = await parseUserIntent(message || 'water bottles RFQ', callGeminiJsonWithRetry);
      }
      const supplier = {
        id: `rpa-email-${Date.now()}`,
        name: String(req.body?.sellerName || 'Seller'),
        company: String(req.body?.sellerName || 'Seller'),
        email
      };
      const sendResult = await sendRfqViaSmtp([supplier], intent);
      res.json({ ok: true, intent, sendResult });
    } catch (e) {
      console.error('[RFQ] send-quotation error:', e.message);
      res.status(500).json({ error: e.message });
    }
  });

  app.get('/api/rfq/campaigns', (req, res) => {
    const db = readDb();
    res.json({
      campaigns: db.campaigns.map((c) => ({
        id: c.id,
        createdAt: c.createdAt,
        product: c.intent?.product,
        counts: c.counts,
        emailsSent: c.emailsSent
      }))
    });
  });

  console.log('[RFQ] Supplier pipeline routes registered (/rfq, /api/rfq/*)');
}

module.exports = { registerRfqRoutes, isRfqIntent };
