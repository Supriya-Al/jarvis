# J.A.R.V.I.S. — Personal AI Assistant
## Setup in 5 minutes

### 1. Place your credentials file
Copy your Google OAuth credentials JSON file to this folder and rename it:
```
credentials.json
```
(It's the file you downloaded from Google Cloud Console)

### 2. Add your Gemini API key
Edit the `.env` file:
```
GEMINI_API_KEY=your_actual_gemini_key_here
```

### 3. Install & run
```bash
npm install
npm start
```

### 4. Open in Chrome
```
http://localhost:3000
```

### 5. Authenticate Google
Click the **AUTHENTICATE** button in the yellow banner at the top.
Sign in with your Google account → allow permissions → you're done!

---

## Voice Commands (click the orb or use microphone)
- "Jarvis, read my emails"
- "What's on my calendar today?"
- "Do I have any urgent emails?"
- "Summarize my inbox"
- "What meetings do I have this week?"

## Features
- ✅ Voice activated (click orb)
- ✅ Real Gmail inbox
- ✅ Real Google Calendar
- ✅ AI powered by Gemini 2.5 Flash
- ✅ Iron Man HUD interface
- ✅ Text-to-speech Jarvis voice

## Troubleshooting
- **Auth error**: Make sure `credentials.json` has `http://localhost:3000/auth/callback` in redirect URIs
- **No voice**: Use Chrome browser only
- **API error**: Check GEMINI_API_KEY in .env
