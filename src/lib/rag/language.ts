/** Deterministic language detection + retrieval query expansion. No I/O — safe on server and client. */

export type UserLanguage = "en" | "hinglish" | "default";

/** Roman-script Hindi words that are not also common English words. */
const HINGLISH = new Set(
  (
    "hai hain h hoga hogi honge ho tha thi kya kyu kyun kyon kyunki kaise kaisa kaisi kab kaha kahan kidhar kaun kitna kitne kitni " +
    "nahi nahin nhi mat karo karna karni karne kar karu karun karein karte karta karti kiya kia kiye raha rahi rahe gaya gayi gaye " +
    "mein mai mujhe mujhko mera meri mere humein hume hum humara hamara tum tumhe aap aapko apna apni apne uska uski unka yeh ye woh wo " +
    "ka ki ke ko se pe bhai yaar yar bata batao bataiye bataye chahiye chaiye sakta sakte sakti lekin aur bhi toh abhi kuch sab " +
    "wala wali wale matlab accha acha achha theek thik haan ha ji jaldi dikkat pareshani samajh samjha samjhao dekho dekh bolo bol " +
    "hua hui huye milega milegi mil sirf zyada jyada kam phir fir agar jab tab kal aaj"
  ).split(" "),
);

/** English function words: a clear signal the user is writing English. */
const ENGLISH = new Set(
  (
    "the is are was were what how why when where who which can could should would will do does did please this that these those " +
    "it its we our you your my me i an a to for of in on with about from there their have has had be been any some if then than and or but not"
  ).split(" "),
);

const DEVANAGARI = /[\u0900-\u097F]/;

/**
 * Language of one message. "en" = clear English, "hinglish" = Roman-script Hindi / Hinglish (or Devanagari),
 * "default" = too short or no signal either way (caller falls back to the persona's language style).
 */
export function detectUserLanguage(text: string): UserLanguage {
  if (DEVANAGARI.test(text)) return "hinglish";
  const words = text.toLowerCase().match(/[a-z']+/g) ?? [];
  let h = 0;
  let e = 0;
  for (const w of words) {
    if (HINGLISH.has(w)) h++;
    else if (ENGLISH.has(w)) e++;
  }
  if (h === 0) return e > 0 ? "en" : "default";
  // Hinglish freely mixes English words, so a few Hindi markers are enough.
  return h >= 2 || h * 3 >= e ? "hinglish" : "en";
}

/** Hinglish slang / scenarios → English keywords that appear in the SOPs. */
const EXPANSIONS: [RegExp, string][] = [
  [/\bbuddy\b.*\b(stuck|atka|atki|atak|phas|fas)/, "buddy stuck blocked needs help escalation support"],
  [/\bflow\b.*\b(break|broke|toot|tut|kharab)/, "process flow broken workflow issue"],
  [/\bsite\b.*\b(panic|emergency|gadbad|problem|issue)/, "on-site emergency event day crisis issue"],
  [/\bautomation\b.*\b(idea|suggestion|sujhav)/, "automation idea process improvement workflow tool"],
  [/\bclient\b.*\b(gussa|naraz|naraaz|angry|upset)/, "client unhappy complaint escalation"],
  [/\b(dikkat|pareshani|lafda|gadbad)\b/, "problem issue"],
  [/\b(paisa|paise|payment|pay)\b/, "payment"],
  [/\bkitna\b|\bkitne\b|\bkitni\b/, "how much cost price"],
  [/\bkaise\b|\bkaisa\b/, "how process steps"],
  [/\bkab\b/, "when timeline"],
  [/\bkaun\b/, "who owner responsible"],
  [/\bkahan\b|\bkaha\b|\bkidhar\b/, "where location"],
  [/\bjaldi\b|\burgent\b/, "urgent priority"],
];

/** Original query plus English keywords for any Hinglish slang it contains (for embedding only). */
export function expandQuery(text: string): string {
  const lower = text.toLowerCase();
  const extra = new Set<string>();
  for (const [re, words] of EXPANSIONS) if (re.test(lower)) for (const w of words.split(" ")) extra.add(w);
  return extra.size ? `${text}\n(keywords: ${[...extra].join(" ")})` : text;
}
