// Titles, initials and "e.g." can lead into a name, so their period ends nothing.
export const NAME_LEAD = String.raw`(?<![\p{L}\p{N}.])(?:[Dd]rs?|DRS?|[Mm]rs?|MRS?|[Mm]s|[Mm]x|[Pp]rof|[Rr]ev|[Hh]on|St|\p{Lu}|[Ee]\.g|[Ii]\.e)`;
const ABBREVIATION = String.raw`(?:${NAME_LEAD}|(?<![\p{L}\p{N}])(?:Assn|Co|Corp|Dept|Inc|Jr|Ltd|Sr|[Aa]pprox|[Ee]st|[Ee]tc|[Vv]s)|\.\p{Lu})`;
const SENTENCE_END = new RegExp(
  String.raw`[!?]|(?:\.(?!\S)(?<!${ABBREVIATION}\.)|\n(?<!${NAME_LEAD}\.\s*))(?!\s*\p{Ll})`,
  "u",
);
const HYPHENATED = /^(?:-\p{L}+)+/u;
const TOKEN = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*|[/.,;:()&—–]|-(?=\s)/gu;
const PUNCTUATION = /^[.,;:()&—–-]$/;
const RATE = /^(?:an?|per|each|every|\/)$/;
const STRICT_RATE = /^(?:per|each|every|\/)$/;
const CLAUSE =
  /^(?:already|also|am|are|as|ask|asked|asks|be|because|been|but|can|could|did|do|does|had|has|have|he|how|i|if|is|joined|may|might|must|need|needs|now|she|should|since|so|than|then|they|today|until|use|used|uses|want|wants|was|we|were|what|when|where|while|who|why|will|would|you)$/;
const CONNECTOR =
  /^(?:about|across|after|all|and|at|before|between|by|during|for|from|her|his|in|into|it|its|my|on|or|our|over|plus|that|the|their|them|these|this|those|through|to|under|via|which|with|within|without|your)$/;
const CONDITION =
  /^(?:assuming|if|long|once|only|provided|providing|that|unless|until|when|whenever|where|which|while|who|whom|whose)$/;
const REPORTING = /^(?:that|which)$/;
const RATE_TIMING = /^(?:after|before|during|plus|starting)$/;
const RATE_TERMS = /^(?:occasionally|often|sometimes|under|usually|with)$/;
const LIMIT_BEFORE =
  /\b(?:above|at least|at most|below|(?:fewer|less|more) than|over|up to)\s*$/i;
const ENDS_UNIT =
  /^(?:except|excluding|if|never|no|not|once|unless|until|when|whenever|while|who|without)$/;
