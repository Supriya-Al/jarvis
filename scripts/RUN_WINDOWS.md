# Run full B2B workflow on Windows

Two options:

## A) Playwright (free, in this repo)

1. Open PowerShell in `JARVIS` folder.
2. Set `.env` (never commit):
   - `RPA_LOGIN_EMAIL` / `RPA_LOGIN_PASSWORD` — used for **all websites** auto sign-in
   - `RFQ_SMTP_USER` / `RFQ_SMTP_PASS` (quotation email)
   - `JARVIS_PUBLIC_URL=https://jarvis-yzvc.onrender.com` (or `http://localhost:3000` if server runs locally)
3. Run:

```powershell
npm install playwright
npx playwright install chromium
npm run windows-rpa
```

Or with your own command:

```powershell
.\scripts\run-windows-rpa.ps1 -Headed -Pause -Command "Alibaba workflow login search PET bottles chat send quotation"
```

**Stealth mode (default):** real Google Chrome, hidden `navigator.webdriver`, human-like mouse/typing, saved profile (`.jarvis-rpa-chrome-profile`). Sites are less likely to detect a bot. Hard CAPTCHAs may still need you once (`--pause`).

**Register once, then auto:** First run registers; later runs login only (`.jarvis-rpa-account-state.json` + Chrome profile).

**Voice credentials:** Say email, first name, last name, and password in one command (phone or PC). Example:

`email supriya@gmail.com first name supriya last name AL password YourPass Alibaba workflow login search water bottles`

Phone saves to server; Windows runner loads them from `GET /api/jarvis/voice-session` (same `JARVIS_PUBLIC_URL`).

`--pause` also covers OTP, seller chat, and profile email before quotation is sent.

## B) UiPath (commercial)

See `docs/UIPATH_WORKFLOW.md` and API `POST /api/jarvis/uipath/plan`.
