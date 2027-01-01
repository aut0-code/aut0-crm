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
const SEPARATOR = String.raw`[\s\p{Cf}./()+·•\p{Pd}]+`;
const DIGIT_RUN = String.raw`(?!\({1,2}(?:${DATE}|${AMOUNT}))[+(]{0,2}\p{Nd}+(?:${SEPARATOR}\p{Nd}+)*`;
const LINK = String.raw`[a-zA-Z][a-zA-Z\d+.-]*:\/\/\S*[^\s.,;:!?)"'’”]|(?<![\p{L}\p{N}])(?:(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?:[/?#:]\S*[^\s.,;:!?)"'’”])?|@\w+)`;

const KEPT_OR_RUN = `(?<kept>${DATE}|${AMOUNT})|(?<run>${DIGIT_RUN})`;
const EMAIL_OR_PHONE = new RegExp(`${EMAIL}|${KEPT_OR_RUN}`, "gu");
const CONTACT_OR_LINK = new RegExp(`${EMAIL}|${LINK}|${KEPT_OR_RUN}`, "gu");

const MIN_PHONE_DIGITS = 7;
const MAX_NORTH_AMERICAN_DIGITS = 11;
const MAX_COUNT_DIGITS = 3;
const NORTH_AMERICAN =
  /^(?:(?:\+?1 )?[2-9]\d\d [2-9]\d\d \d{4}|(?:\+?1 ?)?[2-9]\d\d[2-9]\d{6}|[2-9]\d\d ?\d{4})$/;
const SENTENCE_END = /\.[\s\p{Cf})]/u;
const JOIN = new RegExp(
  String.raw`(?<=\p{Nd})(${SEPARATOR})(?=(\p{Nd}+))`,
  "gu",
);
const STARTS_WITH_DATE = new RegExp(`^${DATE}`, "u");
const TRAILING_THOUSANDS = new RegExp(
  String.raw`(?<!\p{Nd}{4})(?:,\d{3})+(?!,?\p{Nd}|${SEPARATOR}\p{Nd}{4})`,
  "uy",
);

type Span = { start: number; end: number };

const countDigits = (text: string): number =>
  text.replace(/\P{Nd}/gu, "").length;

const isNorthAmerican = (phone: string): boolean =>
  NORTH_AMERICAN.test(
    phone.replace(/(?<=\p{Nd})\P{Nd}+/gu, " ").replaceAll("(", ""),
  );

// Only North American numbers have a fixed length. Digits that follow any other
// phone number may still be part of it.
const splitRun = (run: string): { length: number; next: number } => {
  for (const { index, 1: separator, 2: group } of run.matchAll(JOIN)) {
    const head = run.slice(0, index);
    const digitCount = countDigits(head);
    if (digitCount > MAX_NORTH_AMERICAN_DIGITS) break;
    const isBeforeDate = STARTS_WITH_DATE.test(
      run.slice(index + separator.length),
    );
    const isWholePhone =
      SENTENCE_END.test(separator) &&
      !SENTENCE_END.test(head) &&
      (isBeforeDate || group.length <= MAX_COUNT_DIGITS) &&
      isNorthAmerican(head);
    const isShortNumber =
      isBeforeDate &&
      digitCount < MIN_PHONE_DIGITS &&
      /\s/.test(separator) &&
      !/^(?:[+(]|0\d\d)/.test(head);
    if (isWholePhone || isShortNumber) {
      const opening = separator.match(/[+(]{0,2}$/)?.[0] ?? "";
      return {
        length: index,
        next: index + separator.length - opening.length,
      };
    }
  }
  return { length: run.length, next: run.length };
};

const skipTrailingThousands = (text: string, start: number): number => {
  TRAILING_THOUSANDS.lastIndex = start;
  return start + (TRAILING_THOUSANDS.exec(text)?.[0].length ?? 0);
};

const findContacts = (text: string, pattern: RegExp): Span[] => {
  const contacts: Span[] = [];
  let from = 0;
  for (;;) {
    pattern.lastIndex = from;
    const match = pattern.exec(text);
    if (!match) return contacts;
    const { 0: matched, index, groups } = match;
    from = index + matched.length;
    if (groups?.kept) continue;
    if (!groups?.run) {
      contacts.push({ start: index, end: from });
      continue;
    }
    const { length, next } = splitRun(matched);
    const phone = matched.slice(0, length);
    from = index + next;
    if (countDigits(phone) < MIN_PHONE_DIGITS) continue;
    const isWholeRun = length === matched.length;
    if (isWholeRun) from = skipTrailingThousands(text, from);
    const hasUnclosedParen = phone.startsWith("(") && !phone.includes(")");
    contacts.push({
      start: hasUnclosedParen ? index + 1 : index,
      end: isWholeRun ? from : index + length,
    });
  }
};

const removeContacts = (text: string, pattern: RegExp): string => {
  const contacts = findContacts(text, pattern);
  return [0, ...contacts.map(({ end }) => end)]
    .map((start, position) => text.slice(start, contacts[position]?.start))
    .join("[removed]");
};

export const removeContactDetails = (text: string): string =>
  isTimestamp(text) ? text : removeContacts(text, EMAIL_OR_PHONE);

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
  findContacts(text, CONTACT_OR_LINK).map(({ start, end }) => {
    const contact = text.slice(start, end);
    return { text: contact, key: contact.toLowerCase() };
  });

const isHeld = ({ key }: Claim, known: Set<string>): boolean =>
  key !== undefined && known.has(key);

const withoutContacts = (text: string): string =>
  removeContacts(text, CONTACT_OR_LINK);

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
