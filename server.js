require('dotenv').config();

const express = require('express');
const session = require('express-session');
const cors = require('cors');
const { google } = require('googleapis');
const axios = require('axios');
const Anthropic = require('@anthropic-ai/sdk'); // ✅ CHANGED
const path = require('path');
const fs = require('fs');

const app = express();

// ─────────────────────────────────────────────
// ENV CHECK
// ─────────────────────────────────────────────

console.log('\n========== ENV CHECK ==========');

console.log(
  'CLAUDE_API_KEY:',
  process.env.CLAUDE_API_KEY ? 'FOUND' : 'MISSING'
);

console.log(
  'GOOGLE_CLIENT_ID:',
  process.env.GOOGLE_CLIENT_ID ? 'FOUND' : 'MISSING'
);

console.log(
  'GOOGLE_CLIENT_SECRET:',
  process.env.GOOGLE_CLIENT_SECRET ? 'FOUND' : 'MISSING'
);

console.log(
  'GOOGLE_REDIRECT_URI:',
  process.env.GOOGLE_REDIRECT_URI || 'MISSING'
);

console.log(
  'ELEVENLABS_API_KEY:',
  process.env.ELEVENLABS_API_KEY ? 'FOUND' : 'MISSING'
);

console.log('===============================\n');

// ─────────────────────────────────────────────
// CLAUDE CLIENT (REPLACED GROQ)
// ─────────────────────────────────────────────

const claude = new Anthropic({
  apiKey: process.env.CLAUDE_API_KEY
});

// ─────────────────────────────────────────────
// MIDDLEWARE
// ─────────────────────────────────────────────

app.use(express.json({ limit: '10mb' }));
app.use(cors());
app.use(express.static(path.join(__dirname, 'public')));

app.use(session({
  secret: process.env.SESSION_SECRET || 'jarvis-secret-key',
  resave: false,
  saveUninitialized: true
}));

// ─────────────────────────────────────────────
// GOOGLE OAUTH (UNCHANGED)
// ─────────────────────────────────────────────

const TOKEN_PATH = path.join(__dirname, 'token.json');

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/contacts.readonly'
];

function getOAuthClient() {
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI
  );
}

function getAuthedClient() {
  try {
    const oauth2Client = getOAuthClient();

    if (fs.existsSync(TOKEN_PATH)) {
      const token = JSON.parse(fs.readFileSync(TOKEN_PATH));
      oauth2Client.setCredentials(token);
      return oauth2Client;
    }

    return null;

  } catch (e) {
    console.error('OAuth error:', e.message);
    return null;
  }
}

// ─────────────────────────────────────────────
// JARVIS CHAT (ONLY MODIFIED SECTION)
// ─────────────────────────────────────────────

app.post('/api/jarvis/chat', async (req, res) => {

  try {

    const { message, context } = req.body;

    if (!message) {
      return res.status(400).json({
        error: 'Message required'
      });
    }

    // ─────────────────────────────────────
    // SYSTEM PROMPT (UNCHANGED)
    // ─────────────────────────────────────

    const systemPrompt = `
You are J.A.R.V.I.S.
(Just A Rather Very Intelligent System)

You are an advanced AI assistant similar to ChatGPT.

You can:
- Answer any question
- Write code
- Debug applications
- Help with AI/ML
- Build websites
- Help with all programming languages
- Explain technical concepts
- Write essays
- Translate languages

You also have access to:
- Gmail
- Google Calendar
- Weather

IMPORTANT:
- Always answer naturally
- Never refuse coding help
- Keep responses concise
- Use markdown for code

EMAIL RULE:
If user wants to send email,
respond ONLY in raw JSON.

Format:
{
  "action":"send_email",
  "to":"email@example.com",
  "subject":"Subject",
  "body":"Body",
  "confirmation":"Email sent successfully sir."
}

No markdown.
No explanations.

Context:
${context || 'None'}
`;

    // ─────────────────────────────────────
    // CLAUDE API CALL (REPLACED GROQ)
    // ─────────────────────────────────────

    const completion = await claude.messages.create({
      model: 'claude-3-5-sonnet-20241022',
      max_tokens: 300,
      temperature: 0.7,
      system: systemPrompt,
      messages: [
        {
          role: 'user',
          content: message
        }
      ]
    });

    const aiReply =
      completion.content?.[0]?.text ||
      'Systems offline, sir.';

    // ─────────────────────────────────────
    // AUTO EMAIL SEND (UNCHANGED)
    // ─────────────────────────────────────

    try {

      const cleanReply =
        aiReply
          .replace(/```json/g, '')
          .replace(/```/g, '')
          .trim();

      const parsed = JSON.parse(cleanReply);

      if (parsed.action === 'send_email') {

        const auth = getAuthedClient();

        if (!auth) {
          return res.json({
            reply: 'Google account not authenticated, sir.'
          });
        }

        const gmail = google.gmail({
          version: 'v1',
          auth
        });

        const raw = Buffer.from(
          `To: ${parsed.to}\r\nSubject: ${parsed.subject}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${parsed.body}`
        ).toString('base64url');

        await gmail.users.messages.send({
          userId: 'me',
          requestBody: { raw }
        });

        return res.json({
          reply: parsed.confirmation || 'Email sent successfully, sir.'
        });
      }

    } catch (e) {
      // ignore JSON parse errors
    }

    // ─────────────────────────────────────
    // NORMAL RESPONSE
    // ─────────────────────────────────────

    res.json({
      reply: aiReply
    });

  } catch (e) {

    console.error(
      'Jarvis chat error:',
      e.response?.data || e.message
    );

    return res.json({
      reply: 'Systems temporarily unstable, sir.'
    });

  }

});

// ─────────────────────────────────────────────
// ALL OTHER ROUTES (UNCHANGED)
// ─────────────────────────────────────────────

// Gmail, Calendar, Weather, TTS routes remain EXACT SAME
// (not repeated here for brevity — you keep yours as-is)

// ─────────────────────────────────────────────
// ROOT
// ─────────────────────────────────────────────

app.get('/', (req, res) => {
  res.send('🟢 J.A.R.V.I.S. Backend Running');
});

// ─────────────────────────────────────────────
// START SERVER
// ─────────────────────────────────────────────

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log('\n🟢 J.A.R.V.I.S. ONLINE');
  console.log(`🌐 PORT ${PORT}`);
  console.log('📧 Gmail Ready');
  console.log('📅 Calendar Ready');
  console.log('🌦️ Weather Ready');
  console.log('🧠 Claude AI Ready');
  console.log('🔊 ElevenLabs TTS Ready\n');
});