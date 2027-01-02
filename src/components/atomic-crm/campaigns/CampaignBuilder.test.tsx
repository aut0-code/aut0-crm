import { HttpError, type Identifier } from "ra-core";
import { Fragment, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import { useIsMobile } from "@/hooks/use-mobile";
import { StoryWrapper } from "@/test/StoryWrapper";
import { setDarkTheme } from "@/test/themeColors";
import { Layout } from "../layout/Layout";
import type {
  CampaignDetail,
  SaveCampaignInput,
} from "../providers/supabase/campaigns";
import { DEFAULT_USER } from "../providers/fakerest/authProvider";
import { config } from "../root/config";
import {
  getDraftKey,
  getDraftScope,
  writeDraft,
  type CampaignDraft,
} from "./campaignDraft";

type ServerCampaign = Pick<
  CampaignDetail,
  "id" | "name" | "audienceFilter" | "status"
> & { contactIds: number[]; revision: number };

const server = vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
  return {
    campaigns: [] as ServerCampaign[],
    savedKeys: {} as Record<string, { id: unknown; content: string }>,
    isDown: false,
    isSaveDown: false,
    isAnswerLost: false,
  };
});

vi.mock("../providers/supabase/campaigns", async (importOriginal) => {
  const find = (campaignId: unknown) =>
    server.campaigns.find(({ id }) => String(id) === String(campaignId));
  const change = (campaignId: unknown, changes: Partial<ServerCampaign>) => {
    server.campaigns = server.campaigns.map((campaign) =>
      String(campaign.id) === String(campaignId)
        ? { ...campaign, ...changes, revision: campaign.revision + 1 }
        : campaign,
    );
  };
  return {
    ...(await importOriginal<object>()),
    fetchCampaignSummaries: async () => [],
    fetchCampaign: async (campaignId: unknown) => {
      if (server.isDown) throw new Error("Failed to fetch");
      const campaign = find(campaignId);
      return campaign
        ? { ...campaign, version: String(campaign.revision) }
        : null;
    },
    saveCampaign: async (input: SaveCampaignInput) => {
      const { id, version, requestKey, ...changes } = input;
      if (server.isSaveDown) throw new Error("Failed to fetch");
      if (requestKey === undefined) {
        if (String(find(id)?.revision) !== version) {
          throw new HttpError("stale", 500, {
            hint: "crm_campaign_version_stale",
          });
        }
        change(id, {
          ...(changes as Partial<ServerCampaign>),
          ...(changes.contactIds && { status: "draft" }),
        });
        if (server.isAnswerLost) throw new Error("Failed to fetch");
        return { campaignId: id, isConflict: false };
      }
      const content = JSON.stringify(changes);
      const earlier = server.savedKeys[requestKey];
      if (earlier) {
        return {
          campaignId: earlier.id,
          isConflict: earlier.content !== content,
        };
      }
      const campaign = buildServerCampaign({
        ...(changes as Partial<ServerCampaign>),
        id: server.campaigns.length + 1,
      });
      server.campaigns = [...server.campaigns, campaign];
      server.savedKeys[requestKey] = { id: campaign.id, content };
      if (server.isAnswerLost) throw new Error("Failed to fetch");
      return { campaignId: campaign.id, isConflict: false };
    },
  };
});

const buildServerCampaign = (
  overrides: Partial<ServerCampaign> = {},
): ServerCampaign => ({
  id: 1,
  name: "Anesthesia groups, January",
  audienceFilter: { v: 1, contacts: {}, selectedContactIds: [4, 5], steps: [] },
  status: "draft",
  contactIds: [4, 5],
  revision: 1,
  ...overrides,
});

const ReloadableShell = ({ children }: { children: ReactNode }) => {
  const [loads, setLoads] = useState(0);
  const isMobile = useIsMobile();
  const { pathname, search, state } = useLocation();
  const screen = <Fragment key={loads}>{children}</Fragment>;
  return (
    <>
      {isMobile ? screen : <Layout>{screen}</Layout>}
      <div hidden>
        <button onClick={() => setLoads(loads + 1)}>reload</button>
        <output data-testid="address">{pathname + search}</output>
        <output data-testid="state">{JSON.stringify(state)}</output>
      </div>
    </>
  );
};

