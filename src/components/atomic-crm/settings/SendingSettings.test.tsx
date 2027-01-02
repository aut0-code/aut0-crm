import type { ReactNode } from "react";
import { render } from "vitest-browser-react";
import { commands, page, userEvent } from "vitest/browser";

import { useIsMobile } from "@/hooks/use-mobile";
import { StoryWrapper } from "@/test/StoryWrapper";
import { Layout } from "../layout/Layout";

interface Member {
  userId: string;
  email: string;
}

const session = vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
  return {
    member: null as Member | null,
    isServerDown: false,
    saves: [] as Record<string, unknown>[],
  };
});
vi.mock("../providers/supabase/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input, init) => {
        const { pathname, search } = new URL(String(input));
        if (pathname === "/functions/v1/google-connect") {
          return Response.json({ data: { connections: [] } });
        }
        if (session.isServerDown) return new Response(null, { status: 500 });
        if (pathname.endsWith("/rpc/save_campaign_sending")) {
          session.saves.push(JSON.parse(String(init!.body)).p_settings);
        }
        const { status, body } = await commands.requestCrm(
          session.member!.userId,
          `${pathname}${search}`,
          init?.body ? String(init.body) : null,
        );
        return Response.json(body, { status });
      },
    },
  });
  const user = () => ({ ...session.member, app_metadata: {} });
  client.auth.getSession = async () =>
    ({ data: { session: { user: user() } }, error: null }) as never;
  client.auth.getUser = async () =>
    ({ data: { user: user() }, error: null }) as never;
  return { getSupabaseClient: () => client };
});

const TAYLOR: Member = {
  userId: "00000000-0000-4000-8000-000000003821",
  email: "taylor@example.invalid",
};
const AVERY: Member = {
  userId: "00000000-0000-4000-8000-000000003822",
  email: "avery@example.invalid",
};

const DATABASE_START_MS = 120_000;
const VIEWPORTS = [
  { surface: "desktop", width: 1280, height: 800 },
  { surface: "mobile", width: 390, height: 844 },
];
const ADDRESS = "12 Harbor Way\nSuite 2, Springfield";
const SAVED_ROW = {
  postal_address: ADDRESS,
  sending_start_hour: 9,
  sending_end_hour: 16,
  weekdays_only: true,
};

const DesktopShell = ({ children }: { children: ReactNode }) =>
  useIsMobile() ? children : <Layout>{children}</Layout>;

const openAs = (member: Member) => {
  session.member = member;
  return render(
    <StoryWrapper initialEntries={["/settings/google"]} layout={DesktopShell}>
      <div />
    </StoryWrapper>,
  );
};

const saveAs = ({ userId }: Member, settings: object) =>
  commands.requestCrm(
    userId,
    "/rest/v1/rpc/save_campaign_sending",
    JSON.stringify({ p_settings: settings }),
  );

const readSavedSettings = () =>
  commands.readSavedRows(
    `select postal_address, sending_start_hour, sending_end_hour, weekdays_only
     from public.crm_campaign_sending_settings`,
  );

const card = page.getByRole("region", { name: "Campaign sending" });
const editButton = card.getByRole("button", { name: "Edit" });
const startSelect = card.getByRole("combobox", { name: "Start" });
const endSelect = card.getByRole("combobox", { name: "End" });

const expectCard = async (...texts: string[]) => {
  for (const text of texts) {
    await expect.element(card).toMatchTextContent(text);
  }
};

const moveChoice = async (arrow: "ArrowUp" | "ArrowDown", times = 1) => {
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("listbox")).toBeVisible();
  await userEvent.keyboard(`{${arrow}>${times}/}{Enter}`);
  await expect.element(page.getByRole("listbox")).not.toBeInTheDocument();
};

const expectNoSidewaysScroll = () =>
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
    window.innerWidth,
  );

beforeEach(async () => {
  session.isServerDown = false;
  session.saves = [];
  await commands.resetCampaignSending();
}, DATABASE_START_MS);

