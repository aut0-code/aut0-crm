/**
 * Words of a sales email subject, as one pattern. Do not add a word that is also a person's name, such as
 * "price" or "grant", or one that is used about one patient, such as "results", "visit" or "claim".
 */
export const SALES_WORD = [
  "re|fwd?|external|hello|hi|thanks|please|let|you|we|it|this|that|is|are|from|by|new|next|last|how|what|when|why|more|faster|quick",
  "calls|demos|meetings|reviews|updates|minutes?|week|weekly|months?|monthly|quarter|quarterly|years?|yearly|annual|sept|time|timeline|agenda|availability",
  "proposal|quote|contract|agreement|terms|renewal|discount|budget|costs?|savings|subscriptions?|options?|plans?|packages?|procurement|decision|baa|nda|msa|roi",
  "pilot|trial|onboarding|kickoff|launch|setup|integrations?|training|support|webinars?|conference|partnership|introduction|discuss|discussion|connect|questions?|steps?",
  "product|platform|software|features?|automation|workflow|crm|api|(chat)?gpt|script|prompt|concept|deck|slides|presentation|overview|description|recap|attempt|receipt|adoption",
  "business|company|group|office|dept|management|healthcare|solutions|codes?|cpt|policy|policies|pto|ptan",
].join("|");
