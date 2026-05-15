/**
 * Top-10 supplier mix: 5 IndiaMART · 3 Alibaba · 2 Made-in-China
 */
const TOP10_PLATFORM_QUOTAS = {
  indiamart: 5,
  alibaba: 3,
  'made-in-china': 2
};

/** RFQ shortlist: mixed platforms (minimum 5 total). */
const TOP5_PLATFORM_QUOTAS = {
  indiamart: 2,
  alibaba: 2,
  'made-in-china': 1
};

function getPlatformBucket(supplier) {
  const u = String(supplier?.url || supplier?.website || '').toLowerCase();
  const p = String(supplier?.platform || supplier?.platformName || '').toLowerCase();
  if (/indiamart|dir\.indiamart/.test(u) || p.includes('indiamart')) return 'indiamart';
  if (/alibaba/.test(u) || p.includes('alibaba')) return 'alibaba';
  if (/made-in-china|madeinchina/.test(u) || p.includes('made-in-china') || p.includes('made in china')) {
    return 'made-in-china';
  }
  return 'other';
}

function rankSupplierPool(suppliers, requireKeep, snippetScoreFn, intent) {
  return suppliers
    .filter((s) => (requireKeep ? !s.filtered : true))
    .sort((a, b) => {
      const eA = a.email ? 1 : 0;
      const eB = b.email ? 1 : 0;
      if (eB !== eA) return eB - eA;
      if (snippetScoreFn && intent) {
        const rel =
          snippetScoreFn(b.snippet, intent) - snippetScoreFn(a.snippet, intent);
        if (rel !== 0) return rel;
      }
      return (b.trustScore || 0) - (a.trustScore || 0);
    });
}

function selectTopByPlatformQuotas(suppliers, quotas, requireKeep, intent, snippetScoreFn) {
  const pool = rankSupplierPool(suppliers, requireKeep, snippetScoreFn, intent);
  const out = [];
  const used = new Set();

  const pick = (platform, limit) => {
    let n = 0;
    for (const s of pool) {
      if (n >= limit) break;
      const key = s.id || s.url;
      if (used.has(key)) continue;
      if (getPlatformBucket(s) !== platform) continue;
      out.push(s);
      used.add(key);
      n++;
    }
  };

  for (const [platform, limit] of Object.entries(quotas)) {
    pick(platform, limit);
  }

  for (const s of pool) {
    if (out.length >= 10) break;
    const key = s.id || s.url;
    if (used.has(key)) continue;
    out.push(s);
    used.add(key);
  }

  return out.slice(0, 10);
}

function countByPlatform(suppliers) {
  const counts = { indiamart: 0, alibaba: 0, 'made-in-china': 0, other: 0 };
  for (const s of suppliers || []) {
    const b = getPlatformBucket(s);
    if (counts[b] != null) counts[b]++;
    else counts.other++;
  }
  return counts;
}

function quotaShortfallWarnings(top10, quotas = TOP10_PLATFORM_QUOTAS) {
  const counts = countByPlatform(top10);
  const labels = {
    indiamart: 'IndiaMART',
    alibaba: 'Alibaba',
    'made-in-china': 'Made-in-China'
  };
  const warnings = [];
  for (const [platform, target] of Object.entries(quotas)) {
    const n = counts[platform] || 0;
    if (n < target) {
      warnings.push(`Only ${n} ${labels[platform] || platform} supplier(s) in top 10 (target ${target}).`);
    }
  }
  return warnings;
}

module.exports = {
  TOP10_PLATFORM_QUOTAS,
  TOP5_PLATFORM_QUOTAS,
  getPlatformBucket,
  selectTopByPlatformQuotas,
  countByPlatform,
  quotaShortfallWarnings
};
