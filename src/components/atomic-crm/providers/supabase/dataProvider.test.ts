import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  CompanyTimelineEntry,
  LogContactActivityParams,
} from "../../types";
import { ContactActivityError } from "../commons/contactActivity";
import { getDataProvider } from "./dataProvider";

const rpc = vi.fn();
const upload = vi.fn();

vi.mock("./supabase", () => ({
  getSupabaseClient: () => ({
    rpc,
    auth: { getSession: async () => ({ data: { session: null } }) },
    storage: {
      from: () => ({
        upload,
        getPublicUrl: (path: string) => ({
          data: { publicUrl: `http://localhost:54321/storage/${path}` },
        }),
      }),
    },
  }),
}));

// Hoisted: config is read once, when the imports above load.
vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://localhost:54321",
    supabasePublishableKey: "test-key",
  };
});

describe("globalSearch", () => {
  it("rejects with the HTTP status so an expired session logs out", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "PGRST303", message: "JWT expired" },
      status: 401,
    });

    await expect(
      getDataProvider().globalSearch("acme", ["companies"], 10),
    ).rejects.toMatchObject({ status: 401 });
  });
});

describe("logContactActivity", () => {
  const activity: LogContactActivityParams["activity"] = {
    contact_id: "42",
    channel: "call",
    direction: "outbound",
    occurred_at: "2026-12-30T11:20:00.000Z",
    summary: "Confirmed 2:00 PM",
    outcome: "spoke",
  };
  const refuseWith = (hint: string | null, status = 400) =>
    rpc.mockResolvedValue({
      data: null,
      error: { code: "22023", message: "refused", hint },
      status,
    });

  beforeEach(() => {
    rpc.mockReset();
  });

  it("sends one command with the given request key and returns its ids", async () => {
    const saved = { event_id: 7, task_id: 9, replayed: false };
    rpc.mockResolvedValue({ data: [saved], error: null, status: 200 });

    const result = await getDataProvider().logContactActivity({
      requestKey: "form-1",
      activity: { ...activity, deal_id: "5" },
      followUp: {
        text: "Send the agreement",
        due_date: "2027-01-02T09:00:00.000Z",
        sales_id: "3",
      },
    });

    expect(result).toEqual(saved);
    expect(rpc.mock.calls).toEqual([
      [
        "log_contact_activity",
        {
          p_request_key: "form-1",
          p_activity: { ...activity, contact_id: 42, deal_id: 5 },
          p_follow_up: {
            text: "Send the agreement",
            due_date: "2027-01-02T09:00:00.000Z",
            sales_id: 3,
          },
        },
      ],
    ]);
  });

  it("sends no follow-up when there is none", async () => {
    rpc.mockResolvedValue({
      data: [{ event_id: 7, task_id: null, replayed: false }],
      error: null,
      status: 200,
    });

    await getDataProvider().logContactActivity({
      requestKey: "form-1",
      activity,
    });

    expect(rpc.mock.calls[0][1]).toEqual({
      p_request_key: "form-1",
      p_activity: { ...activity, contact_id: 42 },
      p_follow_up: null,
    });
  });

  it("maps a sensitive refusal", async () => {
    refuseWith("crm_activity_sensitive");

    const error = await getDataProvider()
      .logContactActivity({ requestKey: "form-1", activity })
      .catch((error) => error);

    expect(error).toBeInstanceOf(ContactActivityError);
    expect(error).toMatchObject({ code: "sensitive", status: 400 });
  });

  it.each([
    ["crm_activity_future", "future"],
    ["crm_activity_outcome_invalid", "outcome"],
    ["crm_activity_conflict", "conflict"],
    ["crm_request_key_conflict", "conflict"],
    ["crm_followup_owner_invalid", "followup_owner"],
    ["crm_activity_invalid", "invalid"],
  ])("maps the %s refusal to %s", async (hint, code) => {
    refuseWith(hint);

    await expect(
      getDataProvider().logContactActivity({ requestKey: "form-1", activity }),
    ).rejects.toMatchObject({ code });
  });

  it("keeps the HTTP status of any other failure, so an expired session logs out", async () => {
    refuseWith(null, 401);

    const error = await getDataProvider()
      .logContactActivity({ requestKey: "form-1", activity })
      .catch((error) => error);

    expect(error).not.toBeInstanceOf(ContactActivityError);
    expect(error).toMatchObject({ status: 401 });
  });
});

