/**
 * Tells one patient, as in "an outpatient reviews the form", from a business, place
 * or job, as in "an outpatient surgical center". Text has spaces for hyphens here.
 */

const PATIENT = "(?:(?:in|out)?patient|pt)";
export const ANY_PATIENT = /\b(?:(?:in|out)?patient|pt)s?\b/i;

// "Patient volume" is about the business. "Patient needs" can be about a patient.
const BUSINESS_NOUN =
  "(?:base|care|cent(?:er|re)|clinic|concern|education|engagement|facility|feedback|flow|focused|group|growth|loyalty|mix|outcome|panel|population|practice|procedure|provider|rating|retention|review|safety|satisfaction|service|surgery|volume)s?\\b";
const NO_BUSINESS_NOUN = `(?! ${BUSINESS_NOUN})`;
const FACILITY_KIND =
  "(?:(?:hospital|medical|orthopedic|rehabilitation|surgical) )?";
// "Outpatient surgical center" and "outpatient surgeon" name no patient either.
const FACILITY = `${FACILITY_KIND}(?:${BUSINESS_NOUN}|(?:department|doctor|physician|surgeon|unit)s?\\b)`;
const NO_FACILITY = `(?! ${FACILITY})`;

const PREPOSITION =
  "(?:about|among|as|at|between|by|for|from|in|into|near|of|on|since|through|to|until|with|within)";
const CLAUSE_END = "(?=\\s*(?:[.,;:!?()]|$))";
const NOUN_ENDS = `(?:${CLAUSE_END}| (?:${PREPOSITION}|and|or|but|that|which|who|whose|where|when|is|are|was|were|has|have|had)\\b)`;
const ARTICLE = "(?:an?|the)";
const PERIOD_OF_TIME =
  "(?:[\\p{L}\\p{N}]+ ){0,2}?(?:day|week|month|quarter|year|decade|time|moment)s?\\b";
const OBJECT = `(?: (?!${ARTICLE} ${PERIOD_OF_TIME})(?:${ARTICLE}|his|her|their|our|its|it|him|them|these|those)\\b)`;

/**
 * "The inpatient" is a person, also in "gave the inpatient unit rules", unless the
 * place or job is what a preposition is about or the noun phrase ends after it.
 */
const PLACE_THAT_IS_NO_VERB = `${FACILITY_KIND}(?:clinic|department|doctor|facility|physician|provider|surgeon|unit)s?\\b`;
const PLACE_NOUN = `(?:${PLACE_THAT_IS_NO_VERB}|${FACILITY_KIND}(?:cent(?:er|re)|group|service)s?\\b)`;
const RUNS =
  "(?:built|founded|heads?|headed|leads?|led|manage[ds]?|opened|operate[ds]?|own(?:s|ed)?|runs?|ran)";
const AFTER_AS = "(?<=\\bas \\p{L}+ (?:in|out)patient)";
const AFTER_PLACE_PREPOSITION = `(?<=\\b(?:at|from|of|within|${RUNS}) \\p{L}+ (?:in|out)patient)`;
// "As" can also start a clause, as in "as the inpatient reviews the form".
const VERB_AFTER_AS = `(?:(?:cares|cent(?:er|re)s|concerns|groups|mixes|practices|reviews|services)\\b|focused(?! ${FACILITY}))`;
const NO_PLACE_OR_JOB = `(?!${AFTER_PLACE_PREPOSITION} ${FACILITY}|${AFTER_AS} (?!${VERB_AFTER_AS})${FACILITY}| ${PLACE_NOUN}${NOUN_ENDS}| ${PLACE_THAT_IS_NO_VERB}${OBJECT})`;
const THE_PATIENT = `(?:the|this|these|those|both|our|two) (?:(?:patient|pt)\\b|(?:in|out)patient\\b${NO_PLACE_OR_JOB}|(?:\\p{L}+ )?${PATIENT}s\\b)`;

const ORGANIZATION_OR_JOB =
  "(?:agency|business|cent(?:er|re)|chief|clinic|company|corporation|dentist|department|director|doctor|expert|facility|firm|founder|group|hospital|leader|manager|network|nonprofit|nurse|office|organization|owner|physician|practice|practitioner|program|provider|specialist|surgeon|team|unit)s?\\b(?!')";
// "A hospital inpatient" is a person. "A center offering outpatient services" is not.
const DESCRIBING_WORD = `(?!${PREPOSITION}\\b|or\\b|${ORGANIZATION_OR_JOB}(?! ${PATIENT}\\b))[\\p{L}\\p{N}']+,?`;
const toOnePatient = (determiner: string) =>
  `${determiner} (?:${DESCRIBING_WORD} ){0,4}?${PATIENT}\\b`;
const SINGLE = "(?:an?|one|each|every|another|either|neither)";
const ANY_NUMBER =
  "(?:the|this|that|our|my|your|his|her|its|their|some|any|(?<!\\b(?:an?|the|this|that|our|my|your|his|her|its|their) )\\p{L}+'s)";

