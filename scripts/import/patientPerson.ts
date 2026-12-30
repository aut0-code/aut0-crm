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

const ORGANIZATION_OR_JOB =
  "(?:advis[eo]r|agency|business|cent(?:er|re)|chief|clinic|company|consultant|corporation|dentist|department|director|doctor|expert|facility|firm|founder|group|hospital|leader|manager|network|nonprofit|nurse|office|organization|owner|physician|practice|practitioner|program|provider|specialist|surgeon|team|unit)s?\\b(?!')";

/**
 * "Groups and sorts the forms" joins two verbs, "groups and clinics" two nouns. The
 * second word tells: a word in -s that is no known noun, or has an object, is a verb.
 */
const LINK = "(?:,? (?:and|or|&)|,)";
const ADVERB =
  "(?:also|then|later|often|never|always|again|once|twice|daily|alone|together|\\p{L}+ly)";
const KNOWN_NOUN = `(?:${BUSINESS_NOUN}|${ORGANIZATION_OR_JOB}|(?:adult|assistant|children|class|classes|contract|event|families|imaging|lab|laborator(?:y|ies)|location|patient|pharmac(?:y|ies)|plan|program|result|site|specialt(?:y|ies)|staff|surger(?:y|ies)|therap(?:y|ies)|therapist)s?\\b)`;
const NO_VERB_IN_S =
  "(?:(?:this|his|its|as|is|was|has)\\b|\\p{L}*(?:ics|less|ous|ss)\\b)";
const WORD_IN_S = `(?!${NO_VERB_IN_S})\\p{L}{2,}s\\b`;
const DESCRIBES_NOUN = `(?:(?!(?:and|or)\\b|${WORD_IN_S})[\\p{L}']+|\\p{L}+'s) `;
// Repeated at most three times: a noun can match in two ways, so a long list hangs.
const JOINED_NOUN = `${LINK} (?:${DESCRIBES_NOUN}){0,3}?${KNOWN_NOUN}`;
const PAST_FORM =
  "(?:\\p{L}+ed|became|began|bought|built|gave|grew|held|kept|led|made|ran|sold|spoke|taught|took|won|wrote)";
const MODAL = "(?:can|could|did|does|may|might|must|should|will|would)";
const JOINED_VERB = `(?:${JOINED_NOUN}){0,3}(?:${LINK}| but| \\((?:and|or|but)?)+ ?(?:${ADVERB},? ){0,2}(?:(?!${KNOWN_NOUN})${WORD_IN_S}(?! (?:are|were|have|had|of)\\b)|${WORD_IN_S}(?:${OBJECT}| \\p{L}+s\\b)|${PAST_FORM}${OBJECT}|${MODAL} |has \\p{L}+ed\\b)`;
// "Groups by color" has a verb, so only words that also follow a noun end it.
const AFTER_NOUN =
  "(?:at|for|in|near|of|with|within|that|which|who|whose|where|when|is|are|was|were|has|have|had)";
const LATER_VERB = `[^.;!?]*${LINK} (?:${ADVERB} )?${WORD_IN_S}${OBJECT}`;
const JOINED_NOUNS_END = `(?:${JOINED_NOUN}){0,3}(?!${JOINED_VERB})(?:${CLAUSE_END}| ${AFTER_NOUN}\\b(?!${LATER_VERB}))`;

/** "An outpatient services and imaging center" is one place, whatever comes between. */
const PLACE_OR_DEAL = `(?:${ORGANIZATION_OR_JOB}|(?:agreement|building|contract|line|location|plan|site|wing)s?\\b)`;
const POSSESSIVE = "(?:his|her|their|our|its|my|your)";
const JOINED_WORD = `(?:${KNOWN_NOUN}|(?!${WORD_IN_S}|(?:${ARTICLE}|${POSSESSIVE})\\b)\\p{L}+)`;
const COMPOUND = `(?:services|procedures)(?:${LINK}(?: ${JOINED_WORD},?){1,5}?)? ${PLACE_OR_DEAL}(?!${JOINED_VERB})(?:${NOUN_ENDS}| (?:${ARTICLE}|${POSSESSIVE})\\b)`;

