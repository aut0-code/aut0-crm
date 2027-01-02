import { format } from "date-fns";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import {
  buildContact,
  createCrmDb,
  createTestAuthProvider,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { createDataProvider } from "../providers/fakerest";
import type { Contact, ContactNote, CrmActivityEvent } from "../types";

const MINUTE_MS = 60_000;
const SUMMARY = "Confirmed the walkthrough for Wednesday";
const PATIENT_TEXT = "Patient name Pat Sample, date of birth 01/02/1990";
const REFUSAL = "Not saved: leave out patient, claim and account details.";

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
    readCalls: () => readAll<CrmActivityEvent>("crm_activity_events"),
    readNotes: () => readAll<ContactNote>("contact_notes"),
    readContact: async () =>
      (await dataProvider.getOne<Contact>("contacts", { id: 1 })).data,
  };
};

const readTimeline = () =>
  Array.from(
    document.querySelectorAll('[data-region="timeline"] li'),
    ({ textContent }) => textContent,
  );

const tab = (name: string) => page.getByRole("button", { name, exact: true });
const saveCall = page.getByRole("button", { name: "Save call" });
const when = page.getByLabelText("When");
const whatHappened = page.getByRole("textbox", { name: "What happened" });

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
    const { readCalls, readContact } = await renderContact({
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
    const calls = await readCalls();
    expect(calls).toMatchObject([
      { channel: "call", direction: "outbound", outcome: "spoke" },
    ]);
    expect(Date.parse(calls[0].occurred_at)).toBeGreaterThanOrEqual(openedAt);
    expect((await readContact()).last_seen).toBe(calls[0].occurred_at);
  });

  it("saves the chosen direction, outcome and time, and never moves the last contact back", async () => {
    const { readCalls, readContact } = await renderContact();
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
        expect.stringContaining(SUMMARY),
      ]);
    expect(await readCalls()).toMatchObject([
      {
        direction: "inbound",
        outcome: null,
        occurred_at: new Date(time).toISOString(),
      },
    ]);
    expect((await readContact()).last_seen).toBe(last_seen);
  });

  it("refuses patient details, keeps the text and names what to leave out", async () => {
    const { readCalls } = await renderContact();

    await tab("Log a call").click();
    await whatHappened.fill(PATIENT_TEXT);
    await saveCall.click();

    await expect.element(page.getByRole("alert")).toHaveTextContent(REFUSAL);
    await expect.element(whatHappened).toHaveValue(PATIENT_TEXT);
    await expect.element(whatHappened).toHaveAttribute("aria-invalid", "true");
    await expect.element(whatHappened).toHaveFocus();
    expect(await readCalls()).toEqual([]);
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
    const { readCalls } = await renderContact();

    await tab("Log a call").click();
    await whatHappened.fill(SUMMARY);
    await when.fill(time());
    await saveCall.click();

    await expect.element(page.getByRole("alert")).toHaveTextContent(message);
    await expect.element(when).toHaveAttribute("aria-invalid", "true");
    await expect.element(whatHappened).toHaveValue(SUMMARY);
    expect(await readCalls()).toEqual([]);
  });

  it("refuses a call without a text", async () => {
    const { readCalls } = await renderContact();

    await tab("Log a call").click();
    await whatHappened.fill("   ");
    await saveCall.click();

    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Write what happened.");
    expect(await readCalls()).toEqual([]);
  });

  describe("after an answer was lost", () => {
    const loseFirstAnswer = (log: LogContactActivity): LogContactActivity => {
      let isLost = false;
      return async (params) => {
        const result = await log(params);
        if (isLost) return result;
        isLost = true;
        throw new Error("Failed to fetch");
      };
    };

    const logWithLostAnswer = async () => {
      const contact = await renderContact({ wrapLog: loseFirstAnswer });
      await tab("Log a call").click();
      await whatHappened.fill(SUMMARY);
      await saveCall.click();
      await expect
        .element(page.getByRole("alert"))
        .toHaveTextContent("The call could not be saved. Try again.");
      await expect.element(whatHappened).toHaveValue(SUMMARY);
      return contact;
    };

    it("keeps the form, and a retry logs the call only once", async () => {
      const { readCalls } = await logWithLostAnswer();

      await saveCall.click();

      await expect.element(page.getByText("Call saved")).toBeVisible();
      await expect.poll(readTimeline).toHaveLength(2);
      expect(await readCalls()).toHaveLength(1);
    });

    it("shows the saved call when the retry has other details, and lets the person log another", async () => {
      const { readCalls } = await logWithLostAnswer();

      await choose("Outcome", "Left a message");
      await saveCall.click();

      await expect
        .element(page.getByRole("alert"))
        .toHaveTextContent(
          "This call is already in the timeline with its earlier details. Save again only to log another call.",
        );
      await expect.poll(readTimeline).toHaveLength(2);
      expect(await readCalls()).toHaveLength(1);

      await saveCall.click();

      await expect.poll(readTimeline).toHaveLength(3);
      expect((await readCalls()).map(({ outcome }) => outcome)).toEqual([
        "left_message",
        "spoke",
      ]);
    });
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
    await tab("Log a call").click();
    await expect.element(whatHappened).toHaveValue(SUMMARY);
  });

  it("opens the call form from the keyboard with a visible focus outline", async () => {
    await renderContact();
    (tab("Note").element() as HTMLElement).focus();

    await userEvent.keyboard("{Tab}");

    const call = tab("Log a call");
    await expect.element(call).toHaveFocus();
    const { outlineStyle, outlineWidth } = getComputedStyle(call.element());
    expect([outlineStyle, outlineWidth]).toEqual(["solid", "2px"]);

    await userEvent.keyboard("{Enter}");

    await expect.element(call).toHaveAttribute("aria-current", "true");
    await expect.element(whatHappened).toBeVisible();
  });

  it.each([768, 1280])(
    "shows the call form %i px wide without scrolling sideways",
    async (width) => {
      await page.viewport(width, 1000);
      await renderContact();

      await tab("Log a call").click();
      await expect.element(saveCall).toBeVisible();

      const { scrollWidth, clientWidth } = document.documentElement;
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    },
  );
});