const open = (address: string | { pathname: string; state: unknown }) =>
  render(
    <StoryWrapper
      initialEntries={[address] as string[]}
      layout={ReloadableShell}
    >
      <div />
    </StoryWrapper>,
  );

const reload = () =>
  (
    page
      .getByRole("button", { name: "reload", includeHidden: true })
      .element() as HTMLElement
  ).click();

const buildDraft = (overrides: Partial<CampaignDraft> = {}): CampaignDraft => ({
  name: "Old",
  audience: { contacts: {}, selectedContactIds: [9], extra: {} },
  mustBuildPeople: true,
  ...overrides,
});

const newDraftKey = (draftId: string, ownerId: Identifier = DEFAULT_USER.id) =>
  getDraftKey(getDraftScope(ownerId), draftId);

/** Another tab shares localStorage and locks with this one, but not sessionStorage. */
const writeAsOtherTab = async (key: string, draft: CampaignDraft) => {
  const scope = key.slice(0, key.lastIndexOf(".") + 1);
  const ownKey = sessionStorage.getItem(scope);
  writeDraft(key, draft);
  if (ownKey) sessionStorage.setItem(scope, ownKey);
  else sessionStorage.removeItem(scope);
  let closeTab = () => {};
  await new Promise<void>((resolve) => {
    navigator.locks.request(key, () => {
      resolve();
      return new Promise<void>((release) => {
        closeTab = release;
      });
    });
  });
  onTestFinished(() => closeTab());
  return { closeTab };
};

const changeAsTeammate = (changes: Partial<ServerCampaign>) => {
  const [campaign] = server.campaigns;
  server.campaigns = [
    { ...campaign, ...changes, revision: campaign.revision + 1 },
  ];
};

const openNewCampaign = async () => {
  await page.getByRole("link", { name: "Campaigns" }).first().click();
  await page.getByRole("link", { name: "New campaign" }).first().click();
};

const heading = (name: string) => page.getByRole("heading", { name });
const nameInput = page.getByRole("textbox", { name: "Campaign name" });
const saveButton = page.getByRole("button", { name: "Save draft" });
const savedToast = page.getByText("Draft saved").first();
const clearButton = page.getByRole("button", { name: "Clear selection" });

const expectAddress = (address: string) =>
  expect.element(page.getByTestId("address")).toHaveTextContent(address);

const expectNoSidewaysScroll = () =>
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
    window.innerWidth,
  );

beforeEach(async () => {
  server.campaigns = [];
  server.savedKeys = {};
  server.isDown = false;
  server.isSaveDown = false;
  server.isAnswerLost = false;
  sessionStorage.clear();
  await page.viewport(1280, 800);
});

afterEach(() => {
  setDarkTheme(false);
});