/** "Helped an outpatient practice hire a surgeon" is about the practice. */
const HIRE =
  "(?:acquire|adopt|attract|become|build|buy|choose|expand|find|grow|hire|improve|join|keep|launch|lease|manage|merge|modernize|need|negotiate|obtain|offer|recruit|reduce|rely|renew|replace|retain|sell|serve|stay|streamline|succeed|survive|thrive)";
const HIRE_BASE = `(?:\\p{L}+ly )?(?:${HIRE}|move to|set up|switch|win|${MODAL}|I|he|she|they|we)\\b`;
const HIRE_IN_S = `(?:\\p{L}+ly )?(?:${HIRE}s|moves to|relies|sets up|switches|wins)\\b`;
const HIRES = `(?:${HIRE_BASE}|${HIRE_IN_S})`;
// "Practice serving meals" can be a person, so these need the business wording.
const HIRING = `(?:(?:facing|hiring|lacking|needing|offering|recruiting|seeking|specializing|struggling)|(?:serving|treating)(?:${OBJECT}| (?:\\p{L}+ )?(?:adults|children|families|patients)))\\b`;

/** The base form is a verb only after words such as "had", "let" or "asked that". */
const HAVE = "(?:have|has|had|having)";
const ASK = "(?:ask|request|requir|recommend|suggest|insist)(?:e?s|e?d|ing|e)?";
const SEE_OR_ASK = `(?:let|lets|letting|listen(?:s|ed|ing)? to|ma(?:de|kes?|king)|(?:watch|observ|notic)(?:e?s|e?d|ing|e)?|s(?:ees?|aw|een|eeing)|hear(?:s|d|ing)?|${ASK})`;
const HELP = "help(?:e?s|e?d|ing|e)?";
const HELPER_VERB = `(?:${HAVE}|${SEE_OR_ASK}|${HELP}|do|shall|${MODAL})`;
const HELPER = `(?:${HELPER_VERB}|that)`;
const GIVE =
  "(?:g(?:ave|ives?|iving)|show(?:s|ed|ing)?|hand(?:s|ed|ing)|sen(?:ds?|t|ding)|t(?:each(?:es|ing)?|aught|ells?|old|elling))";

const TITLE =
  "(?:attorney|chair|coach|counsel|executive|president|principal|c[efiomt]o|(?!(?:elder|minor|teenager|\\p{L}*(?:brother|daughter|father|mother|sister))s?\\b)\\p{L}+(?:er|or|ist))s?\\b(?!')";
const NAMED_JOB = `(?:${ORGANIZATION_OR_JOB}|${TITLE})`;
const NO_PLURAL = "(?!\\p{L}*[^s\\s]s\\b)";
// A new article or a plural after "as a" starts another noun, as in "as a X, our nurse who".
const JOB_AFTER_AS = `\\bas (?:an? (?:(?!(?:${ARTICLE}|${POSSESSIVE})\\b)\\S+ ){0,5}?${NO_PLURAL}${NAMED_JOB}|the (?:[^\\s,]+ ){0,5}?${NAMED_JOB}|${ORGANIZATION_OR_JOB})(?: (?:at|for|from|in|of|with)(?: [^\\s,]+){1,4}?)?,?`;
const OWN_JOB = `${JOB_AFTER_AS} (?:(?:who|that|and) (?:(?:${ADVERB}|has|have|${MODAL}) ){0,2}(?:\\p{L}+ to )?|(?:\\p{L}+ed )?to |having )`;
const THE_ONE = "\\p{L}+ (?:in|out)patient";
const toAfterVerb = (verb: string) =>
  `(?<=\\b${verb} (?:(?:only|both|just|even|${ADVERB}) )?${THE_ONE})`;
