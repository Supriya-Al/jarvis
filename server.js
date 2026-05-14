require('dotenv').config();
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const express = require('express');
const session = require('express-session');
const cors = require('cors');
const axios = require('axios');
const { google } = require('googleapis');
const path = require('path');
const fs = require('fs');
const { EdgeTTS } = require('node-edge-tts');

const app = express();

// ─────────────────────────────────────────────
// ENV CHECK
// ─────────────────────────────────────────────

console.log('\n========== ENV CHECK ==========');
console.log('GROQ_API_KEY:', process.env.GROQ_API_KEY ? 'FOUND' : 'MISSING');
console.log('GOOGLE_CLIENT_ID:', process.env.GOOGLE_CLIENT_ID ? 'FOUND' : 'MISSING');
console.log('GOOGLE_CLIENT_SECRET:', process.env.GOOGLE_CLIENT_SECRET ? 'FOUND' : 'MISSING');
console.log('GOOGLE_REDIRECT_URI:', process.env.GOOGLE_REDIRECT_URI || 'MISSING');
console.log('===============================\n');

// ─────────────────────────────────────────────
// MIDDLEWARE
// ─────────────────────────────────────────────

app.use(express.json({ limit: '10mb' }));
app.use(cors());
app.use(express.static(path.join(__dirname, 'public')));

app.use(session({
  secret: process.env.SESSION_SECRET || 'jarvis-secret',
  resave: false,
  saveUninitialized: true
}));

// ─────────────────────────────────────────────
// TOKEN STORAGE
// ─────────────────────────────────────────────

const TOKEN_PATH = path.join(__dirname, 'token.json');

// ─────────────────────────────────────────────
// GOOGLE SCOPES
// ─────────────────────────────────────────────

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/contacts.readonly'
];

// ─────────────────────────────────────────────
// OAUTH CLIENT
// ─────────────────────────────────────────────

function getOAuthClient() {
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI
  );
}

const oauth2Client = getOAuthClient();

// ─────────────────────────────────────────────
// AUTH HELPERS
// ─────────────────────────────────────────────

function getAuthedClient() {
  try {
    if (!fs.existsSync(TOKEN_PATH)) return null;
    const token = JSON.parse(fs.readFileSync(TOKEN_PATH));
    oauth2Client.setCredentials(token);
    return oauth2Client;
  } catch (e) {
    console.error('Auth error:', e.message);
    return null;
  }
}

app.get('/auth/status', (req, res) => {
  try {
    if (!fs.existsSync(TOKEN_PATH)) return res.json({ authed: false });
    const token = JSON.parse(fs.readFileSync(TOKEN_PATH));
    res.json({ authed: !!(token.access_token) });
  } catch(e) {
    res.json({ authed: false });
  }
});

// ─────────────────────────────────────────────
// GOOGLE AUTH ROUTES
// ─────────────────────────────────────────────

app.get('/auth/google', (req, res) => {
  const url = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: SCOPES
  });
  res.redirect(url);
});

app.get('/auth/callback', async (req, res) => {
  try {
    const code = req.query.code;
    const { tokens } = await oauth2Client.getToken(code);
    oauth2Client.setCredentials(tokens);
    fs.writeFileSync(TOKEN_PATH, JSON.stringify(tokens));
    return res.redirect('/');
  } catch (err) {
    console.error('OAuth error:', err.message);
    return res.status(500).send('OAuth failed');
  }
});

// ─────────────────────────────────────────────
// GOOGLE SERVICES
// ─────────────────────────────────────────────

function getGmail(auth) {
  return google.gmail({ version: 'v1', auth });
}

function getCalendar(auth) {
  return google.calendar({ version: 'v3', auth });
}

// ─────────────────────────────────────────────
// LANGUAGE STATE
// ─────────────────────────────────────────────

let currentLanguage = 'en';

function detectLanguageSwitch(message) {
  const tamilTriggers = /speak in tamil|switch to tamil|tamil mode|தமிழில் பேசு|talk in tamil/i;
  const englishTriggers = /speak in english|switch to english|english mode|back to english|talk in english/i;
  if (tamilTriggers.test(message)) return 'ta';
  if (englishTriggers.test(message)) return 'en';
  return null;
}

