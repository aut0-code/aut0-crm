import { z } from "../_vendor/esm/zod.js";
import { readUnit, NAME_LEAD } from "./assistantUnit.ts";

export const timestamp = z.iso.datetime({ offset: true });
const ISO_DATE_LENGTH = "2026-01-31".length;
const isTimestamp = (text: string): boolean =>
  timestamp.safeParse(text).success;

const YEAR = String.raw`(?:19|20)\d\d`;
const MONTH = String.raw`(?:0?[1-9]|1[0-2])`;
const DAY = String.raw`(?:0?[1-9]|[12]\d|3[01])`;
const FULL_DATE = String.raw`(?:${YEAR}[-/.]${MONTH}[-/.]${DAY}|(?:${MONTH}[-/.]${DAY}|${DAY}[-/.]${MONTH})[-/.]${YEAR})(?![-/.]?\d)`;
const DATE = String.raw`(?<!\d)(?:${FULL_DATE}|${YEAR}[-–/]${YEAR}(?![-/.]?\d))`;
const AMOUNT = String.raw`\p{Sc} ?\d[\d,]*|(?<![\d,])\d{1,3}(?:,\d{3}){2,}(?!\d)`;
const EMAIL = String.raw`[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]*[^\s@<>()[\],;:".!?]`;
// A run of spaces counts as one character, so an indent cannot outgrow a gap.
const SPACE = String.raw`[\s\p{Cf}]`;
const SPACES = String.raw`${SPACE}+(?!${SPACE})`;
const GAP_CHAR = String.raw`(?:${SPACES}|[./()+·•\p{Pd}])`;
const LINE_OR_SENTENCE_END = String.raw`(?:${SPACE}*[\r\n]|\.[\s)])`;
const BREAK = String.raw`(?=${GAP_CHAR}{0,7}${LINE_OR_SENTENCE_END})${GAP_CHAR}{1,8}`;
const anyCase = (word: string): string =>
  `[${word[0]}${word[0].toUpperCase()}]${word.slice(1)}`;
// Said of a time, as in "outside working hours". "12 outside vendors" is a count.
const TIME_PHRASE = String.raw`(?:(?:[Ii]nside|[Nn]ear|[Oo]utside|[Oo]ver|[Pp]ast|[Uu]nder)\s(?:\p{L}+\s){0,2}(?:appointments|calls|circumstances|classes|evenings|holidays|hours|meetings|mornings|nights|shifts|terms|times|weekends)|(?:[Aa]ll|[Dd]aytime|[Nn]ormal|[Oo]ff|[Oo]pening|[Rr]egular|[Uu]sual|[Ww]orking)\shours)`;
// Words that can follow a phone number, so they do not make it a count.
const AFTER_PHONE = `(?:${TIME_PHRASE}|${String.raw`
  a about accepts after afternoons? afterwards ahead always and answers any
  anytime around as asap ask at avoid because before belongs between beyond
  business\shours but by cell cheers closes connects daily
  days(?!\s(?:ago|are\sleft|left|of|overdue|past|remain)) despite details dial
  direct does during either even evenings? every except ext extension fax
  first for forwards fridays? from generally gets gives goes handles has he
  helps her his home hours:?\s\d however i ideally if immediately in instead
  into is it its just knows landline later
  leave\s(?:messages|texts|voicemails) line main mention mentioning mobile
  mondays? mornings? my needs
  next\s(?:\p{Lu}|business|couple|few|month|three|time|two|week|year)\p{L}*
  nights? no normally now numbers? office often on once only onto onwards or
  our perhaps picks please preferably prefers press promptly provides
  questions\? quoting rather re reaches regarding regardless remains requires
  responds rings saturdays? says seems sends she since so sometimes soon speak
  speaks starting stays sundays? switchboard takes tell tells thanks? that the
  then they this though through throughout thursdays? till to today tomorrow
  tonight towards? try tuesdays? twice unless unlike until upon usually via
  voicemails? wants was we wednesdays? weekdays? weekends? weeknights? when
  whenever where whereas whether which while whose why with within without
  works? x yes you your
`
  .trim()
  .split(/\s+/)
  .map(anyCase)
  .join("|")})(?!\\p{L})`;