const AFTER_GIVE = toAfterVerb(GIVE);
const HAD_OR_HELPED = `(?:have|had|having|${SEE_OR_ASK}|${HELP})`;
const AFTER_HAD = toAfterVerb(`(?:${HAD_OR_HELPED}|${ASK} that)`);
const AFTER_OWN_HELP = `(?<=${OWN_JOB}${HELP} ${THE_ONE})`;
const AFTER_OWN_HAD = `(?<=${OWN_JOB}${HAD_OR_HELPED} ${THE_ONE})`;
const STARTS_CLAUSE =
  "(?:after|although|because|before|but|how|if|now|once|since|so|than|then|though|today|unless|until|when|where|whether|which|while|whom|whose|why)";
const JOINS_CLAUSE = `(?<!\\b${HAD_OR_HELPED} (?:\\S+ ){1,6})(?:and|or)`;
/** Not after a verb: "staff had the inpatient practice moves" is about a person. */
const AS_SUBJECT = `(?<=(?:(?:^|[,;:.()])\\s*(?:\\p{L}+ly )?|\\b(?:${STARTS_CLAUSE}|as|${JOINS_CLAUSE}|(?<!${ASK} )that|${ORGANIZATION_OR_JOB}) )${THE_ONE})`;

/**
 * "The inpatient" is a person, also in "gave the inpatient unit rules", unless the
 * place or job is what a preposition is about or the noun phrase ends after it.
 */
const PLACE_THAT_IS_NO_VERB = `${FACILITY_KIND}(?:clinic|department|doctor|facility|physician|provider|surgeon|unit)s?\\b`;
const PLACE_LIKE_VERB = "(?:cent(?:er|re)|doctor|group|service)";
const PLACE_NOUN = `(?:${PLACE_THAT_IS_NO_VERB}|${FACILITY_KIND}${PLACE_LIKE_VERB}s?\\b)`;
const RUNS =
  "(?:built|founded|heads?|headed|leads?|led|manage[ds]?|opened|operate[ds]?|own(?:s|ed)?|runs?|ran)";
const AFTER_AS = "(?<=\\bas \\p{L}+ (?:in|out)patient)";
const AFTER_PLACE_PREPOSITION = `(?<=\\b(?:at|from|of|within|${RUNS}) \\p{L}+ (?:in|out)patient)`;
// "As" can also start a clause, as in "as the inpatient reviews the form".
const VERB_AFTER_AS = `(?:(?:cares|cent(?:er|re)s|concerns|groups|mixes|practices|reviews|services)\\b|focused(?! ${FACILITY}))`;
// After a comma, "the inpatient groups with a nurse" is a sentence about a person.
const NOT_A_SUBJECT =
  "(?<!(?:^|[,;:.])\\s*\\p{L}+ (?:in|out)patient (?:cent(?:er|re)|group|service)s)";
const CERTAIN_PLACE = `(?:(?!${PLACE_LIKE_VERB}s?\\b)${PLACE_NOUN}|(?:services|procedures) ${ORGANIZATION_OR_JOB})`;
const PLACE_THAT_HIRES = `(?:(?!${AFTER_GIVE}) ${CERTAIN_PLACE} (?:${HIRES}|${HIRING})|${AS_SUBJECT} (?:practice|${PLACE_LIKE_VERB}s?) ${HIRES}|(?!${AFTER_GIVE}|${AFTER_HAD}) ${PLACE_LIKE_VERB}s? ${HIRING}|${AFTER_OWN_HELP} (?:practice|${PLACE_LIKE_VERB}s?) ${HIRE_BASE})`;
// "Had the inpatient group by color" has a verb, "who had the outpatient group" not.
const NOT_GROUPED = `(?!(?!${AFTER_OWN_HAD})${AFTER_HAD} ${PLACE_LIKE_VERB}\\b)`;
const NO_PLACE_OR_JOB = `(?!${AFTER_PLACE_PREPOSITION} ${FACILITY}|${AFTER_AS} (?!${VERB_AFTER_AS})${FACILITY}|${NOT_GROUPED} (?!${PLACE_LIKE_VERB}s\\b)${PLACE_NOUN}${NOUN_ENDS}| ${PLACE_LIKE_VERB}s(?:${NOT_A_SUBJECT}${JOINED_NOUNS_END}| (?:that|which|are|were|have|had)\\b)| ${PLACE_THAT_IS_NO_VERB}${OBJECT}|${PLACE_THAT_HIRES}| ${COMPOUND})`;
const THE_PATIENT = `(?:the|this|these|those|both|our|two) (?:(?:patient|pt)\\b|(?:in|out)patient\\b${NO_PLACE_OR_JOB}|(?:\\p{L}+ )?${PATIENT}s\\b)`;

