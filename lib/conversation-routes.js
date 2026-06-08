/**
 * Supplier Conversation Dashboard + API (separate from /queue).
 */
const conversation = require('./conversation-engine');

const STATUS_ICON = {
  INITIALIZING: '🔄',
  WAITING_REPLY: '⏳',
  REPLY_RECEIVED: '📩',
  AI_PROCESSING: '🤖',
  RESPONDING: '✉️',
  REPLY_SENT: '✅',
  DEAL_CLOSED: '🏁',
  FAILED: '❌'
};

function registerConversationRoutes(app, opts = {}) {
  if (opts.redirectOnly) {
    app.get('/conversations', (req, res) => res.redirect('/queue'));
    app.get('/conversations/:id', (req, res) => res.redirect('/queue'));
    app.get('/api/conversations', (req, res) => {
      const { loadQueue } = require('./local-queue');
      res.json({ ok: true, rows: loadQueue(), redirect: '/queue' });
    });
    app.get('/api/conversations/:id', (req, res) => res.redirect('/api/queue'));
    return;
  }

  conversation.ensureConversationDb();

  app.get('/api/conversations', (req, res) => {
    try {
      const activeOnly = req.query.active === '1';
      const status = req.query.status || null;
      const rows = conversation.listConversations({ activeOnly, status, limit: 200 });
      res.json({ ok: true, stats: conversation.getStats(), rows });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.get('/api/conversations/:id', (req, res) => {
    try {
      const conv = conversation.getConversation(req.params.id);
      if (!conv) return res.status(404).json({ ok: false, error: 'not found' });
      const messages = conversation.getMessages(req.params.id, 100);
      const timeline = conversation.getConversationTimeline(req.params.id, 200);
      res.json({ ok: true, conversation: conv, messages, timeline });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.get('/api/conversations/:id/timeline', (req, res) => {
    try {
      const timeline = conversation.getConversationTimeline(req.params.id, 300);
      res.json({ ok: true, timeline });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.get('/conversations/:id', (req, res) => {
    try {
      const conv = conversation.getConversation(req.params.id);
      if (!conv) return res.status(404).send('Conversation not found');
      const timeline = conversation.getConversationTimeline(req.params.id, 300);
      const itemsHtml = timeline
        .map((item) => {
          if (item.kind === 'message') {
            const who = item.direction === 'inbound' ? 'Supplier' : 'JARVIS';
            const color = item.direction === 'inbound' ? '#a78bfa' : '#38bdf8';
            return `<div class="msg" style="border-left:3px solid ${color}">
              <div class="meta">${escapeHtml(who)} · ${formatTime(item.at)}</div>
              <div class="body">${escapeHtml(item.body)}</div>
            </div>`;
          }
          if (item.kind === 'event') {
            const p = item.payload || {};
            return `<div class="evt">
              <div class="meta">📌 ${escapeHtml(item.eventType)} · ${formatTime(item.at)}</div>
              <div class="body">${escapeHtml(p.summary || JSON.stringify(p).slice(0, 200))}</div>
            </div>`;
          }
          if (item.kind === 'ai_action') {
            const out = item.output || {};
            return `<div class="ai">
              <div class="meta">🤖 AI ${escapeHtml(item.decision || '')} · ${formatTime(item.at)}</div>
              <div class="body">${escapeHtml((out.reply || out.reasoning || '').slice(0, 300))}</div>
            </div>`;
          }
          return '';
        })
        .join('');

      res.send(`<!DOCTYPE html><html><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${escapeHtml(conv.supplier_name)} — Conversation</title>
    <meta http-equiv="refresh" content="30">
    <style>
      body{font-family:sans-serif;margin:0;background:#0f172a;color:#e2e8f0;padding:20px 30px}
      h1{font-size:20px;margin:0 0 8px}
      .sub{color:#94a3b8;font-size:14px;margin-bottom:20px}
      .msg,.evt,.ai{background:#1e293b;border-radius:8px;padding:12px 14px;margin-bottom:10px}
      .meta{font-size:11px;color:#94a3b8;margin-bottom:6px}
      .body{font-size:14px;line-height:1.5;word-break:break-word}
      a{color:#38bdf8}
    </style></head><body>
    <a href="/conversations">← All conversations</a>
    <h1>${escapeHtml(conv.supplier_name)}</h1>
    <p class="sub">Product: <strong>${escapeHtml(conv.campaign_product || '')}</strong> ·
      Status: ${STATUS_ICON[conv.status] || ''} ${escapeHtml(conv.status)} ·
      ${escapeHtml(conv.next_action || '')}</p>
    <h2 style="font-size:16px;color:#94a3b8">Full history</h2>
    ${itemsHtml || '<p>No messages yet.</p>'}
    </body></html>`);
    } catch (e) {
      res.status(500).send('Error: ' + e.message);
    }
  });

  app.get('/conversations', (req, res) => {
    try {
      const rows = conversation.listConversations({ limit: 100 });
      const stats = conversation.getStats();
      const rowsHtml =
        rows.length === 0
          ? '<tr><td colspan="8" style="text-align:center;color:#888;padding:20px">No supplier conversations yet. Use a chat/outreach command to start.</td></tr>'
          : rows
              .map((r) => {
                const lastMsg = conversation.getMessages(r.id, 1).pop();
                const preview = (lastMsg?.body || '—').slice(0, 80);
                const pending = (r.progress || {}).pendingReply;
                const err = r.failure_reason || (r.progress || {}).lastRpaError || '';
                const errCell = err
                  ? `<span style="color:#f87171" title="${escapeHtml(err)}">${escapeHtml(err.slice(0, 60))}${err.length > 60 ? '…' : ''}</span>`
                  : pending
                    ? '<span style="color:#fbbf24">pending send</span>'
                    : '—';
                return `<tr style="border-bottom:1px solid #eee">
          <td style="padding:10px">${escapeHtml(r.supplier_name || 'Supplier')}</td>
          <td style="padding:10px">${escapeHtml(r.campaign_product || '')}</td>
          <td style="padding:10px;white-space:nowrap">${STATUS_ICON[r.status] || ''} ${r.status}</td>
          <td style="padding:10px;max-width:220px;word-break:break-word;color:#555">${escapeHtml(preview)}</td>
          <td style="padding:10px;max-width:140px;color:#94a3b8;font-size:12px">${errCell}</td>
          <td style="padding:10px">${escapeHtml(r.next_action || '')}</td>
          <td style="padding:10px;white-space:nowrap;color:#666">${r.updated_at ? new Date(r.updated_at).toLocaleString('en-IN') : ''}</td>
          <td style="padding:10px"><a href="/conversations/${r.id}">History</a> · <a href="/api/conversations/${r.id}" target="_blank">JSON</a></td>
        </tr>`;
              })
              .join('');

      res.send(`<!DOCTYPE html><html><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>JARVIS Supplier Conversations</title>
    <meta http-equiv="refresh" content="20">
    <style>
      body{font-family:sans-serif;margin:0;padding:0;background:#0f172a;color:#e2e8f0}
      .header{background:#1e293b;padding:20px 30px;display:flex;align-items:center;gap:15px;flex-wrap:wrap}
      .header h1{margin:0;font-size:22px}
      .stats{display:flex;gap:12px;padding:20px 30px;flex-wrap:wrap}
      .stat{background:#1e293b;border-radius:10px;padding:12px 20px;text-align:center;min-width:100px}
      .stat .n{font-size:22px;font-weight:bold}
      .stat .l{font-size:12px;color:#94a3b8;margin-top:4px}
      table{width:calc(100% - 60px);margin:0 30px 30px;border-collapse:collapse;background:#1e293b;border-radius:10px;overflow:hidden}
      th{background:#334155;padding:12px 10px;text-align:left;font-size:13px}
      td{font-size:13px}
      tr:hover{background:#273549}
      .back,.link{display:inline-block;margin:10px 30px;color:#38bdf8;text-decoration:none;font-size:14px}
      .note{padding:0 30px 10px;color:#94a3b8;font-size:13px}
    </style>
  </head><body>
    <div class="header">
      <h1>💬 Supplier Conversations</h1>
      <span style="color:#94a3b8">Supplier + product verified before every AI reply</span>
    </div>
    <p class="note">RPA sends <strong>one reply per new supplier message</strong>, then stops until the supplier writes again. Watcher reads chat only (no send) while status is <code>WAITING_REPLY</code>. Run <code>npm run rpa-start</code> on the PC.</p>
    <div class="stats">
      <div class="stat"><div class="n" style="color:#38bdf8">${stats.ACTIVE || 0}</div><div class="l">Active</div></div>
      <div class="stat"><div class="n" style="color:#fbbf24">${stats.WAITING_REPLY || 0}</div><div class="l">Waiting Reply</div></div>
      <div class="stat"><div class="n" style="color:#a78bfa">${stats.REPLY_RECEIVED || 0}</div><div class="l">Reply Received</div></div>
      <div class="stat"><div class="n" style="color:#34d399">${stats.DEAL_CLOSED || 0}</div><div class="l">Goal Complete</div></div>
      <div class="stat"><div class="n" style="color:#f87171">${stats.FAILED || 0}</div><div class="l">Failed</div></div>
    </div>
    <table>
      <thead><tr>
        <th>Supplier</th><th>Product</th><th>Status</th><th>Last Message</th><th>Error / Pending</th><th>Next</th><th>Updated</th><th></th>
      </tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <a class="back" href="/queue">📋 Command Queue</a>
    <a class="link" href="/">← JARVIS Home</a>
  </body></html>`);
    } catch (e) {
      res.status(500).send('Conversation dashboard error: ' + e.message);
    }
  });
}

function formatTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('en-IN');
  } catch (_) {
    return iso;
  }
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

module.exports = { registerConversationRoutes };