const NOT_AFTER_PHONE = String.raw`(?!${AFTER_PHONE})\p{L}`;
const COUNTED = String.raw`(?:(?:${NOT_AFTER_PHONE}[\p{L}'’-]*,? (?:and )?){0,3}(?!${AFTER_PHONE}|\p{Lu}\p{Ll})(?:[\p{L}-]+(?<=[^siu]s)|people|percent|staff)|of|on staff|are|have|were|asked|joined|left|replied)(?!\p{L})`;
// A number that says what it counts, so it does not continue a phone number.
const COUNT = String.raw`(?:[1-9]\d{0,5}(?:\.\d{1,2})?(?:[-–][1-9]\d{0,5})?(?:\+?\s+${COUNTED}|\+?-?(?<!\d{4}\+?-?)${NOT_AFTER_PHONE}|\+? ?%)|[1-9]\s+${NOT_AFTER_PHONE})`;
const NEXT_FACT = String.raw`(?:${DATE}|\d{1,2}:\d\d|\d{1,3},\d{3}|${COUNT})`;
const WIDE_SPACE = String.raw`(?!${SPACE}*[\r\n])${SPACE}{5}`;
// A bracket, a long dash, a wide space or a spaced separator sets the next words
// apart.
const ASIDE = String.raw`(?=${GAP_CHAR}{0,7}(?:[()—―]|${WIDE_SPACE}|${SPACE}[/+·•\p{Pd}]|[/+·•\p{Pd}]${SPACE}))${GAP_CHAR}{1,8}`;
// Only the last of these is written between the digits of a phone number, unless
// a long dash already splits the digits before it.
const APART = String.raw`(?<![—―]${SPACE}*\d{1,6})(?=${GAP_CHAR}{0,7}(?:[()—―]|${WIDE_SPACE}))${GAP_CHAR}{1,8}`;
// The gap is part of most patterns below, so this is shorter than NEXT_FACT. Long
// patterns are slow to compile.
const BRACKET_FACT = String.raw`\((?:${DATE}|\d{1,2}:\d\d|\d{1,3},\d{3}|[1-9]\d{0,2} \p{L}|[1-9]\d{0,5}(?:[-–.]\d{1,6})?\+?(?: ?%|[\s-]*${NOT_AFTER_PHONE}))`;
const GAP = String.raw`(?!${ASIDE}${DATE})(?:(?!${LINE_OR_SENTENCE_END}|${BRACKET_FACT})${GAP_CHAR}){1,4}(?!${FULL_DATE})`;
const ANY_GAP = String.raw`(?:${GAP}|${BREAK}(?!${NEXT_FACT}))?`;
const digits = (count: number): string =>
  String.raw`\p{Nd}(?:${ANY_GAP}\p{Nd}){${count - 1}}`;
const YEAR_START = String.raw`${YEAR}\s+(?:had|has|is|was|will)(?!\p{L})`;
const FACT = String.raw`(?:${NEXT_FACT}|${YEAR_START})`;
const UNIT = String.raw`\s+(?!${AFTER_PHONE})\p{Ll}`;
// No phone number continues with one of these.
const CLEAR_FACT = String.raw`(?:${DATE}|\d{1,2}:\d\d|\d{1,3},\d{3}|\d{1,3} ?%|[1-9]\d{5}\+?\s+${NOT_AFTER_PHONE})`;
// The words after an open number decide whether more digits are part of it. These
// fit a phone as well as a count, so the digits are removed.
const OPEN_FACT = String.raw`(?!\d+\s+(?:can|could|may|might|must|should|will|would)\s)${FACT}`;
// What ends a number that is long enough to be a phone number.
const AFTER_OPEN = String.raw`(?:${ASIDE}(?:${OPEN_FACT}|${CLEAR_FACT})|${SPACES}${DATE})`;
// A spaced dash that also splits the digits before it is part of the number.
const SAME_DASH = String.raw`(?:${["-", "–", "/", "•", "·", "\\+"]
  .map(
    (dash) => `(?<=${SPACE}${dash}${SPACE}\\d{1,6})(?=${SPACE}${dash}${SPACE})`,
  )
  .join("|")})`;
