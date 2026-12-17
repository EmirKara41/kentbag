/**
 * A small Turkish profanity filter for what citizens, crews and staff write to each other.
 * Text is folded first (case, Turkish letters, look-alike digits and symbols, stretched letters,
 * spaced-out letters) so "S.i.k", "s1k" and "siiiik" are caught; then word roots are matched at the
 * start of a word, so ordinary words that merely contain the letters ("sıkıntı", "amaç") stay allowed.
 */

// Roots that are offensive at the start of a word. Kept short and specific on purpose.
const ROOTS = [
  "amk", "aq", "amina", "aminakoy", "amcik", "amciga", "orospu", "orosbu", "pic", "pezevenk", "kahpe",
  "yarrak", "yarak", "yarag", "siktir", "sikeyim", "sikerim", "sikik", "siker", "sikim",
  "gavat", "kaltak", "surtuk", "yavsak", "ibne", "puşt", "pust", "gotveren", "gotune", "gotunu", "gerizekali",
  "serefsiz", "haysiyetsiz", "dallama", "dalyarak", "mal herif", "aptal herif", "salak herif",
  "sikko", "fuck", "shit", "bitch", "motherfucker",
];
// Whole words only: as a prefix they would hit ordinary words ("ama", "göt" in "götürmek", "sıkı").
const WHOLE = new Set(["am", "got", "sik", "oc", "mk"]);

const LETTERS: Record<string, string> = {
  ç: "c", ğ: "g", ı: "i", i̇: "i", ö: "o", ş: "s", ü: "u", â: "a", î: "i", û: "u",
  "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b", "@": "a", $: "s", "!": "i", "€": "e",
};

/** Lower-case, plain Latin letters, look-alikes replaced, stretched letters squeezed to one. */
export function foldText(text: string): string {
  const lower = text.toLocaleLowerCase("tr-TR").normalize("NFC");
  let out = "";
  for (const ch of lower) out += LETTERS[ch] ?? ch;
  return out.replace(/[^a-z\s]/g, " ").replace(/(.)\1+/g, "$1").replace(/\s+/g, " ").trim();
}

const foldedRoots = ROOTS.map((r) => foldText(r).replace(/(.)\1+/g, "$1"));

/** True when the text contains a swear word or slur. */
export function hasProfanity(text: string): boolean {
  if (!text) return false;
  const folded = foldText(text);
  const words = folded.split(" ");
  if (words.some((w) => WHOLE.has(w) || foldedRoots.some((r) => !r.includes(" ") && w.startsWith(r)))) return true;
  if (foldedRoots.some((r) => r.includes(" ") && folded.includes(r))) return true;
  // Letters spaced out to slip through: "s i k t i r" → join runs of single letters and check again.
  const joined = folded.replace(/\b([a-z]) (?=[a-z]\b)/g, "$1");
  return joined !== folded && joined.split(" ").some((w) => foldedRoots.some((r) => !r.includes(" ") && w.startsWith(r)));
}

export const PROFANITY_MESSAGE = "Yazdığında uygunsuz bir ifade var. Lütfen düzeltip tekrar gönder.";
