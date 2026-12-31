import { useQueryClient } from "@tanstack/react-query";
import { addDays, set, subMinutes } from "date-fns";
import type { DataProvider } from "ra-core";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { createDataProvider } from "@/components/atomic-crm/providers/fakerest";
import {
  buildCompany,
  buildContact,
  buildDeal,
  buildSale,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";
import type { Db } from "../providers/fakerest/dataGenerator/types";
import type { Company, Contact, Deal, Tag, Task } from "../types";
import { ContactShow } from "./ContactShow";

const WEDNESDAY = new Date(2026, 11, 30, 10, 5);

const TAGS: Tag[] = [
  { id: 1, name: "Owner operator", color: "#eddcd2" },
  { id: 2, name: "Colorado", color: "#eddcd2" },
  { id: 3, name: "Referral", color: "#eddcd2" },
];

const buildTask = (
  id: number,
  daysFromNow: number,
  overrides: Partial<Task> = {},
): Task => ({
  id,
  contact_id: 1,
  sales_id: 0,
  type: "none",
  text: `Follow-up ${id}`,
  due_date: set(addDays(WEDNESDAY, daysFromNow), {
    hours: 14,
    minutes: 0,
  }).toISOString(),
  ...overrides,
});

const RecordWithoutQueryRetries = () => {
  useQueryClient().setDefaultOptions({ queries: { retry: false } });
  return <ContactShow resource="contacts" id={1} />;
};

const renderRecord = async ({
  contact,
  company,
  overrideProvider,
  ...data
}: {
  contact?: Partial<Contact>;
  company?: Partial<Company>;
  tasks?: Task[];
  deals?: Deal[];
  overrideProvider?: (dataProvider: DataProvider) => Partial<DataProvider>;
} = {}) => {
  const db: Partial<Db> = {
    companies: [
      buildCompany({
        name: "Harbor",
        city: "Denver",
        state_abbr: "CO",
        ...company,
      }),
    ],
    contacts: [
      buildContact({
        company_id: 1,
        first_seen: "2026-12-12T15:00:00.000Z",
        ...contact,
      }),
    ],
    sales: [buildSale({ first_name: "Riley", last_name: "Chen" })],
    tags: TAGS,
    ...data,
  };
  const dataProvider = createDataProvider({
    db: createCrmDb(db),
    silent: true,
  });
  const screen = await render(
    <StoryWrapper
      dataProvider={
        { ...dataProvider, ...overrideProvider?.(dataProvider) } as never
      }
    >
      <RecordWithoutQueryRetries />
    </StoryWrapper>,
  );
  const region = (name: string) =>
    page.elementLocator(
      screen.container.querySelector(`[data-region="${name}"]`)!,
    );
  await expect
    .poll(() => screen.container.querySelector('[data-region="details"] dl'))
    .not.toBeNull();
  return { screen, dataProvider, region };
};

const readFollowUps = () =>
  [...document.querySelectorAll('[data-region="follow-ups"] li')].map((row) =>
    [...row.querySelectorAll(":scope > button, :scope > span")]
      .map((part) => part.textContent)
      .join(" | "),
  );

const readDoneFollowUps = () =>
  [
    ...document.querySelectorAll<HTMLInputElement>(
      '[data-region="follow-ups"] input:checked',
    ),
  ].map((box) => box.ariaLabel);

const minutesAgo = (minutes: number) =>
  subMinutes(WEDNESDAY, minutes).toISOString();

const readDetails = () =>
  [...document.querySelectorAll('[data-region="details"] dl > div')].map(
    (row) =>
      [...row.children].map(({ textContent }) => textContent).join(" | "),
  );

const readTask = async (dataProvider: DataProvider, id = 1) =>
  (await dataProvider.getOne<Task>("tasks", { id })).data;

const readTagIds = async (dataProvider: DataProvider) =>
  (await dataProvider.getOne<Contact>("contacts", { id: 1 })).data.tags;

describe("ContactAside", () => {
  beforeEach(async () => {
    await page.viewport(1440, 1220);
    vi.useFakeTimers({ now: WEDNESDAY, toFake: ["Date"] });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await page.viewport(1280, 800);
  });

  describe("Follow-ups", () => {
    it("lists the contact's open follow-ups by due date", async () => {
      await renderRecord({
        tasks: [
          buildTask(1, 5),
          buildTask(2, 0),
          buildTask(3, -2),
          buildTask(4, 0, { done_date: minutesAgo(6) }),
          buildTask(5, 0, { contact_id: 2 }),
        ],
      });

      await expect
        .poll(readFollowUps)
        .toEqual([
          "Follow-up 3 | Dec 28",
          "Follow-up 2 | 2:00 PM",
          "Follow-up 1 | Jan 4",
        ]);
    });

    it("marks a follow-up done from its checkbox and brings it back with Undo", async () => {
      const { screen } = await renderRecord({
        tasks: [buildTask(1, 0), buildTask(2, 5)],
      });

      await screen
        .getByRole("checkbox", { name: "Mark done: Follow-up 1" })
        .click();

      await expect.poll(readDoneFollowUps).toEqual(["Mark done: Follow-up 1"]);
      await screen.getByRole("button", { name: "Undo" }).click();
      await expect.poll(readDoneFollowUps).toEqual([]);
      expect(readFollowUps()).toEqual([
        "Follow-up 1 | 2:00 PM",
        "Follow-up 2 | Jan 4",
      ]);
    });

    it("saves a follow-up once its toast closes, and reopens it from its row", async () => {
      const { screen, dataProvider } = await renderRecord({
        tasks: [buildTask(1, 0)],
      });

      await screen
        .getByRole("checkbox", { name: "Mark done: Follow-up 1" })
        .click();
      await screen.getByRole("button", { name: "Close toast" }).click();

      await expect
        .poll(async () => (await readTask(dataProvider)).done_date)
        .toBeTruthy();
      await expect.poll(readDoneFollowUps).toEqual(["Mark done: Follow-up 1"]);

      await screen
        .getByRole("checkbox", { name: "Mark done: Follow-up 1" })
        .click();

      await expect
        .poll(async () => (await readTask(dataProvider)).done_date)
        .toBeNull();
      await expect.poll(readDoneFollowUps).toEqual([]);
      expect(readFollowUps()).toEqual(["Follow-up 1 | 2:00 PM"]);
    });

    it("keeps a follow-up done in the last five minutes, with its actions", async () => {
      const { screen, region } = await renderRecord({
        tasks: [
          buildTask(1, 0, { done_date: minutesAgo(1) }),
          buildTask(2, 0, { done_date: minutesAgo(6) }),
        ],
      });

      await expect.poll(readDoneFollowUps).toEqual(["Mark done: Follow-up 1"]);
      expect(readFollowUps()).toEqual(["Follow-up 1 | 2:00 PM"]);
      await region("follow-ups")
        .getByRole("button", { name: "Follow-up 1" })
        .click();
      await screen.getByRole("menuitem", { name: "Delete" }).click();
      await expect.poll(readFollowUps).toEqual([]);
    });

    it("says when a done follow-up could not be reopened", async () => {
      const { screen } = await renderRecord({
        tasks: [buildTask(1, 0, { done_date: minutesAgo(1) })],
        overrideProvider: ({ update }) => ({
          update: (resource, params) =>
            resource === "tasks"
              ? Promise.reject(new Error("Synthetic failure"))
              : update(resource, params),
        }),
      });

      await screen
        .getByRole("checkbox", { name: "Mark done: Follow-up 1" })
        .click();

      await expect
        .element(screen.getByText("Could not reopen the follow-up."))
        .toBeVisible();
      expect(readDoneFollowUps()).toEqual(["Mark done: Follow-up 1"]);
    });

    it.each([null, undefined])(
      "shows no date for a follow-up whose due date is %s",
      async (due_date) => {
        await renderRecord({
          tasks: [buildTask(1, 0, { due_date }), buildTask(2, -2)],
        });

        await expect
          .poll(() => readFollowUps().toSorted())
          .toEqual(["Follow-up 1", "Follow-up 2 | Dec 28"]);
      },
    );

    const renderFollowUp = async () => {
      const { screen, region } = await renderRecord({
        tasks: [buildTask(1, 0)],
      });
      const choose = async (text: string, action: string) => {
        await region("follow-ups").getByRole("button", { name: text }).click();
        await screen.getByRole("menuitem", { name: action }).click();
      };
      return { screen, choose };
    };

    it("postpones a follow-up from its row", async () => {
      const { choose } = await renderFollowUp();

      await choose("Follow-up 1", "Postpone to tomorrow");
      await expect.poll(readFollowUps).toEqual(["Follow-up 1 | Thu, Dec 31"]);

      await choose("Follow-up 1", "Postpone to next week");
      await expect.poll(readFollowUps).toEqual(["Follow-up 1 | Jan 6"]);
    });

    it("edits a follow-up from its row", async () => {
      const { screen, choose } = await renderFollowUp();

      await choose("Follow-up 1", "Edit");
      const dialog = screen.getByRole("dialog");
      await expect
        .element(dialog.getByLabelText(/Description/))
        .toHaveValue("Follow-up 1");
      await dialog.getByLabelText(/Description/).fill("Send the brief");
      await dialog.getByRole("button", { name: "Save" }).click();
      await expect.poll(readFollowUps).toEqual(["Send the brief | 2:00 PM"]);
    });

    it("deletes a follow-up from its row", async () => {
      const { choose } = await renderFollowUp();

      await choose("Follow-up 1", "Delete");

      await expect.poll(readFollowUps).toEqual([]);
    });

    it("adds a follow-up for the contact from the Follow-ups card", async () => {
      const { screen, region, dataProvider } = await renderRecord();

      await region("follow-ups")
        .getByRole("button", { name: "Add follow-up" })
        .click();
      const dialog = screen.getByRole("dialog", { name: /Ada Lovelace/ });
      await dialog.getByLabelText(/Description/).fill("Confirm the line");
      await dialog.getByRole("button", { name: "Save" }).click();

      await expect
        .poll(readFollowUps)
        .toEqual([expect.stringContaining("Confirm the line")]);
      expect(await readTask(dataProvider, 0)).toMatchObject({ contact_id: 1 });
    });

    it("shows one muted line when the contact has no follow-ups", async () => {
      const { region } = await renderRecord();

      await expect
        .element(region("follow-ups"))
        .toHaveTextContent("Follow-upsNo follow-ups yet");
    });

    it("shows a retry when follow-ups fail to load", async () => {
      let isFailing = true;
      const { region } = await renderRecord({
        tasks: [buildTask(1, 0)],
        overrideProvider: ({ getList }) => ({
          getList: (resource, params) =>
            resource === "tasks" && isFailing
              ? Promise.reject(new Error("Synthetic failure"))
              : getList(resource, params),
        }),
      });
      await expect
        .element(region("follow-ups").getByRole("alert"))
        .toHaveTextContent("Follow-ups could not be loaded.Retry");

      isFailing = false;
      await region("follow-ups").getByRole("button", { name: "Retry" }).click();

      await expect.poll(readFollowUps).toEqual(["Follow-up 1 | 2:00 PM"]);
    });
  });

  describe("Details", () => {
    it("lists who follows the contact, the practice, the tags and the deal", async () => {
      const { region } = await renderRecord({
        contact: { tags: [1, 2] },
        company: {
          vendor_arrangement: "outside_vendor",
          vendor_name: "Meridian Claims Law",
        },
        deals: [buildDeal({ id: 7, name: "Harbor pilot", contact_ids: [1] })],
      });

      await expect
        .poll(readDetails)
        .toEqual([
          "Account manager | Riley Chen",
          "Practice location | Denver, CO",
          "Current vendor | Meridian Claims Law",
          "Tags | Owner operatorColorado",
          "Deal | Harbor pilot",
          "First seen | Dec 12",
        ]);
      await expect
        .element(region("details").getByRole("link", { name: "Harbor pilot" }))
        .toHaveAttribute("href", "/deals/7/show");
    });

    it.each<{ vendor: string; company: Partial<Company> }>([
      { vendor: "Not known", company: {} },
      { vendor: "Not known", company: { vendor_arrangement: "not_known" } },
      { vendor: "In house", company: { vendor_arrangement: "in_house" } },
      { vendor: "Does not apply", company: { company_type: "rcm" } },
      {
        vendor: "Harbor",
        company: { vendor_arrangement: "outside_vendor", vendor_company_id: 1 },
      },
    ])(
      "shows $vendor when the practice's vendor facts are $company",
      async ({ vendor, company }) => {
        await renderRecord({ company });

        await expect.poll(readDetails).toContain(`Current vendor | ${vendor}`);
      },
    );

    it("shows Not known and no location for a contact without a practice", async () => {
      await renderRecord({ contact: { company_id: null } });

      await expect
        .poll(readDetails)
        .toEqual([
          "Account manager | Riley Chen",
          "Current vendor | Not known",
          "Tags | Add tag",
          "First seen | Dec 12",
        ]);
    });

    it("shows the newest open deal and how many more", async () => {
      const deal = (id: number, created_at: string, stage = "initial") =>
        buildDeal({
          id,
          name: `Deal ${id}`,
          contact_ids: [1],
          created_at,
          stage,
        });
      await renderRecord({
        deals: [
          deal(1, "2026-10-01T09:00:00.000Z"),
          deal(2, "2026-11-01T09:00:00.000Z"),
          deal(3, "2026-12-01T09:00:00.000Z", "lost"),
          { ...deal(4, "2026-12-20T09:00:00.000Z"), contact_ids: [2] },
          {
            ...deal(5, "2026-12-21T09:00:00.000Z"),
            archived_at: "2026-12-22T09:00:00.000Z",
          },
        ],
      });

      await expect.poll(readDetails).toContain("Deal | Deal 2 and 2 more");
    });

    const renderTags = async (tags: number[]) => {
      const { screen, region, dataProvider } = await renderRecord({
        contact: { tags },
      });
      const choose = async (action: string) => {
        await region("details")
          .getByRole("button", { name: /^(Edit tags|Add tag)/ })
          .click();
        await screen.getByRole("menuitem", { name: action }).click();
      };
      return { screen, dataProvider, choose };
    };

    it("adds and removes tags from the Details tags", async () => {
      const { dataProvider, choose } = await renderTags([]);
      await expect.poll(readDetails).toContain("Tags | Add tag");

      await choose("Colorado");
      await expect.poll(readDetails).toContain("Tags | Colorado");
      expect(await readTagIds(dataProvider)).toEqual([2]);

      await choose("Remove Colorado");
      await expect.poll(readDetails).toContain("Tags | Add tag");
      expect(await readTagIds(dataProvider)).toEqual([]);
    });

    it("edits each assigned tag from the Details tags", async () => {
      const { screen, dataProvider, choose } = await renderTags([1, 2]);

      await choose("Edit Colorado");
      const dialog = screen.getByRole("dialog", { name: "Edit tag" });
      await expect
        .element(dialog.getByLabelText(/Tag name/))
        .toHaveValue("Colorado");
      await dialog.getByLabelText(/Tag name/).fill("Denver area");
      await dialog.getByRole("button", { name: "Save" }).click();

      await expect
        .poll(readDetails)
        .toContain("Tags | Owner operatorDenver area");
      expect(
        (await dataProvider.getOne<Tag>("tags", { id: 2 })).data,
      ).toMatchObject({ name: "Denver area", color: "#eddcd2" });
      expect(await readTagIds(dataProvider)).toEqual([1, 2]);

      await choose("Edit Owner operator");
      await expect
        .element(dialog.getByLabelText(/Tag name/))
        .toHaveValue("Owner operator");
    });

    it("creates a tag from the Details tags", async () => {
      const { screen, dataProvider, choose } = await renderTags([1]);

      await choose("Create new tag");
      const dialog = screen.getByRole("dialog", { name: "Create a new tag" });
      await dialog.getByLabelText(/Tag name/).fill("Pilot");
      await dialog.getByRole("button", { name: "Save" }).click();

      await expect.poll(readDetails).toContain("Tags | Owner operatorPilot");
      expect(await readTagIds(dataProvider)).toHaveLength(2);
    });

    it("opens the edit form from Details Edit", async () => {
      const { screen, region } = await renderRecord();

      await region("details").getByRole("link", { name: "Edit" }).click();

      await expect
        .element(screen.getByLabelText(/first name/i))
        .toHaveValue("Ada");
    });

    it("claims no vendor when the practice fails to load, until a retry", async () => {
      let isFailing = true;
      const { region } = await renderRecord({
        company: { vendor_arrangement: "in_house" },
        overrideProvider: ({ getMany }) => ({
          getMany: (resource, params) =>
            resource === "companies" && isFailing
              ? Promise.reject(new Error("Synthetic failure"))
              : getMany(resource, params),
        }),
      });
      await expect
        .element(region("details").getByRole("alert"))
        .toHaveTextContent("Some details could not be loaded.Retry");
      expect(readDetails().join()).not.toContain("Current vendor");

      isFailing = false;
      await region("details").getByRole("button", { name: "Retry" }).click();

      await expect.poll(readDetails).toContain("Current vendor | In house");
    });
  });
});
