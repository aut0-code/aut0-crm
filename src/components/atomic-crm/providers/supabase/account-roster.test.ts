import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Contact } from "../../types";
import {
  fetchAccountLinks,
  fetchCompanyRoster,
  fetchLinkableCompanies,
  formatAccountLinkError,
  formatMembershipRole,
  linkRcmPractice,
  mergeCompanyRoster,
  unlinkRcmPractice,
} from "./account-roster";

// Hoisted: config is read once, when the imports above load.
vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://localhost:54321",
    supabasePublishableKey: "test-key",
  };
});

type Row = Record<string, unknown>;

const MAX_ROWS = 1000;
const GROUP = 1;
const SOLO = 2;
const FIRM = 3;

const buildContact = (id: number, last_name: string, company_id: number) =>
  ({ id, first_name: "Test", last_name, company_id }) as Contact;

const doctorA = buildContact(11, "Avery", GROUP);
const doctorB = buildContact(12, "Blake", GROUP);
const rcmManager = buildContact(13, "Casey", FIRM);

const buildTables = (): Record<string, Row[]> => ({
  companies: [
    { id: SOLO, name: "Test Solo Practice" },
    { id: FIRM, name: "Test RCM Firm" },
    { id: GROUP, name: "Test Group" },
  ],
  contacts_summary: [rcmManager, doctorB, doctorA],
  contact_company_memberships: [
    { contact_id: 11, company_id: GROUP, role: "doctor" },
    { contact_id: 12, company_id: GROUP, role: "doctor" },
    { contact_id: 13, company_id: GROUP, role: "rcm_manager" },
    { contact_id: 13, company_id: SOLO, role: "rcm_manager" },
  ],
  rcm_practice_links: [
    { rcm_company_id: FIRM, practice_company_id: SOLO },
    { rcm_company_id: FIRM, practice_company_id: GROUP },
  ],
  contact_notes: [{ id: 21, contact_id: 11, text: "Synthetic note" }],
});

let tables = buildTables();
let failure: { status: number; code: string; message: string } | null = null;

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const matches = (row: Row, column: string, filter: string) => {
  const [operator, ...rest] = filter.split(".");
  const operand = rest.join(".");
  const value = String(row[column]);
  if (operator === "eq") return value === operand;
  if (operator === "neq") return value !== operand;
  if (operator === "in") return operand.slice(1, -1).split(",").includes(value);
  throw new Error(`Unsupported filter ${column}=${filter}`);
};

const fakePostgrest = async (input: RequestInfo | URL, init?: RequestInit) => {
  if (failure) return reply(failure.status, failure);
  const { pathname, searchParams } = new URL(String(input));
  const table = pathname.replace("/rest/v1/", "");
  if (init?.method === "POST") {
    tables = {
      ...tables,
      [table]: [...tables[table], JSON.parse(String(init.body))],
    };
    return new Response(null, { status: 201 });
  }
  const filters = [...searchParams].filter(
    ([name]) => !["select", "order", "offset", "limit"].includes(name),
  );
  const isMatch = (row: Row) =>
    filters.every(([column, filter]) => matches(row, column, filter));
  if (init?.method === "DELETE") {
    tables = {
      ...tables,
      [table]: tables[table].filter((row) => !isMatch(row)),
    };
    return new Response(null, { status: 204 });
  }
  const start = Number(searchParams.get("offset") ?? 0);
  const size = Math.min(
    Number(searchParams.get("limit") ?? MAX_ROWS),
    MAX_ROWS,
  );
  return reply(200, tables[table].filter(isMatch).slice(start, start + size));
};

const fail = (status: number, code: string) => {
  failure = { status, code, message: `raw database message ${code}` };
};

const names = (companies: { name: string }[]) =>
  companies.map(({ name }) => name);

beforeEach(() => {
  tables = buildTables();
  failure = null;
  vi.stubGlobal("fetch", fakePostgrest);
  return () => vi.unstubAllGlobals();
});

describe("mergeCompanyRoster", () => {
  it("lists each doctor once and adds the manager linked only by membership", () => {
    const roster = mergeCompanyRoster(
      [doctorB, doctorA],
      [rcmManager, doctorA, doctorB],
      [
        { contact_id: 11, company_id: GROUP, role: "doctor" },
        { contact_id: 12, company_id: GROUP, role: "doctor" },
        { contact_id: 13, company_id: GROUP, role: "rcm_manager" },
      ],
    );

    expect(roster).toEqual([
      { contact: doctorA, role: "doctor" },
      { contact: doctorB, role: "doctor" },
      { contact: rcmManager, role: "rcm_manager" },
    ]);
  });
});