describe("contacts by id", () => {
  it("brings the company name of each contact, as the contact list does", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      Response.json([
        {
          id: 1,
          ...(String(input).includes("/contacts_summary?") && {
            company_name: "Summit Ortho",
          }),
        },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { data } = await getDataProvider()
      .getMany("contacts", { ids: [1] })
      .finally(() => vi.unstubAllGlobals());

    expect(data).toEqual([{ id: 1, company_name: "Summit Ortho" }]);
  });
});

describe("contact avatar", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    upload.mockReset().mockResolvedValue({ error: null });
    fetchMock.mockReset().mockImplementation(
      async () =>
        new Response(JSON.stringify([{ id: 1 }]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return () => vi.unstubAllGlobals();
  });

  // Body of the request that saves the contact through the REST API
  const savedContact = () => {
    const call = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/rest/v1/contacts"),
    );
    return JSON.parse(call![1].body);
  };

  const pickedPicture = () => ({
    src: "data:image/png;base64,iVBORw0KGgo=",
    title: "ada.png",
    rawFile: new File(["picture"], "ada.png", { type: "image/png" }),
  });

  it("stores a picture picked on creation and saves its public URL", async () => {
    await getDataProvider().create("contacts", {
      data: { first_name: "Ada", avatar: pickedPicture() },
    });

    expect(upload).toHaveBeenCalledTimes(1);
    const [path] = upload.mock.calls[0];
    expect(savedContact().avatar).toMatchObject({
      src: `http://localhost:54321/storage/${path}`,
      path,
      title: "ada.png",
    });
  });

  it("stores a picture picked on update and saves its public URL", async () => {
    await getDataProvider().update("contacts", {
      id: 1,
      data: { id: 1, avatar: pickedPicture() },
      previousData: { id: 1 },
    });

    expect(upload).toHaveBeenCalledTimes(1);
    const [path] = upload.mock.calls[0];
    expect(savedContact().avatar.src).toBe(
      `http://localhost:54321/storage/${path}`,
    );
  });

  it("keeps an automatically found avatar URL as is", async () => {
    const avatar = { src: "https://www.gravatar.com/avatar/abc?d=404" };

    await getDataProvider().update("contacts", {
      id: 1,
      data: { id: 1, avatar },
      previousData: { id: 1 },
    });

    expect(upload).not.toHaveBeenCalled();
    expect(savedContact().avatar).toEqual(avatar);
  });
});

