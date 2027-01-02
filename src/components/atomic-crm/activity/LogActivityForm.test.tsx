import { HttpError, type AuthProvider, type DataProvider } from "ra-core";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";

import { buildContact, createCrmDb, StoryWrapper } from "@/test/StoryWrapper";
import { createDataProvider } from "../providers/fakerest";
import { logContactActivity } from "../providers/supabase/log-contact-activity";
import type { CrmActivityEvent } from "../types";

const rpc = vi.hoisted(() => vi.fn());

vi.mock("../providers/supabase/supabase", () => ({
  getSupabaseClient: () => ({ rpc }),
}));

const SUMMARY = "Confirmed the walkthrough";
const SAVED = "Call saved";
const FAILED = "The call could not be saved. Try again.";

const EARLIER_CALL: CrmActivityEvent = {
  id: 7,
  contact_id: 1,
  deal_id: null,
  channel: "call",
  direction: "outbound",
  occurred_at: "2026-12-30T10:16:00.000Z",
  summary: SUMMARY,
  outcome: "spoke",
  actor_sales_id: 0,
};

const answerWith = (data: unknown) =>
  rpc.mockResolvedValue({ data, error: null, status: 200 });

const refuseWith = (status: number) =>
  rpc.mockResolvedValue({
    data: null,
    error: { code: "PGRST000", message: "refused", hint: null },
    status,
  });

const checkError: AuthProvider["checkError"] = async ({ status }) => {
  if (status === 401) throw new Error("The session has ended");
};

const saveCall = async ({
  isReadRefused = false,
  hasFollowUp = false,
} = {}) => {
  const logout = vi.fn(async () => undefined);
  const dataProvider = createDataProvider({
    db: createCrmDb({
      contacts: [buildContact({ id: 1 })],
      crm_activity_events: [EARLIER_CALL],
    }),
    silent: true,
  });
  const getOne: DataProvider["getOne"] = async (resource, params) => {
    if (isReadRefused && resource === "crm_activity_events") {
      throw new HttpError("refused", 401);
    }
    return dataProvider.getOne(resource, params);
  };
  await render(
    <StoryWrapper
      authProvider={{ checkError, logout }}
      dataProvider={{ ...dataProvider, getOne, logContactActivity }}
      initialEntries={["/contacts/1/show"]}
    >
      {null}
    </StoryWrapper>,
  );
  await page.getByRole("button", { name: "Log a call" }).click();
  const summary = page.getByRole("textbox", { name: "What happened" });
  const readReceipts = recordReceipts();
  await summary.fill(SUMMARY);
  if (hasFollowUp) {
    await page.getByRole("checkbox", { name: "Add a follow-up" }).click();
  }
  await page.getByRole("button", { name: "Save call" }).click();
  return { summary, logout, readReceipts };
};

// The redirect to the sign-in page can remove a message as soon as it shows.
const recordReceipts = () => {
  const receipts = new Set<string>();
  const observer = new MutationObserver((mutations) => {
    for (const { addedNodes } of mutations) {
      for (const { textContent } of addedNodes) {
        for (const receipt of [SAVED, FAILED]) {
          if (textContent?.includes(receipt)) receipts.add(receipt);
        }
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  onTestFinished(() => observer.disconnect());
  return () => [...receipts];
};

describe("the answer to a saved call", () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  it.each([
    ["a new call", false],
    ["a retry of a call that was already saved", true],
  ])("confirms %s and clears the text", async (_, replayed) => {
    answerWith([{ event_id: EARLIER_CALL.id, task_id: null, replayed }]);

    const { summary, readReceipts } = await saveCall();

    await expect.poll(readReceipts).toEqual([SAVED]);
    await expect.element(summary).toHaveValue("");
  });

  it.each([
    ["the save", () => refuseWith(401), {}],
    [
      "the read of an earlier save",
      () =>
        answerWith([
          { event_id: EARLIER_CALL.id, task_id: null, replayed: true },
        ]),
      { isReadRefused: true },
    ],
  ])(
    "does not confirm the call when a refusal of %s ends the session",
    async (_, answer, options) => {
      answer();

      const { logout, readReceipts } = await saveCall(options);

      await expect.poll(readReceipts).toEqual([FAILED]);
      expect(logout).toHaveBeenCalledOnce();
      expect(rpc).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ["the server fails", () => refuseWith(500)],
    ["the answer has no call", () => answerWith([])],
    [
      "the answer has no event id",
      () => answerWith([{ event_id: null, task_id: null, replayed: false }]),
    ],
    [
      "the answer does not say whether it is a retry",
      () => answerWith([{ event_id: EARLIER_CALL.id, task_id: null }]),
    ],
  ])("keeps the text and confirms nothing when %s", async (_, answer) => {
    answer();

    const { summary, readReceipts } = await saveCall();

    await expect.poll(readReceipts).toEqual([FAILED]);
    await expect.element(summary).toHaveValue(SUMMARY);
  });

  it("keeps the form and confirms nothing when the answer has no follow-up", async () => {
    answerWith([{ event_id: EARLIER_CALL.id, task_id: null, replayed: false }]);

    const { summary, readReceipts } = await saveCall({ hasFollowUp: true });

    await expect.poll(readReceipts).toEqual([FAILED]);
    await expect.element(summary).toHaveValue(SUMMARY);
    await expect
      .element(page.getByRole("textbox", { name: "Follow-up" }))
      .toHaveValue("Follow up with Ada Lovelace");
  });
});