// ─────────────────────────────────────────────
// MICROSOFT EDGE TTS — FREE, NO API KEY
// Voices: Tamil female = ta-IN-PallaviNeural
//         English female = en-US-JennyNeural
// ─────────────────────────────────────────────

// ─────────────────────────────────────────────
// MICROSOFT EDGE TTS — FREE, NO API KEY
// ─────────────────────────────────────────────

// ─────────────────────────────────────────────
// MICROSOFT EDGE TTS — FREE, NO API KEY
// ─────────────────────────────────────────────

app.post('/api/tts/speak', async (req, res) => {
  try {
    const { text, lang } = req.body;

    if (!text) {
      return res.status(400).json({
        error: 'No text provided'
      });
    }

    const limited =
      text.length > 500
        ? text.slice(0, 500) + '...'
        : text;

    const activeLang = lang || currentLanguage;

    const voice =
      activeLang === 'ta'
        ? 'ta-IN-PallaviNeural'
        : 'en-US-JennyNeural';

    console.log(`🔊 Edge TTS — voice: ${voice}`);

    // Create temp directory if not exists
    const tempDir = path.join(__dirname, 'temp');

    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir);
    }

    // Unique temp mp3 file
    const outputFile = path.join(
      tempDir,
      `tts-${Date.now()}.mp3`
    );

    // Initialize TTS
    const tts = new EdgeTTS({
      voice,
      pitch: '0Hz',
      rate: '0%',
      volume: '0%'
    });

    // Generate mp3 file
    let success = false;
let lastError = null;

for (let attempt = 1; attempt <= 3; attempt++) {
  try {
    console.log(`🔊 TTS attempt ${attempt}...`);

    await tts.ttsPromise(limited, outputFile);

    success = true;
    break;

  } catch (err) {
    lastError = err;

    console.error(`TTS attempt ${attempt} failed:`, err.message);

    // wait before retry
    await new Promise(r => setTimeout(r, 1500));
  }
}

if (!success) {
  throw lastError;
}

    // Read generated audio
    const audioBuffer = fs.readFileSync(outputFile);

    // Send audio
    res.set({
      'Content-Type': 'audio/mpeg',
      'Content-Length': audioBuffer.length
    });

    res.send(audioBuffer);

    // Cleanup temp file
    fs.unlink(outputFile, () => {});

  } catch (e) {
    console.error('Edge TTS error:', e);

    res.status(500).json({
      error: 'TTS failed',
      details: e.message
    });
  }
});

// ─────────────────────────────────────────────
// LANGUAGE STATUS ROUTE
// ─────────────────────────────────────────────

app.get('/api/language', (req, res) => {
  res.json({ language: currentLanguage });
});

app.post('/api/language', (req, res) => {
  const { lang } = req.body;
  if (lang === 'ta' || lang === 'en') {
    currentLanguage = lang;
    console.log(`🌐 Language switched to: ${lang === 'ta' ? 'Tamil' : 'English'}`);
    res.json({ language: currentLanguage });
  } else {
    res.status(400).json({ error: 'Invalid language. Use "en" or "ta"' });
  }
});

// ─────────────────────────────────────────────
// 3-LAYER RECIPIENT RESOLUTION PIPELINE
// ─────────────────────────────────────────────

// LAYER 1: Google Contacts
async function findEmailByName(auth, name) {
  try {
    const people = google.people({ version: 'v1', auth });
    const res = await people.people.searchContacts({
      query: name,
      readMask: 'names,emailAddresses',
      pageSize: 5
    });
    const results = res.data.results || [];
    for (const r of results) {
      const emails = r.person?.emailAddresses;
      if (emails?.length > 0) {
        return {
          email: emails[0].value,
          name: r.person.names?.[0]?.displayName || name,
          source: 'Google Contacts'
        };
      }
    }
    return null;
  } catch(e) {
    console.error('Layer 1 (Contacts) error:', e.message);
    return null;
  }
}

