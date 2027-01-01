const SENTENCE_END = /[!?]|(?:\.(?!\S)|\n)(?!\s*\p{Ll})/u;
const HYPHENATED = /^(?:-\p{L}+)+/u;
const TOKEN = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*|[/.,;:()&—–]|-(?=\s)/gu;
const PUNCTUATION = /^[.,;:()&—–-]$/;
const RATE = /^(?:an?|per|each|every|\/)$/;
const STRICT_RATE = /^(?:per|each|every|\/)$/;
const CLAUSE =
  /^(?:already|also|am|are|as|ask|asked|asks|be|because|been|but|can|could|did|do|does|had|has|have|he|how|i|if|is|may|might|must|need|needs|now|she|should|since|so|than|then|they|today|until|use|used|uses|want|wants|was|we|were|what|when|where|while|who|why|will|would|you)$/;
const CONNECTOR =
  /^(?:about|across|after|all|and|at|before|between|by|during|for|from|her|his|in|into|it|its|my|on|or|our|over|plus|that|the|their|them|these|this|those|through|to|under|via|which|with|within|without|your)$/;
const NAMES_UNIT =
  /^(?:hour|day|week|month|quarter|year|[ap]m|people|staff)$|[^siu'’]s$/;
const PERIOD = /^(?:hour|day|week|month|quarter|year)s?$/;
const COUNT_QUALIFIER = /\b(?:per|for an?)\b.*/;
const PERIOD_QUALIFIER = /\b(?:per|for|by|on|across)\b.*/;
const QUALIFIER_BEFORE =
  /\b(?:each|every|per)\b(?! (?:one )?of\b).*|\b(?:(?:hour|dai|week|month|quarter|year)ly|annual) \p{L}+ (?:at|is|of|was) *$|^\W*for\b[^,]*,.*/isu;

const isBreak = (token: string): boolean =>
  [PUNCTUATION, CLAUSE, CONNECTOR].some((pattern) => pattern.test(token));

const toTokens = (text: string): string[] =>
  text.toLowerCase().match(TOKEN) ?? [];

const toSingular = (word: string): string => word.replace(/s$/, "");

/**
 * Reads what a rate is charged or counted per from the text after its unit, so
 * " for each site, as agreed" gives "per site". It keeps every word up to the
 * next clause, because any of them can change the rate. Returns undefined when
 * the qualifier names nothing, as in "for it".
 */
const readQualifier = (
  tokens: string[],
  isPeriod: boolean,
): string | undefined => {
  const toPhrase = (words: string[]): string =>
    words
      .filter((word) => !PUNCTUATION.test(word))
      .map((word) => (STRICT_RATE.test(word) ? "per" : toSingular(word)))
      .join(" ");
  const clause = tokens.findIndex((token) => CLAUSE.test(token));
  const phrase = toPhrase(tokens.slice(0, clause === -1 ? undefined : clause));
  const match = isPeriod
    ? (PERIOD_QUALIFIER.exec(phrase) ?? /\bper\b.*/.exec(toPhrase(tokens)))
    : COUNT_QUALIFIER.exec(phrase);
  if (!match) return "";

  const [qualifier] = match;
  const isEmpty = qualifier
    .split(" ")
    .every((word) => RATE.test(word) || isBreak(word));
  return isEmpty ? undefined : qualifier.replace(/^for (?:per|an?)\b/, "per");
};

/**
 * Reads what a number counts from the text around it, so "30 new and busy sites
 * in Texas" gives "new busy site" and "$500 each month" gives "per month".
 * An adjective alone is not a unit, so a break ends the phrase only after a
 * plural or a period. Returns undefined when the text names no clear unit.
 */
export const readUnit = (
  textBefore: string,
  textAfter: string,
  isMoney: boolean,
): string | undefined => {
  const [sentence] = textAfter.split(SENTENCE_END, 1);
  const hyphenated = HYPHENATED.exec(sentence)?.[0];
  const phrase = hyphenated?.slice(1).replaceAll("-", " ") ?? sentence;
  const tokens = toTokens(phrase).map((token) =>
    RATE.test(token) ? "per" : token,
  );
  const [first = ""] = tokens;
  if (isBreak(first) || (isMoney && first !== "per")) return undefined;

  const breakIndex = tokens.findIndex(
    (token, index) => isBreak(token) && NAMES_UNIT.test(tokens[index - 1]),
  );
  const end = breakIndex === -1 ? tokens.length : breakIndex;
  const words = tokens.slice(0, end).filter((token) => !isBreak(token));
  const last = words.at(-1);
  if (last === undefined || last === "per" || last === "of") return undefined;

  const textAfterUnit = hyphenated
    ? toTokens(sentence.slice(hyphenated.length))
    : toTokens(sentence).slice(end);
  const qualifier = readQualifier(textAfterUnit, PERIOD.test(last));
  if (qualifier === undefined) return undefined;

  const before = textBefore.split(SENTENCE_END).at(-1) ?? "";
  const qualifierBefore = QUALIFIER_BEFORE.exec(before)?.[0] ?? "";
  return [
    toTokens(qualifierBefore).join(" "),
    words.map(toSingular).join(" "),
    qualifier,
  ]
    .filter(Boolean)
    .join(" ");
};
