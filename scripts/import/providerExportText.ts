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

const listWords = (text: string) =>
  normalize(text.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2"))
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

const MISSING_VALUE_WORDS = toWordSet(
  "na no not none nil null blank empty missing unknown unspecified unavailable",
  "undisclosed undetermined unlisted unnamed unassigned unidentified pending",
  "tbd tba tbc withheld redacted declined refused placeholder anonymous",
  "provided available applicable listed specified given known found stated",
  "reported recorded disclosed assigned determined confirmed announced",
  "on file to be yet at this time the of is see notes same as above other",
  "various multiple private solo independent self employed",
  "information info data value name first last practice practices clinic",
  "facility group provider doctor physician firm company organization office",
  "location address city state id",
);

/** True for text such as "Not Provided", "N/A" or "-", which names nothing. */
export const isMissingValueLabel = (text: string) => {
  const words = listWords(text);
  return (
    text !== "" &&
    (/^n\W*a\W*$/i.test(text) ||
      words.every((word) => MISSING_VALUE_WORDS.has(word)))
  );
};

const STATE_CODES = toWordSet(
  "al ak az ar ca co ct de dc fl ga hi id il in ia ks ky la me md ma mi mn ms",
  "mo mt ne nv nh nj nm ny nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi",
  "wy as gu mp pr vi",
);

/** True for a US state or territory code. ID is Idaho here, not a label. */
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
    !isMissingValueLabel(name) &&
    parts.every((part) => NAME_PART.test(part) && !isNotPersonal(part));
  return parts.length === 2 && isPlain ? parts : null;
};

/** Ignores case, except in a word that can hold a path or an identifier. */
export const toResearchKey = (text: string) =>
  text
    .split(" ")
    .map((word) => (/[\d/_=]/.test(word) ? word : normalize(word)))
    .join(" ");

/** One key for each mailbox. A domain has a Unicode and a Punycode form. */
export const toMailboxKey = (email: string) => {
  const text = normalize(email);
  const start = text.lastIndexOf("@") + 1;
  const domain = text.slice(start);
  const ascii = domainToASCII(domain) || domain;
  return start === 0 ? text : text.slice(0, start) + ascii.replace(/\.$/, "");
};

