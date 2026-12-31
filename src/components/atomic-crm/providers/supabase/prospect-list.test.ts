import { beforeEach, describe, expect, it, vi } from "vitest";

import { getDataProvider } from "./dataProvider";

const MAX_ROWS = 1000;

type Row = Record<string, unknown>;

const { fetchMock } = vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://localhost:54321",
    supabasePublishableKey: "test-key",
  };
  return { fetchMock: vi.fn() };
});

vi.mock("./supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://localhost:54321", "test-key", {
    auth: { persistSession: false },
    global: { fetch: fetchMock },
  });
  return { getSupabaseClient: () => client };
});

// Answers like PostgREST: offset and limit apply, and max_rows caps every response.
const serveTables = (tables: Record<string, Row[]>, failingView?: string) => {
  fetchMock.mockImplementation(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const table = url.pathname.split("/").pop()!;
      if (table === failingView) {
        return Response.json({ message: "JWT expired" }, { status: 401 });
      }
      const rows = ["id", "contact_id"].reduce((matching, column) => {
        const idFilter = url.searchParams.get(column);
        if (!idFilter) return matching;
        const ids = idFilter.match(/\d+/g)?.map(Number) ?? [];
        return matching.filter(
          (row) =>
            ids.includes(row[column] as number) !==
            idFilter.startsWith("not.in"),
        );
      }, tables[table] ?? []);
      const scope = url.searchParams.get("scope")?.replace("eq.", "");
      const scopedRows = rows.filter((row) => !scope || row.scope === scope);
      const accept = new Headers(
        input instanceof Request ? input.headers : init?.headers,
      ).get("accept");
      if (accept?.includes("pgrst.object")) return Response.json(scopedRows[0]);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const limit = Number(url.searchParams.get("limit") ?? MAX_ROWS);
      return Response.json(
        scopedRows.slice(offset, offset + Math.min(limit, MAX_ROWS)),
        { headers: { "content-range": `0-0/${scopedRows.length}` } },
      );
    },
  );
};

// Like Postgres, promises nothing about rows that the order leaves tied: here, their order depends on the limit.
const answerInOrder = (rows: Row[], url: URL) => {
  const offset = Number(url.searchParams.get("offset"));
  const limit = Number(url.searchParams.get("limit"));
  const columns = url.searchParams.get("order")!.split(",");
  const compare = (a: Row, b: Row) =>
    columns
      .map((column) => column.split("."))
      .map(([name, direction]) => {
        const difference = Number(a[name]) - Number(b[name]);
        return direction === "asc" ? difference : -difference;
      })
      .find((difference) => difference !== 0) ?? 0;
  const stored = limit === MAX_ROWS ? rows : [...rows].reverse();
  return Response.json(
    [...stored].sort(compare).slice(offset, offset + limit),
    {
      headers: { "content-range": `0-0/${rows.length}` },
    },
  );
};

const listContacts = (filter: Row = {}) =>
  getDataProvider().getList("contacts", {
    filter,
    meta: { prospect: true },
    pagination: { page: 1, perPage: 25 },
    sort: { field: "id", order: "ASC" },
  });

const getProspect = async (id: number) => {
  const { data } = await getDataProvider().getOne("contacts", {
    id,
    meta: { prospect: true },
  });
  return data.prospect;
};

const requestedTables = () =>
  fetchMock.mock.calls.map(([input]) =>
    new URL(input instanceof Request ? input.url : String(input)).pathname
      .split("/")
      .pop(),
  );

const cohort = (ids: number[]) => ({
  contact_research: ids.map((contact_id) => ({ contact_id })),
  contact_research_snapshots: ids.map((contact_id) => ({
    contact_sources: { contact_id },
  })),
});

const contacts = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ id: index + 1 }));

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  return () => vi.unstubAllGlobals();
});

