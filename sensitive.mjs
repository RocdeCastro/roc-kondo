// Detects personal identifiers (Brazil) and API keys in text, and masks them
// before any text reaches the model. Regexes are deliberately conservative:
// numbers that have a check digit (CPF, card) are validated, and the others
// (RG, CNH, PIS, bank account) only count next to their label.

function cpfValid(raw) {
  const d = raw.replace(/\D/g, '');
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  for (const len of [9, 10]) {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
    const check = ((sum * 10) % 11) % 10;
    if (check !== Number(d[len])) return false;
  }
  return true;
}

function luhnValid(raw) {
  const d = raw.replace(/\D/g, '');
  if (d.length < 13 || d.length > 19 || /^(\d)\1+$/.test(d)) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
}

// Each detector: label, regex (global), optional validate(value), and `group`:
// the capture group holding the secret (0 = whole match). Only that part is masked.
const DETECTORS = [
  // API keys (as in the course prompt)
  { label: 'API key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { label: 'API key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/g },
  { label: 'API key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { label: 'API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { label: 'API key', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
  { label: 'API key', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { label: 'API key', re: /\b(?:api[_-]?key|secret|access[_-]?token|auth[_-]?token)\b\s*[:=]\s*["']?([A-Za-z0-9_\-./+]{16,})/gi, group: 1 },
  // Personal identifiers
  { label: 'CPF', re: /(?<![\d.])\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?![\d.])/g, validate: cpfValid },
  { label: 'cartão', re: /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g, validate: luhnValid },
  { label: 'RG', re: /\b(?:RG|R\.G\.|registro geral|carteira de identidade|identidade)\b\s*(?:n[º°o.]*)?\s*[:\-]?\s*(\d{1,2}\.?\d{3}\.?\d{3}-?[\dxX])\b/gi, group: 1 },
  { label: 'CNH', re: /\b(?:CNH|carteira nacional de habilita[çc][ãa]o|n[º°o.]*\s*registro)\b[^\d\n]{0,25}(\d{9,11})\b/gi, group: 1 },
  { label: 'passaporte', re: /\b(?:passaporte|passport)\b[^A-Za-z0-9\n]{0,25}(?:n[º°o.]*\s*)?([A-Z]{2}\d{6})\b/gi, group: 1 },
  { label: 'PIS/NIT', re: /\b(?:PIS|PASEP|NIT|NIS)\b[^\d\n]{0,20}(\d{3}\.?\d{5}\.?\d{2}-?\d)\b/gi, group: 1 },
  { label: 'agência/conta', re: /\b(?:ag[eê]ncia|ag\.)\s*(?:n[º°o.]*)?\s*[:\-]?\s*(\d{4}(?:-\d)?)\b/gi, group: 1 },
  { label: 'agência/conta', re: /\b(?:conta(?:\s+corrente|\s+poupan[çc]a)?|c\/c)\s*(?:n[º°o.]*)?\s*[:\-]?\s*(\d{4,12}-?[\dxX])\b/gi, group: 1 },
  { label: 'chave PIX', re: /\bchave\s+pix\b\s*[:\-]?\s*([^\s,;]{6,})/gi, group: 1 },
];

// Returns { findings: { label: count }, redacted, confidential }.
export function scanText(text) {
  const findings = {};
  const spans = [];
  for (const d of DETECTORS) {
    d.re.lastIndex = 0;
    for (const m of text.matchAll(d.re)) {
      const value = d.group ? m[d.group] : m[0];
      if (!value || (d.validate && !d.validate(value))) continue;
      const start = m.index + (d.group ? m[0].indexOf(value) : 0);
      const end = start + value.length;
      if (spans.some(s => start < s.end && end > s.start)) continue; // already masked
      spans.push({ start, end, label: d.label });
      findings[d.label] = (findings[d.label] || 0) + 1;
    }
  }
  spans.sort((a, b) => b.start - a.start);
  let redacted = text;
  for (const s of spans) redacted = redacted.slice(0, s.start) + `[REDACTED ${s.label}]` + redacted.slice(s.end);
  return { findings, redacted, confidential: spans.length > 0 };
}