const AFTER_FULL = String.raw`(?:${AFTER_OPEN}|(?!${SAME_DASH})${ASIDE}(?:${FACT}|(?:${YEAR}|[1-9]\d{4,5})${UNIT})|${APART}[1-9]\d{0,2}${UNIT}|(?<=\d{3}[-.]\d{4})${SPACES}(?!\d{4}(?!\d))${COUNT})`;
// A dash at the end of a line, which the next line continues.
const HANGING_DASH = String.raw`(?!${SPACE}*[\r\n])(?:${SPACES})?[/+·•\p{Pd}]${SPACES}(?!${OPEN_FACT}|${YEAR}${UNIT})`;
const MORE_OPEN = String.raw`(?!${AFTER_OPEN})(?:${GAP}|${HANGING_DASH})?\p{Nd}`;
const MORE_FULL = String.raw`(?!${AFTER_FULL})(?:${GAP})?\p{Nd}`;
// The CRM accepts any phone number of 7 to 20 digits. Longer runs go too.
// A sentence or line end stops a number written in a complete shape. It does not
// stop any other number, unless a date, time or count follows, so when it is
// unclear, the digits are removed.
const COUNTRY_PHONE = String.raw`\(?\+\(?(?!1)${digits(10)}`;
const TRUNK_PHONE = String.raw`\(?(?=0)(?!\d{4}(?:${GAP})?\d{4}${BREAK})${digits(9)}`;
// Three, four and four digits with spaces, as in Hong Kong.
const SPACED_PHONE = String.raw`\(?[1-9]\d\d(?=${SPACE})${GAP}\d{4}(?!${AFTER_OPEN})(?:${GAP}|${HANGING_DASH})(?!${DATE}|${YEAR_START})\d{4}(?!\p{Nd})`;
const FULL_PHONE = [
  String.raw`[+(]{0,2}1${ANY_GAP}\p{Nd}{3}${ANY_GAP}\p{Nd}{3}${ANY_GAP}\p{Nd}{4}(?!\p{Nd})`,
  String.raw`\(?[2-9]\d\d${ANY_GAP}(?:\d{3}${ANY_GAP})?\d{4}(?!\p{Nd})`,
  String.raw`\(?[1-9](?:(?:${GAP})?\p{Nd}){6}(?:${MORE_OPEN}){2,4}`,
  String.raw`0800${ANY_GAP}\d{4}(?!\p{Nd})`,
].join("|");
const LOCAL_PHONE = String.raw`[1-9]\d{3}${ANY_GAP}\d{4}(?!\p{Nd})`;
const ANY_PHONE = String.raw`[+(]{0,2}${digits(7)}`;
const PHONE_CUE = String.raw`(?<![\p{L}\p{N}])(?:[Cc]alls?|[Cc]ell|[Cc]ontact|[Dd]ial|[Dd]irect|[Ff]ax|[Ll]ine|[Mm]obile|[Nn]umber|[Oo]ffice|[Pp]hone|[Rr]each|[Rr]ing|[Tt]el|[Tt]elephone|[Tt]ext|[Ww]hats[Aa]pp)(?!\p{L})(?:${SPACES}|[^\s\p{Cf}\d.!?]){0,40}`;
// After such a word, a break inside a phone number is part of it, even when the
// last digits read as a count.
const SPLIT = String.raw`\)?(?:${GAP}|${BREAK})(?!${DATE})`;
const BEFORE_COUNT = String.raw`(?:${ASIDE}|${BREAK})${OPEN_FACT}`;
const CUED_FULL = String.raw`(?<=${PHONE_CUE})(?:(?:(?:1${SPLIT})?[2-9]\d\d(?:${SPLIT}\d{3})?|(?!0800\D+\d{4}${BEFORE_COUNT})0[1-9]\d{1,2}${SPLIT}\d{3,4}|1[3-9]\d${SPLIT}\d{4}(?!${BEFORE_COUNT}))${SPLIT}\d{4}|[6-9]\d{4}${SPLIT}\d{5})(?!\d)`;
const CUED_OPEN = String.raw`(?<=${PHONE_CUE})(?:0[1-9]\d${SPLIT}\d{3}${SPLIT}\d{4}|[1-9]\d{3}${SPLIT}\d{4}|[2-9]\d\d${SPLIT}\d\d${SPLIT}\d\d)(?!\d)`;
// Two years in a row have as many digits as a phone number.
const CLOSING_YEAR = String.raw`(?<!\d)${YEAR}(?:${BREAK}${YEAR})+(?!${ANY_GAP}\d)|(?<=\b(?:[Ii]n|[Ss]ince) )${YEAR}(?=${BREAK})`;
// No phone number is grouped as four to six digits, then up to three, so these
// are two numbers unless the text before them speaks of a phone. A year that
// starts a sentence is its own number too.
const LONE_NUMBER = String.raw`(?<!\d${GAP_CHAR}{0,8}|[+(]|${PHONE_CUE})[1-9]\d{3,5}(?=${BREAK}(?:[1-9]\d{0,2}(?!${ANY_GAP}\d)|${YEAR_START})|${ASIDE}(?!\d{4})${NEXT_FACT})`;
const KEPT = `(?<kept>${DATE}|${AMOUNT}|${CLOSING_YEAR}|${LONE_NUMBER})`;
const MORE_ANY = String.raw`(?!${AFTER_OPEN})${ANY_GAP}\p{Nd}`;
const PHONE = String.raw`(?!\({1,2}(?:${DATE}|${CLOSING_YEAR}))(?:${[
  String.raw`(?:${SPACED_PHONE}|${CUED_FULL}|${FULL_PHONE})(?:${MORE_FULL})*`,
  String.raw`(?:${CUED_OPEN}|${LOCAL_PHONE})(?:${MORE_OPEN})*`,
  String.raw`(?:${COUNTRY_PHONE}|${TRUNK_PHONE})(?:(?:${MORE_OPEN}){1,2}(?:${MORE_FULL})*|(?:${MORE_ANY})*)`,
  String.raw`${ANY_PHONE}(?:${MORE_ANY})*`,
].join("|")})`;
const LINK = String.raw`[a-zA-Z][a-zA-Z\d+.-]*:\/\/\S*[^\s.,;:!?)"'’”]|(?<![\p{L}\p{N}])(?:(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?:[/?#:]\S*[^\s.,;:!?)"'’”])?|@\w+)`;

