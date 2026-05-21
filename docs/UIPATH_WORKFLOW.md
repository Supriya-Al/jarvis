# UiPath + JARVIS — Full B2B Website Workflow

Your workflow (open site → login/register → search → chat → collect email → send quotation) **can be done with UiPath** on a **Windows PC**. The JARVIS Android app does **not** run UiPath; it triggers the plan and sends quotation emails via the server.

## Architecture

```
Phone (JARVIS voice)
    → POST /api/jarvis/uipath/start
    → (optional) UiPath Orchestrator webhook
Windows PC (UiPath Robot + Chrome)
    → Open Alibaba / any site
    → Login / register (credentials from Orchestrator assets)
    → Search → open seller → chat → extract email
    → POST /api/rfq/send-quotation (JARVIS SMTP)
    → POST /api/jarvis/uipath/status/:jobId (progress)
```

## Requirements

| Item | Purpose |
|------|---------|
| **UiPath Studio** + **Robot** (or Orchestrator) | Desktop browser automation |
| **Chrome or Edge** | Alibaba / B2B sites |
| **JARVIS server** (Render or local) | Plan API + quotation email |
| `.env` on server | `RPA_LOGIN_EMAIL`, `RPA_LOGIN_PASSWORD`, `RFQ_SMTP_*`, `GEMINI_API_KEY` |
| Optional `UIPATH_ORCHESTRATOR_URL` | Auto-start robot when phone sends voice command |

## API endpoints (for UiPath HTTP activities)

### 1. Get full UiPath step plan

```http
POST /api/jarvis/uipath/plan
Content-Type: application/json

{
  "command": "Alibaba workflow login search water bottle suppliers chat seller collect email send quotation"
}
```

Response includes `uipathSteps[]` with order, selectors hints, and URLs.

### 2. Start job (from phone or Orchestrator)

```http
POST /api/jarvis/uipath/start
Content-Type: application/json

{ "command": "your voice command here" }
```

Returns `jobId` and `uipathSteps`.

### 3. Report progress (inside UiPath process)

```http
POST /api/jarvis/uipath/status/{jobId}
Content-Type: application/json

{
  "stage": "collect_email",
  "sellerEmail": "seller@company.com",
  "profileUrl": "https://www.alibaba.com/company/..."
}
```

### 4. Send quotation (after email found)

```http
POST /api/rfq/send-quotation
Content-Type: application/json

{
  "email": "seller@company.com",
  "message": "water bottles 5000 units budget 5000 USD",
  "sellerName": "ABC Trading"
}
```

### 5. Enrich email from profile URL (backup)

```http
POST /api/rfq/enrich-profile
Content-Type: application/json

{ "url": "https://www.alibaba.com/..." }
```

## UiPath process outline (one process per platform or dynamic)

1. **Invoke Workflow** — argument `in_Command` (string from API)
2. **HTTP Request** — `POST .../api/jarvis/uipath/plan` → deserialize JSON
3. **Open Browser** — `homeUrl`
4. **Login branch** — Type Into email/password; If Sign up → register flow
5. **Human activity** (recommended) — OTP / CAPTCHA
6. **Navigate** — `searchUrl`
7. **Click** — first supplier / Contact / Chat
8. **Type Into** — RFQ message in chat
9. **Extract** — email regex or profile URL → optional `enrich-profile`
10. **HTTP Request** — `send-quotation`
11. **HTTP Request** — `uipath/status/{jobId}` stage=done

Store credentials in **UiPath Credential Manager** or Orchestrator assets — do not hard-code in the XAML.

## Phone app

Say a **workflow** phrase (see `website_rpa_voice.dart`). If Tasker is not installed, configure the app to call `/api/jarvis/uipath/start` and show: *"Run UiPath robot on your PC, job id …"*.

## Limitations

- **Alibaba anti-bot** — use attended robot, residential IP, delays; CAPTCHA = human step
- **Selectors change** — maintain UiPath templates per site (Alibaba, IndiaMART, Amazon, …)
- **UiPath is Windows-only** — not on Android APK

## Without UiPath

Use **server RFQ only** (no login/chat): voice → `RfqSupplierVoice` → `/api/jarvis/chat` with RFQ intent.
