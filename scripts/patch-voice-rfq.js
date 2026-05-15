const fs = require('fs');
const path = require('path');
const file = path.join(__dirname, '..', 'public', 'index.html');
let s = fs.readFileSync(file, 'utf8');

const start = s.indexOf('// ── VOICE TRANSCRIPT ──');
const end = s.indexOf('// ── PROCESS VOICE QUERY ──');
if (start < 0 || end < 0) throw new Error('markers not found');

const block = `// ── VOICE TRANSCRIPT ──
function addVoiceLine(who, text, opts) {
  opts = opts || {};
  const wrap = document.getElementById('vo-transcript');
  if (!wrap) return;
  const d = document.createElement('motion');
  d.className = 'vo-line ' + who + (opts.rfq ? ' vo-line-rfq' : '');
  const maxLen = opts.rfq ? 12000 : (who === 'jarvis' ? 4000 : 600);
  const truncated = String(text || '').length > maxLen ? String(text).slice(0, maxLen) + '…' : String(text || '');
  const body = escRfq(truncated).replace(/\\n/g, '<br>');
  d.innerHTML =
    '<div class="vlbl">' + (who === 'user' ? 'STARK' : 'J.A.R.V.I.S.') + '</div>' +
    '<div class="vo-line-body">' + body + '</div>';
  wrap.appendChild(d);
  const scroll = wrap.closest('.vo-scroll') || wrap;
  scroll.scrollTop = scroll.scrollHeight;
  wrap.scrollTop = wrap.scrollHeight;
  const keep = opts.rfq ? 16 : 8;
  while (wrap.children.length > keep) wrap.removeChild(wrap.firstChild);
}

function appendRfqToVoice(rfq, summary) {
  const wrap = document.getElementById('vo-transcript');
  if (!wrap || !rfq) return;
  addVoiceLine('jarvis', summary, { rfq: true });
  const top10 = rfq.top10 || rfq.top5 || [];
  if (!top10.length) return;
  const top5Ids = new Set((rfq.top5 || []).map((x) => x.id));
  const panel = document.createElement('motion');
  panel.className = 'vo-rfq-panel';
  top10.forEach((s, i) => {
    panel.innerHTML += rfqCardHtml(s, i + 1, top5Ids.has(s.id));
  });
  panel.innerHTML = panel.innerHTML.replace(/<motion /g, '<motion ').replace(/<\\/motion>/g, '</div>');
  panel.innerHTML = panel.innerHTML.replace(/motion class/g, 'div class').replace(/<motion /g, '<div ');
  wrap.appendChild(panel);
  const scroll = wrap.closest('.vo-scroll') || wrap;
  scroll.scrollTop = scroll.scrollHeight;
}

async function pollRfqJob(jobId, opts) {
  const el = opts.el;
  const replyLang = opts.replyLang || 'en';
  const voiceMode = !!opts.voiceMode;
  const stages = [
    'Searching Alibaba…',
    'Searching Made-in-China…',
    'Searching IndiaMART…',
    'Finding supplier emails…',
    'Ranking top suppliers…'
  ];
  let tick = 0;
  const progressIv = setInterval(() => {
    const stage = stages[tick % stages.length];
    if (el && el.querySelector) {
      el.querySelector('.msg-bub').textContent = rfqProgressMessage() + '\\n\\n' + stage;
    }
    tick++;
  }, 5000);

  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    try {
      const r = await fetch('/api/rfq/job/' + encodeURIComponent(jobId));
      const d = await r.json();
      if (d.status === 'done') {
        clearInterval(progressIv);
        const reply = d.reply || 'Supplier sourcing complete, sir.';
        if (el && el.querySelector) {
          el.querySelector('.msg-bub').textContent = reply;
          if (d.rfq) appendRfqDetailsToBubble(el, d.rfq);
        }
        if (voiceMode) {
          appendRfqToVoice(d.rfq, reply);
          const em = (d.rfq && d.rfq.counts && d.rfq.counts.withEmail) || 0;
          speakReply('Supplier sourcing complete. ' + em + ' suppliers with email. Scroll for details, sir.', replyLang);
        }
        document.getElementById('chat-msgs').scrollTop = 99999;
        setOrbState('idle');
        return d;
      }
      if (d.status === 'error') {
        clearInterval(progressIv);
        const err = d.error || 'failed';
        if (el && el.querySelector) el.querySelector('.msg-bub').textContent = 'RFQ failed: ' + err;
        if (voiceMode) addVoiceLine('jarvis', 'Supplier sourcing failed: ' + err);
        setOrbState('idle');
        return null;
      }
    } catch (e) { /* retry */ }
  }
  clearInterval(progressIv);
  if (el && el.querySelector) {
    el.querySelector('.msg-bub').textContent =
      'RFQ is taking longer than expected. Tap BACK TO CHAT to see results when ready, sir.';
  }
  setOrbState('idle');
  return null;
}

`;

const fixed = block
  .replace(/createElement\('motion'\)/g, "createElement('div')")
  .replace(/<motion /g, '<div ')
  .replace(/<\/motion>/g, '</motion>');

s = s.slice(0, start) + fixed + s.slice(end);

// processVoiceQuery RFQ handling
s = s.replace(
  `    if (d.rfq) {
      el.querySelector('.msg-bub').textContent = reply;
      appendRfqDetailsToBubble(el, d.rfq);
      addVoiceLine('jarvis', reply.split('\\n').slice(0, 6).join('\\n'));
      speakReply('Supplier sourcing complete. RFQ emails sent where addresses were found, sir.', replyLang);
      document.getElementById('chat-msgs').scrollTop = 99999;
      return;
    }`,
  `    if (d.rfqJobId) {
      el.querySelector('.msg-bub').textContent = reply;
      addVoiceLine('jarvis', reply, { rfq: true });
      await pollRfqJob(d.rfqJobId, { el, replyLang, voiceMode: true });
      return;
    }

    if (d.rfq) {
      el.querySelector('.msg-bub').textContent = reply;
      appendRfqDetailsToBubble(el, d.rfq);
      appendRfqToVoice(d.rfq, reply);
      speakReply('Supplier sourcing complete, sir.', replyLang);
      document.getElementById('chat-msgs').scrollTop = 99999;
      return;
    }`
);

// askJarvis RFQ polling
if (!s.includes('d.rfqJobId')) {
  s = s.replace(
    `    if (d.rfq) {
      el.querySelector('.msg-bub').textContent = reply;
      appendRfqDetailsToBubble(el, d.rfq);
      document.getElementById('chat-msgs').scrollTop = 99999;
      return;
    }`,
    `    if (d.rfqJobId) {
      el.querySelector('.msg-bub').textContent = reply;
      await pollRfqJob(d.rfqJobId, { el, replyLang: d.language === 'ta' ? 'ta' : 'en', voiceMode: false });
      return;
    }

    if (d.rfq) {
      el.querySelector('.msg-bub').textContent = reply;
      appendRfqDetailsToBubble(el, d.rfq);
      document.getElementById('chat-msgs').scrollTop = 99999;
      return;
    }`
  );
}

fs.writeFileSync(file, s);
console.log('patched voice RFQ');
