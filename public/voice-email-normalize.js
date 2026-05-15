/**
 * Spoken-email normalization (browser + Node via require).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.JarvisVoiceEmail = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const DOMAIN_FIXES = [
    [/(@|\.)ogmail\.com$/i, '@gmail.com'],
    [/(@|\.)gmial\.com$/i, '@gmail.com'],
    [/(@|\.)gmai\.com$/i, '@gmail.com'],
    [/(@|\.)gamil\.com$/i, '@gmail.com'],
    [/(@|\.)gnail\.com$/i, '@gmail.com'],
    [/(@|\.)gmail\.co$/i, '@gmail.com'],
    [/(@|\.)g\s*mail\.com$/i, '@gmail.com'],
    [/(@|\.)yaho\.com$/i, '@yahoo.com'],
    [/(@|\.)hotmial\.com$/i, '@hotmail.com'],
    [/(@|\.)outlok\.com$/i, '@outlook.com']
  ];

  const EMAIL_KEYWORD_EN =
    /\b(send|email|e-mail|e\s*mail|mail|mails|message|compose|write|transmit|recipient|address|contact|reply|forward|inbox|gmail|yahoo|hotmail|outlook|icloud|at\s+the\s+rate)\b/i;
  const EMAIL_KEYWORD_TA = /மின்னஞ்சல்|கடிதம்|அனுப்பு|மெயில்|இமெயில்|மின்னஞ்சலுக்கு/i;
  const COMMON_MAIL_HOST = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|icloud|protonmail|proton|live|msn|aol|zoho|gmx|me|mac)\./i;

  const STOP_LOCAL = new Set([
    'send', 'email', 'emails', 'mail', 'mails', 'to', 'a', 'an', 'the', 'me', 'please', 'can', 'you', 'i', 'id',
    'want', 'need', 'message', 'write', 'sir', 'hey', 'hello', 'okay', 'ok', 'yes', 'no', 'uh', 'um', 'my', 'and',
    'or', 'but', 'for', 'with', 'from', 'tell', 'ask', 'give', 'show', 'get', 'that', 'this', 'what', 'when', 'where',
    'how', 'why', 'who', 'which', 'some', 'any', 'all', 'each', 'every', 'both', 'more', 'most', 'other', 'such',
    'than', 'too', 'very', 'just', 'same', 'so', 'then', 'them', 'these', 'they', 'those', 'through', 'during',
    'before', 'after', 'again', 'once', 'also', 'kindly', 'would', 'could', 'should'
  ]);

  function fixCommonEmailTypos(email) {
    let e = String(email || '').toLowerCase().trim();
    for (const [re, rep] of DOMAIN_FIXES) e = e.replace(re, rep);
    e = e.replace(/\s+/g, '');
    return e;
  }

  function extractEmailFromText(text) {
    const s = String(text || '');
    const re = /[a-z0-9][a-z0-9._%+-]*@[a-z0-9][a-z0-9.-]*\.[a-z]{2,}/gi;
    let best = null;
    let m;
    while ((m = re.exec(s)) !== null) {
      const fixed = fixCommonEmailTypos(m[0]);
      if (!best || fixed.length > best.length) best = fixed;
    }
    return best;
  }

  function spokenWordToSymbol(word) {
    const w = String(word || '').toLowerCase().replace(/[^a-z]/g, '');
    const map = {
      underscore: '_',
      under: '_',
      dash: '-',
      hyphen: '-',
      minus: '-',
      period: '.',
      dot: '.',
      point: '.'
    };
    return map[w] != null ? map[w] : null;
  }

  function normalizeVoiceEmailText(raw) {
    if (!raw || typeof raw !== 'string') return '';
    let s = raw.trim().replace(/\s+/g, ' ');

    s = s.replace(/\bat\s+the\s+rate\s+of\b/gi, ' at ');
    s = s.replace(/\bat\s+the\s+rate\b/gi, ' @ ');
    s = s.replace(/\bat\s+symbol\b/gi, ' @ ');
    s = s.replace(/\b(at|@)\s*rate\b/gi, ' @ ');
    s = s.replace(/\bg\s+mail\b/gi, 'gmail');
    s = s.replace(/\bgoogle\s+mail\b/gi, 'gmail');
    s = s.replace(/\bhot\s+mail\b/gi, 'hotmail');
    s = s.replace(/\bout\s+look\b/gi, 'outlook');
    s = s.replace(/\bya\s*hoo\b/gi, 'yahoo');
    s = s.replace(/\b(?:master\s*b|masturb|masterb)\b/gi, 'master');
    s = s.replace(
      /\b(gmail|googlemail|yahoo|ymail|hotmail|outlook|icloud|protonmail|live|ogmail|gmial|gmai|gamil|gnail)\s+dot\s+(com|in|co\.uk|uk)\b/gi,
      (_, host, tld) => {
        let h = host.toLowerCase();
        if (h === 'ogmail' || h === 'gmial' || h === 'gmai' || h === 'gamil' || h === 'gnail') h = 'gmail';
        return `${h}.${tld.toLowerCase()}`;
      }
    );
    s = s.replace(/\b(gmail|yahoo|hotmail|outlook)\s+\.\s*com\b/gi, '$1.com');

    let prev;
    do {
      prev = s;
      s = s.replace(/\b([\w-]+)\s+dot\s+([\w-]+)\b/gi, '$1.$2');
    } while (s !== prev);

    s = s.replace(/\b([a-z0-9._+-]{2,40})\s+underscore\s+([a-z0-9._+-]{2,40})\b/gi, '$1_$2');
    s = s.replace(/\bunderscore\b/gi, '_');

    while (true) {
      const atDomainMatches = [...s.matchAll(/\s+@\s*([\w.-]+\.[a-z]{2,})\b/gi)];
      const atWordMatches = [...s.matchAll(/\s+at\s+([\w.-]+\.[a-z]{2,})\b/gi)];
      const matches = [...atDomainMatches, ...atWordMatches].sort((a, b) => b.index - a.index);
      if (!matches.length) break;

      let applied = false;
      for (const m of matches) {
        const idx = m.index;
        const sep = m[0].trim().startsWith('@') ? '@' : 'at';
        const domain = m[1];
        const before = s.slice(0, idx).trimEnd();
        const words = before.split(/\s+/);
        const localBits = [];
        for (let i = words.length - 1; i >= 0 && localBits.length < 24; i--) {
          const rawW = words[i];
          const sym = spokenWordToSymbol(rawW);
          if (sym && localBits.length) {
            localBits.unshift(sym);
            continue;
          }
          const alnum = rawW.replace(/[^a-z0-9._+-]/gi, '');
          if (!alnum) continue;
          const lw = alnum.toLowerCase();
          if (STOP_LOCAL.has(lw) && localBits.length > 0) break;
          if (STOP_LOCAL.has(lw) && localBits.length === 0) continue;
          localBits.unshift(rawW);
        }
        if (!localBits.length) continue;

        const ctx = before.slice(Math.max(0, before.length - 260));
        const hasEmailKeyword = EMAIL_KEYWORD_EN.test(ctx) || EMAIL_KEYWORD_TA.test(ctx);
        const collapsed = localBits
          .map((x) => {
            const sym = spokenWordToSymbol(x);
            if (sym) return sym;
            return x.replace(/[^a-z0-9._+-]/gi, '');
          })
          .join('')
          .toLowerCase();
        const hostOk = COMMON_MAIL_HOST.test(domain);
        const hasDigit = /\d/.test(collapsed);
        const singleToken = localBits.length === 1 && /^[a-z0-9._+-]{2,48}$/i.test(collapsed);

        const allow =
          hasEmailKeyword ||
          (hostOk && hasDigit) ||
          (hostOk && singleToken && collapsed.length >= 4) ||
          (hostOk && localBits.length <= 6 && collapsed.length <= 48);

        if (!allow) continue;

        const localPhrase = localBits.join(' ');
        const email = fixCommonEmailTypos(`${collapsed}@${domain.toLowerCase()}`);
        const esc = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`${esc(localPhrase)}\\s+${sep}\\s+${esc(domain)}`, 'i');
        const next = s.replace(re, email);
        if (next !== s) {
          s = next;
          applied = true;
          break;
        }
      }
      if (!applied) break;
    }

    s = s.replace(
      /\b([a-z][a-z0-9]{3,28})\s+(gmail\.com|googlemail\.com|yahoo\.com|hotmail\.com|outlook\.com)\b/gi,
      (m, local, dom) => {
        if (/@/.test(s)) return m;
        const cleaned = local.replace(/[^a-z0-9._+-]/gi, '').toLowerCase();
        if (cleaned.length < 4) return m;
        if (!EMAIL_KEYWORD_EN.test(s) && !EMAIL_KEYWORD_TA.test(s) && !/\d/.test(cleaned)) return m;
        return fixCommonEmailTypos(`${cleaned}@${dom.toLowerCase()}`);
      }
    );

    const found = extractEmailFromText(s);
    if (found) {
      const loose = s.replace(
        /[a-z0-9][a-z0-9._%+-]*@[a-z0-9][a-z0-9.-]*\.[a-z]{2,}/gi,
        (em) => fixCommonEmailTypos(em)
      );
      s = loose;
    }

    return s.trim();
  }

  function hasPlausibleEmail(s) {
    return /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(String(s || ''));
  }

  function looksLikeEmailInProgress(s) {
    const t = String(s || '');
    return (
      hasPlausibleEmail(t) ||
      /\b\w+\s+@\s*\w/i.test(t) ||
      /\b\w+\s+at\s+[\w.-]+\.[a-z]{2,}/i.test(t) ||
      (/\b(at|dot)\b/i.test(t) && /\b(gmail|yahoo|hotmail|outlook|mail)\b/i.test(t))
    );
  }

  function scoreSpeechAlternative(text) {
    const s = String(text || '').trim();
    if (!s) return -999;
    let score = s.length;
    if (/@/.test(s)) score += 120;
    if (hasPlausibleEmail(s)) score += 80;
    if (/\b\w+\s+at\s+[\w.-]+\.[a-z]{2,}\b/i.test(s)) score += 50;
    if (/gmail\.com|yahoo\.com|outlook\.com/i.test(s)) score += 30;
    if (/\b(at|dot)\b.*\b(gmail|mail)\b/i.test(s)) score += 25;
    if (/\b(masturb|masterb|fuck|shit)\w*\s+(gmail|at|mail)\b/i.test(s)) score -= 150;
    if (/\d{2,}/.test(s)) score += 20;
    if (s.length < 4) score -= 40;
    return score;
  }

  return {
    fixCommonEmailTypos,
    extractEmailFromText,
    normalizeVoiceEmailText,
    hasPlausibleEmail,
    looksLikeEmailInProgress,
    scoreSpeechAlternative
  };
});
