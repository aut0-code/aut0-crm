import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  CompanyTimelineEntry,
  ContactTimelineEntry,
  LogContactActivityInput,
  LogContactActivityParams,
} from "../../types";
import { ContactActivityError } from "../commons/contactActivity";
import type { Db } from "./dataGenerator/types";
import { createDataProvider } from "./dataProvider";

describe("fakerest dataProvider", () => {
  it("removes a deleted tag from contacts without touching other fields", async () => {
    const lastSeen = "2020-01-01T00:00:00.000Z";
    const dataProvider = createDataProvider({
      db: {
        tags: [
          { id: 1, name: "vip", color: "#fff" },
          { id: 2, name: "lead", color: "#000" },
        ],
        contacts: [
          { id: 1, first_name: "Ann", tags: [1, 2], last_seen: lastSeen },
          { id: 2, first_name: "Bob", tags: [2], last_seen: lastSeen },
        ],
      } as unknown as Db,
      latency: 0,
      silent: true,
    });

    await dataProvider.delete("tags", { id: 1 });

    const { data: contacts } = await dataProvider.getMany("contacts", {
      ids: [1, 2],
    });
    expect(contacts.map((c) => c.tags)).toEqual([[2], [2]]);
    expect(contacts.map((c) => c.last_seen)).toEqual([lastSeen, lastSeen]);
  });

  it("ignores unknown ids when getting many tags", async () => {
    const dataProvider = createDataProvider({
      db: { tags: [{ id: 2, name: "lead", color: "#000" }] } as unknown as Db,
      latency: 0,
      silent: true,
    });

    const { data: tags } = await dataProvider.getMany("tags", { ids: [1, 2] });

    expect(tags.map((tag) => tag.id)).toEqual([2]);
  });

  it("ignores unknown ids when getting many contacts", async () => {
    const dataProvider = createDataProvider({
      db: { contacts: [{ id: 2, first_name: "Ann" }] } as unknown as Db,
      latency: 0,
      silent: true,
    });

    const { data: contacts } = await dataProvider.getMany("contacts", {
      ids: [1, 2],
    });

    expect(contacts.map((contact) => contact.id)).toEqual([2]);
  });

  it("lists a task created in the app before older ones in the global search", async () => {
    const dataProvider = createDataProvider({
      db: {
        companies: [],
        contacts: [{ id: 1, first_name: "Ann", nb_tasks: 1 }],
        deals: [],
        contact_notes: [],
        deal_notes: [],
        tasks: [
          {
            id: 1,
            contact_id: 1,
            text: "Call back",
            created_at: "2020-01-01T00:00:00.000Z",
            done_date: null,
          },
        ],
      } as unknown as Db,
      latency: 0,
      silent: true,
    });

    await dataProvider.create("tasks", {
      data: { contact_id: 1, text: "Call again", done_date: null },
    });
    const results = await dataProvider.globalSearch("call", ["tasks"], 10);

    expect(results.map((result) => result.title)).toEqual([
      "Call again",
      "Call back",
    ]);
  });

  it("finds an old contact in the global search despite many newer notes mentioning them", async () => {
    const dataProvider = createDataProvider({
      db: {
        companies: [],
        contacts: [
          {
            id: 1,
            first_name: "Marc",
            last_name: "Durand",
            first_seen: "2021-03-01T00:00:00.000Z",
          },
        ],
        deals: [],
        tasks: [],
        contact_notes: Array.from({ length: 20 }, (_, index) => ({
          id: index + 1,
          contact_id: 1,
          text: `Called Marc about the renewal (${index})`,
          date: "2026-09-01T00:00:00.000Z",
          attachments: [],
        })),
        deal_notes: [],
      } as unknown as Db,
      latency: 0,
      silent: true,
    });

    const results = await dataProvider.globalSearch(
      "marc",
      ["contacts", "contact_notes"],
      10,
    );

    expect(
      results.filter((result) => result.resource === "contacts"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.resource === "contact_notes"),
    ).toHaveLength(10);
  });

  it("lists contacts named like the query before contacts whose background mentions it", async () => {
    const dataProvider = createDataProvider({
      db: {
        companies: [],
        contacts: [
          {
            id: 1,
            first_name: "Alice",
            last_name: "Martin",
            background: "Introduced by John Doe",
            first_seen: "2025-01-01T00:00:00.000Z",
          },
          {
            id: 2,
            first_name: "John",
            last_name: "Doe",
            first_seen: "2020-01-01T00:00:00.000Z",
          },
        ],
        deals: [],
        tasks: [],
        contact_notes: [],
        deal_notes: [],
      } as unknown as Db,
      latency: 0,
      silent: true,
    });

    const results = await dataProvider.globalSearch(
      "john doe",
      ["contacts"],
      10,
    );

    expect(results.map((result) => result.title)).toEqual([
      "John Doe",
      "Alice Martin",
    ]);
  });

  it("finds a deal in the global search by any of its categories", async () => {
    const dataProvider = createDataProvider({
      db: {
        companies: [],
        contacts: [],
        deals: [
          {
            id: 1,
            name: "Acme rebrand",
            categories: ["copywriting", "design"],
            description: "New logo",
          },
          { id: 2, name: "Design review", description: "No categories" },
        ],
        tasks: [],
        contact_notes: [],
        deal_notes: [],
      } as unknown as Db,
      latency: 0,
      silent: true,
    });

    const copyResults = await dataProvider.globalSearch("copy", ["deals"], 10);
    const designResults = await dataProvider.globalSearch(
      "design",
      ["deals"],
      10,
    );

    expect(copyResults.map((result) => result.content)).toEqual([
      "copywriting · design · New logo",
    ]);
    expect(designResults.map((result) => result.title).sort()).toEqual([
      "Acme rebrand",
      "Design review",
    ]);
  });

  describe("companies whose vendor is not known", () => {
    const dataProvider = createDataProvider({
      db: {
        companies: [
          { id: 1, name: "Aspen Spine", company_type: "provider" },
          {
            id: 2,
            name: "Boulder Spine",
            company_type: "provider",
            vendor_arrangement: "not_known",
          },
          {
            id: 3,
            name: "Cedar Spine",
            company_type: "provider",
            vendor_arrangement: "in_house",
          },
          {
            id: 4,
            name: "Denver Dental",
            company_type: "provider",
            vendor_arrangement: null,
          },
          { id: 5, name: "Spine Billing", company_type: "rcm" },
        ],
      } as unknown as Db,
      latency: 0,
      silent: true,
    });
    const listCompanies = async (
      filter: Record<string, unknown>,
      perPage = 25,
    ) => {
      const { data, total } = await dataProvider.getList("companies", {
        filter: { vendor_arrangement: "not_known", ...filter },
        pagination: { page: 1, perPage },
        sort: { field: "name", order: "ASC" },
      });
      return { names: data.map(({ name }) => name), total };
    };

    it("combines the search with Not known, so only matching providers return", async () => {
      expect(await listCompanies({ q: "spine" })).toEqual({
        names: ["Aspen Spine", "Boulder Spine"],
        total: 2,
      });
    });

    it("counts every match across pages", async () => {
      expect(await listCompanies({}, 2)).toEqual({
        names: ["Aspen Spine", "Boulder Spine"],
        total: 3,
      });
    });

    it("never matches an RCM company", async () => {
      expect(await listCompanies({ company_type: "rcm" })).toEqual({
        names: [],
        total: 0,
      });
    });
  });

  describe("companies of one vendor", () => {
    const linked = {
      company_type: "provider",
      vendor_arrangement: "outside_vendor",
      vendor_company_id: 1,
    };
    const dataProvider = createDataProvider({
      db: {
        companies: [
          { id: 1, name: "Synthetic RCM", company_type: "rcm" },
          { id: 2, name: "Aspen Spine", ...linked },
          {
            id: 3,
            name: "Boulder Spine",
            ...linked,
            vendor_name: "Synthetic RCM",
          },
          {
            id: 4,
            name: "Cedar Dental",
            ...linked,
            vendor_company_id: null,
            vendor_name: "Synthetic RCM",
          },
          {
            id: 5,
            name: "Denver Spine",
            ...linked,
            vendor_company_id: null,
            vendor_name: "Halo Billing",
          },
        ],
      } as unknown as Db,
      latency: 0,
      silent: true,
    });
    const listIds = async (filter: Record<string, unknown>, perPage = 25) => {
      const { data, total } = await dataProvider.getList("companies", {
        filter,
        pagination: { page: 1, perPage },
        sort: { field: "id", order: "ASC" },
      });
      return { ids: data.map(({ id }) => id), total };
    };

    it("returns practices linked to the vendor as well as those with its name", async () => {
      expect(await listIds({ vendor_name: "Synthetic RCM" })).toEqual({
        ids: [2, 3, 4],
        total: 3,
      });
    });

    it("combines with the search and counts across pages", async () => {
      expect(
        await listIds({ vendor_name: "Synthetic RCM", q: "spine" }, 1),
      ).toEqual({ ids: [2], total: 2 });
    });

    it("matches a vendor that is not in the CRM by its name", async () => {
      expect(await listIds({ vendor_name: "Halo Billing" })).toEqual({
        ids: [5],
        total: 1,
      });
    });

    it("returns nothing for an unknown vendor", async () => {
      expect(await listIds({ vendor_name: "Nobody" })).toEqual({
        ids: [],
        total: 0,
      });
    });
  });

  describe("deals filtered from the side menu", () => {
    const deal = { stage: "initial", sales_id: 0 };
    const dataProvider = createDataProvider({
      db: {
        deals: [
          { ...deal, id: 1, expected_closing_date: "2026-12-29" },
          { ...deal, id: 2, expected_closing_date: "2026-12-31" },
          { ...deal, id: 3, expected_closing_date: "2027-01-01", sales_id: 1 },
          { ...deal, id: 4, expected_closing_date: "2027-01-31" },
          { ...deal, id: 5, expected_closing_date: "2027-02-01" },
          { ...deal, id: 6, expected_closing_date: null },
          {
            id: 7,
            stage: "won",
            expected_closing_date: "2026-12-29",
            onboarded_on: null,
            first_used_on: null,
          },
          { id: 8, stage: "won", onboarded_on: "2026-12-15" },
          { id: 9, stage: "won", first_used_on: "2026-12-20" },
          { id: 10, stage: "lost", expected_closing_date: "2027-01-01" },
        ],
      } as unknown as Db,
      latency: 0,
      silent: true,
    });

    beforeEach(() => {
      vi.setSystemTime(new Date(2026, 11, 30, 10, 5));
      return () => {
        vi.useRealTimers();
      };
    });

    it.each([
      [{ expected_close: "past-due" }, [1]],
      [{ expected_close: "this-month" }, [2]],
      [{ expected_close: "next-month" }, [3, 4]],
      [{ expected_close: "later" }, [5]],
      [{ after_signing: "needs-onboarding" }, [7]],
      [{ after_signing: "waiting-first-use" }, [8]],
      [{ after_signing: "in-use" }, [9]],
      [{ expected_close: "next-month", sales_id: 0 }, [4]],
      [{ expected_close: "next-month", "id@in": "(4,5)" }, [4]],
      [{ expected_close: "past-due", after_signing: "needs-onboarding" }, []],
      [{ expected_close: "someday" }, []],
      [{ after_signing: "someday" }, []],
      [{ expected_close: "", "id@in": "(1,7)" }, [1, 7]],
    ])("returns the deals that match %j", async (filter, ids) => {
      const { data, total } = await dataProvider.getList("deals", {
        filter,
        pagination: { page: 1, perPage: 100 },
        sort: { field: "id", order: "ASC" },
      });

      expect(data.map(({ id }) => id)).toEqual(ids);
      expect(total).toBe(ids.length);
    });
  });

  describe("company logo", () => {
    const createProvider = () =>
      createDataProvider({
        db: { companies: [], contacts: [] } as unknown as Db,
        latency: 0,
        silent: true,
      });

    it("stores the cropped picture, not the original file", async () => {
      const dataProvider = createProvider();
      const cropped = "data:image/png;base64,Y3JvcHBlZA==";

      const { data: company } = await dataProvider.create("companies", {
        data: {
          name: "Acme",
          logo: {
            src: cropped,
            title: "logo.png",
            rawFile: new File(["original"], "logo.png", { type: "image/png" }),
          },
        },
      });

      expect(company.logo).toEqual({ src: cropped, title: "logo.png" });
    });

    it("keeps the logo when it is cropped again without picking a new file", async () => {
      const dataProvider = createProvider();
      const firstCrop = "data:image/png;base64,Zmlyc3Q=";
      const secondCrop = "data:image/png;base64,c2Vjb25k";
      const { data: company } = await dataProvider.create("companies", {
        data: { name: "Acme", logo: { src: firstCrop, title: "logo.png" } },
      });

      // The image editor sends an empty file named after the previous picture
      const { data: updated } = await dataProvider.update("companies", {
        id: company.id,
        data: {
          ...company,
          logo: {
            src: secondCrop,
            title: firstCrop,
            rawFile: new File([], firstCrop),
          },
        },
        previousData: company,
      });

      expect(updated.logo.src).toBe(secondCrop);
    });
  });

  describe("application logos", () => {
    it("stores the cropped pictures, not the original files", async () => {
      const dataProvider = createDataProvider({
        db: { configuration: [{ id: 1, config: {} }] } as unknown as Db,
        latency: 0,
        silent: true,
      });
      const lightCrop = "data:image/png;base64,bGlnaHQ=";
      const darkCrop = "data:image/png;base64,ZGFyaw==";

      const { data } = await dataProvider.update("configuration", {
        id: 1,
        data: {
          config: {
            lightModeLogo: {
              src: lightCrop,
              rawFile: new File(["original"], "logo.png", {
                type: "image/png",
              }),
            },
            // Cropped again without picking a new file
            darkModeLogo: { src: darkCrop, rawFile: new File([], "logo.png") },
          },
        },
        previousData: { id: 1 },
      });

      expect(data.config.lightModeLogo).toBe(lightCrop);
      expect(data.config.darkModeLogo).toBe(darkCrop);
    });
  });

  describe("contact timeline", () => {
    const createProvider = (db: object = {}) =>
      createDataProvider({
        db: {
          contacts: [
            { id: 1, first_seen: "2026-01-01T00:00:00.000Z", sales_id: 9 },
            { id: 2, first_seen: "2026-01-02T00:00:00.000Z", sales_id: 9 },
          ],
          contact_notes: [
            {
              id: 1,
              contact_id: 1,
              text: "Asked for pricing",
              date: "2026-03-01T00:00:00.000Z",
              sales_id: 9,
            },
            {
              id: 2,
              contact_id: 2,
              text: "Other contact",
              date: "2026-03-02T00:00:00.000Z",
              sales_id: 9,
            },
          ],
          deals: [
            {
              id: 5,
              name: "Group agreement",
              contact_ids: [2, 1],
              created_at: "2026-02-01T00:00:00.000Z",
              sales_id: 9,
            },
            {
              id: 6,
              name: "Other deal",
              contact_ids: [2],
              created_at: "2026-02-02T00:00:00.000Z",
              sales_id: 9,
            },
          ],
          ...db,
        } as unknown as Db,
        latency: 0,
        silent: true,
      });
    const listTimeline = (
      dataProvider: ReturnType<typeof createProvider>,
      filter: object,
      page = 1,
    ) =>
      dataProvider.getList<ContactTimelineEntry>("contact_timeline", {
        filter,
        pagination: { page, perPage: 20 },
        sort: { field: "id", order: "ASC" },
      });

    it("lists one contact's notes, added deals and the contact being added, newest first", async () => {
      const { data, total } = await listTimeline(createProvider(), {
        contact_id: 1,
      });

      const shared = {
        contact_id: 1,
        actor_kind: null,
        actor_sales_id: null,
        direction: null,
        interest: null,
        outcome: null,
        source_url: null,
        note_id: null,
        draft_id: null,
        deal_id: null,
        event_id: null,
        subject: null,
      };
      expect(total).toBe(3);
      expect(data).toEqual([
        {
          ...shared,
          id: "contact_note.1.1",
          occurred_at: "2026-03-01T00:00:00.000Z",
          entry_kind: "note",
          entry_group: "note",
          actor_kind: "person",
          actor_sales_id: 9,
          summary: "Asked for pricing",
          note_id: 1,
        },
        {
          ...shared,
          id: "deal.5.1",
          occurred_at: "2026-02-01T00:00:00.000Z",
          entry_kind: "deal_added",
          entry_group: "record",
          summary: "Group agreement",
          deal_id: 5,
        },
        {
          ...shared,
          id: "contact.1.1",
          occurred_at: "2026-01-01T00:00:00.000Z",
          entry_kind: "contact_added",
          entry_group: "record",
          summary: null,
        },
      ]);
    });

    it("leaves an excluded kind out before it counts and pages", async () => {
      const { data, total } = await listTimeline(createProvider(), {
        contact_id: 1,
        "entry_kind@neq": "contact_added",
      });

      expect(data.map(({ id }) => id)).toEqual([
        "contact_note.1.1",
        "deal.5.1",
      ]);
      expect(total).toBe(2);
    });

    it("filters by group", async () => {
      const dataProvider = createProvider();

      const records = await listTimeline(dataProvider, {
        contact_id: 1,
        entry_group: "record",
      });
      const outreach = await listTimeline(dataProvider, {
        contact_id: 1,
        entry_group: "outreach",
      });

      expect(records.data.map((entry) => entry.entry_kind)).toEqual([
        "deal_added",
        "contact_added",
      ]);
      expect(records.total).toBe(2);
      expect(outreach).toEqual({ data: [], total: 0 });
    });

    it("never repeats or skips an entry across pages of 20 when times are equal", async () => {
      const dataProvider = createProvider({
        contact_notes: Array.from({ length: 45 }, (_, index) => ({
          id: index + 1,
          contact_id: 1,
          text: `Note ${index + 1}`,
          date: "2026-03-01T00:00:00.000Z",
          sales_id: 9,
        })),
        deals: [],
      });

      const pages = await Promise.all(
        [1, 2, 3].map((page) =>
          listTimeline(dataProvider, { contact_id: 1 }, page),
        ),
      );

      const noteIds = Array.from(
        { length: 45 },
        (_, index) => `contact_note.${index + 1}.1`,
      );
      expect(pages.map(({ data }) => data.length)).toEqual([20, 20, 6]);
      expect(pages.map(({ total }) => total)).toEqual([46, 46, 46]);
      expect(pages.flatMap(({ data }) => data.map(({ id }) => id))).toEqual([
        ...noteIds.sort().reverse(),
        "contact.1.1",
      ]);
    });

    it("returns null for who did it when the note has no salesperson", async () => {
      const dataProvider = createProvider({
        contact_notes: [
          {
            id: 1,
            contact_id: 1,
            text: "Imported",
            date: "2026-03-01T00:00:00.000Z",
          },
        ],
      });

      const { data } = await listTimeline(dataProvider, {
        contact_id: 1,
        entry_group: "note",
      });

      expect(data).toHaveLength(1);
      expect(data[0]).toMatchObject({ actor_kind: null, actor_sales_id: null });
    });

    it("never names the current owner as who added a deal or contact", async () => {
      const dataProvider = createProvider();
      const readActors = async () => {
        const { data } = await listTimeline(dataProvider, { contact_id: 1 });
        return data.map(({ id, actor_kind, actor_sales_id }) => [
          id,
          actor_kind,
          actor_sales_id,
        ]);
      };

      const before = await readActors();
      for (const [resource, id] of [
        ["contacts", 1],
        ["deals", 5],
      ] as const) {
        const { data: previousData } = await dataProvider.getOne(resource, {
          id,
        });
        await dataProvider.update(resource, {
          id,
          data: { sales_id: 4 },
          previousData,
        });
      }
      const after = await readActors();

      expect(before).toEqual([
        ["contact_note.1.1", "person", 9],
        ["deal.5.1", null, null],
        ["contact.1.1", null, null],
      ]);
      expect(after).toEqual(before);
    });

    it("lists the timeline of the contact whose id is zero", async () => {
      const dataProvider = createProvider({
        contacts: [
          { id: 0, first_seen: "2026-01-01T00:00:00.000Z" },
          { id: 1, first_seen: "2026-01-02T00:00:00.000Z" },
        ],
        contact_notes: [
          { id: 0, contact_id: 0, date: "2026-03-01T00:00:00.000Z" },
          { id: 1, contact_id: 1, date: "2026-03-02T00:00:00.000Z" },
        ],
        deals: [
          {
            id: 0,
            contact_ids: [0, 1],
            created_at: "2026-02-01T00:00:00.000Z",
          },
          { id: 1, contact_ids: [1], created_at: "2026-02-02T00:00:00.000Z" },
        ],
      });

      const { data, total } = await listTimeline(dataProvider, {
        contact_id: 0,
      });

      expect(data.map(({ id }) => id)).toEqual([
        "contact_note.0.0",
        "deal.0.0",
        "contact.0.0",
      ]);
      expect(total).toBe(3);
    });

    it.each([
      {},
      { contact_id: undefined },
      { contact_id: null },
      { contact_id: "" },
    ])("rejects a timeline read without a contact: %o", async (filter) => {
      await expect(listTimeline(createProvider(), filter)).rejects.toThrow(
        "contact_id",
      );
    });
  });

  describe("logContactActivity", () => {
    const RILEY = 9;
    const DISABLED = 10;
    const LAST_SEEN = "2026-03-01T00:00:00.000Z";
    const CALL: LogContactActivityInput = {
      contact_id: 1,
      channel: "call",
      direction: "outbound",
      occurred_at: "2026-03-05T10:00:00.000Z",
      summary: "Confirmed 2:00 PM",
      outcome: "spoke",
    };
    const FOLLOW_UP = {
      text: "Send the agreement",
      due_date: "2026-03-08T10:00:00.000Z",
    };

    const createProvider = (latency = 0) =>
      createDataProvider({
        db: {
          sales: [{ id: RILEY }, { id: DISABLED, disabled: true }],
          companies: [{ id: 3, name: "Summit Ortho", nb_contacts: 2 }],
          contacts: [
            {
              id: 1,
              first_name: "Avery",
              company_id: 3,
              first_seen: "2026-01-01T00:00:00.000Z",
              last_seen: LAST_SEEN,
              nb_tasks: 0,
            },
            {
              id: 2,
              first_name: "Blake",
              company_id: 3,
              first_seen: "2026-01-01T00:00:00.000Z",
              last_seen: LAST_SEEN,
            },
          ],
          contact_notes: [],
          deals: [],
          tasks: [],
        } as unknown as Db,
        authProvider: { getIdentity: async () => ({ id: RILEY }) },
        latency,
        silent: true,
      });
    type Provider = ReturnType<typeof createProvider>;

    const readAll = async (
      dataProvider: Provider,
      resource: string,
      filter: object = {},
    ) => {
      const { data } = await dataProvider.getList(resource, {
        filter,
        pagination: { page: 1, perPage: 20 },
        sort: { field: "id", order: "ASC" },
      });
      return data;
    };
    const readOutreach = (dataProvider: Provider, contact_id = 1) =>
      readAll(dataProvider, "contact_timeline", {
        contact_id,
        entry_group: "outreach",
      });
    const readContact = async (dataProvider: Provider) =>
      (await dataProvider.getOne("contacts", { id: 1 })).data;
    const wait = (ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, ms));

    it("shows a logged call in the contact timeline with its outcome", async () => {
      const dataProvider = createProvider();

      const { event_id, task_id, replayed } =
        await dataProvider.logContactActivity({
          requestKey: "form-1",
          activity: CALL,
        });

      expect({ task_id, replayed }).toEqual({ task_id: null, replayed: false });
      expect(await readOutreach(dataProvider)).toEqual([
        {
          id: `event.${event_id}.1`,
          contact_id: 1,
          occurred_at: CALL.occurred_at,
          entry_kind: "call",
          entry_group: "outreach",
          actor_kind: "person",
          actor_sales_id: RILEY,
          direction: "outbound",
          summary: "Confirmed 2:00 PM",
          interest: null,
          outcome: "spoke",
          source_url: null,
          note_id: null,
          draft_id: null,
          deal_id: null,
          event_id,
          subject: null,
        },
      ]);
    });

    it("saves the follow-up for the person who logs, and counts it on the contact", async () => {
      const dataProvider = createProvider();

      const { task_id } = await dataProvider.logContactActivity({
        requestKey: "form-1",
        activity: CALL,
        followUp: FOLLOW_UP,
      });

      expect(await readAll(dataProvider, "tasks")).toMatchObject([
        { ...FOLLOW_UP, id: task_id, contact_id: 1, sales_id: RILEY },
      ]);
      expect(await readContact(dataProvider)).toMatchObject({ nb_tasks: 1 });
    });

    it("replays a repeated request, even at the same time or reworded", async () => {
      const dataProvider = createProvider();
      const params = {
        requestKey: "form-1",
        activity: CALL,
        followUp: FOLLOW_UP,
      };

      const [first, second] = await Promise.all([
        dataProvider.logContactActivity(params),
        dataProvider.logContactActivity(params),
      ]);
      const reworded = await dataProvider.logContactActivity({
        ...params,
        activity: {
          ...CALL,
          occurred_at: "2026-03-05T05:00:00-05:00",
          summary: "Confirmed the meeting",
        },
      });

      expect(first.replayed).toBe(false);
      expect(second).toEqual({ ...first, replayed: true });
      expect(reworded).toEqual({ ...first, replayed: true });
      expect(await readOutreach(dataProvider)).toHaveLength(1);
      expect(await readAll(dataProvider, "tasks")).toHaveLength(1);
    });

    it("refuses a request key that was used for another activity", async () => {
      const dataProvider = createProvider();
      await dataProvider.logContactActivity({
        requestKey: "form-1",
        activity: CALL,
      });

      await expect(
        dataProvider.logContactActivity({
          requestKey: "form-1",
          activity: { ...CALL, outcome: "no_answer" },
        }),
      ).rejects.toMatchObject({ code: "conflict" });
      expect(await readOutreach(dataProvider)).toHaveLength(1);
    });

    it("moves last_seen forward, never back, and keeps the company's contact count", async () => {
      const dataProvider = createProvider();

      await dataProvider.logContactActivity({
        requestKey: "earlier",
        activity: { ...CALL, occurred_at: "2026-02-01T00:00:00.000Z" },
      });
      const afterEarlier = await readContact(dataProvider);
      await dataProvider.logContactActivity({
        requestKey: "later",
        activity: CALL,
      });
      const afterLater = await readContact(dataProvider);

      expect(afterEarlier.last_seen).toBe(LAST_SEEN);
      expect(afterLater.last_seen).toBe(CALL.occurred_at);
      expect(await readAll(dataProvider, "companies")).toMatchObject([
        { nb_contacts: 2 },
      ]);
    });

    it("maps a sensitive refusal", async () => {
      const dataProvider = createProvider();
      const params: LogContactActivityParams = {
        requestKey: "form-1",
        activity: { ...CALL, summary: "Called about claim 12345" },
        followUp: FOLLOW_UP,
      };

      const error = await dataProvider
        .logContactActivity(params)
        .catch((error) => error);

      expect(error).toBeInstanceOf(ContactActivityError);
      expect(error).toMatchObject({ code: "sensitive" });
      expect(await readOutreach(dataProvider)).toEqual([]);
      expect(await readAll(dataProvider, "tasks")).toEqual([]);

      await expect(
        dataProvider.logContactActivity({ ...params, activity: CALL }),
      ).resolves.toMatchObject({ replayed: false });
    });

    const inTenMinutes = () => new Date(Date.now() + 600_000).toISOString();
    it.each<[string, string, Partial<LogContactActivityInput>, object?]>([
      ["a time ten minutes ahead", "future", { occurred_at: inTenMinutes() }],
      ["a time that is not a date", "invalid", { occurred_at: "soon" }],
      ["a meeting outcome on a call", "outcome", { outcome: "went_well" }],
      ["an outcome on a text", "outcome", { channel: "text" }],
      ["a blank summary", "invalid", { summary: " " }],
      ["a long summary", "invalid", { summary: "a ".repeat(251) }],
      ["an unknown contact", "invalid", { contact_id: 404 }],
      ["a sensitive follow-up", "sensitive", {}, { text: "Claim 12345" }],
      ["a disabled owner", "followup_owner", {}, { sales_id: DISABLED }],
    ])(
      "refuses %s as %s and stores nothing",
      async (_, code, overrides, followUp) => {
        const dataProvider = createProvider();

        await expect(
          dataProvider.logContactActivity({
            requestKey: "form-1",
            activity: { ...CALL, ...overrides },
            followUp: { ...FOLLOW_UP, ...followUp },
          }),
        ).rejects.toMatchObject({ code });

        expect(await readOutreach(dataProvider)).toEqual([]);
        expect(await readAll(dataProvider, "tasks")).toEqual([]);
        expect((await readContact(dataProvider)).last_seen).toBe(LAST_SEEN);
      },
    );

    it("keeps a logged call when its contact is merged into another", async () => {
      const dataProvider = createProvider();
      await dataProvider.logContactActivity({
        requestKey: "form-1",
        activity: CALL,
      });

      await dataProvider.mergeContacts(1, 2);

      expect(await readOutreach(dataProvider, 2)).toMatchObject([
        { entry_kind: "call", outcome: "spoke" },
      ]);
    });

    const REMOVALS: [string, (dataProvider: Provider) => Promise<unknown>][] = [
      ["deleted", (provider) => provider.delete("contacts", { id: 2 })],
      [
        "deleted in bulk",
        (provider) => provider.deleteMany("contacts", { ids: [2] }),
      ],
      ["merged away", (provider) => provider.mergeContacts(2, 1)],
    ];

    it.each(REMOVALS)(
      "gives a new contact none of the history of a contact that was %s",
      async (_, remove) => {
        const dataProvider = createProvider();
        await dataProvider.logContactActivity({
          requestKey: "kept",
          activity: { ...CALL, summary: "Kept call" },
        });
        await dataProvider.logContactActivity({
          requestKey: "removed",
          activity: { ...CALL, contact_id: 2 },
          followUp: FOLLOW_UP,
        });
        await dataProvider.create("contact_notes", {
          data: { contact_id: 2, text: "Old note", date: CALL.occurred_at },
        });

        await remove(dataProvider);
        const { data: next } = await dataProvider.create("contacts", {
          data: { first_name: "Next" },
        });

        expect(next.id).toBe(2);
        const timeline = await readAll(dataProvider, "contact_timeline", {
          contact_id: 2,
        });
        expect(timeline.map(({ entry_kind }) => entry_kind)).toEqual([
          "contact_added",
        ]);
        expect(await readAll(dataProvider, "tasks", { contact_id: 2 })).toEqual(
          [],
        );
        expect(await readOutreach(dataProvider)).toContainEqual(
          expect.objectContaining({ summary: "Kept call" }),
        );
      },
    );

    it.each([
      [
        "newest first",
        ["2026-03-05T10:00:00.000Z", "2026-03-03T10:00:00.000Z"],
      ],
      [
        "oldest first",
        ["2026-03-03T10:00:00.000Z", "2026-03-05T10:00:00.000Z"],
      ],
    ])(
      "keeps the latest last_seen and every task when two calls are logged at once, %s",
      async (_, times) => {
        const dataProvider = createProvider();

        await Promise.all(
          times.map((occurred_at) =>
            dataProvider.logContactActivity({
              requestKey: occurred_at,
              activity: { ...CALL, occurred_at },
              followUp: FOLLOW_UP,
            }),
          ),
        );

        expect(await readAll(dataProvider, "tasks")).toHaveLength(2);
        expect(await readContact(dataProvider)).toMatchObject({
          last_seen: "2026-03-05T10:00:00.000Z",
          nb_tasks: 2,
        });
      },
    );

    it("keeps a newer last_seen and the task count of other edits made while a call is logged", async () => {
      const dataProvider = createProvider(25);
      const newer = "2026-04-01T00:00:00.000Z";
      const addTask = (text: string) =>
        dataProvider.create("tasks", { data: { contact_id: 1, text } });
      const { data: done } = await addTask("Done meanwhile");
      const contact = await readContact(dataProvider);

      const logged = dataProvider.logContactActivity({
        requestKey: "form-1",
        activity: CALL,
        followUp: FOLLOW_UP,
      });
      await wait(10);
      await Promise.all([
        logged,
        addTask("Added meanwhile"),
        dataProvider.update("tasks", {
          id: done.id,
          data: { done_date: newer },
          previousData: done,
        }),
        dataProvider.update("contacts", {
          id: 1,
          data: { company_id: 3, last_seen: newer },
          previousData: contact,
        }),
      ]);

      expect(await readContact(dataProvider)).toMatchObject({
        last_seen: newer,
        nb_tasks: 2,
      });
    });

    it.each(REMOVALS.slice(0, 2))(
      "leaves no event or task when the contact is %s while a call is logged",
      async (_, remove) => {
        const dataProvider = createProvider(25);
        const params: LogContactActivityParams = {
          requestKey: "form-1",
          activity: { ...CALL, contact_id: 2 },
          followUp: FOLLOW_UP,
        };

        const logged = dataProvider.logContactActivity(params);
        await wait(10);
        await Promise.allSettled([logged, remove(dataProvider)]);

        expect(await readAll(dataProvider, "crm_activity_events")).toEqual([]);
        expect(await readAll(dataProvider, "tasks")).toEqual([]);
        await expect(
          dataProvider.logContactActivity({ ...params, requestKey: "form-2" }),
        ).rejects.toMatchObject({ code: "invalid" });
        expect(await readAll(dataProvider, "crm_activity_events")).toEqual([]);
      },
    );

    it("refuses a call logged while its contact is being deleted", async () => {
      const dataProvider = createProvider(25);

      const removed = dataProvider.delete("contacts", { id: 2 });
      await wait(10);
      const logged = dataProvider.logContactActivity({
        requestKey: "form-1",
        activity: { ...CALL, contact_id: 2 },
        followUp: FOLLOW_UP,
      });

      await expect(logged).rejects.toMatchObject({ code: "invalid" });
      await removed;
      expect(await readAll(dataProvider, "crm_activity_events")).toEqual([]);
      expect(await readAll(dataProvider, "tasks")).toEqual([]);
    });

    it("moves a call to the surviving contact when it is logged during a merge", async () => {
      const dataProvider = createProvider(25);

      const logged = dataProvider.logContactActivity({
        requestKey: "form-1",
        activity: { ...CALL, contact_id: 2 },
      });
      await wait(10);
      await Promise.all([logged, dataProvider.mergeContacts(2, 1)]);

      expect(await readOutreach(dataProvider)).toHaveLength(1);
    });
  });

  describe("company timeline", () => {
    const createProvider = (db: object = {}) =>
      createDataProvider({
        db: {
          companies: [
            { id: 1, created_at: "2026-01-01T00:00:00.000Z", sales_id: 8 },
            { id: 2, created_at: "2026-01-02T00:00:00.000Z", sales_id: 8 },
          ],
          contacts: [
            { id: 11, company_id: 1 },
            { id: 12, company_id: 2 },
            { id: 13, company_id: null },
          ],
          contact_notes: [
            {
              id: 1,
              contact_id: 11,
              text: "Asked for pricing",
              date: "2026-03-01T00:00:00.000Z",
              sales_id: 9,
            },
            {
              id: 2,
              contact_id: 12,
              text: "Other company",
              date: "2026-03-02T00:00:00.000Z",
              sales_id: 9,
            },
            {
              id: 3,
              contact_id: 13,
              text: "No company",
              date: "2026-03-03T00:00:00.000Z",
              sales_id: 9,
            },
          ],
          deals: [
            {
              id: 5,
              name: "Group agreement",
              company_id: 1,
              contact_ids: [11, 12],
              created_at: "2026-02-01T00:00:00.000Z",
              sales_id: 9,
            },
            {
              id: 6,
              name: "Other deal",
              company_id: 2,
              contact_ids: [11],
              created_at: "2026-02-02T00:00:00.000Z",
              sales_id: 9,
            },
          ],
          deal_notes: [
            {
              id: 1,
              deal_id: 5,
              text: "Sent the terms",
              date: "2026-04-01T00:00:00.000Z",
              sales_id: 9,
            },
            {
              id: 2,
              deal_id: 6,
              text: "Other terms",
              date: "2026-04-02T00:00:00.000Z",
              sales_id: 9,
            },
          ],
          ...db,
        } as unknown as Db,
        latency: 0,
        silent: true,
      });
    const listTimeline = (
      dataProvider: ReturnType<typeof createProvider>,
      filter: object,
      page = 1,
    ) =>
      dataProvider.getList<CompanyTimelineEntry>("company_timeline", {
        filter,
        pagination: { page, perPage: 20 },
        sort: { field: "id", order: "ASC" },
      });

    it("lists one company's contact notes, deals, deal notes and the company being added, newest first", async () => {
      const { data, total } = await listTimeline(createProvider(), {
        company_id: 1,
      });

      const shared = {
        company_id: 1,
        contact_id: null,
        actor_kind: "person",
        actor_sales_id: 9,
        direction: null,
        interest: null,
        outcome: null,
        source_url: null,
        note_id: null,
        draft_id: null,
        deal_id: null,
        event_id: null,
        inbox_address: null,
        subject: null,
      } as const;
      const expected: CompanyTimelineEntry[] = [
        {
          ...shared,
          id: "deal_note.1.1",
          occurred_at: "2026-04-01T00:00:00.000Z",
          entry_kind: "deal_note",
          entry_group: "note",
          summary: "Sent the terms",
          note_id: 1,
          deal_id: 5,
        },
        {
          ...shared,
          id: "contact_note.1.1",
          contact_id: 11,
          occurred_at: "2026-03-01T00:00:00.000Z",
          entry_kind: "note",
          entry_group: "note",
          summary: "Asked for pricing",
          note_id: 1,
        },
        {
          ...shared,
          id: "deal.5.1",
          occurred_at: "2026-02-01T00:00:00.000Z",
          entry_kind: "deal_added",
          entry_group: "record",
          actor_kind: null,
          actor_sales_id: null,
          summary: "Group agreement",
          deal_id: 5,
        },
        {
          ...shared,
          id: "company.1.1",
          occurred_at: "2026-01-01T00:00:00.000Z",
          entry_kind: "company_added",
          entry_group: "record",
          actor_sales_id: 8,
          summary: null,
        },
      ];
      expect(data).toEqual(expected);
      expect(total).toBe(4);
    });

    it("moves a contact's notes to the company the contact joins", async () => {
      const dataProvider = createProvider();
      const { data: previousData } = await dataProvider.getOne("contacts", {
        id: 11,
      });

      await dataProvider.update("contacts", {
        id: 11,
        data: { company_id: 2 },
        previousData,
      });

      const listNoteIds = async (company_id: number) => {
        const { data } = await listTimeline(dataProvider, { company_id });
        return data
          .filter(({ entry_kind }) => entry_kind === "note")
          .map(({ id }) => id);
      };
      expect(await listNoteIds(1)).toEqual([]);
      expect(await listNoteIds(2)).toEqual([
        "contact_note.2.2",
        "contact_note.1.2",
      ]);
    });

    it.each([
      ["note", ["deal_note", "note"]],
      ["record", ["deal_added", "company_added"]],
      ["outreach", []],
    ])("filters by the %s group", async (entry_group, kinds) => {
      const { data, total } = await listTimeline(createProvider(), {
        company_id: 1,
        entry_group,
      });

      expect(data.map(({ entry_kind }) => entry_kind)).toEqual(kinds);
      expect(total).toBe(kinds.length);
    });

    it("leaves an excluded kind out before it counts and pages", async () => {
      const { data, total } = await listTimeline(createProvider(), {
        company_id: 1,
        "entry_kind@neq": "company_added",
      });

      expect(data.map(({ entry_kind }) => entry_kind)).toEqual([
        "deal_note",
        "note",
        "deal_added",
      ]);
      expect(total).toBe(3);
    });

    it("never repeats or skips an entry across pages of 20 when times are equal", async () => {
      const dataProvider = createProvider({
        contact_notes: Array.from({ length: 45 }, (_, index) => ({
          id: index + 1,
          contact_id: 11,
          date: "2026-03-01T00:00:00.000Z",
        })),
        deals: [],
        deal_notes: [],
      });

      const pages = await Promise.all(
        [1, 2, 3].map((page) =>
          listTimeline(dataProvider, { company_id: 1 }, page),
        ),
      );

      const noteIds = Array.from(
        { length: 45 },
        (_, index) => `contact_note.${index + 1}.1`,
      );
      expect(pages.map(({ data }) => data.length)).toEqual([20, 20, 6]);
      expect(pages.map(({ total }) => total)).toEqual([46, 46, 46]);
      expect(pages.flatMap(({ data }) => data.map(({ id }) => id))).toEqual([
        ...noteIds.sort().reverse(),
        "company.1.1",
      ]);
    });

    it("leaves out the kinds named in entry_kind@not.in", async () => {
      const { data, total } = await listTimeline(createProvider(), {
        company_id: 1,
        "entry_kind@not.in": "(draft,deal_added,deal_note)",
      });

      expect(new Set(data.map(({ entry_kind }) => entry_kind))).toEqual(
        new Set(["note", "company_added"]),
      );
      expect(total).toBe(data.length);
    });

    it("lists the history of the company whose id is zero", async () => {
      const dataProvider = createProvider({
        companies: [
          { id: 0, created_at: "2026-01-01T00:00:00.000Z" },
          { id: 1, created_at: "2026-01-02T00:00:00.000Z" },
        ],
        contacts: [
          { id: 0, company_id: 0 },
          { id: 11, company_id: 1 },
        ],
        contact_notes: [
          { id: 0, contact_id: 0, date: "2026-03-01T00:00:00.000Z" },
          { id: 1, contact_id: 11, date: "2026-03-02T00:00:00.000Z" },
        ],
        deals: [
          { id: 0, company_id: 0, created_at: "2026-02-01T00:00:00.000Z" },
          { id: 5, company_id: 1, created_at: "2026-02-02T00:00:00.000Z" },
        ],
        deal_notes: [
          { id: 0, deal_id: 0, date: "2026-04-01T00:00:00.000Z" },
          { id: 1, deal_id: 5, date: "2026-04-02T00:00:00.000Z" },
        ],
      });

      const { data } = await listTimeline(dataProvider, { company_id: 0 });

      expect(data.map(({ id }) => id)).toEqual([
        "deal_note.0.0",
        "contact_note.0.0",
        "deal.0.0",
        "company.0.0",
      ]);
    });

    it.each([
      {},
      { company_id: undefined },
      { company_id: null },
      { company_id: "" },
    ])("rejects a history read without a company: %o", async (filter) => {
      await expect(listTimeline(createProvider(), filter)).rejects.toThrow(
        "company_timeline requires a company_id filter",
      );
    });
  });
});
