import type { Identifier } from "ra-core";

import {
  fetchAccountLinks,
  readRows,
  type LinkedCompany,
} from "./account-roster";
import { getSupabaseClient } from "./supabase";

export type YesNoOrUnknown = boolean | null;

export type EditableResearchField =
  "sales_profile" | "in_working_cohort" | "relationship_flags";

export type ResearchSource = {
  source: string | null;
  capturedAt: string | null;
  scores: Record<string, number>;
  salesProfile: string | null;
  relationshipFlags: Record<string, YesNoOrUnknown>;
  editedFields: EditableResearchField[];
};

export type ProviderAccount = Pick<LinkedCompany, "id" | "name"> & {
  /** Null for a firm that bills for the provider's practice. */
  role: string | null;
};

export type ProviderProfile = {
  isPriority: YesNoOrUnknown;
  npis: string[];
  accounts: ProviderAccount[];
  research: ResearchSource[];
};

type ResearchRow = {
  source: string | null;
  captured_at: string | null;
  scores: Record<string, number | null> | null;
  sales_profile: string | null;
  in_working_cohort: YesNoOrUnknown;
  relationship_flags: Record<string, YesNoOrUnknown>;
  edited_fields: EditableResearchField[];
};

type MembershipRow = {
  role: string;
  companies: Pick<LinkedCompany, "id" | "name">;
};

const NO_FLAGS: ResearchSource["relationshipFlags"] = { known: null };

const NO_RESEARCH: ResearchSource = {
  source: null,
  capturedAt: null,
  scores: {},
  salesProfile: null,
  relationshipFlags: NO_FLAGS,
  editedFields: [],
};

const toResearchSource = (row: ResearchRow): ResearchSource => ({
  source: row.source,
  capturedAt: row.captured_at,
  scores: Object.fromEntries(
    Object.entries(row.scores ?? {}).filter(
      (entry): entry is [string, number] => entry[1] !== null,
    ),
  ),
  salesProfile: row.sales_profile,
  relationshipFlags: { ...NO_FLAGS, ...row.relationship_flags },
  editedFields: row.edited_fields,
});

const getPriorityInAnySource = (rows: ResearchRow[]): YesNoOrUnknown => {
  const answers = rows.map(({ in_working_cohort }) => in_working_cohort);
  if (answers.includes(true)) return true;
  return answers.includes(false) ? false : null;
};

export const fetchProviderProfile = async (
  contactId: Identifier,
  companyId: Identifier | null | undefined,
): Promise<ProviderProfile> => {
  const supabase = getSupabaseClient();
  const [research, identifiers, memberships, links] = await Promise.all([
    readRows<ResearchRow>(
      supabase
        .from("contact_research")
        .select(
          "source, captured_at, scores, sales_profile, in_working_cohort, relationship_flags, edited_fields",
        )
        .eq("contact_id", contactId)
        .order("source")
        .order("source_id"),
    ),
    readRows<{ value: string }>(
      supabase
        .from("contact_identifiers")
        .select("value")
        .eq("contact_id", contactId)
        .eq("type", "npi")
        .order("value"),
    ),
    readRows<MembershipRow>(
      supabase
        .from("contact_company_memberships")
        .select("role, companies!inner(id, name)")
        .eq("contact_id", contactId)
        .order("company_id"),
    ),
    companyId == null ? null : fetchAccountLinks(companyId),
  ]);
  return {
    isPriority: getPriorityInAnySource(research),
    npis: identifiers.map(({ value }) => value),
    accounts: [
      ...memberships.map(({ role, companies: { id, name } }) => ({
        id,
        name,
        role,
      })),
      ...(links?.billingFirms ?? []).map(({ id, name }) => ({
        id,
        name,
        role: null,
      })),
    ],
    research: research.length ? research.map(toResearchSource) : [NO_RESEARCH],
  };
};
