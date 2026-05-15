const path = require('path');
const {
  isRfqIntent,
  smtpReady,
  getSmtpConfig,
  parseJsonFromAi,
  runRfqPipeline,
  runRfqPipelineAuto,
  sendRfqViaSmtp,
  readDb,
  updateCampaign,
  getCampaign
} = require('./rfq-pipeline');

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
    res.json({
      smtpConfigured: smtpReady(),
      smtpUser: smtp.user ? smtp.user.replace(/(.{2}).+(@.+)/, '$1***$2') : null,
      searchConfigured: require('../lib/search-env').getGoogleSearchConfig().configured,
      geminiConfigured: !!(process.env.GEMINI_API_KEY || '').trim()
    });
  });

  app.get('/api/rfq/test-search', async (req, res) => {
    const axios = require('axios');
    const { getGoogleSearchConfig } = require('../lib/search-env');
    const { key, cx, configured } = getGoogleSearchConfig();
    if (!configured) {
      return res.json({ ok: false, error: 'GOOGLE_SEARCH_API_KEY or GOOGLE_SEARCH_ENGINE_ID missing' });
    }
    try {
      const { data } = await axios.get('https://www.googleapis.com/customsearch/v1', {
        params: { key, cx, q: 'water bottle supplier indiamart', num: 2 },
        timeout: 15000
      });
      if (data.error) {
        return res.json({ ok: false, error: data.error.message, hint: 'API key project must match where Custom Search API is enabled' });
      }
      return res.json({
        ok: true,
        resultCount: (data.items || []).length,
        sample: (data.items || []).map((i) => i.title).slice(0, 2)
      });
    } catch (e) {
      const err = e.response?.data?.error;
      return res.json({
        ok: false,
        error: err?.message || e.message,
        hint:
          err?.status === 'PERMISSION_DENIED'
            ? 'Create a NEW API key in the same Cloud project where Custom Search API shows Enabled (jarvis / cellular-ratio-496310-u8)'
            : undefined
      });
    }
  });

  app.post('/api/rfq/detect-intent', (req, res) => {
    const { message } = req.body || {};
    res.json({ isRfq: isRfqIntent(message) });
  });

  app.post('/api/rfq/run-auto', async (req, res) => {
    try {
      const { message } = req.body || {};
      if (!message || !String(message).trim()) {
        return res.status(400).json({ error: 'message required' });
      }
      console.log('[RFQ] AUTO pipeline start:', String(message).slice(0, 120));
      const result = await runRfqPipelineAuto(String(message).trim(), callGeminiJsonWithRetry);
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
      const campaign = await runRfqPipeline(String(message).trim(), callGeminiJsonWithRetry);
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
