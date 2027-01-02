import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import {
  buildContact,
  buildSale,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { createDataProvider } from "../providers/fakerest";
import type { ContactTimelineEntry } from "../types";
import { TimelineEntry } from "./TimelineEntry";

const RILEY = buildSale({ id: 9, first_name: "Riley", last_name: "Chen" });
const AVERY = buildContact({ first_name: "Avery", last_name: "Activity" });

const CALL: ContactTimelineEntry = {
  id: "event.1.1",
  contact_id: AVERY.id,
  occurred_at: "2026-01-31T12:00:00.000Z",
  entry_kind: "call",
  entry_group: "outreach",
  actor_kind: "person",
  actor_sales_id: RILEY.id,
  direction: "outbound",
  summary: "Confirmed 2:00 PM",
  interest: null,
  outcome: null,
  source_url: null,
  note_id: null,
  draft_id: null,
  deal_id: null,
  event_id: 1,
  subject: null,
};

const renderEntry = async (overrides: Partial<ContactTimelineEntry>) => {
  await render(
    <StoryWrapper
      dataProvider={createDataProvider({
        db: createCrmDb({ contacts: [AVERY], sales: [RILEY] }),
        latency: 0,
        silent: true,
      })}
    >
      <ul>
        <TimelineEntry
          entry={{ ...CALL, ...overrides }}
          contact={AVERY}
          regionRef={{ current: null }}
        />
      </ul>
    </StoryWrapper>,
  );
  return page.getByRole("listitem");
};

describe("TimelineEntry", () => {
  it.each([
    ["call", "spoke", "Riley Chen called", "Spoke with them"],
    ["call", "left_message", "Riley Chen called", "Left a message"],
    ["call", "no_answer", "Riley Chen called", "No answer"],
    ["call", "wrong_number", "Riley Chen called", "Wrong number"],
    ["meeting", "went_well", "Riley Chen had a meeting", "Went well"],
    ["meeting", "no_decision", "Riley Chen had a meeting", "No decision"],
    ["meeting", "did_not_show", "Riley Chen had a meeting", "Did not show"],
  ] as const)(
    "shows who logged a %s, its summary and the outcome %s",
    async (entry_kind, outcome, title, label) => {
      const item = await renderEntry({ entry_kind, outcome });

      await expect.poll(() => item.element().textContent).toContain(title);
      await expect.element(item.getByText("Confirmed 2:00 PM")).toBeVisible();
      await expect
        .element(item.getByText(label, { exact: true }))
        .toBeVisible();
    },
  );

  it("ends at the summary when the call has no outcome", async () => {
    const item = await renderEntry({ outcome: null });

    await expect
      .poll(() => item.element().textContent)
      .toMatch(/^Riley Chen called.*Confirmed 2:00 PM$/);
  });

  it("shows the outcome beside the interest and the link to the original", async () => {
    const item = await renderEntry({
      outcome: "spoke",
      interest: "expressed",
      source_url: "https://calendar.google.com/event",
    });

    await expect
      .element(item.getByText("Interested", { exact: true }))
      .toBeVisible();
    await expect.element(item.getByText("Spoke with them")).toBeVisible();
    await expect
      .element(item.getByRole("link", { name: "Open the original" }))
      .toBeVisible();
  });

  describe("with an email", () => {
    const EMAIL = {
      entry_kind: "email",
      summary: "Sent a sales email",
      subject: "Intro call",
    } as const;
    const readBody = async (overrides: Partial<ContactTimelineEntry>) => {
      const item = await renderEntry({ ...EMAIL, ...overrides });
      const body = item.getByText(EMAIL.summary, { exact: false });
      await expect.element(body).toBeVisible();
      return body.element().textContent;
    };

    it.each([
      ["light", "rgb(26, 46, 69)", "rgb(82, 82, 91)"],
      ["dark", "rgb(241, 244, 248)", "rgb(195, 204, 216)"],
    ])(
      "shows the subject in medium weight before a softer summary in the %s theme",
      async (theme, subjectColor, summaryColor) => {
        const item = await renderEntry(EMAIL);
        await expect.element(item.getByText("Intro call")).toBeVisible();

        document.documentElement.classList.toggle("dark", theme === "dark");
        onTestFinished(() => document.documentElement.classList.remove("dark"));

        const body = item.getByText("Intro call. Sent a sales email");
        await expect
          .element(item.getByText("Intro call", { exact: true }))
          .toHaveStyle({ fontWeight: "500", color: subjectColor });
        await expect
          .element(body)
          .toHaveStyle({ fontWeight: "400", color: summaryColor });
      },
    );

    it.each(["Ready to talk?", "Thanks!", "Next steps."])(
      "adds no full stop after %s",
      async (subject) => {
        expect(await readBody({ subject })).toBe(
          `${subject} Sent a sales email`,
        );
      },
    );

    it("shows only the summary when the email has no subject", async () => {
      expect(await readBody({ subject: null })).toBe("Sent a sales email");
    });

    it("shows only the summary on an entry that is not an email", async () => {
      expect(await readBody({ entry_kind: "call" })).toBe("Sent a sales email");
    });
  });
});
