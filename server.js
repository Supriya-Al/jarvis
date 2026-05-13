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
  secret: process.env.SESSION_SECRET || 'jarvis-secret-key',
  resave: false,
  saveUninitialized: true
}));

// ─────────────────────────────────────────────
// GOOGLE OAUTH CONFIG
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

    const oauth2Client = getOAuthClient();

    if (fs.existsSync(TOKEN_PATH)) {

      const token = JSON.parse(
        fs.readFileSync(TOKEN_PATH)
      );

      oauth2Client.setCredentials(token);

      return oauth2Client;

    }

    return null;

  } catch (e) {

    console.error(
      'OAuth client error:',
      e.message
    );

    return null;

  }

}

// ─────────────────────────────────────────────
// AUTH ROUTES
// ─────────────────────────────────────────────

app.get('/auth/google', (req, res) => {

  try {

    const oauth2Client = getOAuthClient();

    const url = oauth2Client.generateAuthUrl({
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
      'Google authentication failed'
    );

  }

});

app.get('/auth/callback', async (req, res) => {

  try {

    const oauth2Client = getOAuthClient();

    const { tokens } =
      await oauth2Client.getToken(
        req.query.code
      );

    oauth2Client.setCredentials(tokens);

    fs.writeFileSync(
      TOKEN_PATH,
      JSON.stringify(tokens)
    );

    console.log(
      '✅ Google account authenticated'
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

});

app.get('/auth/status', (req, res) => {

  const authed =
    fs.existsSync(TOKEN_PATH);

  res.json({ authed });

});

// ─────────────────────────────────────────────
// GMAIL ROUTES
// ─────────────────────────────────────────────

app.get('/api/gmail/inbox', async (req, res) => {

  try {

    const auth = getAuthedClient();

    if (!auth) {

      return res.status(401).json({
        error: 'Not authenticated'
      });

    }

    const gmail = google.gmail({
      version: 'v1',
      auth
    });

    const list =
      await gmail.users.messages.list({
        userId: 'me',
        maxResults: 10,
        labelIds: ['INBOX']
      });

    const messages =
      list.data.messages || [];

    const emails = await Promise.all(
      messages.map(async (m) => {

        const msg =
          await gmail.users.messages.get({
            userId: 'me',
            id: m.id,
            format: 'metadata',
            metadataHeaders: [
              'From',
              'Subject',
              'Date'
            ]
          });

        const headers =
          msg.data.payload.headers;

        const get = (name) =>
          headers.find(
            h => h.name === name
          )?.value || '';

        return {
          id: m.id,
          from: get('From'),
          subject: get('Subject'),
          date: get('Date'),
          snippet: msg.data.snippet,
          unread:
            msg.data.labelIds?.includes(
              'UNREAD'
            )
        };

      })
    );

    res.json(emails);

  } catch (e) {

    console.error(
      'Inbox error:',
      e.message
    );

    res.status(500).json({
      error: e.message
    });

  }

});

app.post('/api/gmail/send', async (req, res) => {

  try {

    const auth = getAuthedClient();

    if (!auth) {

      return res.status(401).json({
        error: 'Not authenticated'
      });

    }

    const gmail = google.gmail({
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
      requestBody: { raw }
    });

    res.json({
      success: true
    });

  } catch (e) {

    console.error(
      'Send email error:',
      e.message
    );

    res.status(500).json({
      error: e.message
    });

  }

});

// ─────────────────────────────────────────────
// CALENDAR ROUTES
// ─────────────────────────────────────────────

app.get('/api/calendar/upcoming', async (req, res) => {

  try {

    const auth = getAuthedClient();

    if (!auth) {

      return res.status(401).json({
        error: 'Not authenticated'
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
        timeMin: new Date().toISOString(),
        maxResults: 5,
        singleEvents: true,
        orderBy: 'startTime'
      });

    const items =
      (events.data.items || []).map(e => ({
        id: e.id,
        title: e.summary,
        start:
          e.start?.dateTime ||
          e.start?.date,
        end:
          e.end?.dateTime ||
          e.end?.date,
        location:
          e.location || ''
      }));

    res.json(items);

  } catch (e) {

    console.error(
      'Calendar error:',
      e.message
    );

    res.status(500).json({
      error: e.message
    });

  }

});

// ─────────────────────────────────────────────
// WEATHER ROUTE
// ─────────────────────────────────────────────

app.get('/api/weather/:city', async (req, res) => {

  try {

    const city = req.params.city;

    const geoResponse =
      await axios.get(
        `https://geocoding-api.open-meteo.com/v1/search?name=${city}&count=1`
      );

    const location =
      geoResponse.data.results?.[0];

    if (!location) {

      return res.status(404).json({
        error: 'City not found'
      });

    }

    const {
      latitude,
      longitude,
      name,
      country
    } = location;

    const weatherResponse =
      await axios.get(
        `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current_weather=true`
      );

    const weather =
      weatherResponse.data.current_weather;

    res.json({
      city: name,
      country,
      temperature:
        weather.temperature,
      windspeed:
        weather.windspeed,
      weathercode:
        weather.weathercode,
      time: weather.time
    });

  } catch (e) {

    console.error(
      'Weather API error:',
      e.message
    );

    res.status(500).json({
      error: e.message
    });

  }

});

// ─────────────────────────────────────────────
// JARVIS CHAT ROUTE
// ─────────────────────────────────────────────

app.post('/api/jarvis/chat', async (req, res) => {

  try {

    const { message, context } =
      req.body;

    if (!message) {

      return res.status(400).json({
        error: 'Message is required'
      });

    }

    // ─────────────────────────────────────────
    // CALENDAR CONTEXT
    // ─────────────────────────────────────────

    let calendarContext = '';

    try {

      const auth =
        getAuthedClient();

      if (auth) {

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

        const items =
          events.data.items || [];

        if (items.length > 0) {

          calendarContext =
            '\nUpcoming Events:\n';

          items.forEach(
            (event, index) => {

              calendarContext += `
${index + 1}. ${event.summary}
Time: ${
  event.start?.dateTime ||
  event.start?.date
}
Location: ${
  event.location ||
  'No location'
}
`;

            }
          );

        }

      }

    } catch (e) {

      console.error(
        'Calendar fetch failed:',
        e.message
      );

    }

    // ─────────────────────────────────────────
    // WEATHER CONTEXT
    // ─────────────────────────────────────────

    let weatherContext = '';

    try {

      const lower =
        message.toLowerCase();

      if (
        lower.includes('weather') ||
        lower.includes('temperature') ||
        lower.includes('rain')
      ) {

        const geoResponse =
          await axios.get(
            `https://geocoding-api.open-meteo.com/v1/search?name=chennai&count=1`
          );

        const location =
          geoResponse.data.results?.[0];

        if (location) {

          const weatherResponse =
            await axios.get(
              `https://api.open-meteo.com/v1/forecast?latitude=${location.latitude}&longitude=${location.longitude}&current_weather=true`
            );

          const weather =
            weatherResponse.data.current_weather;

          weatherContext = `
Current Weather:
Temperature: ${weather.temperature}°C
Wind Speed: ${weather.windspeed} km/h
`;

        }

      }

    } catch (e) {

      console.error(
        'Weather fetch failed:',
        e.message
      );

    }

    // ─────────────────────────────────────────
    // SYSTEM PROMPT
    // ─────────────────────────────────────────

    const systemPrompt = `
You are J.A.R.V.I.S.
(Just A Rather Very Intelligent System)

You are an advanced AI assistant similar to ChatGPT.

You can:
- Answer any question
- Generate code
- Debug applications
- Build full stack apps
- Help with all programming languages
- Solve technical problems
- Explain concepts
- Help with AI/ML/Data Science
- Write essays and summaries
- Translate languages
- Solve math and science problems

You also have access to:
- Gmail
- Google Calendar
- Weather

IMPORTANT:
- Always answer naturally
- Never say you cannot code
- Always try to help fully
- Return complete code when requested
- Use markdown formatting for code

EMAIL AUTOMATION RULE:
If the user asks to send an email,
respond ONLY in RAW JSON.

Format:
{
  "action":"send_email",
  "to":"email@example.com",
  "subject":"Subject",
  "body":"Body",
  "confirmation":"Email sent successfully sir."
}

NO markdown.
NO explanation.
ONLY raw JSON.

${calendarContext}

${weatherContext}

Extra Context:
${context || 'None'}
`;

    // ─────────────────────────────────────────
    // GROQ API CALL
    // ─────────────────────────────────────────

    const completion =
      await groq.chat.completions.create({

        model: 'llama-3.3-70b-versatile',

        messages: [
          {
            role: 'system',
            content: systemPrompt
          },
          {
            role: 'user',
            content: message
          }
        ],

        temperature: 0.5,
        max_tokens: 700

      });

    const aiReply =
      completion.choices[0]?.message
        ?.content ||
      'Systems temporarily offline, sir.';

    // ─────────────────────────────────────────
    // AUTO EMAIL SEND
    // ─────────────────────────────────────────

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

          return res.status(401).json({
            error:
              'Google account not authenticated'
          });

        }

        const gmail =
          google.gmail({
            version: 'v1',
            auth
          });

        const raw = Buffer.from(
          `To: ${parsed.to}\r\nSubject: ${parsed.subject}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${parsed.body}`
        ).toString('base64url');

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

      // Normal response

    }

    // ─────────────────────────────────────────
    // NORMAL RESPONSE
    // ─────────────────────────────────────────

    res.json({
      reply: aiReply
    });

  } catch (e) {

    // ─────────────────────────────────────────
    // ERROR HANDLER
    // ─────────────────────────────────────────

    console.error('\n🚨 JARVIS ERROR');

    console.error(
      'Message:',
      e.message
    );

    if (e.status) {

      console.error(
        'Status Code:',
        e.status
      );

    }

    if (e.response?.data) {

      console.error(
        'API Response:',
        JSON.stringify(
          e.response.data,
          null,
          2
        )
      );

    }

    // RATE LIMIT

    if (
      e.status === 429 ||
      e.message?.includes(
        'rate_limit'
      ) ||
      e.message?.includes(
        'Rate limit'
      )
    ) {

      console.error(
        '❌ GROQ RATE LIMIT REACHED'
      );

      return res.status(429).json({
        reply:
          'J.A.R.V.I.S. systems are overloaded due to API rate limits, sir. Please try again later.'
      });

    }

    // INVALID API KEY

    if (
      e.message?.includes(
        'Unauthorized'
      ) ||
      e.message?.includes(
        'invalid_api_key'
      )
    ) {

      console.error(
        '❌ INVALID GROQ API KEY'
      );

      return res.status(401).json({
        reply:
          'J.A.R.V.I.S. authentication systems failed, sir.'
      });

    }

    // DEFAULT ERROR

    return res.status(500).json({
      reply:
        'Systems momentarily offline, sir.'
    });

  }

});

// ─────────────────────────────────────────────
// ROOT ROUTE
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
    `🌐 Running on port ${PORT}`
  );

  console.log(
    '📧 Gmail Connected'
  );

  console.log(
    '📅 Calendar Connected'
  );

  console.log(
    '🌦️ Weather Connected'
  );

  console.log(
    '🧠 Groq AI Connected\n'
  );

});