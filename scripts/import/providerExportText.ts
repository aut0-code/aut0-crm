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

/** IDNA folds the domain itself. Folding it first can change a Greek sigma. */
export const toMailboxKey = (email: string) => {
  const [, user, domain] = /^(.*[@\uFF20\uFE6B])?(.*)$/su.exec(email)!;
  if (user === undefined) return normalize(email);
  const ascii = domainToASCII(domain) || normalize(domain);
  return normalize(user) + ascii.replace(/\.$/, "");
};

const URL_IN_TEXT = /https?:\/\/\S+/gi;
const LABEL = /([^.,;:=#|\n]+)[:=#]/g;
const APOSTROPHE = /[\u2018\u2019\u201b\u2032\u02b9\u02bc\u00b4\u0060\uff07]/g;

const decodeUrl = (url: string) => {
  try {
    return decodeURIComponent(url.replaceAll("+", " "));
  } catch {
    return url;
  }
};

const toPlainText = (text: string) =>
  text
    .replace(APOSTROPHE, "'")
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "");

const isSensitiveUrl = (text: string) => {
  const url = text.replace(/^http:/i, "https:");
  if (!URL.canParse(url)) return true;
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

/** Collapsing joins lines, so it can hide a mail header or reveal other text. */
const listReadings = (raw: string) =>
  [raw, collapseSpaces(raw), raw.replace(URL_IN_TEXT, decodeUrl)].flatMap(
    (text) => [text, toPlainText(text)],
  );

export const hasPrivacyReason = (raw: string) =>
  (raw.match(URL_IN_TEXT) ?? []).some(isSensitiveUrl) ||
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
const IDENTITY_CUE =
  /(?<!\bre)name[sd]?(?![a-z])|\b(?:initials|called|goes by|known as|aka|a\.k\.a|alias(?:es)?|identity|identified as|dob|birthdays?|birth ?dates?|dates? of birth)\b/i;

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
        IDENTITY_CUE.test(words)) ||
      (PATIENT_POSSESSIVE.test(words) && CONTACT_CUE.test(words))
    );
  });

export const isSensitiveText = (raw: string) =>
  hasPrivacyReason(raw) || namesPatient(raw);

const MAX_SOURCE_NAME_LENGTH = 80;
const SOURCE_PART_BREAK = /[,;()]|\s[/+–-]+\s|(?<=\p{L}{2})\.(?:\s|$)/u;
const SOURCE_DATE =
  /(?:^|\s)(?:(?:q[1-4]|jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec|january|february|march|april|august|september|october|november|december)\s)?(?:19|20)\d{2}(?:-\d{2}){0,2}$/;
const SOURCE_HOST = /^(?:[a-z\d-]+\.)+(?:com|org|net|gov|edu|us)$/;
const KNOWN_SOURCES =
  /^(?:(?:nppes|pecos|cms|care compare|open payments|google maps|google|linkedin|doximity|healthgrades|webmd|zocdoc)(?:\s|$))+/;
const SOURCE_AGENCY =
  /(?:^|\s)(?:board|department) of (?:(?:registration|in|public|medical|osteopathic) ){0,3}(?:medicine|health|examiners|licensure)$/;
// Synthetic exports say "synthetic" or "fixture" where a real one has a place.
const ORIGIN_WORDS = toWordSet(
  "alabama alaska arizona arkansas california colorado connecticut delaware",
  "florida georgia hawaii idaho illinois indiana iowa kansas kentucky",
  "louisiana maine maryland massachusetts michigan minnesota mississippi",
  "missouri montana nebraska nevada new hampshire jersey mexico york north",
  "south carolina dakota ohio oklahoma oregon pennsylvania rhode island",
  "tennessee texas utah vermont virginia washington west wisconsin wyoming",
  "district columbia puerto rico guam",
  "idr npi cms hhs ama aoa fsmb abms nppes pecos",
  "national federal state county american synthetic fixture",
);
const SOURCE_NOUNS = toWordSet(
  "directory directories registry registries survey surveys file files",
  "database databases dataset datasets list lists listing listings lookup",
  "search finder roster index census catalog website webpage portal archive",
  "journal magazine association society academy college board",
);
const DESCRIPTIVE_WORDS = toWordSet(
  "of in and the & public use open access data city regional local",
  "international medical medicine osteopathic health healthcare care clinical",
  "clinic hospital physician physicians provider providers doctor doctors",
  "surgeon surgeons surgery surgical dental nursing nurse specialty specialist",
  "specialists practice practices practitioner practitioners group groups",
  "facility facilities member members membership staff faculty alumni license",
  "licenses licensed licensure licensing certification registration enrollment",
  "identifier department examiners council online web official annual quarterly",
  "monthly weekly insurance insurer payer network plan plans medicare medicaid",
  "research business company professional trade conference event attendee",
  "exhibitor speaker publication report reports",
);

const isSourceWord = (word: string) =>
  [ORIGIN_WORDS, SOURCE_NOUNS, DESCRIPTIVE_WORDS].some((words) =>
    words.has(word),
  );

const isSourceName = (part: string) => {
  const name = part.replace(SOURCE_DATE, "").trim();
  const rest = name.replace(KNOWN_SOURCES, "");
  if (rest === "" || SOURCE_HOST.test(name)) return true;
  const words = rest.split(" ");
  return (
    (rest !== name || ORIGIN_WORDS.has(words[0])) &&
    words.every(isSourceWord) &&
    (SOURCE_NOUNS.has(words[words.length - 1]) || SOURCE_AGENCY.test(rest))
  );
};

/**
 * A source is a short name of reviewed words, a link or both. English has no closed
 * list of verbs, so an unlisted word is never read as part of a name.
 */
export const isSourceReference = (text: string) => {
  const urls = text.match(URL_IN_TEXT) ?? [];
  const name = normalize(text.replace(URL_IN_TEXT, ""));
  return (
    name.length <= MAX_SOURCE_NAME_LENGTH &&
    !urls.some((url) => /\s/.test(decodeUrl(url))) &&
    name.split(SOURCE_PART_BREAK).map(collapseSpaces).every(isSourceName)
  );
};