describe("formatMembershipRole", () => {
  it.each([
    ["doctor", "Doctor"],
    ["solo_practitioner", "Solo practitioner"],
    ["rcm_manager", "RCM manager"],
    ["Office Lead", "Office Lead"],
  ])("shows %s as %s", (role, label) => {
    expect(formatMembershipRole(role)).toBe(label);
  });
});

describe("fetchCompanyRoster", () => {
  it("combines primary contacts and memberships without duplicates", async () => {
    const roster = await fetchCompanyRoster(GROUP);

    expect(roster).toEqual([
      { contact: doctorA, role: "doctor" },
      { contact: doctorB, role: "doctor" },
      { contact: rcmManager, role: "rcm_manager" },
    ]);
  });

  it("keeps a primary contact that has no membership role", async () => {
    const roster = await fetchCompanyRoster(FIRM);

    expect(roster).toEqual([{ contact: rcmManager, role: null }]);
  });

  it("returns an empty roster for a company without contacts", async () => {
    expect(await fetchCompanyRoster(99)).toEqual([]);
  });

  it("rejects with the HTTP status so an expired session logs out", async () => {
    fail(401, "PGRST303");

    await expect(fetchCompanyRoster(GROUP)).rejects.toMatchObject({
      status: 401,
    });
  });
});

describe("fetchAccountLinks", () => {
  it("returns the client practices of a firm sorted by name", async () => {
    const links = await fetchAccountLinks(FIRM);

    expect(names(links.clientPractices)).toEqual([
      "Test Group",
      "Test Solo Practice",
    ]);
    expect(links.billingFirms).toEqual([]);
  });

  it("returns the billing firms of a practice sorted by name", async () => {
    tables.companies.push({ id: 4, name: "Another RCM Firm" });
    tables.rcm_practice_links.push({
      rcm_company_id: 4,
      practice_company_id: GROUP,
    });

    const links = await fetchAccountLinks(GROUP);

    expect(names(links.billingFirms)).toEqual([
      "Another RCM Firm",
      "Test RCM Firm",
    ]);
    expect(links.clientPractices).toEqual([]);
  });

  it("returns both directions for an account that bills and is billed", async () => {
    tables.rcm_practice_links.push({
      rcm_company_id: GROUP,
      practice_company_id: SOLO,
    });

    const links = await fetchAccountLinks(GROUP);

    expect(names(links.billingFirms)).toEqual(["Test RCM Firm"]);
    expect(names(links.clientPractices)).toEqual(["Test Solo Practice"]);
  });

  it("returns empty lists for an account without links", async () => {
    expect(await fetchAccountLinks(99)).toEqual({
      billingFirms: [],
      clientPractices: [],
    });
  });
});

describe("fetchLinkableCompanies", () => {
  it("excludes the current account and sorts the others by name", async () => {
    expect(names(await fetchLinkableCompanies(GROUP))).toEqual([
      "Test RCM Firm",
      "Test Solo Practice",
    ]);
  });

  it("returns every company when there are more than one response holds", async () => {
    tables.companies = Array.from({ length: MAX_ROWS + 2 }, (_, index) => ({
      id: index + 1,
      name: `Test Practice ${index + 1}`,
    }));

    expect(await fetchLinkableCompanies(GROUP)).toHaveLength(MAX_ROWS + 1);
  });
});

describe("linking and unlinking", () => {
  it("links a billing firm to a practice", async () => {
    await linkRcmPractice(GROUP, SOLO);

    expect(tables).toEqual({
      ...buildTables(),
      rcm_practice_links: [
        ...buildTables().rcm_practice_links,
        { rcm_company_id: GROUP, practice_company_id: SOLO },
      ],
    });
  });

  it("removes only the link, not the accounts, contacts or notes", async () => {
    await unlinkRcmPractice(FIRM, GROUP);

    expect(tables).toEqual({
      ...buildTables(),
      rcm_practice_links: [{ rcm_company_id: FIRM, practice_company_id: SOLO }],
    });
  });

  it.each([
    [409, "23505", "These accounts are already linked."],
    [400, "23514", "An account cannot be linked to itself."],
    [
      403,
      "42501",
      "You cannot change this link. You may not have permission, or an account no longer exists.",
    ],
    [409, "23503", "One of these accounts no longer exists."],
    [500, "XX000", "The billing link could not be updated. Try again."],
  ])("explains a rejected change (%i, %s)", async (status, code, message) => {
    fail(status, code);

    const linkError = await linkRcmPractice(FIRM, SOLO).catch((e) => e);
    const unlinkError = await unlinkRcmPractice(FIRM, SOLO).catch((e) => e);

    expect(formatAccountLinkError(linkError)).toBe(message);
    expect(formatAccountLinkError(unlinkError)).toBe(message);
  });

  it("explains a failure that never reached the database", () => {
    expect(formatAccountLinkError(new TypeError("Failed to fetch"))).toBe(
      "The billing link could not be updated. Try again.",
    );
  });
});
