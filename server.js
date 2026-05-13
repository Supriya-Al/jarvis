require('dotenv').config();

const express = require('express');
const session = require('express-session');
const cors = require('cors');
const { google } = require('googleapis');
const axios = require('axios');
const Groq = require('groq-sdk');
const path = require('path');
const fs = require('fs');

const app = express();

// ─────────────────────────────────────────────
// ENV CHECK
// ─────────────────────────────────────────────

console.log('\n========== ENV CHECK ==========');

console.log(
  'GROQ_API_KEY:',
  process.env.GROQ_API_KEY ? 'FOUND' : 'MISSING'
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
// GROQ CLIENT
// ─────────────────────────────────────────────

const groq = new Groq({
  apiKey: process.env.GROQ_API_KEY
});

// ─────────────────────────────────────────────
// MIDDLEWARE
// ─────────────────────────────────────────────

app.use(express.json({ limit: '10mb' }));

app.use(cors());

app.use(express.static(path.join(__dirname, 'public')));

app.use(session({
  secret:
    process.env.SESSION_SECRET ||
    'jarvis-secret-key',

  resave: false,

  saveUninitialized: true
}));

// ─────────────────────────────────────────────
// GOOGLE OAUTH
// ─────────────────────────────────────────────

const TOKEN_PATH = path.join(
  __dirname,
  'token.json'
);

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/contacts.readonly'
];

// ─────────────────────────────────────────────
// OAUTH HELPERS
// ─────────────────────────────────────────────

function getOAuthClient() {

  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI
  );

}

function getAuthedClient() {

  try {

    const oauth2Client =
      getOAuthClient();

    if (
      fs.existsSync(TOKEN_PATH)
    ) {

      const token = JSON.parse(
        fs.readFileSync(TOKEN_PATH)
      );

      oauth2Client.setCredentials(
        token
      );

      return oauth2Client;

    }

    return null;

  } catch (e) {

    console.error(
      'OAuth error:',
      e.message
    );

    return null;

  }

}

// ─────────────────────────────────────────────
// DEBUG ROUTE
// ─────────────────────────────────────────────

app.get('/debug/auth', (req, res) => {

  res.json({

    groq:
      !!process.env.GROQ_API_KEY,

    googleClientId:
      !!process.env.GOOGLE_CLIENT_ID,

    googleSecret:
      !!process.env.GOOGLE_CLIENT_SECRET,

    redirect:
      process.env.GOOGLE_REDIRECT_URI,

    tokenExists:
      fs.existsSync(TOKEN_PATH)

  });

});

// ─────────────────────────────────────────────
// AUTH ROUTES
// ─────────────────────────────────────────────

app.get('/auth/google', (req, res) => {

  try {

    const oauth2Client =
      getOAuthClient();

    const url =
      oauth2Client.generateAuthUrl({

        access_type: 'offline',

        scope: SCOPES,

        prompt: 'consent'

      });

    res.redirect(url);

  } catch (e) {

    console.error(
      'Google auth error:',
      e.message
    );

    res.status(500).send(
      'Authentication failed'
    );

  }

});

app.get(
  '/auth/callback',
  async (req, res) => {

    try {

      const oauth2Client =
        getOAuthClient();

      const { tokens } =
        await oauth2Client.getToken(
          req.query.code
        );

      oauth2Client.setCredentials(
        tokens
      );

      fs.writeFileSync(
        TOKEN_PATH,
        JSON.stringify(tokens)
      );

      console.log(
        '✅ Google authenticated'
      );

      res.redirect('/?authed=1');

    } catch (e) {

      console.error(
        'Auth callback error:',
        e.message
      );

      res.status(500).send(
        'Authentication failed'
      );

    }

  }
);

app.get('/auth/status', (req, res) => {

  res.json({
    authed:
      fs.existsSync(TOKEN_PATH)
  });

});

// ─────────────────────────────────────────────
// GMAIL SEND
// ─────────────────────────────────────────────

app.post(
  '/api/gmail/send',
  async (req, res) => {

    try {

      const auth =
        getAuthedClient();

      if (!auth) {

        return res.status(401).json({
          error:
            'Google not authenticated'
        });

      }

      const gmail =
        google.gmail({
          version: 'v1',
          auth
        });

      const {
        to,
        subject,
        body
      } = req.body;

      const raw = Buffer.from(
        `To: ${to}\r\nSubject: ${subject}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}`
      ).toString('base64url');

      await gmail.users.messages.send({

        userId: 'me',

        requestBody: {
          raw
        }

      });

      res.json({
        success: true
      });

    } catch (e) {

      console.error(
        'Send mail error:',
        e.message
      );

      res.status(500).json({
        error: e.message
      });

    }

  }
);

// ─────────────────────────────────────────────
// CALENDAR ROUTE
// ─────────────────────────────────────────────

app.get(
  '/api/calendar/upcoming',
  async (req, res) => {

    try {

      const auth =
        getAuthedClient();

      if (!auth) {

        return res.status(401).json({
          error:
            'Google not authenticated'
        });

      }

      const calendar =
        google.calendar({
          version: 'v3',
          auth
        });

      const events =
        await calendar.events.list({

          calendarId: 'primary',

          timeMin:
            new Date().toISOString(),

          maxResults: 5,

          singleEvents: true,

          orderBy: 'startTime'

        });

      res.json(
        events.data.items || []
      );

    } catch (e) {

      console.error(
        'Calendar error:',
        e.message
      );

      res.status(500).json({
        error: e.message
      });

    }

  }
);

// ─────────────────────────────────────────────
// WEATHER ROUTE
// ─────────────────────────────────────────────

