import { addDays, format } from "date-fns";
import type { ReactNode } from "react";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import { buildContact, createCrmDb, StoryWrapper } from "@/test/StoryWrapper";
import { MobileNavigation } from "../layout/MobileNavigation";
import { createDataProvider } from "../providers/fakerest";
import type { CrmActivityEvent, Task } from "../types";

const CONTACT_PAGE = "/contacts/1/show";
const SUMMARY = "Asked for the sample case";
const PATIENT_TEXT = "Patient name Pat Sample, date of birth 01/02/1990";
const REFUSED = "Not saved: leave out patient, claim and account details.";
const MIN_TAP_TARGET = 44;
const ALL = {
  pagination: { page: 1, perPage: 50 },
  sort: { field: "id", order: "ASC" },
  filter: {},
} as const;

const PhoneLayout = ({ children }: { children: ReactNode }) => (
  <>
    {children}
    <MobileNavigation />
  </>
);

type CrmProvider = ReturnType<typeof createDataProvider>;

const renderPhone = async ({
  path = CONTACT_PAGE,
  override,
}: {
  path?: string;
  override?: (provider: CrmProvider) => Partial<CrmProvider>;
} = {}) => {
  const dataProvider = createDataProvider({
    db: createCrmDb({
      contacts: [
        buildContact({ id: 1, company_name: "Summit Ortho" }),
        buildContact({ id: 2, first_name: "Grace", last_name: "Hopper" }),
      ],
    }),
    silent: true,
  });
  await render(
    <StoryWrapper
      dataProvider={{ ...dataProvider, ...override?.(dataProvider) }}
      initialEntries={[path]}
      layout={PhoneLayout}
    >
      <p>Today page</p>
    </StoryWrapper>,
  );
  const readAll = async <T extends CrmActivityEvent | Task>(resource: string) =>
    (await dataProvider.getList<T>(resource, ALL)).data;
  return {
    readEvents: () => readAll<CrmActivityEvent>("crm_activity_events"),
    readTasks: () => readAll<Task>("tasks"),
  };
};

const sheet = () => page.getByRole("dialog", { name: "Log activity" });
const button = (name: string) =>
  sheet().getByRole("button", { name, exact: true });
const summary = () => sheet().getByRole("textbox", { name: "What happened" });

const openSheet = async () => {
  await page.getByRole("button", { name: "Create" }).click();
  await page.getByRole("menuitem", { name: "Log activity" }).click();
  await expect.element(summary()).toBeVisible();
};