// LAYER 2: Gmail Sent History
async function findEmailFromSentHistory(auth, name) {
  try {
    const gmail = getGmail(auth);
    const res = await gmail.users.messages.list({
      userId: 'me',
      q: `to:${name} in:sent`,
      maxResults: 5
    });
    const messages = res.data.messages || [];
    if (!messages.length) return null;

    const msg = await gmail.users.messages.get({
      userId: 'me',
      id: messages[0].id,
      format: 'metadata',
      metadataHeaders: ['To']
    });
    const toHeader = msg.data.payload.headers.find(h => h.name === 'To')?.value;
    if (!toHeader) return null;

    const match = toHeader.match(/<(.+?)>/) || toHeader.match(/[\w.-]+@[\w.-]+\.\w+/);
    if (match) {
      return {
        email: match[1] || match[0],
        name: toHeader.replace(/<.*>/, '').trim() || name,
        source: 'sent history'
      };
    }
    return null;
  } catch(e) {
    console.error('Layer 2 (Sent History) error:', e.message);
    return null;
  }
}

// LAYER 3: Gmail Received Mail
async function findEmailFromAllMail(auth, name) {
  try {
    const gmail = getGmail(auth);
    const res = await gmail.users.messages.list({
      userId: 'me',
      q: `from:${name}`,
      maxResults: 5
    });
    const messages = res.data.messages || [];
    if (!messages.length) return null;

    const msg = await gmail.users.messages.get({
      userId: 'me',
      id: messages[0].id,
      format: 'metadata',
      metadataHeaders: ['From']
    });
    const fromHeader = msg.data.payload.headers.find(h => h.name === 'From')?.value;
    if (!fromHeader) return null;

    const match = fromHeader.match(/<(.+?)>/) || fromHeader.match(/[\w.-]+@[\w.-]+\.\w+/);
    if (match) {
      return {
        email: match[1] || match[0],
        name: fromHeader.replace(/<.*>/, '').trim() || name,
        source: 'received mail'
      };
    }
    return null;
  } catch(e) {
    console.error('Layer 3 (All Mail) error:', e.message);
    return null;
  }
}

// PIPELINE: Run all 3 layers in sequence
async function resolveRecipient(auth, nameOrEmail) {
  if (nameOrEmail.includes('@')) {
    return { email: nameOrEmail, name: nameOrEmail, source: 'direct' };
  }

  console.log(`\n🔍 Resolving recipient: "${nameOrEmail}"`);

  console.log('  → Layer 1: Searching Google Contacts...');
  const fromContacts = await findEmailByName(auth, nameOrEmail);
  if (fromContacts) {
    console.log(`  ✅ Found in Contacts: ${fromContacts.email}`);
    return fromContacts;
  }

  console.log('  → Layer 2: Searching Sent History...');
  const fromSent = await findEmailFromSentHistory(auth, nameOrEmail);
  if (fromSent) {
    console.log(`  ✅ Found in Sent History: ${fromSent.email}`);
    return fromSent;
  }

  console.log('  → Layer 3: Searching Received Mail...');
  const fromAll = await findEmailFromAllMail(auth, nameOrEmail);
  if (fromAll) {
    console.log(`  ✅ Found in Received Mail: ${fromAll.email}`);
    return fromAll;
  }

  console.log('  ❌ Not found in any layer.');
  return null;
}

// ─────────────────────────────────────────────
// GROQ AI
// ─────────────────────────────────────────────

async function callGroq(message, systemPrompt) {
  try {
    const res = await axios.post(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        model: "llama-3.3-70b-versatile",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: message }
        ],
        temperature: 0.7,
        max_tokens: 1024
      },
      {
        headers: {
          Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
          "Content-Type": "application/json"
        }
      }
    );
    return res.data.choices?.[0]?.message?.content || "";
  } catch (e) {
    console.error("Groq error:", e.response?.data || e.message);
    return "AI service error";
  }
}

// ─────────────────────────────────────────────
// JARVIS CHAT
// ─────────────────────────────────────────────

