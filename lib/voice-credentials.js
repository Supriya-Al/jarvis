/**
 * Extract email, first name, last name, password from voice/command text.
 */

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/i;

/** Spoken/STT typos for "password" (must match normalizeSpokenText fixes). */
const PASSWORD_LABEL =
  '(?:password|pass\\s*word|paswaord|pasword|passwrd|passwd|pwd)';

/** Comma/period often appear in spoken transcripts before the next field. */
const FIELD_BOUNDARY =
  `(?=\\s*[,]?\\s*(?:last\\s*name|firstname|first\\s*name|${PASSWORD_LABEL}|email|and|then|signup|sign\\s*up|login|search|open|go|navigate|visit|find|get|show|on|in|workflow|alibaba|indiamart|amazon|flipkart|ebay)\\b|$)`;

function trimFieldValue(s) {
  return String(s || '')
    .replace(/[,.\s]+$/g, '')
    .trim();
}

function normalizeSpokenText(t) {
  return String(t || '')
    .replace(/[[\]()]/g, ' ')
    .replace(/\b(?:paswaord|pasword|passwrd)\b/gi, 'password')
    .replace(/\s+at\s+/gi, '@')
    .replace(/\s+dot\s+/gi, '.')
    .replace(
      new RegExp(
        `\\.\\s*(?=first\\s*name|last\\s*name|${PASSWORD_LABEL}|email|signup|sign\\s*up|login|alibaba|workflow|search)\\b`,
        'gi'
      ),
      ' '
    )
    .replace(/,\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseVoiceCredentials(text) {
  const raw = String(text || '');
  const t = normalizeSpokenText(raw);
  const out = {};

  const emailM =
    t.match(
      /\b(?:email(?:\s+id)?|e-?mail|mail)\s*(?:is|:)?\s*([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i
    ) || t.match(EMAIL_RE);
  if (emailM) out.email = (emailM[1] || emailM[0]).trim();

  const fnM = t.match(
    new RegExp(
      `\\b(?:first\\s*name|firstname)\\s*(?:is|:)?\\s*([a-zA-Z][a-zA-Z\\s'-]{0,40}?)${FIELD_BOUNDARY}`,
      'i'
    )
  );
  if (fnM) out.firstName = trimFieldValue(fnM[1]);

  const lnM = t.match(
    new RegExp(
      `\\b(?:last\\s*name|lastname)\\s*(?:is|:)?\\s*([a-zA-Z][a-zA-Z\\s'-]{0,40}?)${FIELD_BOUNDARY}`,
      'i'
    )
  );
  if (lnM) out.lastName = trimFieldValue(lnM[1]);

  const pwM = t.match(
    new RegExp(`\\b${PASSWORD_LABEL}\\s*(?:is|:)?\\s*(.+?)${FIELD_BOUNDARY}`, 'i')
  );
  if (pwM) out.password = trimFieldValue(pwM[1].replace(/\s+at\s+/gi, '@'));

  return out;
}

/** Remove credential phrases so search/query parsing stays clean. */
function stripCredentialsFromCommand(text) {
  let t = normalizeSpokenText(text);
  t = t.replace(
    /\b(?:email(?:\s+id)?|e-?mail)\s*(?:is|:)?\s*[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/gi,
    ' '
  );
  t = t.replace(
    new RegExp(
      `\\b(?:first\\s*name|firstname)\\s*(?:is|:)?\\s*[a-zA-Z][a-zA-Z\\s'-]{0,40}?${FIELD_BOUNDARY}`,
      'gi'
    ),
    ' '
  );
  t = t.replace(
    new RegExp(
      `\\b(?:last\\s*name|lastname)\\s*(?:is|:)?\\s*[a-zA-Z][a-zA-Z\\s'-]{0,40}?${FIELD_BOUNDARY}`,
      'gi'
    ),
    ' '
  );
  t = t.replace(
    new RegExp(`\\b${PASSWORD_LABEL}\\s*(?:is|:)?\\s*(.+?)${FIELD_BOUNDARY}`, 'gi'),
    ' '
  );
  return t.replace(/^[,.\s]+|[,.\s]+$/g, '').replace(/\s+/g, ' ').trim();
}

function hasVoiceCredentials(creds) {
  return !!(creds && creds.email && creds.password);
}

function credentialsCompleteForRegister(creds) {
  return !!(creds?.email && creds?.password && (creds.firstName || creds.lastName));
}

module.exports = {
  parseVoiceCredentials,
  stripCredentialsFromCommand,
  hasVoiceCredentials,
  credentialsCompleteForRegister,
  normalizeSpokenText
};