describe("prospect list", () => {
  it.each([
    ["contact_research", { prospect_cohort: "priority" }],
    ["contact_outreach_eligibility", { prospect_contactable: true }],
    ["contact_restrictions", {}],
  ])(
    "rejects the contact list when a prospect view read fails: %s",
    async (view, filter) => {
      serveTables(
        {
          contacts_summary: contacts(1),
          contact_reachability: [{ contact_id: 1 }],
          ...cohort([1]),
        },
        view,
      );

      await expect(listContacts(filter)).rejects.toMatchObject({ status: 401 });
    },
  );

  it("reports blocked before direct, direct before shared, and no channel last", async () => {
    serveTables({
      contacts_summary: contacts(5),
      contact_restrictions: [{ contact_id: 1 }],
      contact_outreach_eligibility: [
        { contact_id: 1, scope: "direct", is_eligible: true },
        { contact_id: 2, scope: "shared", is_eligible: false },
        { contact_id: 3, scope: "shared", is_eligible: true },
        { contact_id: 3, scope: "direct", is_eligible: true },
        { contact_id: 4, scope: "direct", is_eligible: false },
        { contact_id: 4, scope: "shared", is_eligible: true },
      ],
    });

    const { data } = await listContacts();

    expect(data.map(({ prospect }) => prospect.channel_status)).toEqual([
      "blocked",
      "blocked",
      "direct",
      "shared",
      "none",
    ]);
  });

  it.each([
    ["last_seen", "DESC"],
    ["last_seen", "ASC"],
    ["first_name", "ASC"],
  ] as const)(
    "lists contacts with the same %s (%s) in one order at every page size",
    async (field, order) => {
      const rows = contacts(100).map(({ id }) => ({
        id,
        [field]: id === 1 ? 2 : 1,
      }));
      fetchMock.mockImplementation(async (input: RequestInfo | URL) =>
        answerInOrder(rows, new URL(String(input))),
      );
      const listIds = async (page: number, perPage: number) => {
        const { data } = await getDataProvider().getList("contacts", {
          filter: {},
          pagination: { page, perPage },
          sort: { field, order },
        });
        return data.map(({ id }) => id);
      };

      const wholeList = await listIds(1, 1000);
      const pages = [...(await listIds(1, 25)), ...(await listIds(2, 25))];

      expect(wholeList).toHaveLength(100);
      expect(pages).toEqual(wholeList.slice(0, 50));
    },
  );

  it("keeps cohort members listed after the first 1,000 rows", async () => {
    serveTables({
      contacts_summary: contacts(1300),
      ...cohort(contacts(1200).map(({ id }) => id)),
    });

    const { total } = await listContacts({ prospect_cohort: "priority" });

    expect(total).toBe(1200);
  });

  it("offers the direct channel before the shared one, and none to a contact that cannot be reached", async () => {
    const shared = { scope: "shared", kind: "phone", value: "+1 555 010 0100" };
    const direct = {
      scope: "direct",
      kind: "email",
      value: "a@example.invalid",
    };
    serveTables({
      contacts_summary: contacts(5),
      contact_restrictions: [{ contact_id: 1 }],
      contact_outreach_eligibility: [
        { contact_id: 1, ...direct, is_eligible: true },
        { contact_id: 2, ...shared, is_eligible: true },
        { contact_id: 2, ...direct, is_eligible: true },
        { contact_id: 3, ...direct, is_eligible: false },
        { contact_id: 3, ...shared, is_eligible: true },
        { contact_id: 4, ...direct, is_eligible: false },
      ],
    });

    const { data } = await listContacts();

    expect(data.map(({ prospect }) => prospect.outreach_channel)).toEqual([
      null,
      { kind: "email", value: "a@example.invalid" },
      { kind: "phone", value: "+1 555 010 0100" },
      null,
      null,
    ]);
  });

  it("reads the same status and channel for a single contact", async () => {
    const channel = { scope: "direct", kind: "email", is_eligible: true };
    serveTables({
      contacts_summary: contacts(2),
      contact_restrictions: [{ contact_id: 1 }],
      contact_outreach_eligibility: [
        { ...channel, contact_id: 1, value: "restricted@example.invalid" },
        { ...channel, contact_id: 2, value: "open@example.invalid" },
      ],
    });

    await expect(getProspect(1)).resolves.toEqual({
      channel_status: "blocked",
      outreach_channel: null,
    });
    await expect(getProspect(2)).resolves.toEqual({
      channel_status: "direct",
      outreach_channel: { kind: "email", value: "open@example.invalid" },
    });
  });

  it.each(["contact_restrictions", "contact_outreach_eligibility"])(
    "rejects a single contact when a prospect view read fails: %s",
    async (view) => {
      serveTables({ contacts_summary: contacts(1) }, view);

      await expect(getProspect(1)).rejects.toMatchObject({ status: 401 });
    },
  );

  it("returns no contact when the priority cohort is empty, without asking for contacts", async () => {
    serveTables({ contacts_summary: contacts(3), ...cohort([]) });

    await expect(
      listContacts({ prospect_cohort: "priority" }),
    ).resolves.toMatchObject({ data: [], total: 0 });
    expect(requestedTables()).not.toContain("contacts_summary");
  });

  it.each([
    [{ prospect_contactable: true }, [1, 2]],
    [{ prospect_contactable: false }, [3]],
    [{ prospect_cohort: "priority", prospect_contactable: true }, [2]],
    [{ prospect_cohort: "priority", prospect_contactable: false }, [3]],
  ])("lists only the contacts matching %o", async (filter, expectedIds) => {
    serveTables({
      contacts_summary: contacts(3),
      contact_reachability: contacts(3).map(({ id }) => ({ contact_id: id })),
      ...cohort([2, 3]),
      contact_outreach_eligibility: [
        { contact_id: 1, scope: "direct", is_eligible: true },
        { contact_id: 2, scope: "shared", is_eligible: true },
        { contact_id: 3, scope: "direct", is_eligible: false },
      ],
    });

    const { data } = await listContacts(filter);

    expect(data.map(({ id }) => id)).toEqual(expectedIds);
  });
});