// "A hospital inpatient" is a person. "A center offering outpatient services" is not.
const DESCRIBING_WORD = `(?!${PREPOSITION}\\b|(?:or|that|which|who|whose|${ARTICLE}|${POSSESSIVE})\\b|${ORGANIZATION_OR_JOB}(?! ${PATIENT}\\b))[\\p{L}\\p{N}']+,?`;
const toOnePatient = (determiner: string) =>
  `${determiner} (?:${DESCRIBING_WORD} ){0,4}?${PATIENT}\\b`;
const SINGLE = "(?:an?|one|each|every|another|either|neither)";
const ANY_NUMBER =
  "(?:the|this|that|our|my|your|his|her|its|their|some|any|(?<!\\b(?:an?|the|this|that|our|my|your|his|her|its|their) )\\p{L}+'s)";

/** After one patient, a form in -s is a verb: a plural noun needs another word. */
const PLURAL_WITH_VERB = "\\p{L}+ (?:are|were|have|had)\\b";
const SERVICES_PROVIDER = `(?:services|procedures) (?:${ORGANIZATION_OR_JOB}|\\p{L}+'s )`;
const NO_COMPOUND = `(?! ${SERVICES_PROVIDER}| ${COMPOUND}| ${PLURAL_WITH_VERB})`;
const NO_NOUN_USE = `(?! ${SERVICES_PROVIDER}| ${COMPOUND}| ${PLACE_LIKE_VERB}s${NOUN_ENDS}| ${PLURAL_WITH_VERB})`;
const NO_NOUN_ALONE = `(?! ${SERVICES_PROVIDER}| ${COMPOUND}| ${PLACE_LIKE_VERB}s(?!${JOINED_VERB})${NOUN_ENDS}(?!${LATER_VERB})| ${PLURAL_WITH_VERB})`;
const VERB_IN_S = `(?: (?:cares|cent(?:er|re)s|concerns|groups|mixes|practices|reviews|services)\\b| review${OBJECT}| focused (?:on|\\p{L}+ly)\\b| focused (?:and|or) (?:${ADVERB} )?\\p{L}+${OBJECT})`;
const NOT_AFTER_ITS_VERB = `(?<!\\b(?:about|among|at|between|by|for|from|of|through|with|within|${RUNS}) )`;
// "Funds its outpatient services and supports the town" has one subject throughout.
const NOT_AFTER_ANY_VERB = `${NOT_AFTER_ITS_VERB}(?<!(?:\\p{L}(?:s|ed|ing)|\\b(?!(?:${GIVE}|${HAD_OR_HELPED}) )${PAST_FORM}) )`;
// "An outpatient groups" cannot be a noun, but "a clinic's outpatient groups" can.
const NOT_OWNED_BY_PLACE = `(?<!'s (?:[^\\s,]+ ){0,3}${PATIENT})`;
const ONE_OF_ANY = toOnePatient(ANY_NUMBER);
const PATIENT_WITH_VERB = `(?:${toOnePatient(SINGLE)}(?:${NOT_OWNED_BY_PLACE}${NO_COMPOUND}|${NO_NOUN_USE})|${NOT_AFTER_ANY_VERB}${ONE_OF_ANY}${NO_NOUN_ALONE}|${NOT_AFTER_ITS_VERB}${ONE_OF_ANY}${NO_NOUN_USE})${VERB_IN_S}`;

