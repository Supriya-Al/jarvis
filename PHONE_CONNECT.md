# JARVIS — Phone connected to PC (ready)

## Your phone URL (same Wi‑Fi as this PC)

**http://192.168.1.11:3000**

Open that in Chrome on your Android/iPhone.

---

## PC status

| Item | Status |
|------|--------|
| JARVIS server | `node server.js` on port **3000** |
| LAN access | **192.168.1.11:3000** |
| Playwright RPA | Installed |
| Chat until quote | `RPA_CHAT_UNTIL_QUOTE=1` |
| Top suppliers | Ranked top **3** |
| Saved voice login | Yes (for Alibaba RPA) |

---

## What to do on your phone

1. Connect phone to **same Wi‑Fi** as this PC.
2. Open Chrome → **http://192.168.1.11:3000**
3. Allow **microphone** when asked.
4. Say or type:

   ```
   Open alibaba search laptop suppliers and chat for quotation
   ```

   (Change `laptop` to your product.)

5. Watch **this PC** — CMD + Chrome will run the automation.

---

## If the phone cannot open the page

- PC must stay on with `node server.js` running.
- Windows Firewall: allow **Node.js** on **Private** network when prompted.
- Or run PowerShell **as Administrator** once:

  ```powershell
  netsh advfirewall firewall add rule name="JARVIS Port 3000" dir=in action=allow protocol=TCP localport=3000 profile=private
  ```

---

## Daily start (PC)

```powershell
cd C:\Users\dell\Downloads\JARVIS\JARVIS
node server.js
```

Then use the phone URL above.