describe.each(VIEWPORTS)(
  "Campaign sending on $surface",
  ({ width, height }) => {
    beforeEach(async () => {
      await page.viewport(width, height);
    });

    it("an administrator saves a postal address and sending hours and sees them after the card reloads", async () => {
      const screen = await openAs(TAYLOR);
      await expectCard(
        TAYLOR.email,
        "0 of 40 today",
        "8:00 AM to 5:00 PM, weekdays",
        "Postal addressNot set",
      );
      expectNoSidewaysScroll();

      (editButton.element() as HTMLElement).focus();
      await userEvent.keyboard("{Enter}");
      await expect
        .element(card.getByRole("textbox", { name: "Postal address" }))
        .toHaveFocus();
      await userEvent.keyboard(ADDRESS.replace("\n", "{Enter}"));
      await userEvent.tab();
      await expect.element(startSelect).toHaveFocus();
      await moveChoice("ArrowDown");
      await expect.element(startSelect).toHaveTextContent("9:00 AM");
      await userEvent.tab();
      await expect.element(endSelect).toHaveFocus();
      await moveChoice("ArrowUp");
      await expect.element(endSelect).toHaveTextContent("4:00 PM");
      expectNoSidewaysScroll();
      await userEvent.tab();
      await userEvent.tab();
      await userEvent.tab();
      await expect
        .element(card.getByRole("button", { name: "Save" }))
        .toHaveFocus();
      await userEvent.keyboard("{Enter}");
      await expect.element(editButton).toHaveFocus();

      await screen.unmount();
      await openAs(TAYLOR);
      await expectCard("9:00 AM to 4:00 PM, weekdays", "12 Harbor Way");
      expectNoSidewaysScroll();
      expect(await readSavedSettings()).toEqual([SAVED_ROW]);
    });

    it("a teammate sees the same Campaign sending card with no Edit", async () => {
      expect((await saveAs(TAYLOR, SAVED_ROW)).status).toBe(200);

      await openAs(AVERY);

      await expectCard(
        "No inbox connected",
        "9:00 AM to 4:00 PM, weekdays",
        "12 Harbor Way",
      );
      await expect.element(editButton).not.toBeInTheDocument();
      expect(await saveAs(AVERY, { sending_end_hour: 20 })).toMatchObject({
        status: 403,
        body: { hint: "crm_campaign_sending_forbidden" },
      });
      expect(await readSavedSettings()).toEqual([SAVED_ROW]);
    });
  },
);

it("refuses hours that end before they start and a limit over 200, without a request", async () => {
  await openAs(TAYLOR);
  await editButton.click();
  await endSelect.click();
  await page.getByRole("option", { name: "8:00 AM" }).click();
  await card.getByRole("spinbutton", { name: "Daily limit" }).fill("201");

  await card.getByRole("button", { name: "Save" }).click();

  await expectCard(
    "Choose an end after the start.",
    "Enter a whole number from 1 to 200.",
  );
  expect(session.saves).toEqual([]);

  await card.getByRole("button", { name: "Cancel" }).click();
  await expect.element(editButton).toHaveFocus();
  await expectCard("8:00 AM to 5:00 PM, weekdays", "0 of 40 today");
  expect(session.saves).toEqual([]);
});

it("sends only the changed limit, and keeps what another administrator saved meanwhile", async () => {
  await openAs(TAYLOR);
  await editButton.click();
  expect((await saveAs(TAYLOR, SAVED_ROW)).status).toBe(200);
  await card.getByRole("spinbutton", { name: "Daily limit" }).fill("60");

  await card.getByRole("button", { name: "Save" }).click();

  await expectCard("0 of 60 today", "9:00 AM to 4:00 PM, weekdays");
  expect(session.saves).toEqual([
    { account_id: expect.any(String), daily_limit: 60 },
  ]);
});

it("keeps the typed address when the server refuses it", async () => {
  await openAs(TAYLOR);
  await editButton.click();
  const address = card.getByRole("textbox", { name: "Postal address" });
  await address.fill("Patient name: Synthetic");

  await card.getByRole("button", { name: "Save" }).click();

  await expect
    .element(card.getByRole("alert"))
    .toMatchTextContent("Leave patient and claim details out.");
  await expect.element(address).toHaveValue("Patient name: Synthetic");
  expect(await readSavedSettings()).toEqual([]);
});

it("explains a failed load and recovers on Retry", async () => {
  session.isServerDown = true;
  await openAs(TAYLOR);
  await expect
    .element(card.getByRole("alert"))
    .toMatchTextContent("Campaign sending could not be loaded.");

  session.isServerDown = false;
  await card.getByRole("button", { name: "Retry" }).click();

  await expectCard("8:00 AM to 5:00 PM, weekdays");
  await expect.element(card.getByRole("alert")).not.toBeInTheDocument();
});