// Dates and amounts can have as many digits as a phone number, so each pattern
// matches them too and its callers keep them.
const EMAIL_OR_PHONE = new RegExp(`${EMAIL}|${KEPT}|${PHONE}`, "gu");
const CONTACT_OR_LINK = new RegExp(`${EMAIL}|${LINK}|${KEPT}|${PHONE}`, "gu");

const removeMatches = (text: string, pattern: RegExp): string =>
  text.replace(pattern, (...match) => match.at(-1).kept ?? "[removed]");

export const removeContactDetails = (text: string): string =>
  isTimestamp(text) ? text : removeMatches(text, EMAIL_OR_PHONE);

export const listStrings = (value: unknown): string[] => {
  if (typeof value === "string") return [value];
  return typeof value === "object" && value !== null
    ? Object.values(value).flatMap(listStrings)
    : [];
};

const NUMBER_WORD =
  "(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|(?:dozen|hundred|thousand|million|billion)s?)(?![\\p{L}\\p{N}])";
const NUMBER = new RegExp(
  String.raw`${DATE}|(?:(?:\p{Sc} ?)?\d+(?:[.,:]\d+)*\+?(?: ?%|\p{Sc}|[kmb]\b)?|(?<![\p{L}\p{N}])${NUMBER_WORD})(?:[ -]${NUMBER_WORD})*`,
  "giu",
);
const WHOLE_DATE = new RegExp(`^${DATE}$`, "u");
const YEAR_OR_TIME = new RegExp(String.raw`^(?:${YEAR}|\d{1,2}:\d\d)$`);
const MONEY = /\p{Sc}/u;
const CAPITALIZED_RUN =
  /(?<![\p{L}\p{N}])\p{Ll}*\p{Lu}[\p{L}\p{N}'’&-]*(?: +(?:(?:&|of|of the) +)?\p{Lu}[\p{L}\p{N}'’&-]*)*/gu;
