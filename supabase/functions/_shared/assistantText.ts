import { z } from "../_vendor/esm/zod.js";
import { readUnit } from "./assistantUnit.ts";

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
const GAP_CHAR = String.raw`[\s./()+·•\p{Pd}\p{Cf}]`;
const LINE_OR_SENTENCE_END = String.raw`(?:[\r\n]|\.[\s)])`;
const BREAK = String.raw`(?=${GAP_CHAR}{0,7}${LINE_OR_SENTENCE_END})${GAP_CHAR}{1,8}`;
const GAP = String.raw`(?:(?!${LINE_OR_SENTENCE_END}|\(\d+ \p{L})${GAP_CHAR}){1,4}(?!${FULL_DATE})`;
const AFTER_PHONE = String.raw`(?:after|at|before|between|during|ext|from|if|on|or|today|tomorrow|until|when|x)(?!\p{L})`;
const NEXT_FACT = String.raw`(?:${DATE}|\d{1,2}:\d\d|\d{1,3},\d{3}|[1-9]\d?(?:%|\+?[\s-]+(?!${AFTER_PHONE})\p{L}))`;
const ANY_GAP = String.raw`(?:${GAP}|${BREAK}(?!${NEXT_FACT}))?`;
const digits = (count: number): string =>
  String.raw`\p{Nd}(?:${ANY_GAP}\p{Nd}){${count - 1}}`;
// The CRM accepts any phone number of 7 to 20 digits. Longer runs go too.
// Until a number has the digits its prefix calls for, a sentence or line end
// does not stop it, unless a date, time or count follows. After that, the break
// ends a number written in a complete shape. Any other number runs on when what
// follows can be more of it, so when it is unclear, the digits are removed.
const COUNTRY_PHONE = String.raw`\(?\+\(?(?!1)${digits(10)}`;
const TRUNK_PHONE = String.raw`\(?(?=0)(?!\d{4}(?:${GAP})?\d{4}${BREAK})${digits(9)}`;
const COMPLETE_PHONE = [
  String.raw`(?:${COUNTRY_PHONE}|${TRUNK_PHONE})(?:${GAP})?\p{Nd}`,
  String.raw`[+(]{0,2}1${ANY_GAP}\p{Nd}{3}${ANY_GAP}\p{Nd}{3}${ANY_GAP}\p{Nd}{4}(?!\p{Nd})`,
  String.raw`\(?[1-9](?:(?:${GAP})?\p{Nd}){8}`,
  String.raw`\(?[2-9]\d\d${ANY_GAP}(?:\d{3}${ANY_GAP})?\d{4}(?!\p{Nd})`,
  String.raw`(?:0800|[1-9]\d{3})${ANY_GAP}\d{4}(?!\p{Nd})`,
].join("|");
const OPEN_PHONE = [
  COUNTRY_PHONE,
  TRUNK_PHONE,
  String.raw`[+(]{0,2}${digits(7)}`,
].join("|");
const MORE_PHONE = String.raw`(?:0\d\d|(?!${YEAR})\d{3,4}(?=\s+${AFTER_PHONE}|\s*(?:$|[.;!?)](?!\d))))`;
const PHONE = String.raw`(?:(?:${COMPLETE_PHONE})(?:(?:${GAP})?\p{Nd})*|(?:${OPEN_PHONE})(?:(?:${GAP}|${BREAK}(?=${MORE_PHONE}))?\p{Nd})*)`;
// Two years in a row have as many digits as a phone number.
const CLOSING_YEAR = String.raw`(?<!\d)${YEAR}(?:${BREAK}${YEAR})+(?!${ANY_GAP}\d)|(?<=\b(?:in|since) )${YEAR}(?=${BREAK})`;
const KEPT = `(?<kept>${DATE}|${AMOUNT}|${CLOSING_YEAR})`;
const LINK = String.raw`[a-z][a-z\d+.-]*:\/\/\S*[^\s.,;:!?)"'’”]|(?<![\p{L}\p{N}])(?:(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?:[/?#:]\S*[^\s.,;:!?)"'’”])?|@\w+)`;

// Dates and amounts can have as many digits as a phone number, so each pattern
// matches them too and its callers keep them.
const EMAIL_OR_PHONE = new RegExp(`${EMAIL}|${KEPT}|${PHONE}`, "giu");
const CONTACT_OR_LINK = new RegExp(`${EMAIL}|${LINK}|${KEPT}|${PHONE}`, "giu");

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
const SENTENCE_START = /(?:^|[.!?:\n])[\s"'“”‘’(*•-]*$/u;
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
