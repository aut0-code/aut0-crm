import type { PostgrestError } from "@supabase/supabase-js";
import { HttpError, type Identifier } from "ra-core";

import type { Company, Contact } from "../../types";
import { getSupabaseClient } from "./supabase";

export type ContactCompanyMembership = {
  contact_id: Identifier;
  company_id: Identifier;
  role: string;
};

export type RosterMember = {
  contact: Contact;
  /** Null when the contact has no membership row for the company. */
  role: string | null;
};

export type LinkedCompany = Pick<
  Company,
  "id" | "name" | "sector" | "city" | "state_abbr"
>;

export type AccountLinks = {
  billingFirms: LinkedCompany[];
  clientPractices: LinkedCompany[];
};

type RcmPracticeLink = {
  rcm_company_id: Identifier;
  practice_company_id: Identifier;
};

const LINKED_COMPANY_COLUMNS = "id, name, sector, city, state_abbr";

// Matches max_rows in supabase/config.toml: the API cuts longer responses.
const PAGE_SIZE = 1000;

const ACCOUNT_LINK_ERRORS: Record<string, string> = {
  "23505": "These accounts are already linked.",
  "23514": "An account cannot be linked to itself.",
  // RLS runs before the foreign keys, so a deleted account also reports 42501.
  "42501":
    "You cannot change this link. You may not have permission, or an account no longer exists.",
  "23503": "One of these accounts no longer exists.",
};

type QueryResult = { error: PostgrestError | null; status: number };

// The status lets authProvider.checkError log out an expired session.
const assertSucceeded = ({ error, status }: QueryResult) => {
  if (error) throw new HttpError(error.message, status, error);
};

export const readRows = async <Row>(
  query: PromiseLike<QueryResult & { data: unknown }>,
): Promise<Row[]> => {
  const result = await query;
  assertSucceeded(result);
  return result.data as Row[];
};

const sortByName = (companies: LinkedCompany[]) =>
  [...companies].sort((a, b) => a.name.localeCompare(b.name));

const compareContacts = (a: Contact, b: Contact) =>
  (a.last_name ?? "").localeCompare(b.last_name ?? "") ||
  (a.first_name ?? "").localeCompare(b.first_name ?? "") ||
  Number(a.id) - Number(b.id);

/** Lists each contact once, however many ways it is linked to the company. */
export const mergeCompanyRoster = (
  primaryContacts: Contact[],
  membershipContacts: Contact[],
  memberships: ContactCompanyMembership[],
): RosterMember[] => {
  const roles = new Map(
    memberships.map(({ contact_id, role }) => [contact_id, role]),
  );
  const contacts = new Map(
    [...membershipContacts, ...primaryContacts].map((contact) => [
      contact.id,
      contact,
    ]),
  );
  return [...contacts.values()]
    .sort(compareContacts)
    .map((contact) => ({ contact, role: roles.get(contact.id) ?? null }));
};

export const formatMembershipRole = (role: string) => {
  const label = role
    .trim()
    .replaceAll("_", " ")
    .replace(/\brcm\b/gi, "RCM");
  return label.charAt(0).toUpperCase() + label.slice(1);
};

export const fetchCompanyRoster = async (
  companyId: Identifier,
): Promise<RosterMember[]> => {
  const supabase = getSupabaseClient();
  const [primaryContacts, memberships] = await Promise.all([
    readRows<Contact>(
      supabase.from("contacts_summary").select("*").eq("company_id", companyId),
    ),
    readRows<ContactCompanyMembership>(
      supabase
        .from("contact_company_memberships")
        .select("contact_id, company_id, role")
        .eq("company_id", companyId),
    ),
  ]);
  const primaryIds = new Set(primaryContacts.map(({ id }) => id));
  const missingIds = memberships
    .map(({ contact_id }) => contact_id)
    .filter((id) => !primaryIds.has(id));
  const membershipContacts = missingIds.length
    ? await readRows<Contact>(
        supabase.from("contacts_summary").select("*").in("id", missingIds),
      )
    : [];
  return mergeCompanyRoster(primaryContacts, membershipContacts, memberships);
};

export const fetchAccountLinks = async (
  companyId: Identifier,
): Promise<AccountLinks> => {
  const supabase = getSupabaseClient();
  const [firmLinks, practiceLinks] = await Promise.all([
    readRows<Pick<RcmPracticeLink, "rcm_company_id">>(
      supabase
        .from("rcm_practice_links")
        .select("rcm_company_id")
        .eq("practice_company_id", companyId),
    ),
    readRows<Pick<RcmPracticeLink, "practice_company_id">>(
      supabase
        .from("rcm_practice_links")
        .select("practice_company_id")
        .eq("rcm_company_id", companyId),
    ),
  ]);
  const firmIds = new Set(firmLinks.map((link) => link.rcm_company_id));
  const practiceIds = new Set(
    practiceLinks.map((link) => link.practice_company_id),
  );
  const linkedIds = [...new Set([...firmIds, ...practiceIds])];
  if (linkedIds.length === 0) return { billingFirms: [], clientPractices: [] };

  const companies = sortByName(
    await readRows<LinkedCompany>(
      supabase
        .from("companies")
        .select(LINKED_COMPANY_COLUMNS)
        .in("id", linkedIds),
    ),
  );
  return {
    billingFirms: companies.filter(({ id }) => firmIds.has(id)),
    clientPractices: companies.filter(({ id }) => practiceIds.has(id)),
  };
};

export const fetchLinkableCompanies = async (
  currentCompanyId: Identifier,
): Promise<LinkedCompany[]> => {
  const fetchFrom = async (start: number): Promise<LinkedCompany[]> => {
    const page = await readRows<LinkedCompany>(
      getSupabaseClient()
        .from("companies")
        .select(LINKED_COMPANY_COLUMNS)
        .neq("id", currentCompanyId)
        .order("id")
        .range(start, start + PAGE_SIZE - 1),
    );
    return page.length < PAGE_SIZE
      ? page
      : [...page, ...(await fetchFrom(start + PAGE_SIZE))];
  };
  return sortByName(await fetchFrom(0));
};

export const linkRcmPractice = async (
  rcmCompanyId: Identifier,
  practiceCompanyId: Identifier,
) => {
  assertSucceeded(
    await getSupabaseClient().from("rcm_practice_links").insert({
      rcm_company_id: rcmCompanyId,
      practice_company_id: practiceCompanyId,
    }),
  );
};

export const unlinkRcmPractice = async (
  rcmCompanyId: Identifier,
  practiceCompanyId: Identifier,
) => {
  assertSucceeded(
    await getSupabaseClient()
      .from("rcm_practice_links")
      .delete()
      .eq("rcm_company_id", rcmCompanyId)
      .eq("practice_company_id", practiceCompanyId),
  );
};

export const formatAccountLinkError = (error: unknown): string => {
  const code = error instanceof HttpError ? error.body?.code : undefined;
  return (
    ACCOUNT_LINK_ERRORS[code] ??
    "The billing link could not be updated. Try again."
  );
};