app.get(
  '/api/weather/:city',
  async (req, res) => {

    try {

      const city =
        req.params.city;

      const geo =
        await axios.get(
          `https://geocoding-api.open-meteo.com/v1/search?name=${city}&count=1`
        );

      const location =
        geo.data.results?.[0];

      if (!location) {

        return res.status(404).json({
          error:
            'City not found'
        });

      }

      const weather =
        await axios.get(
          `https://api.open-meteo.com/v1/forecast?latitude=${location.latitude}&longitude=${location.longitude}&current_weather=true`
        );

      res.json({
        city: location.name,
        country:
          location.country,
        weather:
          weather.data.current_weather
      });

    } catch (e) {

      console.error(
        'Weather error:',
        e.message
      );

      res.status(500).json({
        error: e.message
      });

    }

  }
);

// ─────────────────────────────────────────────
// ELEVENLABS TTS — NEW ROUTE ADDED
// ─────────────────────────────────────────────

app.post(
  '/api/tts/speak',
  async (req, res) => {

    try {

      const { text } = req.body;

      if (!text) {
        return res.status(400).json({
          error: 'Text required'
        });
      }

      const voiceId =
        process.env.ELEVENLABS_VOICE_ID ||
        '21m00Tcm4TlvDq8ikWAM';

      const response = await axios.post(
        `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`,
        {
          text: text,
          model_id: 'eleven_multilingual_v2',
          voice_settings: {
            stability: 0.5,
            similarity_boost: 0.75,
            style: 0.0,
            use_speaker_boost: true
          }
        },
        {
          headers: {
            'xi-api-key': process.env.ELEVENLABS_API_KEY,
            'Content-Type': 'application/json',
            'Accept': 'audio/mpeg'
          },
          responseType: 'arraybuffer'
        }
      );

      res.set('Content-Type', 'audio/mpeg');
      res.send(Buffer.from(response.data));

    } catch (e) {

      console.error(
        'ElevenLabs TTS error:',
        e.response?.data || e.message
      );

      res.status(500).json({
        error: 'TTS failed'
      });

    }

  }
);

// ─────────────────────────────────────────────
// JARVIS CHAT
// ─────────────────────────────────────────────

app.post(
  '/api/jarvis/chat',
  async (req, res) => {

    try {

      const {
        message,
        context
      } = req.body;

      if (!message) {

        return res.status(400).json({
          error:
            'Message required'
        });

      }

      // ─────────────────────────────────────
      // SYSTEM PROMPT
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
      // GROQ API CALL
      // ─────────────────────────────────────

      const completion =
        await groq.chat.completions.create({

          model:
            'llama-3.1-8b-instant',

          messages: [

            {
              role: 'system',
              content:
                systemPrompt
            },

            {
              role: 'user',
              content: message
            }

          ],

          temperature: 0.7,

          max_tokens: 300

        });

      const aiReply =
        completion.choices[0]
          ?.message?.content ||
        'Systems offline, sir.';

      // ─────────────────────────────────────
      // AUTO EMAIL SEND
      // ─────────────────────────────────────

      try {

        const cleanReply =
          aiReply
            .replace(/```json/g, '')
            .replace(/```/g, '')
            .trim();

        const parsed =
          JSON.parse(cleanReply);

        if (
          parsed.action ===
          'send_email'
        ) {

          const auth =
            getAuthedClient();

          if (!auth) {

            return res.json({
              reply:
                'Google account not authenticated, sir.'
            });

          }

          const gmail =
            google.gmail({
              version: 'v1',
              auth
            });

          const raw = Buffer.from(
            `To: ${parsed.to}\r\nSubject: ${parsed.subject}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${parsed.body}`
          ).toString(
            'base64url'
          );

          await gmail.users.messages.send({

            userId: 'me',

            requestBody: {
              raw
            }

          });

          return res.json({

            reply:
              parsed.confirmation ||
              'Email sent successfully, sir.'

          });

        }

      } catch (e) {

        // normal response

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
        e.response?.data ||
        e.message
      );

      // RATE LIMIT
      if (
        e.status === 429 ||
        e.code === 429 ||
        e.message?.includes(
          'rate_limit'
        )
      ) {

        console.log(
          '⚠️ GROQ RATE LIMIT'
        );

        return res.json({

          reply:
            'J.A.R.V.I.S. systems are overloaded due to API rate limits, sir. Please try again later.'

        });

      }

      // INVALID API KEY
      if (
        e.message?.includes(
          'invalid_api_key'
        ) ||
        e.message?.includes(
          'Incorrect API key'
        )
      ) {

        return res.json({

          reply:
            'J.A.R.V.I.S. authentication systems failed, sir.'

        });

      }

      // DEFAULT
      return res.json({

        reply:
          'Systems temporarily unstable, sir.'

      });

    }

  }
);

// ─────────────────────────────────────────────
// ROOT
// ─────────────────────────────────────────────

app.get('/', (req, res) => {

  res.send(
    '🟢 J.A.R.V.I.S. Backend Running'
  );

});

// ─────────────────────────────────────────────
// START SERVER
// ─────────────────────────────────────────────

const PORT =
  process.env.PORT || 3000;

app.listen(PORT, () => {

  console.log(
    '\n🟢 J.A.R.V.I.S. ONLINE'
  );

  console.log(
    `🌐 PORT ${PORT}`
  );

  console.log(
    '📧 Gmail Ready'
  );

  console.log(
    '📅 Calendar Ready'
  );

  console.log(
    '🌦️ Weather Ready'
  );

  console.log(
    '🧠 Groq AI Ready'
  );

  console.log(
    '🔊 ElevenLabs TTS Ready\n'
  );

});