app.post('/api/jarvis/chat', async (req, res) => {
  try {
    const { message, context } = req.body;

    // ── Detect language switch ──
    const langSwitch = detectLanguageSwitch(message);
    if (langSwitch) {
      currentLanguage = langSwitch;
      const confirmMsg = langSwitch === 'ta'
        ? 'சரி, இனி நான் தமிழில் பேசுகிறேன். என்ன உதவி வேண்டும்?'
        : 'Switched to English mode. How may I assist you, sir?';
      console.log(`🌐 Language switched to: ${langSwitch === 'ta' ? 'Tamil' : 'English'}`);
      return res.json({ reply: confirmMsg, language: langSwitch });
    }

    // ── Detect intent ──
    const isCalendarRead = /calendar|schedule|meeting|event|today|week|upcoming/i.test(message);
    const isEmailRead    = /email|inbox|mail|unread|urgent/i.test(message);
    const isSendEmail    = /send.*email|send.*mail|compose.*email/i.test(message);
    const isCreateEvent  = /create.*event|schedule.*meeting|add.*calendar/i.test(message);

    let liveContext = context || '';
    const auth = getAuthedClient();

    // ── Fetch REAL calendar data ──
    if (isCalendarRead && !isCreateEvent && auth) {
      try {
        const calendar = getCalendar(auth);
        const now = new Date();
        const weekLater = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
        const eventsRes = await calendar.events.list({
          calendarId: 'primary',
          timeMin: now.toISOString(),
          timeMax: weekLater.toISOString(),
          maxResults: 10,
          singleEvents: true,
          orderBy: 'startTime'
        });
        const events = eventsRes.data.items || [];
        if (events.length > 0) {
          liveContext += '\n\nREAL GOOGLE CALENDAR EVENTS (next 7 days):\n';
          events.forEach(ev => {
            const start = ev.start.dateTime || ev.start.date;
            const end   = ev.end.dateTime   || ev.end.date;
            liveContext += `- ${ev.summary || 'Untitled'} | START: ${start} | END: ${end} | LOCATION: ${ev.location || 'N/A'} | DESC: ${ev.description || ''}\n`;
          });
        } else {
          liveContext += '\n\nREAL GOOGLE CALENDAR: No upcoming events in the next 7 days.';
        }
      } catch(e) {
        console.error('Calendar fetch error:', e.message);
        liveContext += '\n\nCALENDAR: Could not fetch events — ' + e.message;
      }
    }

    // ── Fetch REAL email data ──
    if (isEmailRead && !isSendEmail && auth) {
      try {
        const gmail = getGmail(auth);
        const listRes = await gmail.users.messages.list({
          userId: 'me',
          maxResults: 10,
          labelIds: ['INBOX']
        });
        const messages = listRes.data.messages || [];
        if (messages.length > 0) {
          liveContext += '\n\nREAL GMAIL INBOX:\n';
          for (const msg of messages.slice(0, 8)) {
            const full = await gmail.users.messages.get({
              userId: 'me',
              id: msg.id,
              format: 'metadata',
              metadataHeaders: ['From', 'Subject', 'Date']
            });
            const headers = full.data.payload.headers;
            const from    = headers.find(h => h.name === 'From')?.value    || 'Unknown';
            const subject = headers.find(h => h.name === 'Subject')?.value || '(no subject)';
            const date    = headers.find(h => h.name === 'Date')?.value    || '';
            const unread  = full.data.labelIds?.includes('UNREAD');
            liveContext += `- FROM: ${from} | SUBJECT: ${subject} | DATE: ${date} | UNREAD: ${unread} | SNIPPET: ${full.data.snippet || ''}\n`;
          }
        }
      } catch(e) {
        console.error('Gmail fetch error:', e.message);
      }
    }

    // ── System prompt ──
    const tamilInstruction = currentLanguage === 'ta'
      ? 'IMPORTANT: You are currently in Tamil mode. Respond ONLY in Tamil language. Use Tamil script.'
      : 'Respond in English.';

    const systemPrompt = `You are J.A.R.V.I.S., Tony Stark's AI assistant. Be concise, intelligent, and slightly formal.

${tamilInstruction}

CRITICAL RULE: NEVER invent, fabricate, or hallucinate calendar events, emails, or any data. ONLY use data explicitly provided in the context below. If no real data is provided, say so clearly.

When the user asks to SEND an email, return ONLY this JSON (no other text):
{"action":"send_email","to":"NAME OR EMAIL (use name if no email given)","subject":"SUBJECT","body":"BODY","confirmation":"MESSAGE SENT CONFIRMATION"}

IMPORTANT: If the user says a person's name instead of an email address, put the name in "to" — the system will look up their email from Google Contacts, sent history, and received mail automatically.

When the user asks to CREATE a calendar event, return ONLY this JSON (no other text):
{"action":"create_event","title":"TITLE","start":"ISO_DATE","end":"ISO_DATE","description":"DESC"}

For all other requests, respond naturally in plain text using ONLY the real data provided in the context.

CURRENT CONTEXT:
${liveContext}`;

    const aiReply = await callGroq(message, systemPrompt);

    // ── Handle action JSON responses ──
    try {
      const clean = aiReply.replace(/```json/g, '').replace(/```/g, '').trim();
      const parsed = JSON.parse(clean);

      if (!auth) return res.json({ reply: 'Google not authenticated, sir.' });

      // ── SEND EMAIL with 3-layer recipient resolution ──
      if (parsed.action === 'send_email') {
        const gmail = getGmail(auth);
        const resolved = await resolveRecipient(auth, parsed.to);

        if (!resolved) {
          return res.json({
            reply: currentLanguage === 'ta'
              ? `"${parsed.to}" என்பவரின் மின்னஞ்சல் முகவரி கிடைக்கவில்லை. நேரடியாக மின்னஞ்சல் முகவரி தரவும்.`
              : `I searched your contacts, sent history, and received mail — but couldn't find an email address for "${parsed.to}", sir. Please provide their email address directly.`
          });
        }

        const raw = Buffer.from(
          `To: ${resolved.email}\r\nSubject: ${parsed.subject}\r\n\r\n${parsed.body}`
        ).toString('base64url');

        await gmail.users.messages.send({ userId: 'me', requestBody: { raw } });

        return res.json({
          reply: parsed.confirmation || `Transmission complete, sir. Message delivered to ${resolved.name} (${resolved.email}). Found via ${resolved.source}.`,
          language: currentLanguage
        });
      }

      // ── CREATE CALENDAR EVENT ──
      if (parsed.action === 'create_event') {
        const calendar = getCalendar(auth);
        await calendar.events.insert({
          calendarId: 'primary',
          requestBody: {
            summary: parsed.title,
            description: parsed.description || '',
            start: { dateTime: parsed.start },
            end:   { dateTime: parsed.end }
          }
        });
        return res.json({
          reply: currentLanguage === 'ta'
            ? `"${parsed.title}" நிகழ்வு வெற்றிகரமாக உருவாக்கப்பட்டது.`
            : `Event "${parsed.title}" created successfully, sir.`,
          language: currentLanguage
        });
      }

    } catch(e) { /* not JSON — normal text reply */ }

    res.json({ reply: aiReply, language: currentLanguage });

  } catch (err) {
    console.error(err.message);
    res.json({ reply: 'System error, sir.' });
  }
});