const NOT_AN_ACTION = `(?:${NOUN_ENDS}| (?:${ORGANIZATION_OR_JOB}|board|building|committee|location|manager|panel|plan|process|site|last|next|today|here|there|nearby|downtown|locally)\\b| ${ARTICLE} ${PERIOD_OF_TIME})`;
// "Had an outpatient review and sign it" goes on with a verb, not with a noun.
const REVIEW_AS_VERB = `review(?:(?!${NOT_AN_ACTION})| (?:and|or) (?!${ARTICLE}\\b)| that\\b|, \\p{L}+,? (?:and|or)\\b)`;
// "Has an outpatient practice" says what someone owns, so "has" does not count.
const NOT_OWNED = `(?<!\\bhas (?:(?!(?:had|${SEE_OR_ASK}|${HELP}|that|do|shall|${MODAL}) )\\S+ ){1,6})`;
// "Practice open a second office" has a verb of its own, "practice yoga" does not.
const NO_SECOND_VERB = `(?:${ADVERB}|\\p{L}+ing|${ARTICLE}|${POSSESSIVE}|it|him|them|these|those|after|before|while)\\b`;
// After "had", the word "moves" in "practice moves the nurse showed" is a noun.
const AFTER_SAID_THAT = `(?<=\\bthat (?:(?!${HELPER_VERB} )\\S+ ){1,8})(?<!\\b${ASK} that (?:\\S+ ){1,8})`;
const NO_NOUN_IN_S = `(?:${AFTER_SAID_THAT}|(?!(?:\\p{L}+ly )?\\p{L}*[a-rtv-z]s\\b(?! an? )))`;
const PRACTICE_THAT_HIRES = `practice (?:${HIRE_BASE}|${NO_NOUN_IN_S}${HIRE_IN_S}|${HIRING})`;
const PRACTICE_THAT_OPENS = `practice (?:\\p{L}+ly )?(?!${NO_SECOND_VERB})${NO_NOUN_IN_S}\\p{L}+(?:${OBJECT}| (?:another|more|new|two|three) (?!\\p{L}*(?:day|time|hour|minute|week)))`;
const PRACTICE_IS_CERTAIN = `(?:${OBJECT}| (?:${ADVERB}|\\p{L}+ing)\\b)`;
// "Listed as a consultant who helped" describes a job, so it gives no alias.
const NOT_IN_JOB = "(?<!\\bas (?:an?|the) (?:\\S+ ){1,6}who (?:\\S+ ){1,8})";
const PRACTICE_AS_VERB = `${NOT_OWNED}(?!${PRACTICE_THAT_HIRES}|${PRACTICE_THAT_OPENS})(?:practice(?=${PRACTICE_IS_CERTAIN})|${NOT_IN_JOB}practice\\b)(?!'|${NOT_AN_ACTION}| \\p{L}+ed\\b)`;
const BASE_FORM = ` (?:${REVIEW_AS_VERB}|${PRACTICE_AS_VERB}|${NOT_OWNED}(?:group|mix|service)${OBJECT}|care (?:about|for)\\b)`;
const LONG_POSSESSIVE = "(?:\\p{L}+\\.? ){1,2}\\p{L}+'s";
const PATIENT_AFTER_HELPER = `${HELPER} (?:${toOnePatient(`(?:${SINGLE}|${ANY_NUMBER}|${LONG_POSSESSIVE})`)}|${PATIENT}\\b)${BASE_FORM}`;

// "Oversaw" belongs to the one who helped, as in "helped a practice and oversaw it".
const IRREGULAR_PAST =
  "(?:ate|began|bore|bought|broke|brought|built|came|caught|chose|dealt|did|drank|drew|drove|dug|fed|fell|felt|fled|flew|forgot|fought|found|froze|gave|got|grew|had|heard|held|hid|hung|kept|knew|laid|led|left|lent|lost|made|meant|met|paid|ran|rode|rose|said|sat|saw|sent|shook|shot|sold|sought|spent|spoke|stood|stuck|struck|swept|taught|thought|threw|told|took|tore|went|withdrew|woke|won|wore|wrote)";
