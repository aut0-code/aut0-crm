import { addDays, format } from "date-fns";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import {
  buildContact,
  createCrmDb,
  createTestAuthProvider,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { createDataProvider } from "../providers/fakerest";
import type { Contact, ContactNote, CrmActivityEvent, Task } from "../types";

const MINUTE_MS = 60_000;
const SUMMARY = "Confirmed the walkthrough for Wednesday";
const PATIENT_TEXT = "Patient name Pat Sample, date of birth 01/02/1990";
const REFUSAL = "Not saved: leave out patient, claim and account details.";
const ALREADY_SAVED =
  "This call is already in the timeline with its earlier details. Save again only to log another call.";
const FAILURE = "The call could not be saved. Try again.";
const SUGGESTED_FOLLOW_UP = "Follow up with Ada Lovelace";

type LogContactActivity = ReturnType<
  typeof createDataProvider
>["logContactActivity"];

const renderContact = async ({
  wrapLog = (log) => log,
}: { wrapLog?: (log: LogContactActivity) => LogContactActivity } = {}) => {
  const dataProvider = createDataProvider({
    db: createCrmDb({
      contacts: [buildContact({ id: 1, status: "hot" })],
      contact_notes: [
        {
          id: 7,
          contact_id: 1,
          text: "Met at the fair",
          date: new Date(Date.now() - 1000).toISOString(),
          sales_id: 0,
          status: "warm",
          attachments: [],
        },
      ],
    }),
    authProvider: createTestAuthProvider(),
    silent: true,
  });
  await render(
    <StoryWrapper
      dataProvider={{
        ...dataProvider,
        logContactActivity: wrapLog(dataProvider.logContactActivity),
      }}
      initialEntries={["/contacts/1/show"]}
    >
      {null}
    </StoryWrapper>,
  );
  await expect.element(page.getByText("Met at the fair")).toBeVisible();

  const readAll = async <T extends { id: number | string }>(resource: string) =>
    (
      await dataProvider.getList<T>(resource, {
        filter: { contact_id: 1 },
        pagination: { page: 1, perPage: 10 },
        sort: { field: "id", order: "DESC" },
      })
    ).data;
  return {
    readEvents: () => readAll<CrmActivityEvent>("crm_activity_events"),
    readTasks: () => readAll<Task>("tasks"),
    readNotes: () => readAll<ContactNote>("contact_notes"),
    readContact: async () =>
      (await dataProvider.getOne<Contact>("contacts", { id: 1 })).data,
  };
};

const readItems = (region: string) =>
  Array.from(
    document.querySelectorAll(`[data-region="${region}"] li`),
    ({ textContent }) => textContent,
  );
const readTimeline = () => readItems("timeline");
const readFollowUps = () => readItems("follow-ups");

const tab = (name: string) => page.getByRole("button", { name, exact: true });
const saveCall = page.getByRole("button", { name: "Save call" });
const saveText = page.getByRole("button", { name: "Save text" });
// Every tab stays mounted, and a date field has no role that leaves out the hidden ones.
const when = page.getByLabelText("When").first();
const whatHappened = page.getByRole("textbox", { name: "What happened" });

const addFollowUp = page.getByRole("checkbox", { name: "Add a follow-up" });
const followUpText = page.getByRole("textbox", { name: "Follow-up" });
const dueDate = page.getByLabelText("Due date");
const toDay = (date: Date) => format(date, "yyyy-MM-dd");

const loseFirstAnswer = (log: LogContactActivity): LogContactActivity => {
  let isLost = false;
  return async (params) => {
    const result = await log(params);
    if (isLost) return result;
    isLost = true;
    throw new Error("Failed to fetch");
  };
};

const choose = async (field: string, option: string) => {
  await page.getByRole("combobox", { name: field }).click();
  await page.getByRole("option", { name: option }).click();
};

describe("contact activity composer", () => {
  beforeEach(async () => {
    await page.viewport(1280, 1000);
  });

  it("logs a call once at the top of the timeline with the person's name and outcome", async () => {
    let answer = () => {};
    const isAnswered = new Promise<void>((resolve) => (answer = resolve));
    const { readEvents, readContact } = await renderContact({
      wrapLog: (log) => async (params) => {
        await isAnswered;
        return log(params);
      },
    });
    const openedAt = Date.now();

    await tab("Log a call").click();
    await choose("Direction", "I called");
    await choose("Outcome", "Spoke with them");
    await whatHappened.fill(SUMMARY);
    await saveCall.click();

    await expect.element(saveCall).toHaveAttribute("aria-disabled", "true");
    answer();
    await expect.element(page.getByText("Call saved")).toBeVisible();
    await expect
      .poll(readTimeline)
      .toEqual([
        expect.stringMatching(`Jane Doe called.*${SUMMARY}.*Spoke with them`),
        expect.stringContaining("Met at the fair"),
      ]);
    await expect.element(whatHappened).toHaveValue("");
    const calls = await readEvents();
    expect(calls).toMatchObject([
      { channel: "call", direction: "outbound", outcome: "spoke" },
    ]);
    expect(Date.parse(calls[0].occurred_at)).toBeGreaterThanOrEqual(openedAt);
    expect((await readContact()).last_seen).toBe(calls[0].occurred_at);
  });

  it("saves the chosen direction, outcome and time, and never moves the last contact back", async () => {
    const { readEvents, readContact } = await renderContact();
    const { last_seen } = await readContact();
    const time = "2024-12-30T09:15";

    await tab("Log a call").click();
    await choose("Direction", "They called");
    await choose("Outcome", "None");
    await when.fill(time);
    await whatHappened.fill(SUMMARY);
    await saveCall.click();

    await expect
      .poll(readTimeline)
      .toEqual([
        expect.stringContaining("Met at the fair"),
        expect.stringMatching(`^Jane Doe received a call.*${SUMMARY}`),
      ]);
    expect(await readEvents()).toMatchObject([
      {
        direction: "inbound",
        outcome: null,
        occurred_at: new Date(time).toISOString(),
      },
    ]);
    expect((await readContact()).last_seen).toBe(last_seen);
  });

  it.each([
    PATIENT_TEXT,
    "Patient Pat Sample, born 01/02/1990",
    "Patient Pat Sample (01/02/2001)",
    "Patient Pat Sample (01/02/2025)",
    "Patient Pat Sample (01/02/2026)",
    "Patient Pat Sample D.O.B. 01/02/2001",
    "Patient Pat Weeks (01/02/2026)",
    "Patient Pat Billings (01/02/2026)",
  ])(
    "refuses patient details, keeps the text and names what to leave out: %s",
    async (text) => {
      const { readEvents } = await renderContact();

      await tab("Log a call").click();
      await whatHappened.fill(text);
      await saveCall.click();

      await expect.element(page.getByRole("alert")).toHaveTextContent(REFUSAL);
      await expect.element(whatHappened).toHaveValue(text);
      await expect
        .element(whatHappened)
        .toHaveAttribute("aria-invalid", "true");
      await expect.element(whatHappened).toHaveFocus();
      expect(await readEvents()).toEqual([]);
    },
  );

  it("saves a scheduling note with a date", async () => {
    const schedulingText = "Patient intake walkthrough moved to 01/12/2027";
    const { readEvents } = await renderContact();

    await tab("Log a call").click();
    await whatHappened.fill(schedulingText);
    await saveCall.click();

    await expect.element(page.getByText("Call saved")).toBeVisible();
    expect((await readEvents()).map(({ summary }) => summary)).toEqual([
      schedulingText,
    ]);
  });

  it.each([
    {
      refused: "a time more than five minutes ahead",
      time: () =>
        format(new Date(Date.now() + 10 * MINUTE_MS), "yyyy-MM-dd'T'HH:mm"),
      message: "Not saved: the time cannot be in the future.",
    },
    {
      refused: "an empty time",
      time: () => "",
      message: "Choose when the call was.",
    },
  ])("refuses $refused and keeps the text", async ({ time, message }) => {
    const { readEvents } = await renderContact();

    await tab("Log a call").click();
    await whatHappened.fill(SUMMARY);
    await when.fill(time());
    await saveCall.click();

    await expect.element(page.getByRole("alert")).toHaveTextContent(message);
    await expect.element(when).toHaveAttribute("aria-invalid", "true");
    await expect.element(whatHappened).toHaveValue(SUMMARY);
    expect(await readEvents()).toEqual([]);
  });

  it("refuses a call without a text", async () => {
    const { readEvents } = await renderContact();

    await tab("Log a call").click();
    await whatHappened.fill("   ");
    await saveCall.click();

    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Write what happened.");
    expect(await readEvents()).toEqual([]);
  });

  describe("Log a text", () => {
    it("logs a text with a follow-up once", async () => {
      const { readEvents, readTasks, readContact } = await renderContact();
      const tomorrow = addDays(new Date(), 1);

      await tab("Log a text").click();
      await expect
        .element(page.getByRole("combobox", { name: "Outcome" }))
        .not.toBeInTheDocument();
      await choose("Direction", "They texted");
      await whatHappened.fill(SUMMARY);
      await addFollowUp.click();
      await expect.element(followUpText).toHaveValue(SUGGESTED_FOLLOW_UP);
      await expect.element(dueDate).toHaveValue(toDay(tomorrow));
      await dueDate.fill(toDay(tomorrow));
      await saveText.click();

      await expect.element(page.getByText("Text saved")).toBeVisible();
      await expect
        .poll(readTimeline)
        .toEqual([
          expect.stringMatching(`^Ada Lovelace texted.*${SUMMARY}$`),
          expect.stringContaining("Met at the fair"),
        ]);
      await expect
        .poll(readFollowUps)
        .toEqual([expect.stringContaining(SUGGESTED_FOLLOW_UP)]);
      await expect.element(whatHappened).toHaveValue("");
      await expect.element(addFollowUp).not.toBeChecked();
      const texts = await readEvents();
      expect(texts).toMatchObject([
        { channel: "text", direction: "inbound", outcome: null },
      ]);
      const tasks = await readTasks();
      expect(tasks).toMatchObject([
        { text: SUGGESTED_FOLLOW_UP, type: "none", sales_id: 0 },
      ]);
      expect(toDay(new Date(tasks[0].due_date))).toBe(toDay(tomorrow));
      expect((await readContact()).last_seen).toBe(texts[0].occurred_at);
    });

    it("logs a text that the person sent without adding a follow-up", async () => {
      const { readEvents, readTasks } = await renderContact();

      await tab("Log a text").click();
      await choose("Direction", "I texted");
      await whatHappened.fill(SUMMARY);
      await saveText.click();

      await expect
        .poll(readTimeline)
        .toEqual([
          expect.stringMatching(`^Jane Doe sent a text.*${SUMMARY}$`),
          expect.stringContaining("Met at the fair"),
        ]);
      expect(await readEvents()).toMatchObject([
        { channel: "text", direction: "outbound", outcome: null },
      ]);
      expect(await readTasks()).toEqual([]);
    });

    it("a retry after a lost answer creates one entry and one task", async () => {
      const { readEvents, readTasks } = await renderContact({
        wrapLog: loseFirstAnswer,
      });
      const inThreeDays = toDay(addDays(new Date(), 3));

      await tab("Log a text").click();
      await whatHappened.fill(SUMMARY);
      await addFollowUp.click();
      await followUpText.fill("Send the sample case");
      await dueDate.fill(inThreeDays);
      await saveText.click();

      await expect
        .element(page.getByRole("alert"))
        .toHaveTextContent("The text could not be saved. Try again.");
      await expect.element(whatHappened).toHaveValue(SUMMARY);
      await expect.element(followUpText).toHaveValue("Send the sample case");
      await expect.element(dueDate).toHaveValue(inThreeDays);

      await saveText.click();

      await expect.element(page.getByText("Text saved")).toBeVisible();
      await expect.poll(readTimeline).toHaveLength(2);
      await expect.poll(readFollowUps).toHaveLength(1);
      expect(await readEvents()).toHaveLength(1);
      expect(await readTasks()).toHaveLength(1);
    });

    it.each([
      {
        refused: "patient details in the follow-up",
        field: followUpText,
        value: PATIENT_TEXT,
        message: REFUSAL,
      },
      {
        refused: "a follow-up without a text",
        field: followUpText,
        value: " ",
        message: "Write what to follow up on.",
      },
      {
        refused: "a follow-up without a due date",
        field: dueDate,
        value: "",
        message: "Choose when the follow-up is due.",
      },
    ])(
      "refuses $refused, saves nothing and keeps the form",
      async ({ field, value, message }) => {
        const { readEvents, readTasks } = await renderContact();

        await tab("Log a text").click();
        await whatHappened.fill(SUMMARY);
        await addFollowUp.click();
        await field.fill(value);
        await saveText.click();

        await expect
          .element(page.getByRole("alert"))
          .toHaveTextContent(message);
        await expect.element(field).toHaveAttribute("aria-invalid", "true");
        await expect.element(field).toHaveFocus();
        await expect.element(field).toHaveValue(value);
        await expect.element(whatHappened).toHaveValue(SUMMARY);
        expect(await readEvents()).toEqual([]);
        expect(await readTasks()).toEqual([]);
      },
    );
  });

  it("logs a call with a follow-up", async () => {
    const { readTasks } = await renderContact();

    await tab("Log a call").click();
    await whatHappened.fill(SUMMARY);
    await addFollowUp.click();
    await saveCall.click();

    await expect.element(page.getByText("Call saved")).toBeVisible();
    await expect.poll(readFollowUps).toHaveLength(1);
    expect(await readTasks()).toHaveLength(1);
  });

  describe("after an answer was lost", () => {
    const logWithLostAnswer = async () => {
      const contact = await renderContact({ wrapLog: loseFirstAnswer });
      await tab("Log a call").click();
      await whatHappened.fill(SUMMARY);
      await saveCall.click();
      await expect.element(page.getByRole("alert")).toHaveTextContent(FAILURE);
      await expect.element(whatHappened).toHaveValue(SUMMARY);
      return contact;
    };

    it("keeps the form, and a retry logs the call only once", async () => {
      const { readEvents } = await logWithLostAnswer();

      await saveCall.click();

      await expect.element(page.getByText("Call saved")).toBeVisible();
      await expect.poll(readTimeline).toHaveLength(2);
      expect(await readEvents()).toHaveLength(1);
    });

    it("keeps a text reworded before the retry, says the earlier one is saved, and lets the person log another", async () => {
      const reworded = "Confirmed the walkthrough for Friday";
      const { readEvents } = await logWithLostAnswer();

      await whatHappened.fill(reworded);
      await saveCall.click();

      await expect
        .element(page.getByRole("alert"))
        .toHaveTextContent(ALREADY_SAVED);
      await expect.element(whatHappened).toHaveValue(reworded);
      await expect
        .poll(readTimeline)
        .toEqual([
          expect.stringContaining(SUMMARY),
          expect.stringContaining("Met at the fair"),
        ]);
      await expect
        .element(page.getByText("Call saved"))
        .not.toBeInTheDocument();
      expect(await readEvents()).toHaveLength(1);

      await saveCall.click();

      await expect.element(page.getByText("Call saved")).toBeVisible();
      expect((await readEvents()).map(({ summary }) => summary)).toEqual([
        reworded,
        SUMMARY,
      ]);
    });

    it("shows the saved call when the retry has other details, and lets the person log another", async () => {
      const { readEvents } = await logWithLostAnswer();

      await choose("Outcome", "Left a message");
      await saveCall.click();

      await expect
        .element(page.getByRole("alert"))
        .toHaveTextContent(ALREADY_SAVED);
      await expect.poll(readTimeline).toHaveLength(2);
      expect(await readEvents()).toHaveLength(1);

      await saveCall.click();

      await expect.poll(readTimeline).toHaveLength(3);
      expect((await readEvents()).map(({ outcome }) => outcome)).toEqual([
        "left_message",
        "spoke",
      ]);
    });
  });

  it("shows a failed save on the Note tab, and keeps the call for a retry", async () => {
    let fail = () => {};
    const isFailed = new Promise<void>((resolve) => (fail = resolve));
    let isFirst = true;
    const { readEvents } = await renderContact({
      wrapLog: (log) => async (params) => {
        if (!isFirst) return log(params);
        isFirst = false;
        await isFailed;
        throw new Error("Failed to fetch");
      },
    });

    await tab("Log a call").click();
    await whatHappened.fill(SUMMARY);
    await saveCall.click();
    await tab("Note").click();
    fail();

    await expect.element(page.getByText(FAILURE).last()).toBeVisible();
    expect(await readEvents()).toEqual([]);

    await tab("Log a call").click();
    await expect.element(page.getByRole("alert")).toHaveTextContent(FAILURE);
    await expect.element(whatHappened).toHaveValue(SUMMARY);
    await saveCall.click();

    await expect.element(page.getByText("Call saved")).toBeVisible();
    expect(await readEvents()).toHaveLength(1);
  });

  it("keeps the note's text, status and attachment across tab switches", async () => {
    const { readNotes } = await renderContact();
    const noteText = page.getByRole("textbox", { name: "Add a note" });
    const noteStatus = page
      .getByRole("button")
      .filter({ hasText: "Status: Warm" });

    await noteText.fill("Half a sentence");
    await page.getByRole("button").filter({ hasText: "Status: Hot" }).click();
    await page.getByRole("menuitemradio", { name: "Warm" }).click();
    await page.getByRole("button", { name: "Attach a file" }).click();
    await userEvent.upload(
      page.getByLabelText("Attachments"),
      new File(["Synthetic"], "agenda.txt", { type: "text/plain" }),
    );
    await tab("Log a call").click();
    await expect.element(noteText).not.toBeInTheDocument();
    await whatHappened.fill(SUMMARY);
    await tab("Note").click();

    await expect.element(noteText).toHaveValue("Half a sentence");
    await expect.element(noteStatus).toBeVisible();
    await expect.element(page.getByText("agenda.txt")).toBeVisible();
    await page.getByRole("button", { name: "Save note" }).click();
    await expect.element(page.getByText("Note added")).toBeVisible();
    expect((await readNotes())[0]).toMatchObject({
      text: "Half a sentence",
      status: "warm",
      attachments: [{ title: "agenda.txt" }],
    });
    await tab("Log a text").click();
    await expect.element(whatHappened).toHaveValue("");
    await whatHappened.fill("Half a text");
    await tab("Log a call").click();
    await expect.element(whatHappened).toHaveValue(SUMMARY);
    await tab("Log a text").click();
    await expect.element(whatHappened).toHaveValue("Half a text");
  });

  it("opens both forms from the keyboard with a visible focus outline", async () => {
    await renderContact();
    (tab("Note").element() as HTMLElement).focus();

    for (const name of ["Log a call", "Log a text"]) {
      await userEvent.keyboard("{Tab}");

      const button = tab(name);
      await expect.element(button).toHaveFocus();
      const { outlineStyle, outlineWidth } = getComputedStyle(button.element());
      expect([outlineStyle, outlineWidth]).toEqual(["solid", "2px"]);

      await userEvent.keyboard("{Enter}");

      await expect.element(button).toHaveAttribute("aria-current", "true");
      await expect.element(whatHappened).toBeVisible();
    }
  });

  it.each(
    [768, 1280].flatMap((width) => [
      { width, name: "Log a call", save: saveCall },
      { width, name: "Log a text", save: saveText },
    ]),
  )(
    "shows $name with a follow-up $width px wide without scrolling sideways",
    async ({ width, name, save }) => {
      await page.viewport(width, 1000);
      await renderContact();

      await tab(name).click();
      await addFollowUp.click();
      await expect.element(dueDate).toBeVisible();
      await expect.element(save).toBeVisible();

      const { scrollWidth, clientWidth } = document.documentElement;
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    },
  );
});