describe("provider edit", () => {
  const fetchMock = vi.fn();
  const meta = { providerEdit: true };

  beforeEach(() => {
    rpc.mockReset().mockResolvedValue({
      data: [{ id: 1, revision: "revision-2" }],
      error: null,
      status: 200,
    });
    upload.mockReset().mockResolvedValue({ error: null });
    fetchMock.mockReset().mockImplementation(
      async () =>
        new Response(JSON.stringify([{ id: 1 }]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return () => vi.unstubAllGlobals();
  });

  it("creates a provider through the server rules and stores its picture", async () => {
    const { data } = await getDataProvider().create("contacts", {
      data: {
        first_name: "Test",
        avatar: {
          src: "data:image/png;base64,iVBORw0KGgo=",
          title: "test.png",
          rawFile: new File(["picture"], "test.png", { type: "image/png" }),
        },
      },
      meta,
    });

    const [path] = upload.mock.calls[0];
    expect(rpc).toHaveBeenCalledWith("save_provider_edit", {
      p_payload: {
        first_name: "Test",
        avatar: expect.objectContaining({ path }),
        channels_to_add: [],
      },
    });
    expect(data).toMatchObject({ id: 1, provider_revision: "revision-2" });
  });

  it("updates a provider through the server rules with the revision it read", async () => {
    await getDataProvider().update("contacts", {
      id: 1,
      data: { id: 1, title: "Surgeon", provider_revision: "revision-1" },
      previousData: { id: 1 },
      meta,
    });

    expect(rpc).toHaveBeenCalledWith("save_provider_edit", {
      p_payload: {
        id: 1,
        expected_revision: "revision-1",
        title: "Surgeon",
        channels_to_add: [],
      },
    });
  });

  it("rejects a save with the HTTP status so an expired session logs out", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "PGRST303", message: "JWT expired" },
      status: 401,
    });

    await expect(
      getDataProvider().create("contacts", {
        data: { first_name: "Test" },
        meta,
      }),
    ).rejects.toMatchObject({ status: 401 });
  });

  it("keeps an update without the flag, such as a new status, on the contact table", async () => {
    await getDataProvider().update("contacts", {
      id: 1,
      data: { status: "warm" },
      previousData: { id: 1 },
    });

    expect(rpc).not.toHaveBeenCalled();
    expect(String(fetchMock.mock.calls[0][0])).toContain("/rest/v1/contacts");
  });
});