const ANY_PAST = `(?:${PAST_FORM}|(?:for|mis|out|over|re|under|up|with)?${IRREGULAR_PAST})`;
// "Set" is a past form too, as in "who helped an outpatient practice and set the plan".
const OWN_PAST = `(?:fore?|in|mis|off|out|over|re|sub|under|up|with)?(?:beat|bet|bid|broadcast|burst|cast|cost|cut|fit|hit|hurt|let|put|quit|read|rid|set|shed|shut|split|spread|thrust|wed)\\b(?<=${OWN_JOB}(?:had|heard|let|made|saw|\\p{L}+ed) (?:\\S+ ){1,14}\\p{L}+)`;
/** "Had an outpatient group and sort the forms" joins two base forms. */
const JOINED_BASE = `${LINK} (?:${ADVERB} ){0,2}(?!${OWN_PAST}|(?:(?!(?:${ARTICLE}|${POSSESSIVE})\\b)${DESCRIBES_NOUN}){0,2}?${KNOWN_NOUN}(?!${OBJECT})(?! \\p{L}+s\\b)|(?:${ANY_PAST}|\\p{L}+(?:s|ing)|${ARTICLE}|${POSSESSIVE}|${PREPOSITION})\\b)\\p{L}+`;
const NOT_AFTER_OWN_JOB = `(?<!${OWN_JOB}(?=help\\b))`;
const BASE_LIKE_PLACE = "(?:cent(?:er|re)|group|mix|practice|service)";
const PATIENT_WITH_JOINED_BASE = `${NOT_AFTER_OWN_JOB}${HELPER} (?:${toOnePatient(`(?:${SINGLE}|${ANY_NUMBER})`)} ${BASE_LIKE_PLACE}(?:${JOINED_BASE}){1,3}${OBJECT}|(?:the|this|our) (?:in|out)patient ${BASE_LIKE_PLACE}${JOINED_BASE} \\p{L})`;
// "I help an outpatient practice and repeat exercises" names no job, so it needs no object.
const PATIENT_WITH_NO_JOB = `(?<!${OWN_JOB})${HELP} ${toOnePatient(`(?:${SINGLE}|${ANY_NUMBER})`)} ${BASE_LIKE_PLACE}(?:${JOINED_BASE} \\p{L}|${LINK} (?:then|later) (?!${ARTICLE}\\b)\\p{L}| but (?!not\\b)\\p{L}+ \\p{L})`;

/** "Gave an outpatient care instructions" has a person and then a thing. */
const PATIENT_AS_RECEIVER = `${GIVE} ${toOnePatient(`(?:${SINGLE}|${ANY_NUMBER})`)}(?! (?:${PLACE_NOUN}|${FACILITY_KIND}practice)) ${FACILITY}(?!${NOT_AN_ACTION})`;

/** Without "an", only an object shows a verb, as in "outpatient reviews the form". */
const PATIENT_WITH_OBJECT = `(?<!\\b(?:${PREPOSITION}|best|excellent|good|great|high|strong|top) )${PATIENT} (?:(?:mixes|reviews)${OBJECT}|cares (?:about|for)\\b|focused on\\b)|(?<=^\\s*|[,;:.]\\s*)${PATIENT} (?:(?:groups|practices)|(?:groups|mixes|practices|reviews)(?:${LINK} (?:${ADVERB} )?${WORD_IN_S})+)${OBJECT}`;

const PATIENT_IN_ACTION = `${PATIENT_WITH_VERB}|${PATIENT_AFTER_HELPER}|${PATIENT_WITH_JOINED_BASE}|${PATIENT_WITH_NO_JOB}|${PATIENT_AS_RECEIVER}|${PATIENT_WITH_OBJECT}`;

export const PATIENT_AS_PERSON = new RegExp(
  `\\b(?:${THE_PATIENT}|${PATIENT_IN_ACTION}|${PATIENT}s?\\b${NO_BUSINESS_NOUN})`,
  "iu",
);
// Plain "patients", as in "accepting new patients", names no one in particular.
export const CERTAIN_PATIENT = new RegExp(
  `\\b(?:${THE_PATIENT}|${PATIENT_IN_ACTION}|(?:patient|pt)\\b${NO_BUSINESS_NOUN}|(?:in|out)patient\\b${NO_FACILITY})`,
  "iu",
);