const SENTENCE_START = new RegExp(
  String.raw`(?:^|[!?:]|[.\n](?<!${NAME_LEAD}\.\s*))[\s"'“”‘’(*•-]*$`,
  "u",
);
const SENTENCE_OPENER =
  /^(?:an?|and|are|as|asked|at|because|both|but|called|can|could|did|do|does|for|from|had|has|have|hello|hi|how|if|in|is|may|met|might|on|our|should|since|so|thanks|that|the|these|this|to|uses|using|wants|was|we|were|what|when|where|which|while|who|why|will|with|would|you|your)$/i;
const INNER_CAPITAL = /.\p{Lu}/u;
const FIRST_PERSON = /^I(?:['’]\p{Ll}+)?$/u;

// A claim without a key is too ambiguous to check, so it is never verified.
type Claim = { text: string; key?: string };

const normalizeName = (name: string): string =>
  (
    name
      .replace(/['’]s$/, "")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).join(" ");

const toNumberKey = (
  number: string,
  textBefore: string,
  textAfter: string,
): string | undefined => {
  const value = number.replace(/[, ]/g, "").toLowerCase();
  if (WHOLE_DATE.test(number)) return value;
  const unit = readUnit(textBefore, textAfter, MONEY.test(number));
  if (unit === undefined) return YEAR_OR_TIME.test(number) ? value : undefined;
  return `${value} ${unit}`;
};

const listNumberClaims = (text: string): Claim[] =>
  [...text.matchAll(NUMBER)].map(({ 0: number, index }) => ({
    text: number,
    key: toNumberKey(
      number,
      text.slice(0, index),
      text.slice(index + number.length),
    ),
  }));

const listNameClaims = (
  text: string,
): (Claim & { isOrdinaryWord: boolean })[] =>
  [...text.matchAll(CAPITALIZED_RUN)].map(({ 0: run, index }) => {
    const words = run.split(/ +/).filter((word) => !FIRST_PERSON.test(word));
    const isSentenceStart = SENTENCE_START.test(text.slice(0, index));
    const hasOpener =
      isSentenceStart && words.length > 1 && SENTENCE_OPENER.test(words[0]);
    const name = hasOpener ? words.slice(1) : words;
    return {
      text: run,
      key: normalizeName(name.join(" ")),
      isOrdinaryWord:
        words.length === 0 ||
        (isSentenceStart &&
          words.length === 1 &&
          !INNER_CAPITAL.test(words[0])),
    };
  });

const listContactClaims = (text: string): Claim[] =>
  [...text.matchAll(CONTACT_OR_LINK)]
    .filter(({ groups }) => !groups?.kept)
    .map(([contact]) => ({ text: contact, key: contact.toLowerCase() }));

const isHeld = ({ key }: Claim, known: Set<string>): boolean =>
  key !== undefined && known.has(key);

const withoutContacts = (text: string): string =>
  removeMatches(text, CONTACT_OR_LINK);

// What the model was sent, except that a timestamp is evidence for its date only.
const toEvidence = (text: string): string =>
  isTimestamp(text)
    ? text.slice(0, ISO_DATE_LENGTH)
    : removeContactDetails(text);

const toKeys = (claims: Claim[]): Set<string> =>
  new Set(claims.flatMap(({ key }) => key ?? []));

export const findUnverified = (output: unknown, data: unknown): string[] => {
  const evidence = listStrings(data).map(toEvidence);
  const evidenceText = evidence.map(withoutContacts);
  const knownContacts = toKeys(evidence.flatMap(listContactClaims));
  const knownNumbers = toKeys(evidenceText.flatMap(listNumberClaims));
  const knownNames = new Set([
    ...toKeys(evidenceText.flatMap(listNameClaims)),
    ...evidenceText.map(normalizeName),
  ]);

  const unverified = listStrings(output).flatMap((text) => {
    const remaining = withoutContacts(text);
    return [
      ...listContactClaims(text).filter(
        (claim) => !isHeld(claim, knownContacts),
      ),
      ...listNumberClaims(remaining).filter(
        (claim) => !isHeld(claim, knownNumbers),
      ),
      ...listNameClaims(remaining).filter(
        (claim) => !claim.isOrdinaryWord && !isHeld(claim, knownNames),
      ),
    ];
  });
  return [...new Set(unverified.map(({ text }) => text))];
};