/** After one patient, a form in -s is a verb: a plural noun needs another word. */
const NO_NOUN_USE = `(?! (?:services|procedures) ${ORGANIZATION_OR_JOB}| (?:groups|services)${NOUN_ENDS}| \\p{L}+ (?:are|were|have|had)\\b)`;
const VERB_IN_S = `(?: (?:cares|concerns|groups|mixes|practices|reviews|services)\\b| review${OBJECT}| focused (?:on|\\p{L}+ly)\\b)`;
const NOT_AFTER_ITS_VERB = `(?<!\\b(?:about|among|at|between|by|for|from|of|through|with|within|${RUNS}) )`;
const PATIENT_WITH_VERB = `(?:${toOnePatient(SINGLE)}|${NOT_AFTER_ITS_VERB}${toOnePatient(ANY_NUMBER)})${NO_NOUN_USE}${VERB_IN_S}`;

/** The base form is a verb only after words such as "had", "let" or "asked that". */
const HAVE = "(?:have|has|had|having)";
const TAKES_BASE_FORM =
  "(?:let|lets|letting|listen(?:s|ed|ing)? to|ma(?:de|kes?|king)|(?:help|watch|observ|notic|ask|request|requir|recommend|suggest|insist)(?:e?s|e?d|ing|e)?|s(?:ees?|aw|een|eeing)|hear(?:s|d|ing)?|that|do|does|did|will|would|shall|should|can|could|may|might|must)";
const NOT_AN_ACTION = `(?:${NOUN_ENDS}| (?:${ORGANIZATION_OR_JOB}|board|building|committee|location|manager|panel|plan|process|site|last|next|today|here|there|nearby|downtown|locally)\\b| ${ARTICLE} ${PERIOD_OF_TIME})`;
// "Had an outpatient review and sign it" goes on with a verb, not with a noun.
const REVIEW_AS_VERB = `review(?:(?!${NOT_AN_ACTION})| (?:and|or) (?!${ARTICLE}\\b)| that\\b|, \\p{L}+,? (?:and|or)\\b)`;
// "Has an outpatient practice" says what someone owns, so "has" does not count.
const NOT_OWNED = `(?<!\\bhas (?:(?!(?:had|${TAKES_BASE_FORM}) )\\S+ ){1,6})`;
const PRACTICE_AS_VERB = `${NOT_OWNED}practice(?!${NOT_AN_ACTION}| (?:\\p{L}+ed|expand|grow)\\b)`;
const BASE_FORM = ` (?:${REVIEW_AS_VERB}|${PRACTICE_AS_VERB}|${NOT_OWNED}(?:group|mix|service)${OBJECT}|care (?:about|for)\\b)`;
const LONG_POSSESSIVE = "(?:\\p{L}+\\.? ){1,2}\\p{L}+'s";
const PATIENT_AFTER_HELPER = `(?:${HAVE}|${TAKES_BASE_FORM}) (?:${toOnePatient(`(?:${SINGLE}|${ANY_NUMBER}|${LONG_POSSESSIVE})`)}|${PATIENT}\\b)${BASE_FORM}`;

/** "Gave an outpatient care instructions" has a person and then a thing. */
const GIVE =
  "(?:g(?:ave|ives?|iving)|show(?:s|ed|ing)?|hand(?:s|ed|ing)|sen(?:ds?|t|ding)|t(?:each(?:es|ing)?|aught|ells?|old|elling))";
const PATIENT_AS_RECEIVER = `${GIVE} ${toOnePatient(`(?:${SINGLE}|${ANY_NUMBER})`)}(?! (?:${PLACE_NOUN}|${FACILITY_KIND}practice)) ${FACILITY}(?!${NOT_AN_ACTION})`;

/** Without "an", only an object shows a verb, as in "outpatient reviews the form". */
const PATIENT_WITH_OBJECT = `(?<!\\b(?:${PREPOSITION}|best|excellent|good|great|high|strong|top) )${PATIENT} (?:(?:mixes|reviews)${OBJECT}|cares (?:about|for)\\b|focused on\\b)|(?<=^\\s*|[,;:.]\\s*)${PATIENT} (?:groups|practices)${OBJECT}`;

const PATIENT_IN_ACTION = `${PATIENT_WITH_VERB}|${PATIENT_AFTER_HELPER}|${PATIENT_AS_RECEIVER}|${PATIENT_WITH_OBJECT}`;

export const PATIENT_AS_PERSON = new RegExp(
  `\\b(?:${THE_PATIENT}|${PATIENT_IN_ACTION}|${PATIENT}s?\\b${NO_BUSINESS_NOUN})`,
  "iu",
);
// Plain "patients", as in "accepting new patients", names no one in particular.
export const CERTAIN_PATIENT = new RegExp(
  `\\b(?:${THE_PATIENT}|${PATIENT_IN_ACTION}|(?:patient|pt)\\b${NO_BUSINESS_NOUN}|(?:in|out)patient\\b${NO_FACILITY})`,
  "iu",
);
