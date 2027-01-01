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
  [word, word[0].toUpperCase() + word.slice(1)].join("|");
// Words that can follow a phone number, so they do not make it a count.
const AFTER_PHONE = `(?:${String.raw`
  a about after afternoons? ahead always and answers any anytime as asap ask
  at because before between business\shours but by cell cheers connects
  daily days direct does during evenings? ext extension fax first for fridays?
  from gets goes handles has he helps her his home hours:?\s\d i if in is it
  its just later line main mobile mondays? mornings? my nights? no now
  number office on only or our picks please press questions\? re reaches
  regarding rings saturdays? she since so speaks sundays? takes thanks? that the
  then they this thursdays? to today tomorrow tonight tuesdays? until was we
  wednesdays? weekdays? weekends? when whenever while with works? x yes you
  your
`
  .trim()
  .split(/\s+/)
  .map(anyCase)
  .join("|")})(?!\\p{L})`;
const NOT_AFTER_PHONE = String.raw`(?!${AFTER_PHONE})\p{L}`;
const COUNTED = String.raw`(?:(?:${NOT_AFTER_PHONE}[\p{L}'’-]*,? (?:and )?){0,3}(?!${AFTER_PHONE}|\p{Lu}\p{Ll})(?:\p{L}+(?<=[^siu]s)|people|staff)|of|on staff|are|have|were|asked|joined|left|replied)(?!\p{L})`;
// A number that says what it counts, so it does not continue a phone number.
const COUNT = String.raw`[1-9]\d{0,5}(?:\.\d{1,2})?(?:[-–][1-9]\d{0,5})?(?:\+?\s+${COUNTED}|\+?-?(?<!\d{4}\+?-?)${NOT_AFTER_PHONE}|\+? ?%)|[1-9]\s+${NOT_AFTER_PHONE}`;
const NEXT_FACT = String.raw`(?:${DATE}|\d{1,2}:\d\d|\d{1,3},\d{3}|${COUNT})`;
// A bracket, a long dash or a spaced separator sets the next words apart.
const ASIDE = String.raw`(?=${GAP_CHAR}{0,7}(?:[()—―]|${SPACE}[/+·•\p{Pd}]|[/+·•\p{Pd}]${SPACE}))${GAP_CHAR}{1,8}`;
const GAP = String.raw`(?!${ASIDE}${DATE})(?:(?!${LINE_OR_SENTENCE_END}|\((?:${NEXT_FACT}|[1-9]\d{0,2} \p{L}))${GAP_CHAR}){1,4}(?!${FULL_DATE})`;
const ANY_GAP = String.raw`(?:${GAP}|${BREAK}(?!${NEXT_FACT}))?`;
const digits = (count: number): string =>
  String.raw`\p{Nd}(?:${ANY_GAP}\p{Nd}){${count - 1}}`;
const YEAR_START = String.raw`${YEAR}\s+(?:had|has|is|was|will)(?!\p{L})`;
// What ends a number that already has enough digits to be a phone number. A dash
// that also splits the digits before it is part of the number.
const NEW_FACT = String.raw`(?:(?<!(?:${SPACE}[/+·•\p{Pd}]${SPACE}|[—―])\d{1,6})${ASIDE}(?:${NEXT_FACT}|${YEAR_START}|[1-9]\d{0,5}\s+(?!${AFTER_PHONE})\p{Ll})|${SPACES}${DATE})`;
const MORE_DIGITS = String.raw`(?!${NEW_FACT})(?:${GAP})?\p{Nd}`;
// The CRM accepts any phone number of 7 to 20 digits. Longer runs go too.
// A sentence or line end stops a number written in a complete shape. It does not
// stop any other number, unless a date, time or count follows, so when it is
// unclear, the digits are removed.
const COUNTRY_PHONE = String.raw`\(?\+\(?(?!1)${digits(10)}`;
const TRUNK_PHONE = String.raw`\(?(?=0)(?!\d{4}(?:${GAP})?\d{4}${BREAK}|0800(?:${GAP})?\d{4}${NEW_FACT})${digits(9)}`;
const COMPLETE_PHONE = [
  String.raw`(?:${COUNTRY_PHONE}|${TRUNK_PHONE})${MORE_DIGITS}`,
  String.raw`[+(]{0,2}1${ANY_GAP}\p{Nd}{3}${ANY_GAP}\p{Nd}{3}${ANY_GAP}\p{Nd}{4}(?!\p{Nd})`,
  String.raw`\(?[1-9](?:(?:${GAP})?\p{Nd}){6}(?:${MORE_DIGITS}){2}`,
  String.raw`\(?[2-9]\d\d${ANY_GAP}(?:\d{3}${ANY_GAP})?\d{4}(?!\p{Nd})`,
  String.raw`(?:0800|[1-9]\d{3})${ANY_GAP}\d{4}(?!\p{Nd})`,
].join("|");
const OPEN_PHONE = [
  COUNTRY_PHONE,
  TRUNK_PHONE,
  String.raw`[+(]{0,2}${digits(7)}`,
].join("|");
const PHONE_CUE = String.raw`(?<![\p{L}\p{N}])(?:[Cc]alls?|[Cc]ell|[Cc]ontact|[Dd]ial|[Dd]irect|[Ff]ax|[Ll]ine|[Mm]obile|[Nn]umber|[Oo]ffice|[Pp]hone|[Rr]each|[Rr]ing|[Tt]el|[Tt]elephone|[Tt]ext|[Ww]hats[Aa]pp)(?!\p{L})(?:${SPACES}|[^\s\p{Cf}\d.!?]){0,40}`;
// After such a word, a break inside a phone number is part of it, even when the
// last digits read as a count.
const SPLIT = String.raw`\)?(?:${GAP}|${BREAK})(?!${DATE})`;
const CUED_PHONE = String.raw`(?<=${PHONE_CUE})(?:(?:(?:1${SPLIT})?[2-9]\d\d(?:${SPLIT}\d{3})?|0[1-9]\d{1,2}${SPLIT}\d{3,4}|1[3-9]\d${SPLIT}\d{4}|[1-9]\d{3})${SPLIT}\d{4}|[2-9]\d\d${SPLIT}\d\d${SPLIT}\d\d|[6-9]\d{4}${SPLIT}\d{5})(?!\d)`;
// Two years in a row have as many digits as a phone number.
const CLOSING_YEAR = String.raw`(?<!\d)${YEAR}(?:${BREAK}${YEAR})+(?!${ANY_GAP}\d)|(?<=\b(?:[Ii]n|[Ss]ince) )${YEAR}(?=${BREAK})`;
// No phone number is grouped as four to six digits, then up to three, so these
// are two numbers unless the text before them speaks of a phone. A year that
// starts a sentence is its own number too.
const LONE_NUMBER = String.raw`(?<!\d${GAP_CHAR}{0,8}|[+(]|${PHONE_CUE})[1-9]\d{3,5}(?=${BREAK}(?:[1-9]\d{0,2}(?!${ANY_GAP}\d)|${YEAR_START})|${ASIDE}(?!\d{4})${NEXT_FACT})`;
const KEPT = `(?<kept>${DATE}|${AMOUNT}|${CLOSING_YEAR}|${LONE_NUMBER})`;
const PHONE = String.raw`(?!\({1,2}(?:${DATE}|${CLOSING_YEAR}))(?:(?:${CUED_PHONE}|${COMPLETE_PHONE})(?:${MORE_DIGITS})*|(?:${OPEN_PHONE})(?:(?!${NEW_FACT})${ANY_GAP}\p{Nd})*)`;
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
