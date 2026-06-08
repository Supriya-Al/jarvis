/**
 * RPA completion report — queue poller only marks Completed when this file says success.
 */
const fs = require('fs');
const path = require('path');

const REPORT_NAME = '.jarvis-rpa-session-report.json';

function reportPath(rootDir) {
  return path.join(rootDir || process.cwd(), REPORT_NAME);
}

function readReport(rootDir) {
  const p = reportPath(rootDir);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

function writeReport(rootDir, data) {
  const p = reportPath(rootDir);
  fs.writeFileSync(p, JSON.stringify({ ...data, writtenAt: new Date().toISOString() }, null, 2), 'utf8');
  return p;
}

function clearReport(rootDir) {
  const p = reportPath(rootDir);
  if (fs.existsSync(p)) fs.unlinkSync(p);
}

function normalizeQuery(q) {
  return String(q || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function urlMatchesQuery(url, query) {
  const q = normalizeQuery(query);
  if (!q) return false;
  const u = String(url || '').toLowerCase();
  const enc = encodeURIComponent(q).toLowerCase();
  const plus = q.replace(/\s/g, '+');
  return (
    u.includes(`searchtext=${enc}`) ||
    u.includes(`searchtext=${plus}`) ||
    u.includes(`q=${enc}`) ||
    (u.includes('trade/search') && u.includes(q.split(' ')[0]))
  );
}

/**
 * @param {object} report
 * @param {{ wantsChat?: boolean, taskType?: string }} opts
 */
function validateReport(report, opts = {}) {
  if (!report || report.success !== true) {
    return {
      ok: false,
      notes: report?.failureReason || 'RPA did not report success (search or outreach may not have finished)'
    };
  }

  const wantsChat =
    opts.wantsChat === true ||
    opts.taskType === 'outreach_bootstrap' ||
    report.taskKind === 'outreach';

  if (wantsChat) {
    const sent = (report.suppliers || []).filter((s) => s.chatStatus === 'message_sent').length;
    if (opts.taskType === 'outreach_bootstrap') {
      return {
        ok: true,
        notes: `Initial outreach done — ${sent} supplier(s) contacted. Replies will appear as new queue items.`
      };
    }
    return {
      ok: true,
      notes: sent ? `Contacted ${sent} supplier(s).` : 'Outreach finished (no chats sent — check Alibaba block or listings)'
    };
  }

  if (opts.taskType === 'supplier_reply' || report.taskKind === 'supplier_reply') {
    const outcome = report.outcome || '';
    if (report.dealClosed || outcome === 'deal_closed') {
      return { ok: true, notes: report.notes || 'Quotation received — deal closed', outcome: 'deal_closed' };
    }
    if (report.waited || outcome === 'waiting') {
      return { ok: true, notes: report.notes || 'No reply needed — waiting for supplier', outcome: 'waiting' };
    }
    if (report.skipped || outcome === 'skipped') {
      return {
        ok: true,
        notes: report.notes || `Skipped — ${report.skipReason || 'no send'}`,
        outcome: 'skipped'
      };
    }
    const reply = String(report.replySent || '').trim();
    if (outcome === 'sent' && reply) {
      return {
        ok: true,
        notes: report.notes || `Reply sent to ${report.supplierName || 'supplier'}`,
        outcome: 'sent'
      };
    }
    if (!reply) {
      return { ok: false, notes: report.failureReason || 'No reply was sent to Alibaba' };
    }
    return {
      ok: true,
      notes: report.notes || `Reply sent to ${report.supplierName || 'supplier'}`,
      outcome: 'sent'
    };
  }

  if (report.searchOk !== true) {
    return {
      ok: false,
      notes:
        report.failureReason ||
        `Product search for "${report.query || '?'}" did not complete (no results page in Chrome)`
    };
  }

  const q = report.query || '';
  const url = report.finalUrl || '';
  if (q && url && !urlMatchesQuery(url, q) && !report.listingsVisible) {
    return {
      ok: false,
      notes: `Search URL does not match query "${q}" — got ${url.slice(0, 80)}`
    };
  }

  return {
    ok: true,
    notes: q ? `Search completed: ${q}` : 'Browse search completed'
  };
}

module.exports = {
  REPORT_NAME,
  reportPath,
  readReport,
  writeReport,
  clearReport,
  validateReport,
  urlMatchesQuery,
  normalizeQuery
};
