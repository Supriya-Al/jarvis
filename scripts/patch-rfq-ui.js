const fs = require('fs');
const path = require('path');
const file = path.join(__dirname, '..', 'public', 'index.html');
let s = fs.readFileSync(file, 'utf8');
const start = s.indexOf('function rfqCardHtml');
const end = s.indexOf('async function askJarvis', start);
if (start < 0 || end < 0) throw new Error('markers not found');

const block = `function rfqCardHtml(s, rank, isTop5) {
  const em =
    s.email ||
    (s.emailsFound && s.emailsFound.length ? s.emailsFound.join(', ') : '—');
  const linkLabel = s.url && s.url.length > 80 ? s.url.slice(0, 80) + '…' : (s.url || '');
  const url = s.url
    ? '<a href="' + escRfq(s.url) + '" target="_blank" rel="noopener">' + escRfq(linkLabel) + '</a>'
    : '—';
  const row = (lbl, val) =>
    '<div class="rfq-card-row"><span class="rfq-card-lbl">' +
    lbl +
    '</span><span class="rfq-card-val">' +
    val +
    '</span></motion>';
  return (
    '<div class="rfq-card' +
    (isTop5 ? ' top5' : '') +
    '">' +
    '<div class="rfq-card-title">#' +
    rank +
    ' ' +
    escRfq(s.name || 'Supplier') +
    (isTop5 ? ' ★ TOP-5' : '') +
    ' · Score ' +
    escRfq(s.trustScore ?? '—') +
    '</div>' +
    row('Company', escRfq(s.company || s.name || '—')) +
    row('Platform', escRfq(s.platformName || '—')) +
    (s.location ? row('Location', escRfq(s.location)) : '') +
    row('Link', url) +
    row('Email', escRfq(em)) +
    (s.phone ? row('Phone', escRfq(s.phone)) : '') +
    (s.moq ? row('MOQ', escRfq(s.moq)) : '') +
    (s.priceHint ? row('Price', escRfq(s.priceHint)) : '') +
    (s.rating ? row('Rating', escRfq(s.rating)) : '') +
    (s.responseRate ? row('Response', escRfq(s.responseRate)) : '') +
    (s.snippet ? row('About', escRfq(String(s.snippet).slice(0, 220))) : '') +
    '</div>'
  );
}

function appendRfqDetailsToBubble(el, rfq) {
  const bub = el && el.querySelector('.msg-bub');
  if (!bub || !rfq) return;
  const top10 = rfq.top10 || rfq.top5 || [];
  const top5Ids = new Set((rfq.top5 || []).map((x) => x.id));
  if (!top10.length) return;
  const summaryTxt = bub.textContent || '';
  let cards = '<motion class="rfq-panel"><div class="rfq-panel-hdr">TOP 10 SUPPLIERS — FULL DETAILS</div>';
  top10.forEach((sup, i) => {
    cards += rfqCardHtml(sup, i + 1, top5Ids.has(sup.id));
  });
  cards += '</div>';
  bub.innerHTML =
    '<div class="rfq-summary-txt">' + escRfq(summaryTxt).replace(/\\n/g, '<br>') + '</div>' + cards;
  bub.style.whiteSpace = 'normal';
}

`;

const fixed = block.replace(/<motion /g, '<div ').replace(/<\/motion>/g, '</div>');

fs.writeFileSync(file, s.slice(0, start) + fixed + s.slice(end));
console.log('RFQ UI patched');
