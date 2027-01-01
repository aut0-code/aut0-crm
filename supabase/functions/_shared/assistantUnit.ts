const SENTENCE_END = /[!?\n]|\.(?!\S|\s+\p{Ll})/u;
const HYPHENATED = /^(?:-\p{L}+)+/u;
const TOKEN = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*|[/.,;:()&—–]|-(?=\s)/gu;
const RATE = /^(?:an?|per|each|every|\/)$/;
const BREAK =
  /^(?:[.,;:()&—–-]|about|across|after|all|also|already|am|and|are|as|ask|asked|asks|at|be|because|been|before|between|but|by|can|could|did|do|does|during|for|from|had|has|have|he|her|his|how|i|if|in|into|is|it|its|may|might|must|my|need|needs|now|on|or|our|over|plus|she|should|since|so|than|that|the|their|them|then|these|they|this|those|through|to|today|under|until|use|used|uses|via|want|wants|was|we|were|what|when|where|which|while|who|why|will|with|within|without|would|you|your)$/;
const NAMES_UNIT =
  /^(?:hour|day|week|month|quarter|year|[ap]m|people|staff)$|[^siu'’]s$/;

/**
 * Reads what a number counts from the text after it, so "30 new and busy sites
 * in Texas" gives "new busy site" and "$500 each month" gives "per month".
 * An adjective alone is not a unit, so a break ends the phrase only after a
 * plural or a period. Returns undefined when the text names no clear unit.
 */
export const readUnit = (
  textAfter: string,
  isMoney: boolean,
): string | undefined => {
  const phrase =
    HYPHENATED.exec(textAfter)?.[0].slice(1).replaceAll("-", " ") ??
    textAfter.split(SENTENCE_END, 1)[0];
  const tokens = (phrase.toLowerCase().match(TOKEN) ?? []).map((token) =>
    RATE.test(token) ? "per" : token,
  );
  const [first = ""] = tokens;
  if (BREAK.test(first) || (isMoney && first !== "per")) return undefined;

  const end = tokens.findIndex(
    (token, index) => BREAK.test(token) && NAMES_UNIT.test(tokens[index - 1]),
  );
  const words = tokens
    .slice(0, end === -1 ? undefined : end)
    .filter((token) => !BREAK.test(token));
  const last = words.at(-1);
  return last === undefined || last === "per" || last === "of"
    ? undefined
    : words.map((word) => word.replace(/s$/, "")).join(" ");
};