describe("contact owner", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    rpc.mockReset().mockResolvedValue({
      data: [{ id: 1, revision: "revision-2" }],
      error: null,
      status: 200,
    });
    fetchMock.mockReset().mockImplementation(async () =>
      Response.json([{ id: 1 }], {
        headers: { "content-range": "0-0/1" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return () => vi.unstubAllGlobals();
  });

  it.each([2, null])(
    "sends only sales_id %s in the assignment PATCH",
    async (salesId) => {
      await getDataProvider().update("contacts", {
        id: 1,
        data: { sales_id: salesId },
        previousData: { id: 1 },
      });

      const [url, { method, body }] = fetchMock.mock.calls[0];
      expect(String(url)).toContain("/rest/v1/contacts?id=eq.1");
      expect(method).toBe("PATCH");
      expect(JSON.parse(body)).toEqual({ sales_id: salesId });
    },
  );

  it("asks for contacts whose owner is null", async () => {
    await getDataProvider().getList("contacts", {
      filter: { "sales_id@is": "null" },
      pagination: { page: 1, perPage: 25 },
      sort: { field: "last_seen", order: "DESC" },
    });

    const { searchParams } = new URL(String(fetchMock.mock.calls[0][0]));
    expect(searchParams.get("sales_id")).toBe("is.null");
  });

  it("sends a null owner to save_provider_edit once it is cleared", async () => {
    await getDataProvider().update("contacts", {
      id: 1,
      data: { id: 1, sales_id: null, provider_revision: "revision-1" },
      previousData: { id: 1, sales_id: 2 },
      meta: { providerEdit: true },
    });

    expect(rpc).toHaveBeenCalledWith("save_provider_edit", {
      p_payload: expect.objectContaining({ id: 1, sales_id: null }),
    });
  });
});

describe("activity log", () => {
  it("asks for the newest first, undated entries last, with the id as tie-break", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) =>
      Response.json([], { headers: { "Content-Range": "*/0" } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await getDataProvider()
      .getList("activity_log", {
        filter: { company_id: 7 },
        pagination: { page: 2, perPage: 20 },
        sort: { field: "date", order: "DESC" },
      })
      .finally(() => vi.unstubAllGlobals());

    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(Object.fromEntries(url.searchParams)).toEqual({
      company_id: "eq.7",
      order: "date.desc.nullslast,id.desc.nullslast",
      offset: "20",
      limit: "20",
    });
  });
});

describe("contact timeline", () => {
  const fetchMock = vi.fn();
  const pagination = { page: 2, perPage: 20 };
  const sort = { field: "id", order: "ASC" } as const;

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    return () => vi.unstubAllGlobals();
  });

  it("asks for one contact's outreach, newest first with the id as tie-break, 20 per page", async () => {
    const rows = [
      {
        id: "event.7.42",
        contact_id: 42,
        occurred_at: "2026-12-01T10:00:00+00:00",
        entry_kind: "call",
        entry_group: "outreach",
        event_id: 7,
      },
    ];
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(rows), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Content-Range": "20-20/21",
        },
      }),
    );

    const result = await getDataProvider().getList("contact_timeline", {
      filter: { contact_id: 42, entry_group: "outreach" },
      pagination,
      sort,
    });

    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe("/rest/v1/contact_timeline");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      contact_id: "eq.42",
      entry_group: "eq.outreach",
      order: "occurred_at.desc,id.desc.nullslast",
      offset: "20",
      limit: "20",
    });
    expect(result).toEqual({ data: rows, total: 21 });
  });

  it("asks for every group when the group is left undefined", async () => {
    fetchMock.mockResolvedValue(
      new Response("[]", {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Content-Range": "*/0",
        },
      }),
    );

    await getDataProvider().getList("contact_timeline", {
      filter: { contact_id: 42, entry_group: undefined },
      pagination,
      sort,
    });

    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.searchParams.get("contact_id")).toBe("eq.42");
    expect(url.searchParams.has("entry_group")).toBe(false);
  });

  it("leaves the entry for the contact being added out of the query", async () => {
    fetchMock.mockResolvedValue(
      new Response("[]", {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Content-Range": "*/0",
        },
      }),
    );

    await getDataProvider().getList("contact_timeline", {
      filter: { contact_id: 42, "entry_kind@neq": "contact_added" },
      pagination,
      sort,
    });

    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.searchParams.get("contact_id")).toBe("eq.42");
    expect(url.searchParams.get("entry_kind")).toBe("neq.contact_added");
  });

  it("asks for the contact whose id is zero", async () => {
    fetchMock.mockResolvedValue(
      new Response("[]", {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Content-Range": "*/0",
        },
      }),
    );

    await getDataProvider().getList("contact_timeline", {
      filter: { contact_id: 0 },
      pagination,
      sort,
    });

    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.searchParams.get("contact_id")).toBe("eq.0");
  });

  it("rejects a timeline read without a contact", async () => {
    await expect(
      getDataProvider().getList("contact_timeline", {
        filter: { entry_group: "note" },
        pagination,
        sort,
      }),
    ).rejects.toThrow("contact_id");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("company timeline", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    return () => vi.unstubAllGlobals();
  });

  const respondWith = (rows: CompanyTimelineEntry[], range: string) =>
    fetchMock.mockResolvedValue(
      Response.json(rows, { headers: { "Content-Range": range } }),
    );
  const listTimeline = (filter: object) =>
    getDataProvider().getList<CompanyTimelineEntry>("company_timeline", {
      filter,
      pagination: { page: 2, perPage: 20 },
      sort: { field: "id", order: "ASC" },
    });
  const getRequestedUrl = () => new URL(String(fetchMock.mock.calls[0][0]));

  it("asks for one company's history, newest first with the id as tie-break, 20 per page", async () => {
    const shared = {
      company_id: 42,
      contact_id: null,
      actor_kind: null,
      actor_sales_id: null,
      direction: null,
      summary: null,
      interest: null,
      outcome: null,
      source_url: null,
      note_id: null,
      draft_id: null,
      deal_id: null,
      event_id: null,
      inbox_address: null,
      subject: null,
    };
    const rows: CompanyTimelineEntry[] = [
      {
        ...shared,
        id: "event.7.42",
        occurred_at: "2026-12-05T10:00:00+00:00",
        entry_kind: "email",
        entry_group: "outreach",
        direction: "inbound",
        event_id: 7,
        inbox_address: "office@example.com",
      },
      {
        ...shared,
        id: "deal_note.4.42",
        occurred_at: "2026-12-04T10:00:00+00:00",
        entry_kind: "deal_note",
        entry_group: "note",
        note_id: 4,
        deal_id: 5,
      },
      {
        ...shared,
        id: "contact_note.3.42",
        contact_id: 9,
        occurred_at: "2026-12-03T10:00:00+00:00",
        entry_kind: "note",
        entry_group: "note",
        note_id: 3,
      },
      {
        ...shared,
        id: "deal.5.42",
        occurred_at: "2026-12-02T10:00:00+00:00",
        entry_kind: "deal_added",
        entry_group: "record",
        deal_id: 5,
      },
      {
        ...shared,
        id: "company.42.42",
        occurred_at: "2026-12-01T10:00:00+00:00",
        entry_kind: "company_added",
        entry_group: "record",
        actor_kind: "person",
        actor_sales_id: 2,
      },
    ];
    respondWith(rows, "20-24/25");

    const result = await listTimeline({ company_id: 42 });

    expect(getRequestedUrl().pathname).toBe("/rest/v1/company_timeline");
    expect(Object.fromEntries(getRequestedUrl().searchParams)).toEqual({
      company_id: "eq.42",
      order: "occurred_at.desc,id.desc.nullslast",
      offset: "20",
      limit: "20",
    });
    expect(result).toEqual({ data: rows, total: 25 });
  });

  it.each([
    [{ entry_group: "note" }, "eq.note", null],
    [{ entry_group: undefined }, null, null],
    [{ "entry_kind@neq": "company_added" }, null, "neq.company_added"],
    [
      { "entry_kind@not.in": "(draft,deal_added,deal_note)" },
      null,
      "not.in.(draft,deal_added,deal_note)",
    ],
  ])(
    "narrows the history by group and kind: %o",
    async (filter, group, kind) => {
      respondWith([], "*/0");

      await listTimeline({ company_id: 42, ...filter });

      const { searchParams } = getRequestedUrl();
      expect(searchParams.get("company_id")).toBe("eq.42");
      expect(searchParams.get("entry_group")).toBe(group);
      expect(searchParams.get("entry_kind")).toBe(kind);
    },
  );

  it("asks for the company whose id is zero", async () => {
    respondWith([], "*/0");

    await listTimeline({ company_id: 0 });

    expect(getRequestedUrl().searchParams.get("company_id")).toBe("eq.0");
  });

  it.each([
    {},
    { company_id: undefined },
    { company_id: null },
    { company_id: "" },
  ])("rejects a history read without a company: %o", async (filter) => {
    await expect(listTimeline(filter)).rejects.toThrow(
      "company_timeline requires a company_id filter",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("companies whose vendor is not known", () => {
  const fetchMock = vi.fn();
  const NOT_KNOWN =
    "(company_type.eq.provider,or(vendor_arrangement.is.null,vendor_arrangement.eq.not_known))";

  beforeEach(() => {
    fetchMock.mockReset().mockImplementation(
      async () =>
        new Response("[]", {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Content-Range": "*/0",
          },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return () => vi.unstubAllGlobals();
  });

  const requestedFilters = async (filter: Record<string, unknown>) => {
    await getDataProvider().getList("companies", {
      filter,
      pagination: { page: 1, perPage: 25 },
      sort: { field: "name", order: "ASC" },
    });
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe("/rest/v1/companies_summary");
    const {
      order: _order,
      offset: _offset,
      limit: _limit,
      ...filters
    } = Object.fromEntries(url.searchParams);
    return filters;
  };

  it("asks for providers without an answer", async () => {
    expect(
      await requestedFilters({ vendor_arrangement: "not_known", size: 50 }),
    ).toEqual({ and: NOT_KNOWN, size: "eq.50" });
  });

  it("combines the search with Not known, so only matching providers return", async () => {
    expect(
      await requestedFilters({ vendor_arrangement: "not_known", q: "spine" }),
    ).toEqual({
      and: NOT_KNOWN,
      or: "(name.ilike.*spine*,phone_number.ilike.*spine*,website.ilike.*spine*,zipcode.ilike.*spine*,city.ilike.*spine*,state_abbr.ilike.*spine*)",
    });
  });

  it("keeps the company type, so RCM companies never match", async () => {
    expect(
      await requestedFilters({
        vendor_arrangement: "not_known",
        company_type: "rcm",
      }),
    ).toEqual({ and: NOT_KNOWN, company_type: "eq.rcm" });
  });

  it("asks for In house as it is", async () => {
    expect(await requestedFilters({ vendor_arrangement: "in_house" })).toEqual({
      vendor_arrangement: "eq.in_house",
    });
  });
});

describe("companies of one vendor", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    return () => vi.unstubAllGlobals();
  });

  const requestedFilters = async (
    filter: Record<string, unknown>,
    vendorIds: number[],
  ) => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const isVendorLookup = new URL(String(input)).searchParams.has("name");
      const rows = isVendorLookup ? vendorIds.map((id) => ({ id })) : [];
      return new Response(JSON.stringify(rows), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Content-Range": `*/${rows.length}`,
        },
      });
    });
    await getDataProvider().getList("companies", {
      filter,
      pagination: { page: 1, perPage: 25 },
      sort: { field: "name", order: "ASC" },
    });
    return fetchMock.mock.calls.map(([input]) => {
      const {
        order: _order,
        offset: _offset,
        limit: _limit,
        select: _select,
        ...filters
      } = Object.fromEntries(new URL(String(input)).searchParams);
      return filters;
    });
  };

  it("asks for practices with the name or a link to a company of that name", async () => {
    expect(
      await requestedFilters(
        { vendor_name: "Synthetic RCM", q: "spine" },
        [1, 9],
      ),
    ).toEqual([
      { name: "eq.Synthetic RCM", company_type: "eq.rcm" },
      {
        and: '(or(vendor_name.eq."Synthetic RCM",vendor_company_id.in.(1,9)))',
        or: "(name.ilike.*spine*,phone_number.ilike.*spine*,website.ilike.*spine*,zipcode.ilike.*spine*,city.ilike.*spine*,state_abbr.ilike.*spine*)",
      },
    ]);
  });

  it("quotes a name that holds PostgREST syntax", async () => {
    const [, filters] = await requestedFilters(
      { vendor_name: 'Halo, "The" (West) \\ Co.' },
      [1],
    );

    expect(filters).toEqual({
      and: '(or(vendor_name.eq."Halo, \\"The\\" (West) \\\\ Co.",vendor_company_id.in.(1)))',
    });
  });

  it("asks for the name alone when no company in the CRM has it", async () => {
    const [, filters] = await requestedFilters(
      { vendor_name: "Halo Billing" },
      [],
    );

    expect(filters).toEqual({ vendor_name: "eq.Halo Billing" });
  });

  it("keeps both conditions when an address asks for a vendor and Not known", async () => {
    const [, filters] = await requestedFilters(
      { vendor_name: "Synthetic RCM", vendor_arrangement: "not_known" },
      [1],
    );

    expect(filters).toEqual({
      and: '(company_type.eq.provider,or(vendor_arrangement.is.null,vendor_arrangement.eq.not_known),or(vendor_name.eq."Synthetic RCM",vendor_company_id.in.(1)))',
    });
  });
});