const NEGATION =
  /^(?:barely|cannot|except|excluding|hardly|instead|neither|never|no|nobody|none|nor|not|nothing|rarely|rather|seldom|stop|stopped|without|\p{L}+n['’]t)$/u;
const NEW_CLAUSE = /[;:–—]|\bbut\b/iu;
const SUBJECT = /^(?:he|i|she|they|we|you)$/;
const OWNER = /^(?:her|his|my|our|their|your)$/;
const NAMES_UNIT =
  /^(?:hour|day|week|month|quarter|year|[ap]m|people|staff)$|[^siu'’]s$/;
const PERIOD = /^(?:hour|day|week|month|quarter|year)s?$/;
const NEW_STATEMENT = /^(?:,|and|so)$/;
const STATEMENT_START =
  /^(?:asked|asks|has|have|i|need|needs|use|used|uses|want|wants|we)$/;
const CHANGES_RATE =
  /^(?:because|credit|discount|free|it|refund|since|waive)(?:s|d|ed)?$/;
const AUXILIARY = /^(?:did|do|does)$/;
const FILLER =
  /\bas (?:(?:he|i|she|they|we|you) )?(?:agreed|discussed|mentioned|noted|promised)\b|\b(?:already|currently|now|today)\b/gi;
const NAMES_NOTHING =
  /\b(?:per|for|by|on|across) (?:it|them)\b|\b(?:per|for|by|on|across)(?: (?:per|that|the|their|these|this|those))*$/;
const COUNT_QUALIFIER = /\b(?:per|for an?)\b.*/;
const RATE_QUALIFIER = /\b(?:per|for|by|on|across)\b.*/;
const QUALIFIER_BEFORE =
  /\b(?:each|every|per)\b(?! (?:one )?of\b).*|\b(?:(?:hour|dai|week|month|quarter|year)ly|annual) \p{L}+ (?:at|is|of|was) *$|^\W*for\b[^,]*,.*/isu;
const RATE_QUALIFIER_BEFORE =
  /^\W*(?:as|at|because|by|from|in|next|on|since|this|through)\b[^,]*,.*/isu;

const isBreak = (token: string): boolean =>
  [PUNCTUATION, CLAUSE, CONNECTOR].some((pattern) => pattern.test(token));

const toTokens = (text: string): string[] =>
  text.toLowerCase().replace(FILLER, "").match(TOKEN) ?? [];

const toSingular = (word: string): string => word.replace(/(?<!s)s$/, "");

const toThirdPerson = (tokens: string[]): string =>
  tokens
    .filter((token) => !PUNCTUATION.test(token) && !AUXILIARY.test(token))
    .map((token) => {
      if (/n['’]t$/.test(token)) return "not";
      if (SUBJECT.test(token)) return "they";
      if (OWNER.test(token)) return "their";
      return STRICT_RATE.test(token) ? "per" : toSingular(token);
    })
    .join(" ");

const readFrom = (
  tokens: string[],
  isStart: (token: string) => boolean,
): string => {
  const start = tokens.findIndex(isStart);
  return start === -1 ? "" : toThirdPerson(tokens.slice(start));
};

const isCondition = (token: string): boolean =>
  CONDITION.test(token) && !REPORTING.test(token);

/**
 * Reads what a count is for from the text after its unit, so " for each site,
 * as agreed" gives "per site". Returns undefined when the qualifier names
 * nothing, as in "for it".
 */
const readQualifier = (
  tokens: string[],
  isPeriod: boolean,
): string | undefined => {
  const clause = tokens.findIndex((token) => CLAUSE.test(token));
  const phrase = tokens
    .slice(0, clause === -1 ? undefined : clause)
    .filter((word) => !PUNCTUATION.test(word))
    .map((word) => (STRICT_RATE.test(word) ? "per" : toSingular(word)))
    .join(" ");
  const match = (isPeriod ? RATE_QUALIFIER : COUNT_QUALIFIER).exec(phrase);
  if (!match) return "";

  const [qualifier] = match;
  const isEmpty = qualifier
    .split(" ")
    .every((word) => RATE.test(word) || isBreak(word));
  return isEmpty ? undefined : qualifier.replace(/^for (?:per|an?)\b/, "per");
};

/**
 * Reads a whole rate, such as "per month per provider with onboarding". Any word
 * after a rate can change it, so only a new statement that says nothing about
 * the rate is left out, such as ", and they use Acme". Returns undefined when
 * the rate is for something unnamed, as in "for it".
 */
const readRate = (tokens: string[]): string | undefined => {
  const changesRate = (token: string): boolean =>
    [CHANGES_RATE, CONDITION, NEGATION, RATE_TERMS, RATE_TIMING].some(
      (pattern) => pattern.test(token),
    ) || STRICT_RATE.test(token);
  const end = tokens.findIndex(
    (token, index) =>
      NEW_STATEMENT.test(token) &&
      STATEMENT_START.test(tokens[index + 1] ?? "") &&
      !tokens.slice(index).some(changesRate),
  );
  const rate = toThirdPerson(
    tokens
      .slice(0, end === -1 ? undefined : end)
      .map((token) => (RATE.test(token) ? "per" : token)),
  ).replace(/\bfor per\b/g, "per");
  return NAMES_NOTHING.test(rate) ? undefined : rate;
};

/**
 * Reads the negation, condition and other terms before a number. Each keeps its
 * own words up to the number, so "with no setup fee, you pay" differs from "you
 * do not pay".
 */
const readTermsBefore = (textBefore: string, isRate: boolean): string[] => {
  const text = isRate ? textBefore.trimEnd() : textBefore;
  const before = text.split(SENTENCE_END).at(-1) ?? "";
  const clause = before.split(NEW_CLAUSE).at(-1) ?? "";
  const qualifier = QUALIFIER_BEFORE.exec(before)?.[0] ?? "";
  const negation = readFrom(
    toTokens(clause),
    (token) => NEGATION.test(token) || (isRate && RATE_TERMS.test(token)),
  );
  if (!isRate) return [negation, toThirdPerson(toTokens(qualifier))];

  const withoutFiller = before.replace(FILLER, "");
  const rateQualifier = RATE_QUALIFIER_BEFORE.exec(withoutFiller)?.[0] ?? "";
  return [
    negation,
    readFrom(
      toTokens(before),
      (token) => isCondition(token) || RATE_TIMING.test(token),
    ),
    toThirdPerson(toTokens(qualifier)),
    toThirdPerson(toTokens(rateQualifier)),
    toThirdPerson(toTokens(LIMIT_BEFORE.exec(before)?.[0] ?? "")),
  ];
};

/**
 * Reads what a number counts from the text around it, so "30 new and busy sites
 * in Texas" gives "new busy site" and "$500 each month" gives "per month".
 * An adjective alone is not a unit, so a break ends the phrase only after a
 * plural or a period. A condition or negation is part of the unit, and so is
 * everything else said about a rate, so the unit differs when one changes.
 * Returns undefined when the text names no clear unit.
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
    (token, index) =>
      ENDS_UNIT.test(token) ||
      (isBreak(token) && NAMES_UNIT.test(tokens[index - 1])),
  );
  const end = breakIndex === -1 ? tokens.length : breakIndex;
  const words = tokens.slice(0, end).filter((token) => !isBreak(token));
  const last = words.at(-1);
  if (last === undefined || last === "per" || last === "of") return undefined;

  const rest = hyphenated
    ? toTokens(sentence.slice(hyphenated.length))
    : toTokens(sentence).slice(end);
  const isPeriod = PERIOD.test(last);
  const termsBefore = readTermsBefore(textBefore, isMoney || isPeriod);
  if (isMoney || words.includes("per")) {
    const rate = readRate([...tokens.slice(0, end), ...rest]);
    return rate && [...termsBefore, rate].filter(Boolean).join(" ");
  }

  const qualifier = readQualifier(rest, isPeriod);
  if (qualifier === undefined) return undefined;
  const termsAfter = readFrom(
    rest,
    (token) =>
      CONDITION.test(token) ||
      NEGATION.test(token) ||
      (isPeriod && RATE_TIMING.test(token)),
  );
  return [
    ...termsBefore,
    words.map(toSingular).join(" "),
    qualifier,
    termsAfter,
  ]
    .filter(Boolean)
    .join(" ");
};