const URL_IN_TEXT = /https?:\/\/\S+/gi;
const LABEL = /([^.,;:=#|\n]+)[:=#]/g;
const APOSTROPHE = /[\u2018\u2019\u201b\u2032\u02b9\u02bc\u00b4\u0060\uff07]/g;
const PATIENT_FIELDS = [
  /(?<![a-z])patient(?:'?s'?)?[\s_-]*(?:(?:first|middle|last|full|given|family|sur|maiden|birth|legal|preferred)[\s_-]*)*(?:names?|id|mrn|dob|record|chart)(?![a-z])/i,
  /(?<![a-z])names?\s+of\s+(?:(?:the|a|this|our)\s+)?patient/i,
  /(?<![a-z])patient\s+(?:(?:is|was)\s+)?(?:named|called)(?![a-z])/i,
];

const decodeUrl = (url: string) => {
  try {
    return decodeURIComponent(url.replaceAll("+", " "));
  } catch {
    return url;
  }
};

/** Applies the link check of a sales summary, on any host and also to http. */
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

/** Drops invisible characters and typographic variants that hide a pattern. */
const toPlainText = (text: string) =>
  text
    .replace(APOSTROPHE, "'")
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "");

const hasSensitiveWording = (raw: string) =>
  [raw, toPlainText(raw)].some(
    (text) =>
      findTextReasons(text).length > 0 ||
      PATIENT_FIELDS.some((pattern) => pattern.test(text)) ||
      [...text.matchAll(LABEL)].some(
        ([, label]) => findKeyReasons(label).length > 0,
      ),
  );

/** Collapsing joins lines, so it can hide a mail header or reveal other text. */
export const isSensitiveText = (raw: string) => {
  const urls = raw.match(URL_IN_TEXT) ?? [];
  return (
    [raw, collapseSpaces(raw), ...urls.map(decodeUrl)].some(
      hasSensitiveWording,
    ) || urls.some(isSensitiveUrl)
  );
};

const MAX_SOURCE_NAME_LENGTH = 80;
const MAX_SOURCE_NAME_WORDS = 8;
const SOURCE_NAME = /^[\p{L}\p{M}\p{N} .,;&'’()/+–-]*$/u;
// A sentence can follow a real name, so each part must be a name by itself.
const SOURCE_PART_BREAK =
  /[,;()]|\s[/+–-]+\s|(?<=\p{L}{2})(?<!\b(?:st|mt|ft))\.(?:\s|$)/iu;
const SOURCE_DATE =
  /(?:^|\s)(?:(?:q[1-4]|jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec|january|february|march|april|august|september|october|november|december)\s)?(?:19|20)\d{2}(?:-\d{2}){0,2}$/;
const SOURCE_HOST = /^(?:[a-z\d-]+\.)+(?:com|org|net|gov|edu|us)$/;
const SOURCE_AGENCY =
  /(?:^|\s)(?:board|department) of (?:(?:registration|in|public|medical|osteopathic) ){0,3}(?:medicine|health|examiners|licensure)$/;
const SOURCE_WORD = /^(?:\p{L}[\p{L}\p{M}\p{N}.&'’/-]*|&|\d{1,4})$/u;
const SOURCE_NOUNS = toWordSet(
  "directory directories registry registries survey surveys file files",
  "database databases dataset datasets list lists listing listings lookup",
  "search finder roster index census catalog website webpage portal archive",
  "journal magazine association society academy college board",
);
const KNOWN_SOURCES = new Set([
  "nppes",
  "pecos",
  "cms",
  "care compare",
  "open payments",
  "google",
  "google maps",
  "linkedin",
  "doximity",
  "healthgrades",
  "webmd",
  "zocdoc",
]);
const PROSE_WORDS = toWordSet(
  "i me my we us our you your he him his she her they them their it its who",
  "is are was were be been am has have had do does did will would can could",
  "should may might must not no if when while because but so then than that",
  "this these those there here to from with without about after before during",
  "until since at by on in into for as per via re regarding",
  "call calls called calling callback ask asks asked asking see seen say says",
  "said saying tell tells told speak speaks spoke spoken talk talks talked",
  "email emailed text texted wants wanted needs needed prefers preferred likes",
  "left leave met meet visit visited sent send check checked found find follow",
  "unreviewed unverified draft internal private confidential personal note",
  "notes comment comments memo message messages voicemail reminder todo",
  "today tomorrow yesterday morning afternoon evening lunch",
  "claim case chart",
);

const isSourceName = (part: string) => {
  const text = normalize(part);
  const name = text.replace(SOURCE_DATE, "").trim();
  if (name === "" || KNOWN_SOURCES.has(name) || SOURCE_HOST.test(name)) {
    return true;
  }
  const withoutAgency = name.replace(SOURCE_AGENCY, "");
  const words = withoutAgency.split(" ").filter(Boolean);
  const last = words.findLast((word) => !/^\d+$/.test(word)) ?? "";
  return (
    words.length <= MAX_SOURCE_NAME_WORDS &&
    words.every((word) => SOURCE_WORD.test(word) && !PROSE_WORDS.has(word)) &&
    (withoutAgency !== name || SOURCE_NOUNS.has(last))
  );
};

/** A source is a short name, a link or both. Anything else is free text. */
export const isSourceReference = (text: string) => {
  const name = text.replace(URL_IN_TEXT, "");
  return (
    name.length <= MAX_SOURCE_NAME_LENGTH &&
    SOURCE_NAME.test(name) &&
    !findKeyReasons(name).includes("patient_detail") &&
    name.split(SOURCE_PART_BREAK).map(collapseSpaces).every(isSourceName)
  );
};
