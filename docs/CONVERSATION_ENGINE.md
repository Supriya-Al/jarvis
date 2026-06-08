# Supplier Conversation Engine (Option A)

Two separate systems:

| Dashboard | URL | Purpose |
|-----------|-----|---------|
| Command Queue | `/queue` | One-shot RPA jobs (search, bootstrap) |
| Supplier Conversations | `/conversations` | Ongoing supplier negotiations |

## Run (4 terminals)

```powershell
cd JARVIS
npm install
npm start
npm run queue-poller
npm run conv-watcher
npm run conv-processor
```

Chrome must stay open on CDP port `9222` (queue poller launches it).

## Tab policy

- **Queue bootstrap**: one new tab per queue command; supplier chat tabs stay open after first message.
- **Conversations**: **one tab per supplier** — watcher and reply RPA reuse the same tab; reopen only if closed.
- **Chrome closed?** Watcher/processor call `ensureChromeCdp` to launch Chrome automatically.

## Command routing

- **Search only** → task queue only → `Completed`
- **Chat / outreach** → send first message → queue **`Completed`** → ongoing auto-reply on `/conversations`

## Conversation lifecycle

Each conversation is tied to **one campaign product** (bottles, chairs, etc.). Before scrape, AI, or RPA send, JARVIS verifies the Chrome tab matches the **supplier name** and uses the **campaign product** in prompts.

```
WAITING_REPLY  (RPA idle — only reads chat, no send)
  → supplier sends NEW message
  → REPLY_RECEIVED → AI_PROCESSING → RESPONDING → RPA_REPLY (one send)
  → WAITING_REPLY  (RPA stops again until next supplier message)
```

- While status is `WAITING_REPLY`, the watcher **only checks** for new supplier text — it does **not** send messages.
- RPA **types in Chrome only once** per detected supplier reply, then returns to idle.
- Duplicate replies are ignored; a second cycle starts only when the supplier sends a **different** new message.

Full audit trail: messages + status changes + AI decisions + RPA events — see **History** on `/conversations` or `GET /api/conversations/:id/timeline`.

## Conversation statuses

`INITIALIZING` → `WAITING_REPLY` → `REPLY_RECEIVED` → `AI_PROCESSING` → `RESPONDING` → `REPLY_SENT` → `WAITING_REPLY` (loop) or `DEAL_CLOSED` / `FAILED`

## Database

SQLite file: `data/jarvis-conversations.db`

## Env

- `GEMINI_API_KEY` — AI replies (fallback: template replies)
- `RPA_CHROME_DEBUG_PORT=9222`
- `CONV_WATCH_POLL_MS=90000`
- `CONV_PROC_POLL_MS=12000`
