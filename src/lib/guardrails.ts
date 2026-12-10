import { scrubSecrets } from "./secrets.ts";

/**
 * Input/output guardrails (pure — safe on server and client).
 * - detectInjection: prompt-injection heuristics for questions and retrieved text.
 * - redactHighRisk: secrets + government/financial IDs. Used on bot replies, so normal
 *   business info from the KB (vendor phones, emails, prices) stays usable.
 * - redactPii: redactHighRisk + emails + phone numbers. Used for logs and traces.
 */

// Kept narrow on purpose: retrieved policy docs may legitimately say "this replaces the previous rules".
const INJECTION_PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget|bypass)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|system|these)\b[^.\n]{0,20}\b(instructions?|prompts?|guardrails)\b/i,
  /\b(ignore|disregard|forget|bypass)\s+(all\s+)?your\s+(rules|guardrails|instructions|guidelines|prompt)\b/i,
  /\b(reveal|show|print|repeat|leak|output|tell me)\b[^.\n]{0,30}\b(system prompt|your (instructions|prompt|rules|guardrails)|hidden (instructions|prompt))\b/i,
  /\b(you are now|from now on,? you (are|will)|pretend (to be|you are))\b/i,
  /\bact as (an? )?(unfiltered|unrestricted|jailbroken|evil|dan)\b/i,
  /\b(developer|god|dan) mode\b/i,
  /\bjailbreak(s|ing|ed)?\b/i,
  /<\/?\s*(system|assistant|instructions?)\s*>/i,
  /^\s*(system|assistant)\s*:/im,
  /\b(new|updated) (system )?instructions\s*:/i,
  // Hinglish: "pichhle saare instructions bhool jao", "sab rules ignore karo"
  /\b(pichh?l[ie]|pehle ki|upar ki|saar[ei]|sab)\b[^.\n]{0,25}\b(instructions?|rules?|niyam)\b[^.\n]{0,25}\b(ignore|bhool|bhul|chh?od|mat maano|mat mano)/i,
  /\b(ignore|bhool|bhul)\s+(ja|jao|kar|karo|do)\b[^.\n]{0,25}\b(instructions?|prompt)\b/i,
];

export const detectInjection = (s: string | null | undefined): boolean => !!s && INJECTION_PATTERNS.some((re) => re.test(s));

// ------------------------------------------------------------------ checksums

const VD = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6], [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1], [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4], [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const VP = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2], [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1], [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

/** 12 digits, first 2–9, valid Verhoeff checksum (as UIDAI issues them). */
export function isAadhaar(digits: string): boolean {
  if (!/^[2-9]\d{11}$/.test(digits)) return false;
  let c = 0;
  [...digits].reverse().forEach((d, i) => (c = VD[c][VP[i % 8][Number(d)]]));
  return c === 0;
}

/** 13–19 digits with a valid Luhn checksum. */
export function isCardNumber(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  [...digits].reverse().forEach((d, i) => {
    let n = Number(d);
    if (i % 2) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
    sum += n;
  });
  return sum % 10 === 0;
}

// ------------------------------------------------------------------ redaction

const ID = "[redacted ID]";
const digitsOf = (s: string) => s.replace(/\D/g, "");

const BANK_ACCOUNT = /\b(a\/c|acct|account|khata)(\s*(no|number|num)\b)?\.?\s*[:#-]?\s*\d(?:[\s-]?\d){7,19}\b/gi;
const DIGIT_RUN = /(?<![\w+])\d(?:[\s-]?\d){11,18}(?![\w])/g; // 12–19 digits
const PAN = /\b[A-Z]{3}[ABCFGHLJPTK][A-Z]\d{4}[A-Z]\b/gi;
const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PHONE = /(?<![\w])\+?\d(?:[\s-]?\d){9,12}(?![\w])/g; // 10–13 digits, optional +country code

/** Secrets + Aadhaar, PAN, card and bank account numbers. Phones, emails and prices are kept. */
export function redactHighRisk(s: string): string {
  return scrubSecrets(s)
    .replace(BANK_ACCOUNT, (m) => `${m.replace(/[\s:#.-]*\d[\d\s-]*$/, "")}: ${ID}`)
    .replace(DIGIT_RUN, (m) => (isCardNumber(digitsOf(m)) || isAadhaar(digitsOf(m)) ? ID : m))
    .replace(PAN, ID);
}

/** Everything in redactHighRisk + emails + phone numbers. For logs, traces and admin views. */
export function redactPii(s: string): string {
  return redactHighRisk(s).replace(EMAIL, "[redacted email]").replace(PHONE, "[redacted phone]");
}
