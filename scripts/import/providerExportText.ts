import { domainToASCII } from "node:url";
import {
  findKeyReasons,
  findTextReasons,
  validateSalesSummary,
} from "../../supabase/functions/_shared/salesPrivacy.ts";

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

/** The output keeps the text as it is written, so symbols that only normalize to a code fail. */
export const isPlainStateCode = (text: string) =>
  /^\p{L}{2}$/u.test(text) && isStateCode(text);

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

const SENTENCE_WORDS = toWordSet(
  "i me he him his she her hers they them their it its you your we who whom",
  "whose this that these those is are was were be been being has have had do",
  "does did would could should must cannot to from with without about as into",
  "after before under until during since because while when where if but than",
  "then so not",
);

type NameForm = { characters: RegExp; maxLength: number; maxWords: number };

const ORGANIZATION_FORM: NameForm = {
  characters: /^[\p{L}\p{M}\p{Nd} &'’.,()/-]+$/u,
  maxLength: 80,
  maxWords: 8,
};
const PLACE_FORM: NameForm = {
  characters: /^[\p{L}\p{M} '’.-]+$/u,
  maxLength: 40,
  maxWords: 4,
};

/** Letters with a period between them are one word, as in P.L.L.C. */
const INITIALS =
  /(?<![\p{L}\p{M}\p{N}])[\p{L}\p{N}](?:\.[\p{L}\p{N}])+(?![\p{L}\p{M}\p{N}])/gu;

const readNameWords = (text: string, form: NameForm) => {
  const name = normalize(text);
  const words = name
    .replace(INITIALS, (initials) => initials.replaceAll(".", ""))
    .replace(/['’]/g, "")
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);
  const isName =
    // The output keeps the text as it is written, which can differ from its NFKC form.
    [text, name].every(
      (value) => form.characters.test(value) && value.length <= form.maxLength,
    ) &&
    words.length > 0 &&
    words.length <= form.maxWords &&
    !words.some((word) => SENTENCE_WORDS.has(word));
  return isName ? words : null;
};

export const isOrganizationName = (text: string) =>
  readNameWords(text, ORGANIZATION_FORM)?.some(
    (word) => word === "firm" || ENTITY_WORDS.has(word),
  ) ?? false;

export const isPlaceName = (text: string) =>
  readNameWords(text, PLACE_FORM) !== null;

const canHoldPathOrIdentifier = (word: string) => /[\d/_=]/.test(word);

export const toResearchKey = (text: string) =>
  text
    .split(" ")
    .map((word) => (canHoldPathOrIdentifier(word) ? word : normalize(word)))
    .join(" ");

/** IDNA folds the domain itself. Folding it first can change a Greek sigma. */
export const toMailboxKey = (email: string) => {
  const [, user, domain] = /^(.*[@\uFF20\uFE6B])?(.*)$/su.exec(email)!;
  if (user === undefined) return normalize(email);
  const ascii = domainToASCII(domain) || normalize(domain);
  return normalize(user) + ascii.replace(/\.$/, "");
};

const KNOWN_SPECIALTIES: ReadonlySet<string> = new Set([
  "anesthesia",
  "anesthesiology",
  "cardiology",
  "dermatology",
  "emergency medicine",
  "general surgery",
  "hand surgery",
  "neurosurgery",
  "ophthalmology",
  "orthopedic surgery",
  "orthopedics",
  "otolaryngology",
  "pain medicine",
  "podiatry",
  "radiology",
  "spine",
  "surgery",
  "urology",
]);

export const isKnownSpecialty = (text: string) =>
  KNOWN_SPECIALTIES.has(collapseSpaces(normalize(text)));

const URL_IN_TEXT = /https?:\/\/\S+/gi;
// The colon of a link's scheme does not make the text before it a label.
const LABEL = /([^.,;:=#|\n]+)(?!(?<=https?):\/\/)[:=#]/gi;
const APOSTROPHE = /[\u2018\u2019\u201b\u2032\u02b9\u02bc\u00b4\u0060\uff07]/g;

const PERCENT_CODE = /%[a-z\d]/i;
const BROKEN_CODE = /%(?![a-f\d]{2})/i;
const HTML_CODE = /&(?:#\w+|nbsp);/i;
const MAX_DECODE_PASSES = 10;

const readPlusAsSpace = (text: string) => text.replaceAll("+", " ");

/**
 * Null if a code is left that cannot be read, so callers can hold the link. A
 * plus is a space in a query or fragment and a plain character in a path.
 */
const decodeUrl = (url: string, passes = MAX_DECODE_PASSES): string | null => {
  const text = url.normalize("NFKC").replace(/[?#].*$/s, readPlusAsSpace);
  if (HTML_CODE.test(text)) return null;
  if (!PERCENT_CODE.test(text)) return text;
  if (passes === 0) return null;
  try {
    return decodeUrl(decodeURIComponent(text), passes - 1);
  } catch {
    return null;
  }
};

const toPlainText = (text: string) =>
  text
    .replace(APOSTROPHE, "'")
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "");

const isSensitiveUrl = (text: string) => {
  const url = text.replace(/^http:/i, "https:");
  if (!URL.canParse(url) || decodeUrl(url) === null) return true;
  const { status } = validateSalesSummary(
    {
      direction: "outbound",
      occurred_at: "2000-01-01T00:00:00Z",
      participant_ids: [{ kind: "contact", id: 1 }],
      source_url: url,
      summary: "Research source",
    },
    { sourceHosts: [new URL(url).host] },
  );
  return status !== "accepted";
};

const HIDDEN = String.raw`[\p{C}\p{Default_Ignorable_Code_Point}\u2800]`;
const HIDDEN_CHARACTERS = new RegExp(HIDDEN, "gu");
/** A link that ends at a break other than a plain space, or has a hidden character. */
const SPLIT_LINK = new RegExp(
  String.raw`(https?:\/\/(?:\S+(?=[^\S ])|\S*(?!\s)${HIDDEN}\S*))`,
  "giu",
);
// A normal encoder writes codes for these. It never writes one for a plain letter or
// digit or for "-", "." or "_", so such a code can hide a word, access key or path part.
const ENCODED_CHARACTER = /^(?![-._])[\p{P}\p{S}\u00c0-\u00ff]$/u;
const ENCODED_RANGES = [
  [0x21, 0x7e],
  [0xa1, 0xff],
  [0x2010, 0x205e],
];
const ENCODED_CHARACTERS = ENCODED_RANGES.flatMap(([first, last]) =>
  Array.from({ length: last - first + 1 }, (_, index) =>
    String.fromCodePoint(first + index),
  ),
).filter((character) => ENCODED_CHARACTER.test(character));
const KNOWN_CODES = new Map(
  [..."\t\n\r €", ...ENCODED_CHARACTERS].map((character) => [
    Buffer.from(character).toString("hex").replace(/../g, "%$&"),
    character,
  ]),
);
const KNOWN_CODE = new RegExp([...KNOWN_CODES.keys()].join("|"), "gi");

const readKnownCodes = (text: string) =>
  readPlusAsSpace(text).replace(
    KNOWN_CODE,
    (code) => KNOWN_CODES.get(code.toLowerCase()) ?? code,
  );

/**
 * A split link may miss its end, so it is read as text and never parsed or decoded.
 * Only known codes are replaced, once for each reading, to show what they separate.
 */
const listSplitLinkReadings = (
  link: string,
  prepare = (text: string) => text,
  passes = MAX_DECODE_PASSES,
): string[] => {
  const next = readKnownCodes(prepare(link));
  return passes === 0 || next === link
    ? [link]
    : [link, ...listSplitLinkReadings(next, prepare, passes - 1)];
};

const readSplitLink = (link: string) =>
  listSplitLinkReadings(link.normalize("NFKC")).at(-1)!;

const HOST_LABEL = String.raw`[a-z\d]+(?:-[a-z\d]+)*`;
const PLAIN_ADDRESS = new RegExp(
  String.raw`^https?:\/\/(?:${HOST_LABEL}\.)*(?=[a-z])${HOST_LABEL}\.?(?::(\d{0,5}))?(?:[/?#][^\\]*)?$`,
  "i",
);
const MAX_PORT = 65_535;
// A parser drops a path part that is only dots, which can join the parts around it.
const UNSAFE_PATH =
  /^https?:\/\/[^?#]*\/(?:(?:ical|embed)(?=[/?#]|$)|\.\.?(?=[/?#]))/i;
// The same keys give access in the link check of a sales summary.
const ACCESS_QUERY =
  /^[^?#]*\?(?:[^#]*&)?(?:(?:token|sig|signature|key|access_token|x-amz-[^=&#]*)(?=[=&#]|$)|usp=sharing(?=[&#]|$))/i;
const FILLED_VALUE = /=(?=\s*[^\s&#])/g;
const FILLED_KEY = new RegExp(`[?&#;]([^/?&#;=]+)${FILLED_VALUE.source}`, "g");
const MAIL_LINK_KEY = /^-?(?:su|details)-?$/i;
const CASE_BREAK = /(?<=[a-z\d])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/g;
// A parser writes these as codes. Their digits can look like a claim number, and their
// capitals like a part of an encoded file.
const ENCODED_BY_PARSER = /[^!-~]|["'<>^`{|}]/g;

const isSensitiveLinkKey = (key: string) =>
  findKeyReasons(key).length > 0 ||
  [key, key.replace(CASE_BREAK, "-")]
    .map((name) => name.replace(/[^a-z\d]+/gi, "-"))
    .some(
      (name) =>
        MAIL_LINK_KEY.test(name) ||
        findTextReasons(`${name.replace(/^-|-$/g, "")}:`).length > 0,
    );

const hasPlainAddress = (link: string) => {
  const match = PLAIN_ADDRESS.exec(link);
  return match !== null && Number(match[1] ?? 0) <= MAX_PORT;
};

const hasUnknownCode = (link: string) =>
  listSplitLinkReadings(link.normalize("NFKC")).some(
    (text, index, { length }) =>
      HTML_CODE.test(text) ||
      (PERCENT_CODE.test(text) &&
        (index === length - 1 || BROKEN_CODE.test(text))),
  );

/** The link check of a sales summary, for text that must not be parsed. */
const isSensitiveSplitLink = (link: string) => {
  const visible = link.replace(HIDDEN_CHARACTERS, "");
  const forms = [link, link.normalize("NFKC")];
  const markFilled = (text: string) => text.replace(FILLED_VALUE, "=_");
  return (
    !hasPlainAddress(visible) ||
    hasUnknownCode(link) ||
    UNSAFE_PATH.test(visible) ||
    ACCESS_QUERY.test(visible) ||
    // The underscore keeps a value filled when its code becomes a separator.
    forms
      .flatMap((form) => listSplitLinkReadings(form, markFilled))
      .flatMap((text) => [...text.matchAll(FILLED_KEY)])
      .some(([, key]) => isSensitiveLinkKey(key)) ||
    [
      link.replace(ENCODED_BY_PARSER, "%0A"),
      ...forms.flatMap((form) => listSplitLinkReadings(form)),
    ]
      .flatMap((text) => [text, text.replace(/[/?&#;=]/g, "\n")])
      .some((text) => findTextReasons(text).length > 0)
  );
};

const readLinks = (raw: string) =>
  raw
    .split(SPLIT_LINK)
    .map((part, index) =>
      index % 2 === 1
        ? readSplitLink(part)
        : part.replace(URL_IN_TEXT, (url) =>
            readPlusAsSpace(decodeUrl(url) ?? url),
          ),
    )
    .join("");

/** Collapsing joins lines, so it can hide a mail header or reveal other text. */
const listReadings = (raw: string) =>
  [
    raw,
    collapseSpaces(raw),
    // A note in a path can also be joined by pluses.
    readLinks(raw),
  ].flatMap((text) => [text, toPlainText(text)]);

export const hasPrivacyReason = (raw: string) =>
  (raw.match(SPLIT_LINK) ?? []).some(isSensitiveSplitLink) ||
  (raw.replace(SPLIT_LINK, " ").match(URL_IN_TEXT) ?? []).some(
    isSensitiveUrl,
  ) ||
  listReadings(raw).some(
    (text) =>
      findTextReasons(text).length > 0 ||
      [...text.matchAll(LABEL)].some(
        ([, label]) => findKeyReasons(label).length > 0,
      ),
  );

const BUSINESS_NAME =
  /\b(?:brand|trade|practice|clinic|company|business|group|firm|facility|hospital|domain) names?\b(?![^.,;!]*patient)|\bname (?:brand|recognition)\b|\ba (?:trusted|respected|household) name(?=\s*(?:[.,;!]|$))/gi;
const PATIENT_REFERENCES = [
  /(?<!im)patient(?!ly)|\bpt(?:'s|s')/i,
  // PT in capitals can mean physical therapy.
  /\b[Pp]ts?\b/,
];
const IDENTITY_CUES = [
  /(?<!\bre)nam(?:e[sd]?|ing)(?![a-z])/i,
  /\b(?:initials|called|also known|a[\s./]*k[\s./]*a|alias(?:es|ed)?|identit(?:y|ies)|dob|born|birth ?(?:days?|dates?))\b/i,
  // "Patients call the office" names nobody, so call needs a person as its object.
  /(?<!\bon )\bcall(?:s|ing)? (?:\S+ ){0,3}?(?:(?:in|out)?patients?|pts?|him|her|them|\w+sel(?:f|ves))\b/i,
];
// A period after a short word, such as Dr., does not end the sentence.
const SENTENCE_END = /(?<=\p{L}{4})[.;!?]\s/u;
const KNOW = /(?<!\bwell )\bkn(?:ow(?:s|n|ing)?|ew)\b(?! for\b)/i;
const GO = /\b(?:go(?:es|ing|ne)?|went)\b(?! (?:home|above)\b)/i;
const IDENTIFY = /\bidentif(?:y|ies|ied|ying|ication)\b/i;
const REFER_TO = /\brefer(?:s|red|ring)? to\b/i;
// "By" after these names who did it, as in "recorded by the staff".
const RECORD =
  /\b(?:address|introduc|list|record|regist|sign)(?:s|es?|ed|ers?|ered|ing|ering|ration)?\b/i;
const AS_OR_UNDER = /\b(?:as|under)\b/i;
const ANY_PATIENT = /\b(?:(?:in|out)?patient|pt)s?\b/i;
// "Patient volume" is about the business. "Patient needs" can be about a patient.
const BUSINESS_NOUN =
  "(?:base|care|cent(?:er|re)|clinic|concern|education|engagement|facility|feedback|flow|focused|group|growth|loyalty|mix|outcome|panel|population|practice|procedure|provider|rating|retention|review|safety|satisfaction|service|surgery|volume)s?\\b";
const NO_BUSINESS_NOUN = `(?! ${BUSINESS_NOUN})`;
// "Outpatient surgical center" and "outpatient surgeon" name no patient either.
const NO_FACILITY = `(?! (?:(?:hospital|medical|orthopedic|rehabilitation|surgical) )?(?:${BUSINESS_NOUN}|(?:department|surgeon|unit)s?\\b))`;
const THE_PATIENT =
  "(?:the|this|these|those|both|our|two) (?:(?:in|out)?(?:patient|pt)|(?:\\p{L}+ )?(?:(?:in|out)?patient|pt)s)\\b";
const PATIENT_AS_PERSON = new RegExp(
  `\\b${THE_PATIENT}|${ANY_PATIENT.source}${NO_BUSINESS_NOUN}`,
  "iu",
);
// Plain "patients", as in "accepting new patients", names no one in particular.
const CERTAIN_PATIENT = new RegExp(
  `\\b(?:${THE_PATIENT}|(?:patient|pt)\\b${NO_BUSINESS_NOUN}|(?:in|out)patient\\b${NO_FACILITY})`,
  "iu",
);
/** Each cue counts if its words are in this order in one sentence, however far apart. */
const ORDERED_IDENTITY_CUES = [
  [/\bdates?\b/i, /\bbirths?\b/i],
  [/\bkn(?:ow(?:s|n|ing)?|ew)\b/i, /\b(?:as|by)\b/i],
  [/\b(?:as|by|how|what|whom)\b/i, KNOW],
  [GO, /\bby\b/i],
  [IDENTIFY, /\b(?:as|by)\b/i],
  [REFER_TO, /\bas\b/i],
  [/\b(?:whom|what)\b/i, /\bcall(?:s|ing)?\b/i],
  [ANY_PATIENT, /\b(?:answer|respond)(?:s|ed|ing)?\b/i, /\bto\b/i],
  [
    /\bto\b/i,
    CERTAIN_PATIENT,
    /\b(?:answer|respond)(?:s|ed|ing)?\b(?=\s*(?:[.,;!?]|$))/i,
  ],
  [ANY_PATIENT, RECORD, AS_OR_UNDER],
  [RECORD, PATIENT_AS_PERSON, AS_OR_UNDER],
];

/** In a sentence about a certain patient, these count in either order. */
const REVERSIBLE_IDENTITY_CUES = [
  [RECORD, AS_OR_UNDER],
  [/\baddress(?:es|ed|ing)?\b/i, /\bby\b/i],
  [KNOW, /\bunder\b/i],
  [
    GO,
    /\b(?:by|under)\b(?! (?:general |local )?(?:an(?:a)?esthesia|sedation)\b)/i,
  ],
  [IDENTIFY, /\b(?:as|by|under)\b/i],
  [REFER_TO, AS_OR_UNDER],
];

const hasInOrder = (sentence: string, [cue, ...later]: RegExp[]): boolean => {
  if (!cue) return true;
  const match = cue.exec(sentence);
  return (
    match !== null &&
    hasInOrder(sentence.slice(match.index + match[0].length), later)
  );
};

const hasIdentityCue = (words: string) =>
  IDENTITY_CUES.some((cue) => cue.test(words)) ||
  words
    .split(SENTENCE_END)
    .some(
      (sentence) =>
        ORDERED_IDENTITY_CUES.some((cues) => hasInOrder(sentence, cues)) ||
        (CERTAIN_PATIENT.test(sentence) &&
          REVERSIBLE_IDENTITY_CUES.some(
            (cues) =>
              hasInOrder(sentence, cues) ||
              hasInOrder(sentence, cues.toReversed()),
          )),
    );

const PATIENT_POSSESSIVE = /patient(?:'s|s')/i;
const CONTACT_CUE = /\b(?:address|phone)\b/i;

export const namesPatient = (raw: string) =>
  listReadings(raw).some((text) => {
    const words = text
      .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
      .replace(/[_-]+/g, " ")
      .replace(BUSINESS_NAME, " ");
    return (
      (PATIENT_REFERENCES.some((pattern) => pattern.test(words)) &&
        hasIdentityCue(words)) ||
      (PATIENT_POSSESSIVE.test(words) && CONTACT_CUE.test(words))
    );
  });

export const isSensitiveText = (raw: string) =>
  hasPrivacyReason(raw) || namesPatient(raw);

const MAX_SOURCE_NAME_LENGTH = 80;
const SOURCE_PART_BREAK =
  /[,;()]|(?<=\s)[/+\p{Pd}]+(?=\s)|(?<=\p{L}{2})\.(?:\s|$)/u;
const SOURCE_DATE =
  /(?:^|\s)(?:(?:q[1-4]|jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec|january|february|march|april|august|september|october|november|december)\s)?(?:19|20)\d{2}(?:-\d{2}){0,2}$/;
const SOURCE_WEBSITES = new Set(["directory.example.com"]);
const anyOf = (...groups: string[]) =>
  `(?:${groups.flatMap((group) => group.split("|")).join("|")})`;
const KNOWN_SOURCES = anyOf(
  "nppes|pecos|cms|care compare|open payments",
  "linkedin|doximity|healthgrades|webmd|zocdoc",
);
// Synthetic exports say "synthetic" or "fixture" where a real one has a place.
const PLACES = anyOf(
  "alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware",
  "florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky",
  "louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi",
  "missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico",
  "new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania",
  "rhode island|south carolina|south dakota|tennessee|texas|utah|vermont",
  "virginia|washington|west virginia|wisconsin|wyoming|district of columbia",
  "puerto rico|guam|synthetic|fixture",
);
const ORIGINS = anyOf(
  `(?:(?:north|south|west) )?${PLACES}(?: state)?`,
  "idr|npi|cms|hhs|ama|aoa|fsmb|abms|nppes|pecos",
  "national|federal|county|american",
);
const RECORDS = anyOf(
  "directory|directories|registry|registries|database|databases|dataset",
  "datasets|roster|census|website|webpage|portal",
);
const LAST_RECORDS = anyOf(
  RECORDS,
  "survey|surveys|file|files|list|lists|listing|listings|lookup|search",
  "finder|index|catalog|archive|journal|magazine",
);
const BODIES = anyOf("association|society|academy|college|board");
const DESCRIPTIONS = anyOf(
  ORIGINS,
  BODIES,
  "public|data|city|regional|local|international|medical|medicine|osteopathic",
  "health|healthcare|clinical|clinic|hospital|physician|physicians|provider",
  "providers|doctors|surgeon|surgeons|surgery|surgical|dental|nursing",
  "specialty|specialist|specialists|practitioner|practitioners|facility",
  "facilities|member|members|membership|faculty|alumni|licensed|licensure",
  "certification|registration|enrollment|identifier|department|examiners",
  "council|online|web|official|annual|quarterly|monthly|weekly|insurance",
  "insurer|payer|medicare|medicaid|business|company|professional|conference",
  "event|attendee|exhibitor|speaker|publication",
  // These can be verbs, so they count only in a reviewed phrase.
  "public use|open access|open data|open payments|health care|care compare",
  "group practice|medical group|medical practice|medical staff|health plan",
  "insurance plan|provider network|research council|medical research",
  "trade association|annual report|registration in medicine",
  `(?:care|doctor|group|license|licensing|network|nurse|plan|practice|staff)(?= ${LAST_RECORDS})`,
);
const AGENCY =
  "(?:board|department) of (?:registration in |(?:public |medical |osteopathic ){0,2})(?:medicine|health|examiners|licensure)";
const STATE_BODY = `state (?:(?:medical|osteopathic|nursing|dental|licensing|health) )?(?:board|department)`;
const SOURCE_NAME = new RegExp(
  `^(?:${[
    `${KNOWN_SOURCES}(?: ${KNOWN_SOURCES})*`,
    `google(?: maps)?(?: ${LAST_RECORDS})?`,
    `(?:${KNOWN_SOURCES}|${ORIGINS}|${STATE_BODY})(?: (?:(?:of|and|&) )?${DESCRIPTIONS})*(?: (?:${RECORDS} )?${LAST_RECORDS}| ${BODIES}| ${AGENCY})`,
    `state ${AGENCY}`,
  ].join("|")})$`,
);

const isSourceName = (part: string) => {
  const name = part.replace(SOURCE_DATE, "").trim();
  return name === "" || SOURCE_WEBSITES.has(name) || SOURCE_NAME.test(name);
};

const HIDDEN_BREAK = /[\s\p{C}\p{Default_Ignorable_Code_Point}\u2800]/u;

const SPLIT_VALUE =
  /[^\S ]| {2}|[\p{C}\p{Default_Ignorable_Code_Point}\u2800]/u;

const SOURCE_LINKS: readonly { host: string; path: RegExp }[] = [
  {
    host: "research.example.invalid",
    path: /^\/report\/(?:[a-z\d]{1,80}|[a-z\d](?:\+[a-z\d]){1,9})$/i,
  },
];
const LINK_PARTS = /^(https?:\/\/)([^/?#]*)([^?#]*)/i;

const readSourceLink = (url: string): string | null => {
  const decoded = decodeUrl(url);
  const [, scheme, host, encodedPath] = LINK_PARTS.exec(url)!;
  const path = decodeUrl(encodedPath);
  if (decoded === null || path === null) return null;
  if (HIDDEN_BREAK.test(decoded)) return null;
  if ([url, decoded].some(isSensitiveText)) return null;
  const isReviewed = SOURCE_LINKS.some(
    (link) => link.host === host.toLowerCase() && link.path.test(path),
  );
  return isReviewed ? `${scheme}${host}`.toLowerCase() + path : null;
};

/**
 * The value to write for a source, or null if it needs review. A source is a short
 * name, a link or both. English has no closed list of verbs, so a name has only
 * reviewed words, and a word that can be a verb only in a phrase.
 */
export const readSourceReference = (raw: string): string | null => {
  const value = raw.replace(/^ +| +$/g, "");
  if (SPLIT_VALUE.test(value)) return null;
  const text = value.normalize("NFKC");
  const links = (text.match(URL_IN_TEXT) ?? []).map(readSourceLink);
  const name = normalize(text.replace(URL_IN_TEXT, ""));
  const isReviewed =
    collapseSpaces(name).length <= MAX_SOURCE_NAME_LENGTH &&
    name.split(SOURCE_PART_BREAK).map(collapseSpaces).every(isSourceName);
  if (!isReviewed || links.includes(null)) return null;
  return text.replace(URL_IN_TEXT, (url) => readSourceLink(url) ?? "");
};
