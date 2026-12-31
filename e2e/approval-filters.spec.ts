import type { Page } from "@playwright/test";
import {
  createMember,
  type Member,
  openQueue,
  PASSWORD,
  section,
  unwrap,
} from "./approvals";
import { adminSupabase, expect, test as base } from "./fixtures";

const QUEUE_LIMIT = 50;
const OTHER_DRAFT_COUNT = 55;
const BASE_PENDING_COUNT = 2;

interface Draft {
  draft_id: number;
  revision_id: number;
  content_hash: string;
}

interface Scope {
  avery: Member;
  pat: Member;
  taylor: Member;
  grace: Member;
  company_id: number;
  contact_ids: number[];
}

const test = base.extend<{ scope: Scope }>({
  scope: async ({ createSales }, cb) => {
    const marker = crypto.randomUUID().slice(0, 8);
    // Without a member outside the fixture runs, the app opens on sign-up.
    await createSales({
      first_name: "Bootstrap",
      last_name: "Member",
      email: `bootstrap-${marker}@example.invalid`,
      password: PASSWORD,
    });
    const runId = `approval-filters-${marker}`;
    unwrap(await adminSupabase.from("fixture_runs").insert({ run_id: runId }));
    const join = (
      name: string,
      app_metadata?: Parameters<typeof createMember>[3],
    ) =>
      createMember(
        runId,
        `${name.split(" ")[0].toLowerCase()}-${marker}@example.invalid`,
        name,
        app_metadata,
      );
    const taylor = await join("Taylor Teammate");
    const company = unwrap(
      await taylor.client
        .from("companies")
        .insert({ name: `Filter Clinic ${marker}`, sales_id: taylor.id })
        .select("id")
        .single(),
    );
    const now = new Date().toISOString();
    const contacts = unwrap(
      await taylor.client
        .from("contacts")
        .insert(
          ["Jordan", "Morgan"].map((first_name) => ({
            first_name,
            last_name: `Prospect-${marker}`,
            company_id: company.id,
            sales_id: taylor.id,
            first_seen: now,
            last_seen: now,
            tags: [],
            email_jsonb: [],
            phone_jsonb: [],
          })),
        )
        .select("id"),
    );
    // Prepares nothing, so the filters never name this member.
    await join("Ivy Invited");
    await cb({
      avery: await join("Avery Approver", { crm_role: "approver" }),
      pat: await join("Pat Preparer"),
      taylor,
      grace: await join("Grace Agent", { actor_type: "agent" }),
      company_id: company.id,
      contact_ids: contacts.map(({ id }) => id),
    });
  },
});

type Scopes = ("direct" | "shared")[];

const prepare = async (
  { company_id, contact_ids }: Scope,
  { client }: Member,
  subject: string,
  scopes: Scopes = ["direct"],
) =>
  unwrap(
    await client
      .rpc("create_outreach_draft", {
        p_draft: {
          channel: "email",
          recipients: scopes.map((channel_scope, index) => ({
            contact_id: contact_ids[index],
            channel_scope,
            company_id: channel_scope === "shared" ? company_id : null,
            recipient_address: `prospect-${contact_ids[index]}@example.invalid`,
            subject,
            body: `Full synthetic text of ${subject}.`,
          })),
        },
      })
      .single<Draft>(),
  );

const decide = async (
  { avery }: Scope,
  { draft_id, revision_id, content_hash }: Draft,
  p_decision: "approved" | "rejected",
) =>
  unwrap(
    await avery.client.rpc("decide_outreach_draft", {
      p_draft_id: draft_id,
      p_revision_id: revision_id,
      p_content_hash: content_hash,
      p_decision,
    }),
  );

const prepareDrafts = async (scope: Scope, taylorDraftCount = 1) => {
  const { avery, pat, taylor, grace } = scope;
  const approved = await prepare(scope, grace, "Agent intro", [
    "direct",
    "direct",
  ]);
  const rejected = await prepare(scope, grace, "Agent reminder");
  await decide(scope, approved, "approved");
  await decide(scope, rejected, "rejected");
  await prepare(scope, avery, "Avery intro");
  await prepare(scope, pat, "Clinic update", ["shared", "direct"]);
  await Promise.all(
    Array.from({ length: taylorDraftCount }, () =>
      prepare(scope, taylor, "Taylor intro"),
    ),
  );
};

const sideMenu = (page: Page) =>
  page.getByRole("region", { name: "Approvals tools" });

const option = (page: Page, group: string, name: string | RegExp) =>
  sideMenu(page)
    .getByRole("region", { name: group })
    .getByRole("button", { name, exact: true });

const queueLinks = (page: Page) =>
  page.locator('[data-region="queue"]').getByRole("link");

const expectUnfiltered = async (page: Page) => {
  await expect(section(page, "Pending").getByRole("link")).toContainText([
    "Taylor intro",
    "Clinic update",
    "Avery intro",
  ]);
  await expect(section(page, "Decided").getByRole("link")).toContainText([
    "Agent reminder",
    "Agent intro",
  ]);
  await expect(page).not.toHaveURL(/filter=/);
};