describe("LogActivitySheet", () => {
  beforeEach(async () => {
    await page.viewport(390, 844);
    return () => page.viewport(1280, 800);
  });

  it("logs a text with a follow-up in three days from the create menu", async () => {
    const { readEvents, readTasks } = await renderPhone();
    await openSheet();

    await expect.element(sheet().getByText("CTO, Summit Ortho")).toBeVisible();
    await button("Text").click();
    await summary().fill(SUMMARY);
    await button("In 3 days").click();
    await button("Save").click();

    await expect.element(page.getByText("Text saved")).toBeVisible();
    await expect.element(sheet()).not.toBeInTheDocument();
    await expect.element(page.getByText(SUMMARY)).toBeVisible();
    await page.getByRole("tab", { name: "Follow-ups 1" }).click();
    await expect
      .element(page.getByText("Follow up with Ada Lovelace"))
      .toBeVisible();
    expect(await readEvents()).toMatchObject([
      {
        contact_id: 1,
        channel: "text",
        direction: "outbound",
        outcome: null,
        summary: SUMMARY,
      },
    ]);
    const [task] = await readTasks();
    expect(format(task.due_date, "yyyy-MM-dd HH:mm")).toBe(
      `${format(addDays(new Date(), 3), "yyyy-MM-dd")} 12:00`,
    );
  });

  it("offers the outcomes of each activity and forgets one that no longer fits", async () => {
    const { readEvents, readTasks } = await renderPhone();
    await openSheet();
    const outcomes = () =>
      sheet().getByRole("group", { name: "How did it go?" });

    await button("No answer").click();
    await expect
      .element(button("No answer"))
      .toHaveAttribute("aria-pressed", "true");
    await button("Text").click();
    await expect.element(outcomes()).not.toBeInTheDocument();
    await button("Meeting").click();
    await expect
      .poll(() =>
        outcomes()
          .getByRole("button")
          .elements()
          .map((pill) => [pill.textContent, pill.getAttribute("aria-pressed")]),
      )
      .toEqual([
        ["Went well", "false"],
        ["No decision", "false"],
        ["Did not show", "false"],
      ]);
    await button("Went well").click();
    await sheet().getByRole("combobox", { name: "Direction" }).click();
    await page.getByRole("option", { name: "They set it up" }).click();
    await summary().fill(SUMMARY);
    await button("Save").click();

    await expect.element(page.getByText("Meeting saved")).toBeVisible();
    expect(await readEvents()).toMatchObject([
      { channel: "meeting", direction: "inbound", outcome: "went_well" },
    ]);
    expect(await readTasks()).toEqual([]);
  });

  it("asks for a contact away from a contact page and finds one by name", async () => {
    const { readEvents } = await renderPhone({ path: "/" });
    await openSheet();
    await summary().fill(SUMMARY);

    await button("Save").click();

    await expect
      .element(sheet().getByRole("alert"))
      .toHaveTextContent("Choose a contact.");
    await expect.element(button("Choose a contact")).toHaveFocus();

    await button("Choose a contact").click();
    const search = page.getByRole("combobox", { name: "Search contacts" });
    await search.fill("Grace");
    await expect
      .poll(() => page.getByRole("option").elements())
      .toHaveLength(1);
    await page.getByRole("option", { name: /Grace Hopper/ }).click();
    await expect.element(sheet().getByText("Grace Hopper")).toBeVisible();
    await button("Save").click();

    await expect.element(page.getByText("Call saved")).toBeVisible();
    expect(await readEvents()).toMatchObject([
      { contact_id: 2, channel: "call", outcome: null },
    ]);
  });

  it("refuses patient details and a future time and keeps the form", async () => {
    const { readEvents } = await renderPhone();
    await openSheet();

    await summary().fill(PATIENT_TEXT);
    await button("Save").click();

    await expect.element(sheet().getByRole("alert")).toHaveTextContent(REFUSED);
    await expect.element(summary()).toHaveFocus();
    await expect.element(summary()).toHaveValue(PATIENT_TEXT);

    const time = sheet().getByLabelText("When");
    await summary().fill(SUMMARY);
    await time.fill(format(addDays(new Date(), 1), "yyyy-MM-dd'T'HH:mm"));
    await button("Save").click();

    await expect
      .element(sheet().getByRole("alert"))
      .toHaveTextContent("Not saved: the time cannot be in the future.");
    await expect.element(time).toHaveFocus();

    const followUp = sheet().getByRole("textbox", { name: "Follow-up" });
    await time.fill(format(addDays(new Date(), -1), "yyyy-MM-dd'T'HH:mm"));
    await button("Tomorrow").click();
    await followUp.fill(PATIENT_TEXT);
    await button("Save").click();

    await expect.element(sheet().getByRole("alert")).toHaveTextContent(REFUSED);
    await expect.element(followUp).toHaveFocus();
    await expect.element(summary()).toHaveValue(SUMMARY);
    expect(await readEvents()).toEqual([]);
  });

  it("keeps the form after a lost answer and saves once on a retry", async () => {
    let loseAnswer = (_: Error) => {};
    const lostAnswer = new Promise<never>((_, reject) => {
      loseAnswer = reject;
    });
    const answers = [lostAnswer];
    const { readEvents, readTasks } = await renderPhone({
      override: ({ logContactActivity }) => ({
        logContactActivity: async (params) => {
          const [result] = await Promise.all([
            logContactActivity(params),
            answers.pop(),
          ]);
          return result;
        },
      }),
    });
    await openSheet();
    await summary().fill(SUMMARY);
    await button("Next week").click();

    await button("Save").click();
    await expect.element(button("Save")).toHaveAttribute("aria-disabled");
    await expect.element(button("Close")).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    loseAnswer(new Error("The connection was lost"));

    await expect
      .element(sheet().getByRole("alert"))
      .toHaveTextContent("The call could not be saved. Try again.");
    await expect.element(summary()).toHaveValue(SUMMARY);
    await expect
      .element(button("Next week"))
      .toHaveAttribute("aria-pressed", "true");

    await button("Save").click();
    await expect.element(sheet()).not.toBeInTheDocument();
    expect(await readEvents()).toHaveLength(1);
    expect(await readTasks()).toHaveLength(1);
  });

  it("starts an empty form and a new entry with each opening", async () => {
    const { readEvents } = await renderPhone();
    await openSheet();
    await summary().fill(SUMMARY);
    await button("Save").click();
    await expect.element(sheet()).not.toBeInTheDocument();

    await page.getByRole("button", { name: "Close toast" }).click();
    await openSheet();
    await expect.element(summary()).toHaveValue("");
    await summary().fill(SUMMARY);
    await button("Save").click();
    await expect.element(sheet()).not.toBeInTheDocument();
    expect(await readEvents()).toHaveLength(2);
  });

  it("offers a retry when the contact cannot be loaded", async () => {
    let isOffline = true;
    await renderPhone({
      override: ({ getOne }) => ({
        getOne: async (resource, params) => {
          if (isOffline && resource === "contacts") throw new Error("offline");
          return getOne(resource, params);
        },
      }),
    });
    await openSheet();
    await expect
      .element(sheet().getByText("The contact could not be loaded."))
      .toBeVisible();
    await expect.element(button("Save")).toHaveAttribute("aria-disabled");

    isOffline = false;
    await button("Retry").click();

    await expect.element(sheet().getByText("Ada Lovelace")).toBeVisible();
  });

  it.each([320, 390])(
    "keeps every target at least 44 px without sideways scroll at %i px",
    async (width) => {
      await page.viewport(width, 844);
      await renderPhone();
      await openSheet();
      await button("Meeting").click();
      await button("In 3 days").click();
      await expect
        .element(sheet().getByRole("textbox", { name: "Follow-up" }))
        .toBeVisible();

      const dialog = sheet().element();
      const targets = dialog.querySelectorAll(
        "button:not([aria-hidden]), input:not([aria-hidden]), textarea",
      );

      expect(targets.length).toBeGreaterThan(12);
      for (const target of targets) {
        const { height, left, right } = target.getBoundingClientRect();
        expect(height).toBeGreaterThanOrEqual(MIN_TAP_TARGET);
        expect(left).toBeGreaterThanOrEqual(0);
        expect(right).toBeLessThanOrEqual(width);
      }
      for (const element of [dialog, ...dialog.querySelectorAll("div, form")]) {
        if (element.classList.contains("sr-only")) continue;
        expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
      }
    },
  );
});