// ─────────────────────────────────────────────
// GMAIL API ROUTES
// ─────────────────────────────────────────────

app.get('/api/gmail/inbox', async (req, res) => {
  try {
    const auth = getAuthedClient();
    if (!auth) return res.status(401).json({ error: 'Not authenticated' });

    const gmail = getGmail(auth);
    const listRes = await gmail.users.messages.list({
      userId: 'me',
      maxResults: 20,
      labelIds: ['INBOX']
    });

    const messages = listRes.data.messages || [];
    const emails = [];

    for (const msg of messages.slice(0, 15)) {
      const full = await gmail.users.messages.get({
        userId: 'me',
        id: msg.id,
        format: 'metadata',
        metadataHeaders: ['From', 'Subject', 'Date']
      });
      const headers = full.data.payload.headers;
      emails.push({
        id: msg.id,
        from: headers.find(h => h.name === 'From')?.value || 'Unknown',
        subject: headers.find(h => h.name === 'Subject')?.value || '(no subject)',
        date: headers.find(h => h.name === 'Date')?.value || '',
        snippet: full.data.snippet || '',
        unread: full.data.labelIds?.includes('UNREAD') || false
      });
    }

    res.json(emails);
  } catch(e) {
    console.error('Inbox error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/gmail/send', async (req, res) => {
  try {
    const auth = getAuthedClient();
    if (!auth) return res.status(401).json({ error: 'Not authenticated' });

    const { to, subject, body } = req.body;
    if (!to || !subject || !body) return res.status(400).json({ error: 'Missing fields' });

    const gmail = getGmail(auth);
    const raw = Buffer.from(
      `To: ${to}\r\nSubject: ${subject}\r\n\r\n${body}`
    ).toString('base64url');

    await gmail.users.messages.send({ userId: 'me', requestBody: { raw } });
    res.json({ success: true });
  } catch(e) {
    console.error('Send error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─────────────────────────────────────────────
// SEND EMAIL FROM CHAT (AI triggered)
// ─────────────────────────────────────────────

app.post('/api/jarvis/send-from-chat', async (req, res) => {
  try {
    const auth = getAuthedClient();
    if (!auth) return res.status(401).json({ error: 'Not authenticated' });

    const { to, subject, body } = req.body;
    const gmail = getGmail(auth);

    const resolved = await resolveRecipient(auth, to);
    if (!resolved) return res.status(404).json({ error: `Could not find email for "${to}"` });

    const raw = Buffer.from(
      `To: ${resolved.email}\r\nSubject: ${subject}\r\n\r\n${body}`
    ).toString('base64url');

    await gmail.users.messages.send({ userId: 'me', requestBody: { raw } });
    res.json({ success: true, to: resolved.email, name: resolved.name });
  } catch(e) {
    console.error('Send from chat error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─────────────────────────────────────────────
// CALENDAR API ROUTES
// ─────────────────────────────────────────────

app.get('/api/calendar/upcoming', async (req, res) => {
  try {
    const auth = getAuthedClient();
    if (!auth) return res.status(401).json({ error: 'Not authenticated' });

    const calendar = getCalendar(auth);
    const now = new Date();
    const weekLater = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    const eventsRes = await calendar.events.list({
      calendarId: 'primary',
      timeMin: now.toISOString(),
      timeMax: weekLater.toISOString(),
      maxResults: 10,
      singleEvents: true,
      orderBy: 'startTime'
    });

    const events = (eventsRes.data.items || []).map(ev => ({
      id: ev.id,
      title: ev.summary || 'Untitled',
      start: ev.start.dateTime || ev.start.date,
      end: ev.end.dateTime || ev.end.date,
      location: ev.location || '',
      description: ev.description || '',
      attendees: (ev.attendees || []).map(a => a.email)
    }));

    res.json(events);
  } catch(e) {
    console.error('Calendar error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─────────────────────────────────────────────
// KEEP RENDER ALIVE (ping every 10 mins)
// ─────────────────────────────────────────────

setInterval(() => {
  const url = process.env.RENDER_URL;
  if (url) {
    axios.get(url).catch(() => {});
    console.log('🔄 Keep-alive ping sent');
  }
}, 10 * 60 * 1000);

// ─────────────────────────────────────────────
// ROOT
// ─────────────────────────────────────────────

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ─────────────────────────────────────────────
// START SERVER
// ─────────────────────────────────────────────

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log('\n🟢 JARVIS ONLINE');
  console.log(`🌐 Running on http://localhost:${PORT}`);
  console.log('🤖 Groq AI Ready');
  console.log('📧 Gmail Ready');
  console.log('📅 Calendar Ready');
  console.log('🔐 OAuth Ready');
  console.log('🔊 Microsoft Edge TTS Ready (English + Tamil) — FREE');
});