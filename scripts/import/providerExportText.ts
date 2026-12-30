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
// "first and last" or "first, middle/last" can stand before one field.
const FIELD_QUALIFIER =
  "(?:first|middle|last|full|given|family|sur|fore|maiden|birth|legal|preferred|other|real|own|complete|whose|the)";
const FIELD_GAP = String.raw`[^a-z\d.!?;]*`;
const FIELD_LIST = `(?:${FIELD_QUALIFIER}${FIELD_GAP}(?:(?:and|or|nor|plus|as|well)${FIELD_GAP})*)*`;
const PATIENT_FIELDS = [
  new RegExp(
    String.raw`(?<![a-z])patient(?:'?s'?)?[\s_(-]*${FIELD_LIST}(?:names?|initials|id|mrn|dob|record|chart)(?![a-z])`,
    "i",
  ),
  // A possessive names the patient's own field, whatever stands in between.
  /(?<![a-z])(?:patient|pt)(?:'s|s')(?:[^a-z.!?;]+[a-z]+){0,6}?[^a-z.!?;]+(?:(?<!(?:brand|trade|practice|clinic|firm|company|business|group)[\s-])names?|surnames?|initials|birthday|address|phone number)(?![a-z])/i,
  /(?<![a-z])names?\s+of\s+(?:(?:the|a|an|this|that|these|those|our|his|her|their|one|both|all|each|every)\s+){0,2}patient/i,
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
  /(?:^|\s)(?:(?:q[1-4]|jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec|january|february|march|april|august|september|october|november|december)\s)?(?:19|20)\d{2}(?:-\d{2}){0,2}$/i;
const SOURCE_HOST = /^(?:[a-z\d-]+\.)+(?:com|org|net|gov|edu|us)$/i;
const SOURCE_AGENCY =
  /(?:^|\s)(?:board|department) of (?:(?:registration|in|public|medical|osteopathic) ){0,3}(?:medicine|health|examiners|licensure)$/i;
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
  "please pls plz kindly thanks thank urgent urgently asap immediately now",
  "also just again never always dont doesnt didnt cant cannot wont lets",
  "wrong incorrect outdated update updates updated updating refresh refreshed",
  "remove removed delete deleted verify verified confirm confirmed fix fixed",
);
// An instruction starts with one of these. Later in a name, most are ordinary.
const ACTION_WORDS = toWordSet(
  "update refresh renew remove delete erase drop purge clear add append insert",
  "include exclude fix correct amend edit revise modify change adjust replace",
  "swap merge move copy transfer verify confirm validate ensure review audit",
  "inspect examine compare match request require order obtain acquire get grab",
  "fetch pull push take bring give make create build set reset put keep hold",
  "save store use try look search research investigate resolve handle process",
  "complete finish finalize prepare submit file upload download import export",
  "print scan post publish share forward return reply respond contact notify",
  "inform alert remind invite schedule reschedule arrange cancel stop start",
  "begin open close reopen enter log record report mark flag tag label assign",
  "claim escalate discuss clarify explain note list read write rewrite enrich",
  "clean cleanup dedupe deduplicate consult reach phone fax mail dial ping",
  "ignore skip avoid suppress hide unlist relist reinstate restore disable",
  "enable activate deactivate approve reject deny dispute appeal bill pay",
  "go chase track monitor trace locate gather collect retrieve run select",
  "choose pick upgrade downgrade archive refer apply register enroll sign",
  "subscribe unsubscribe recheck redo revisit recall block unblock rename",
  "retire terminate withdraw revoke suspend pause resume retry reconfirm",
  "reverify revalidate resubmit resend redact mask sync reconcile link attach",
  "answer help assist work show display present provide supply offer describe",
  "identify determine complain sue settle negotiate expedite prioritize route",
  "redirect deliver mention quote cite credit charge refund warn advise",
  "recommend suggest propose consider remember forget beware wait expect",
);
// After its first word, a name has only these and words with a capital.
const DESCRIPTIVE_WORDS = toWordSet(
  "of and the public use open access data state county city federal national",
  "regional local international medical osteopathic health healthcare care",
  "clinical clinic hospital physician physicians provider providers doctor",
  "doctors surgeon surgeons surgery surgical dental nursing nurse specialty",
  "specialist specialists practice practices practitioner practitioners group",
  "groups facility facilities member members membership staff faculty alumni",
  "license licenses licensed licensure licensing certification registration",
  "enrollment online web official annual quarterly monthly weekly insurance",
  "insurer payer network plan plans medicare medicaid research business",
  "company professional trade conference event attendee exhibitor speaker",
  "publication report reports",
);

/** Also finds "replace" in "replacing", "copy" in "copied", "drop" in "dropped". */
const isActionWord = (word: string) => {
  const stem = word.replace(/(?:e?s|e?d|ing)$/, "");
  const forms = [word, stem, `${stem}e`, stem.replace(/i$/, "y")];
  return [...forms, stem.replace(/(.)\1$/, "$1")].some((form) =>
    ACTION_WORDS.has(form),
  );
};

/** An instruction can end in a source noun, so every word must fit a name. */
const isNameWord = (text: string, index: number, { length }: string[]) => {
  const word = normalize(text);
  const parts = word.replace(/['’]/g, "").split(/[-/]/);
  return (
    SOURCE_WORD.test(text) &&
    !parts.some((part) => PROSE_WORDS.has(part)) &&
    (index === 0
      ? length === 1 || !parts.some(isActionWord)
      : /[\p{Lu}\p{N}&]/u.test(text) ||
        DESCRIPTIVE_WORDS.has(word) ||
        SOURCE_NOUNS.has(word))
  );
};

/** "Open" starts an instruction, but not in "CMS Open Payments dataset". */
const dropKnownSource = (name: string): string => {
  const known = [...KNOWN_SOURCES].find((source) =>
    normalize(name).startsWith(`${source} `),
  );
  return known ? dropKnownSource(name.slice(known.length + 1)) : name;
};

const isSourceName = (part: string) => {
  const name = part.normalize("NFKC").replace(SOURCE_DATE, "").trim();
  if (
    name === "" ||
    KNOWN_SOURCES.has(normalize(name)) ||
    SOURCE_HOST.test(name)
  ) {
    return true;
  }
  const rest = dropKnownSource(name);
  const withoutAgency = rest.replace(SOURCE_AGENCY, "");
  const words = withoutAgency.split(" ").filter(Boolean);
  const last = words.findLast((word) => !/^\d+$/.test(word)) ?? "";
  return (
    words.length <= MAX_SOURCE_NAME_WORDS &&
    words.every(isNameWord) &&
    (withoutAgency !== rest || SOURCE_NOUNS.has(normalize(last)))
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