describe("CampaignBuilder", () => {
  it("restores an unsaved campaign after a reload, then saves it and moves to its address", async () => {
    await open("/campaigns");
    await page.getByRole("link", { name: "New campaign" }).first().click();
    await nameInput.fill("Anesthesia groups");

    reload();

    await expect.element(nameInput).toHaveValue("Anesthesia groups");
    expect(server.campaigns).toEqual([]);

    await saveButton.click();

    await expectAddress("/campaigns/1");
    await expect.element(savedToast).toBeVisible();
    await expect.element(heading("Edit campaign")).toHaveFocus();
    expect(server.campaigns).toMatchObject([
      { name: "Anesthesia groups", audienceFilter: { v: 1, contacts: {} } },
    ]);

    reload();

    await expect.element(nameInput).toHaveValue("Anesthesia groups");
    await expect
      .element(page.getByText(/Send for approval|Preview|\bAI\b/))
      .not.toBeInTheDocument();

    await openNewCampaign();

    await expect.element(nameInput).toHaveValue("");
  });

  it("saves one campaign with its people after a failed try, even after a reload", async () => {
    server.isSaveDown = true;
    await open("/campaigns/create?contacts=4,5,5,x");
    await expect.element(page.getByText("2 selected contacts")).toBeVisible();
    await nameInput.fill("Hand picked");

    await saveButton.click();

    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent(/could not be saved/);
    await expectAddress("/campaigns/create?contacts=4,5,5,x");
    expect(server.campaigns).toEqual([]);

    server.isSaveDown = false;
    reload();
    await expect.element(nameInput).toHaveValue("Hand picked");
    await saveButton.click();

    await expectAddress("/campaigns/1");
    expect(server.campaigns).toMatchObject([
      { name: "Hand picked", contactIds: [4, 5] },
    ]);
  });

  it.each(["the same tab", "a new tab"])(
    "finds the campaign again when the answer to its creation was lost, in %s",
    async (tab) => {
      server.isAnswerLost = true;
      await open("/campaigns/create?contacts=4,5");
      await nameInput.fill("Hand picked");
      await saveButton.click();
      await expect
        .element(page.getByRole("alert"))
        .toMatchTextContent(/could not be saved/);
      changeAsTeammate({ status: "needs_approval" });

      if (tab === "a new tab") sessionStorage.clear();
      reload();
      await expect.element(nameInput).toHaveValue("Hand picked");
      await saveButton.click();

      await expectAddress("/campaigns/1");
      expect(server.campaigns).toMatchObject([
        { name: "Hand picked", contactIds: [4, 5], status: "needs_approval" },
      ]);
    },
  );

  it("keeps both versions when the draft changed after a creation whose answer was lost", async () => {
    server.isAnswerLost = true;
    await open("/campaigns/create?contacts=4,5");
    await nameInput.fill("First");
    await saveButton.click();
    await expect.element(page.getByRole("alert")).toBeVisible();

    await nameInput.fill("Second");
    await saveButton.click();

    await expectAddress("/campaigns/1");
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent(/An earlier try already saved this campaign/);
    await expect.element(nameInput).toHaveValue("Second");
    await expect.element(savedToast).not.toBeInTheDocument();
    expect(server.campaigns).toMatchObject([{ name: "First" }]);

    await page.getByRole("button", { name: "Keep my changes" }).click();
    await saveButton.click();

    await expect.poll(() => server.campaigns[0].name).toBe("Second");
    expect(server.campaigns).toMatchObject([{ contactIds: [4, 5] }]);
    await openNewCampaign();
    await expect.element(nameInput).toHaveValue("");
  });

  it("keeps a new campaign when another tab saves its own", async () => {
    await open("/campaigns");
    const otherKey = newDraftKey("other");
    await writeAsOtherTab(otherKey, buildDraft({ name: "First" }));
    await page.getByRole("link", { name: "New campaign" }).first().click();
    await expect.element(nameInput).toHaveValue("");
    await nameInput.fill("Second");

    localStorage.removeItem(otherKey);
    reload();

    await expect.element(nameInput).toHaveValue("Second");
  });

  it("keeps an unsaved change when another tab saves the same campaign", async () => {
    server.campaigns = [buildServerCampaign()];
    await open("/campaigns/1");
    await nameInput.fill("Mine");
    const otherKey = getDraftKey(getDraftScope(DEFAULT_USER.id, 1), "other");
    await writeAsOtherTab(otherKey, buildDraft({ name: "Other tab" }));

    changeAsTeammate({ name: "Other tab" });
    localStorage.removeItem(otherKey);
    reload();

    await expect.element(nameInput).toHaveValue("Mine");
    await expect
      .element(page.getByRole("button", { name: "Keep my changes" }))
      .toBeVisible();
  });

  it("resumes the unsaved campaign of a tab once that tab is closed", async () => {
    await open("/campaigns");
    const { closeTab } = await writeAsOtherTab(
      newDraftKey("other"),
      buildDraft(),
    );
    await page.getByRole("link", { name: "New campaign" }).first().click();
    await expect.element(nameInput).toHaveValue("");

    closeTab();
    reload();

    await expect.element(nameInput).toHaveValue("Old");
  });

  it("restores only the signed-in teammate's own draft", async () => {
    await open("/campaigns");
    writeDraft(newDraftKey("a", 99), buildDraft());
    await page.getByRole("link", { name: "New campaign" }).first().click();
    await expect.element(nameInput).toHaveValue("");

    writeDraft(newDraftKey("b"), buildDraft());
    reload();
    await expect.element(nameInput).toHaveValue("Old");
  });

  it("starts over when other contacts were selected than in the unsaved draft", async () => {
    await open("/campaigns/create?contacts=4,5");
    await expect.element(nameInput).toHaveValue("");
    writeDraft(newDraftKey("old"), buildDraft());

    reload();

    await expect.element(page.getByText("2 selected contacts")).toBeVisible();
    await expect.element(nameInput).toHaveValue("");
    await nameInput.fill("Hand picked");
    await saveButton.click();
    await expectAddress("/campaigns/1");
    await openNewCampaign();
    await expect.element(nameInput).toHaveValue("Old");
  });

  it("refuses more than 1,000 contacts until the selection is cleared", async () => {
    await open({
      pathname: "/campaigns/create",
      state: {
        selectedContactIds: Array.from({ length: 1001 }, (_, id) => id + 1),
      },
    });
    await expect
      .element(page.getByText("1001 selected contacts"))
      .toBeVisible();
    await nameInput.fill("Everyone");
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent(/at most 1000 people/);
    await expect.element(saveButton).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Enter}");
    expect(server.campaigns).toEqual([]);

    await clearButton.click();
    await expect.element(nameInput).toHaveFocus();
    await expect.element(page.getByTestId("state")).toHaveTextContent("null");
    reload();

    await expect.element(nameInput).toHaveValue("Everyone");
    await expect.element(clearButton).not.toBeInTheDocument();
    await saveButton.click();
    await expectAddress("/campaigns/1");
  });

  it("asks for a name of 1 to 120 characters", async () => {
    await open("/campaigns/create");
    await nameInput.fill("   ");

    await saveButton.click();

    await expect.element(nameInput).toHaveFocus();
    await expect
      .element(nameInput)
      .toHaveAccessibleDescription("Enter a campaign name.");
    await nameInput.fill("a".repeat(121));
    await expect
      .element(nameInput)
      .toHaveAccessibleDescription("Use 120 characters or fewer.");
    await nameInput.fill("a".repeat(120));
    await expect.element(nameInput).not.toHaveAttribute("aria-invalid");
    await userEvent.keyboard("{Enter}");

    await expectAddress("/campaigns/1");
  });

  it("renames a campaign without rebuilding its people, and rebuilds them once the selection changes", async () => {
    server.campaigns = [buildServerCampaign()];
    await open("/campaigns/1");
    await nameInput.fill("Renamed");

    await saveButton.click();

    await expect.element(savedToast).toBeVisible();
    await expect.element(page.getByText("Renamed").first()).toBeVisible();
    expect(server.campaigns).toMatchObject([
      { name: "Renamed", contactIds: [4, 5], revision: 2 },
    ]);

    server.isSaveDown = true;
    await clearButton.click();
    await saveButton.click();
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent(/could not be saved/);
    server.isSaveDown = false;
    reload();
    await saveButton.click();

    await expect.poll(() => server.campaigns[0].contactIds).toEqual([]);
    expect(server.campaigns[0].audienceFilter).toEqual({
      v: 1,
      contacts: {},
      steps: [],
    });
  });

  it("does not take its own change for a teammate's when the answer was lost", async () => {
    server.campaigns = [buildServerCampaign()];
    server.isAnswerLost = true;
    await open("/campaigns/1");
    await nameInput.fill("Mine");
    await saveButton.click();
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent(/could not be saved/);

    server.isAnswerLost = false;
    await saveButton.click();

    await expect.element(savedToast).toBeVisible();
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    expect(server.campaigns).toMatchObject([{ name: "Mine", revision: 2 }]);
  });

  it("keeps both versions when a teammate saved first", async () => {
    server.campaigns = [buildServerCampaign()];
    await open("/campaigns/1");
    await nameInput.fill("Mine");
    changeAsTeammate({ name: "Theirs" });

    await saveButton.click();

    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent(/Someone else changed this campaign/);
    await expect.element(nameInput).toHaveValue("Mine");
    await expect.element(page.getByText("Theirs").first()).toBeVisible();
    expect(server.campaigns[0].name).toBe("Theirs");

    await page.getByRole("button", { name: "Keep my changes" }).click();
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    await expect.element(nameInput).toHaveFocus();
    await saveButton.click();
    await expect.poll(() => server.campaigns[0].name).toBe("Mine");

    await nameInput.fill("Mine again");
    changeAsTeammate({ name: "Theirs again" });
    reload();
    await page.getByRole("button", { name: "Use the saved version" }).click();

    await expect.element(nameInput).toHaveValue("Theirs again");
  });

  it("keeps the people of a campaign that was submitted after the selection was cleared", async () => {
    server.campaigns = [buildServerCampaign()];
    await open("/campaigns/1");
    await clearButton.click();
    await nameInput.fill("Mine");
    changeAsTeammate({ status: "needs_approval" });
    reload();

    await page.getByRole("button", { name: "Keep my changes" }).click();
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent(/Your change to the selection will not be saved/);
    await expect.element(page.getByText("2 selected contacts")).toBeVisible();
    await nameInput.fill("Mine too");
    await saveButton.click();

    await expect.poll(() => server.campaigns[0].name).toBe("Mine too");
    expect(server.campaigns).toMatchObject([
      {
        status: "needs_approval",
        contactIds: [4, 5],
        audienceFilter: { selectedContactIds: [4, 5] },
      },
    ]);
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the people a teammate chose when only the name changed here", async () => {
    server.campaigns = [buildServerCampaign()];
    await open("/campaigns/1");
    await nameInput.fill("Mine");
    changeAsTeammate({
      audienceFilter: { v: 1, contacts: {}, selectedContactIds: [6] },
      contactIds: [6],
    });
    reload();

    await page.getByRole("button", { name: "Keep my changes" }).click();
    await expect.element(page.getByText("1 selected contact")).toBeVisible();
    await saveButton.click();

    await expect.poll(() => server.campaigns[0].name).toBe("Mine");
    expect(server.campaigns[0].contactIds).toEqual([6]);
  });

  it("offers Retry when a campaign cannot be loaded", async () => {
    server.campaigns = [buildServerCampaign()];
    server.isDown = true;
    await open("/campaigns/1");
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent(/The campaign could not be loaded/);
    server.isDown = false;

    await page.getByRole("button", { name: "Retry" }).click();

    await expect.element(nameInput).toHaveValue("Anesthesia groups, January");
    await expect.element(heading("Edit campaign")).toHaveFocus();
  });

  it.each(["404", "nonsense"])(
    "says that campaign %s does not exist",
    async (id) => {
      await open(`/campaigns/${id}`);

      await expect.element(heading("Campaign not found")).toBeVisible();
      await page.getByRole("link", { name: "All campaigns" }).click();
      await expectAddress("/campaigns");
    },
  );

  it("shows a finished campaign without a way to change it", async () => {
    server.campaigns = [buildServerCampaign({ status: "finished" })];
    await open("/campaigns/1");

    await expect.element(nameInput).toHaveAttribute("readonly");
    await expect.element(saveButton).not.toBeInTheDocument();
    await expect.element(clearButton).not.toBeInTheDocument();
  });

  it("is off without a Supabase backend", async () => {
    config.isDemo = true;
    onTestFinished(() => {
      config.isDemo = undefined;
    });
    await open("/campaigns/create");

    await expect
      .element(page.getByText("Campaigns are not available in this workspace."))
      .toBeVisible();
    await expect.element(nameInput).not.toBeInTheDocument();
  });

  it.each(["light", "dark"])(
    "creates a campaign with the keyboard in the %s theme, without sideways scrolling",
    async (theme) => {
      setDarkTheme(theme === "dark");
      await open("/campaigns/create?contacts=4,5");
      await expect.element(saveButton).toBeVisible();
      expectNoSidewaysScroll();

      (saveButton.element() as HTMLElement).focus();
      await userEvent.keyboard("{Tab}");
      await expect.element(nameInput).toHaveFocus();
      expect(getComputedStyle(nameInput.element()).boxShadow).not.toBe("none");
      await userEvent.keyboard("Keyboard only{Tab}");
      await expect.element(clearButton).toHaveFocus();
      expect(getComputedStyle(clearButton.element()).outlineStyle).toBe(
        "solid",
      );
      await userEvent.keyboard("{Shift>}{Tab}{/Shift}{Enter}");

      await expectAddress("/campaigns/1");
      expectNoSidewaysScroll();
    },
  );

  it.each(["light", "dark"])(
    "asks for a wider screen on a phone in the %s theme",
    async (theme) => {
      await page.viewport(390, 844);
      setDarkTheme(theme === "dark");
      await open("/campaigns/create");

      await expect
        .element(page.getByText("Use a wider screen to build a campaign."))
        .toBeVisible();
      await expect.element(nameInput).not.toBeInTheDocument();
      expectNoSidewaysScroll();
      await page.getByRole("link", { name: "All campaigns" }).click();
      await expectAddress("/campaigns");
    },
  );
});