test.skip(({ isMobile }) => isMobile, "Phones have no side menu.");

test.beforeEach(async ({ page }) => {
  test.slow();
  await page.setViewportSize({ width: 1280, height: 800 });
});

test("each filter shows only its drafts", async ({ page, scope }) => {
  await prepareDrafts(scope);
  await openQueue(page, scope.avery);
  await expectUnfiltered(page);
  await expect(
    sideMenu(page)
      .getByRole("region", { name: "Prepared by" })
      .getByRole("button"),
  ).toHaveText(["Me", "Pat Preparer", "Taylor Teammate", "Grace Agent"]);

  const cases: [group: string, name: string | RegExp, subjects: string[]][] = [
    ["Decision", /^Pending/, ["Taylor intro", "Clinic update", "Avery intro"]],
    ["Decision", "Approved", ["Agent intro"]],
    ["Decision", "Rejected", ["Agent reminder"]],
    ["Prepared by", "Me", ["Avery intro"]],
    ["Prepared by", "Taylor Teammate", ["Taylor intro"]],
    ["Prepared by", "Grace Agent", ["Agent reminder", "Agent intro"]],
    ["Recipients", "Includes a shared inbox", ["Clinic update"]],
    ["Recipients", "More than one person", ["Clinic update", "Agent intro"]],
  ];
  for (const [group, name, subjects] of cases) {
    await option(page, group, name).click();
    await expect(queueLinks(page)).toContainText(subjects);

    await option(page, group, name).click();
    await expectUnfiltered(page);
  }

  await option(page, "Decision", "Rejected").click();
  await expect(section(page, "Pending")).toHaveCount(0);
  await option(page, "Decision", /^Pending/).click();
  await expect(section(page, "Pending")).toBeVisible();
  await expect(section(page, "Decided")).toHaveCount(0);
});

test("filters combine, and clearing them shows every draft again", async ({
  page,
  scope,
}) => {
  await prepareDrafts(scope);
  await openQueue(page, scope.avery);

  await option(page, "Prepared by", "Grace Agent").click();
  await option(page, "Recipients", "More than one person").click();
  await expect(queueLinks(page)).toContainText(["Agent intro"]);
  await sideMenu(page).getByRole("button", { name: "Clear 2 filters" }).click();
  await expectUnfiltered(page);

  await option(page, "Decision", "Approved").click();
  await option(page, "Prepared by", "Pat Preparer").click();
  await expect(
    page.getByRole("heading", { name: "No drafts match these filters" }),
  ).toBeVisible();
  await expect(queueLinks(page)).toHaveCount(0);
  await page
    .getByRole("button", { name: "Clear filters", exact: true })
    .click();
  await expectUnfiltered(page);
});

test("a filter finds a draft beyond the newest ones and keeps the menu count", async ({
  page,
  scope,
}) => {
  await prepareDrafts(scope, OTHER_DRAFT_COUNT);
  const pendingCount = String(OTHER_DRAFT_COUNT + BASE_PENDING_COUNT);
  const menuLink = page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: /^Approvals/ });
  await openQueue(page, scope.avery);
  const pending = section(page, "Pending").getByRole("link");
  await expect(pending).toHaveCount(QUEUE_LIMIT);
  await expect(pending.filter({ hasText: "Clinic update" })).toHaveCount(0);

  await option(page, "Prepared by", "Pat Preparer").click();

  await expect(queueLinks(page)).toContainText(["Clinic update"]);
  await expect(menuLink).toContainText(pendingCount);
  await expect(option(page, "Decision", /^Pending/)).toContainText(
    pendingCount,
  );
});

test("a reload keeps the filters and the open draft", async ({
  page,
  scope,
}) => {
  await prepareDrafts(scope);
  await openQueue(page, scope.avery);
  await queueLinks(page).filter({ hasText: "Avery intro" }).click();
  const recipients = section(page, "Recipients");
  await expect(recipients).toContainText("Full synthetic text of Avery intro.");

  await option(page, "Decision", "Rejected").click();
  await option(page, "Prepared by", "Grace Agent").click();
  await expect(queueLinks(page)).toContainText(["Agent reminder"]);
  await expect(recipients).toContainText("Full synthetic text of Avery intro.");
  await page.reload();

  await expect(queueLinks(page)).toContainText(["Agent reminder"]);
  await expect(recipients).toContainText("Full synthetic text of Avery intro.");
  await expect(
    sideMenu(page).getByRole("button", { pressed: true }),
  ).toHaveText(["Rejected", "Grace Agent"]);

  await queueLinks(page).click();
  await expect(recipients).toContainText(
    "Full synthetic text of Agent reminder.",
  );
  await expect(queueLinks(page)).toContainText(["Agent reminder"]);
});