describe("deals of a company", () => {
  it("breaks name ties by id, so pages neither repeat nor skip a deal", async () => {
    const fetchMock = vi.fn(
      async (_url: string) =>
        new Response("[]", {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Content-Range": "*/0",
          },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await getDataProvider()
      .getManyReference("deals", {
        target: "company_id",
        id: 1,
        filter: { "archived_at@is": null },
        pagination: { page: 2, perPage: 25 },
        sort: { field: "name", order: "ASC" },
      })
      .finally(() => vi.unstubAllGlobals());

    const { searchParams } = new URL(fetchMock.mock.calls[0][0]);
    expect(Object.fromEntries(searchParams)).toMatchObject({
      archived_at: "is.null",
      company_id: "eq.1",
      offset: "25",
      order: "name.asc,id.asc",
    });
  });
});

describe("deals filtered from the side menu", () => {
  const fetchMock = vi.fn();
  const OPEN = "stage.not.in.(won,lost)";

  beforeEach(() => {
    vi.setSystemTime(new Date(2026, 11, 30, 10, 5));
    fetchMock
      .mockReset()
      .mockImplementation(async () =>
        Response.json([], { headers: { "Content-Range": "*/0" } }),
      );
    vi.stubGlobal("fetch", fetchMock);
    return () => {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    };
  });

  const requestedFilters = async (filter: Record<string, unknown>) => {
    await getDataProvider().getList("deals", {
      filter,
      pagination: { page: 1, perPage: 100 },
      sort: { field: "index", order: "DESC" },
    });
    const {
      order: _order,
      offset: _offset,
      limit: _limit,
      ...filters
    } = Object.fromEntries(
      new URL(String(fetchMock.mock.lastCall![0])).searchParams,
    );
    return filters;
  };

  it.each([
    [
      { expected_close: "past-due" },
      `(${OPEN},expected_closing_date.lt.2026-12-30)`,
    ],
    [
      { expected_close: "this-month" },
      `(${OPEN},expected_closing_date.gte.2026-12-30,expected_closing_date.lte.2026-12-31)`,
    ],
    [
      { expected_close: "next-month" },
      `(${OPEN},expected_closing_date.gte.2027-01-01,expected_closing_date.lte.2027-01-31)`,
    ],
    [
      { expected_close: "later" },
      `(${OPEN},expected_closing_date.gte.2027-02-01)`,
    ],
    [
      { after_signing: "needs-onboarding" },
      "(stage.eq.won,onboarded_on.is.null,first_used_on.is.null)",
    ],
    [
      { after_signing: "waiting-first-use" },
      "(stage.eq.won,onboarded_on.not.is.null,first_used_on.is.null)",
    ],
    [{ after_signing: "in-use" }, "(stage.eq.won,first_used_on.not.is.null)"],
    [
      { expected_close: "later", after_signing: "in-use" },
      `(${OPEN},expected_closing_date.gte.2027-02-01,stage.eq.won,first_used_on.not.is.null)`,
    ],
    [{ expected_close: "someday" }, "(id.eq.-1)"],
    [{ after_signing: "someday" }, "(id.eq.-1)"],
  ])("asks for %j in the viewer's month", async (filter, and) => {
    expect(await requestedFilters(filter)).toEqual({ and });
  });

  it("combines with the company, the category, the owner and a search", async () => {
    expect(
      await requestedFilters({
        "archived_at@is": null,
        "categories@ov": '{"Practice pilot"}',
        company_id: 2,
        expected_close: "past-due",
        q: "zebra",
        sales_id: 0,
      }),
    ).toEqual({
      and: `(${OPEN},expected_closing_date.lt.2026-12-30)`,
      archived_at: "is.null",
      categories: 'ov.{"Practice pilot"}',
      company_id: "eq.2",
      or: "(name.ilike.*zebra*,description.ilike.*zebra*)",
      sales_id: "eq.0",
    });
  });

  it("sends no condition for an empty choice", async () => {
    expect(
      await requestedFilters({ expected_close: "", after_signing: undefined }),
    ).toEqual({});
  });
});
