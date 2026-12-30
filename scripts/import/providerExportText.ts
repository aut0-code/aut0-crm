import { domainToASCII } from "node:url";

export const normalize = (text: string) => text.normalize("NFKC").toLowerCase();

export const collapseSpaces = (text: string) =>
  text.replace(/\s+/g, " ").trim();

const toWordSet = (...groups: string[]) =>
  new Set(groups.flatMap((group) => group.split(" ")));

/** Reads N/A as one word, also inside a longer text. */
const listWords = (text: string) =>
  normalize(text.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2"))
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join(" ")
    .replace(/(?<=^| )n a(?=$| )/g, "n/a")
    .split(" ");

const MISSING_WORDS = toWordSet(
  "n/a no not none nil empty missing unknown unspecified unavailable",
  "undisclosed undetermined unlisted unnamed unassigned unidentified pending",
  "tbd tba tbc withheld redacted declined refused placeholder anonymous",
  "be yet file notes same above various multiple",
);
// Null Clinic can be named after a person, and Practice Name is only a heading.
const MISSING_LAST_WORDS = toWordSet("na null blank name");
const ARRANGEMENT_WORDS = toWordSet(
  "private solo independent self employed practice practices",
);
const LABEL_WORDS = new Set([
  ...MISSING_WORDS,
  ...MISSING_LAST_WORDS,
  ...ARRANGEMENT_WORDS,
  ...toWordSet(
    "provided available applicable listed specified given known found stated",
    "reported recorded disclosed assigned determined confirmed announced",
    "on to at this time the of is see as other",
    "information info data value first last clinic",
    "facility group provider doctor physician firm company organization office",
    "location address city state id",
  ),
]);

const hasOnlyLabelWords = (words: readonly string[]) =>
  words.every((word) => word === "" || LABEL_WORDS.has(word));

/** Some practices, such as First State Clinic, have a name of label words only. */
const saysMissing = (words: readonly string[]) =>
  words.length === 1 ||
  words.some((word) => MISSING_WORDS.has(word)) ||
  MISSING_LAST_WORDS.has(words[words.length - 1]) ||
  words.every((word) => ARRANGEMENT_WORDS.has(word));

export const isMissingValueLabel = (text: string) => {
  const words = listWords(text);
  return text !== "" && hasOnlyLabelWords(words) && saysMissing(words);
};

const STATE_CODES = toWordSet(
  "al ak az ar ca co ct de dc fl ga hi id il in ia ks ky la me md ma mi mn ms",
  "mo mt ne nv nh nj nm ny nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi",
  "wy as gu mp pr vi",
);

// ID is Idaho here, although "id" is also a missing-value word.
export const isStateCode = (text: string) => STATE_CODES.has(normalize(text));

const NAME_PART = /^\p{L}[\p{L}\p{M}'’-]*$/u;
const NAME_AFFIXES = toWordSet(
  "dr doctor prof professor mr mrs ms miss mx jr sr ii iii iv esq",
  "md do mbbs mbchb dds dmd bds dpm od dc nd dvm",
  "facc facep facog facp facs faan faaos faap",
  "rn lpn lvn np pa aprn arnp anp agnp fnp pmhnp whnp crnp cnp cnm cns crna",
  "pt dpt ot otr otd slp aud rd rdn rph pharmd lac atc rt emt",
  "psyd lcsw lmsw lmft lmhc lpc bcba",
  "phd dnp dmsc scd edd drph jd mba mha mph msc bsc bsn msn",
);
// Null and Na are also family names, so only a whole label counts for those.
const NAME_PLACEHOLDERS = toWordSet(
  "not unknown unspecified unavailable undisclosed unlisted unnamed unassigned",
  "unidentified missing pending tbd tba tbc withheld redacted anonymous",
  "placeholder name provider providers physician clinician practitioner staff",
);
const ENTITY_WORDS = toWordSet(
  "llc pllc llp lllp lp pc plc inc incorporated corp corporation co company ltd",
  "limited association associates assoc group groups partners partnership",
  "practice practices clinic clinics hospital hospitals center centers centre",
  "institute university college foundation trust department office service",
  "services solutions systems network management holdings enterprises",
  "medical medicine health healthcare wellness care surgery surgical dental",
  "dentistry vision spine anesthesia imaging therapy rehab rehabilitation",
  "laboratory laboratories pharmacy physicians surgeons doctors specialists",
  "consultants consulting billing",
);
const SPECIALTY_WORD = /(?:ology|iatry|iatrics|pa?edics)$/;
// Ma and Ba are also family names, so only capitals mean the degree.
const DEGREE_IN_CAPITALS = /^(MA|BA)$/;

const isNotPersonal = (part: string) =>
  part.split("-").some((text) => {
    const word = normalize(text);
    return (
      NAME_AFFIXES.has(word) ||
      NAME_PLACEHOLDERS.has(word) ||
      ENTITY_WORDS.has(word) ||
      SPECIALTY_WORD.test(word) ||
      DEGREE_IN_CAPITALS.test(text)
    );
  });

export const splitName = (name: string) => {
  const parts = name.split(" ");
  const isPlain =
    !hasOnlyLabelWords(listWords(name)) &&
    parts.every((part) => NAME_PART.test(part) && !isNotPersonal(part));
  return parts.length === 2 && isPlain ? parts : null;
};

const canHoldPathOrIdentifier = (word: string) => /[\d/_=]/.test(word);

export const toResearchKey = (text: string) =>
  text
    .split(" ")
    .map((word) => (canHoldPathOrIdentifier(word) ? word : normalize(word)))
    .join(" ");

// Folded as a whole word, a capital sigma at its end would become another letter.
const foldEachCharacter = (text: string) =>
  Array.from(text, (character) => character.toLowerCase()).join("");

export const toMailboxKey = (email: string) => {
  const [, user, domain] = /^(.*[@\uFF20\uFE6B])?(.*)$/su.exec(email)!;
  if (user === undefined) return normalize(email);
  const ascii = domainToASCII(foldEachCharacter(domain)) || normalize(domain);
  return normalize(user) + ascii.replace(/\.$/, "");
};
