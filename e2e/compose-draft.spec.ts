import type { Locator, Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { expect, test as base } from "./fixtures";

const SUPABASE_URL = process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54341";
const AUTH_OPTIONS = {
  auth: { autoRefreshToken: false, persistSession: false },
};
const PASSWORD = "synthetic-password";
const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];
const SUPPRESSED = "Do not contact: this person asked not to be contacted.";
const UNRESOLVED =
  "Unresolved shared address: a reply cannot be matched to one person.";
const PENDING = "Pending approval: a designated approver has to decide.";
const DELIVERY_OFF = "Delivery is off: drafts are saved, never sent.";
const APPROVAL_LOST =
  "The approval of v1 no longer applies. This version needs a new decision.";
const STALE =
  "Not saved: this draft has a newer version. Reload it before you edit it.";

const adminSupabase = createClient(
  SUPABASE_URL,
  process.env.SERVICE_ROLE_KEY!,
  AUTH_OPTIONS,
);

type Role = "operator" | "approver" | "agent";

interface Provider {
  id: number;
  address: string;
}

interface Text {
  subject: string;
  body: string;
}

interface Workspace {
  emails: Record<Role, string>;
  devon: Provider;
  emery: Provider;
  casey: Provider;
  avery: Provider;
}

const unwrap = <T>({ data, error }: { data: T; error: unknown }) => {
  if (error) throw error;
  return data as NonNullable<T>;
};

const test = base.extend<{ workspace: Workspace }>({
  workspace: async ({ createSales, createCompany, createContact }, cb) => {
    const marker = crypto.randomUUID().slice(0, 8);
    const toAddress = (name: string) => `${name}-${marker}@example.invalid`;
    const createMember = (
      role: Role,
      app_metadata?: { crm_role: string; actor_type?: string },
    ) =>
      createSales({
        first_name: "Synthetic",
        last_name: role,
        email: toAddress(role),
        password: PASSWORD,
        app_metadata,
      });
    const { id: salesId } = await createMember("operator");
    await createMember("approver", { crm_role: "approver" });
    await createMember("agent", { crm_role: "agent", actor_type: "agent" });

    const createPractice = (name: string) =>
      createCompany({ name: `${name} ${marker}`, salesId });
    const createProvider = (first_name: string, company_id: number) =>
      createContact({
        first_name,
        last_name: `Draft-${marker}`,
        company_id,
        sales_id: salesId,
      });
    // Channel rows rather than record emails, which would look up a remote avatar.
    const createReachable = async (name: string): Promise<Provider> => {
      const practice = await createPractice(`${name} Practice`);
      const { id } = await createProvider(name, practice.id);
      const address = toAddress(name.toLowerCase());
      unwrap(
        await adminSupabase
          .from("contact_channels")
          .insert({ contact_id: id, kind: "email", value: address })
          .select("id"),
      );
      return { id, address };
    };

    const devon = await createReachable("Devon");
    const emery = await createReachable("Emery");
    const casey = await createReachable("Casey");
    unwrap(
      await adminSupabase
        .from("contact_restrictions")
        .insert({
          contact_id: casey.id,
          source: "manual",
          reason_code: "requested",
        })
        .select("id"),
    );
    const harbor = await createPractice("Harbor");
    const avery = await createProvider("Avery", harbor.id);
    await createProvider("Blake", harbor.id);
    unwrap(
      await adminSupabase
        .from("contact_channels")
        .insert({
          company_id: harbor.id,
          kind: "email",
          value: toAddress("office"),
        })
        .select("id"),
    );

    await cb({
      emails: {
        operator: toAddress("operator"),
        approver: toAddress("approver"),
        agent: toAddress("agent"),
      },
      devon,
      emery,
      casey,
      avery: { id: avery.id, address: toAddress("office") },
    });
  },
});

const signIn = async (page: Page, email: string) => {
  await page.goto("/");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(
    page.getByRole("link", { name: "Contacts", exact: true }),
  ).toBeVisible();
};

const signInClient = async (email: string): Promise<SupabaseClient> => {
  const client = createClient(
    SUPABASE_URL,
    process.env.VITE_SB_PUBLISHABLE_KEY!,
    AUTH_OPTIONS,
  );
  const { error } = await client.auth.signInWithPassword({
    email,
    password: PASSWORD,
  });
  if (error) throw error;
  return client;
};

const isPhone = (page: Page) => page.viewportSize()!.width < 768;

const showDrafts = async (page: Page) => {
  if (isPhone(page)) {
    await page.getByRole("tab", { name: "Details" }).click();
  }
  await expect(
    page.getByRole("heading", { name: "Outreach drafts" }),
  ).toBeVisible();
};

/** The first one is beside Call: in the contact header, or above the tabs on a phone. */
const composeButton = (page: Page) =>
  page.getByRole("button", { name: "Compose draft" }).first();

const composeInDrafts = (page: Page) =>
  page.getByRole("button", { name: "Compose draft" }).nth(1);

const reloadDrafts = async (page: Page) => {
  await page.reload();
  await showDrafts(page);
};

const openProvider = async (page: Page, { id }: Provider) => {
  await page.goto(`/#/contacts/${id}/show`);
  // Only the hash changed, so the previous record could still be on screen.
  await reloadDrafts(page);
};

const draftCard = (page: Page, version: number) =>
  page.getByRole("article", { name: `v${version}`, exact: true });

const openDraft = async (page: Page, version: number) => {
  const card = draftCard(page, version);
  await expect(card).toBeVisible();
  const closed = card.getByRole("button", { expanded: false });
  if (!isPhone(page) && (await closed.count())) await closed.click();
  return card;
};

const editDraft = async (page: Page, version: number) => {
  const card = await openDraft(page, version);
  await card
    .getByRole("button", { name: `Edit draft v${version}`, exact: true })
    .click();
};

const writeText = async (page: Page, { subject, body }: Text) => {
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Subject").fill(subject);
  await dialog.getByLabel("Message").fill(body);
  await dialog.getByRole("button", { name: "Review draft" }).click();
  await expect(
    dialog.getByRole("heading", { name: "Review exact draft" }),
  ).toBeVisible();
};

const expectExactDraft = async (
  container: Locator,
  { address }: Provider,
  { subject, body }: Text,
) => {
  const values = container.getByRole("definition");
  await expect(values.filter({ hasText: address })).toHaveText(address);
  await expect(values.filter({ hasText: subject })).toHaveText(subject);
  const message = values.filter({ hasText: body.split("\n")[0] });
  await expect(message).toBeVisible();
  expect(await message.innerText()).toBe(body);
};

const readSavedDraft = async ({ id }: Provider) => {
  const recipients = unwrap(
    await adminSupabase
      .from("crm_outreach_draft_recipients")
      .select("revision_id, recipient_address, subject, body")
      .eq("contact_id", id)
      .order("id"),
  );
  const current = recipients.at(-1)!;
  const state = unwrap(
    await adminSupabase
      .from("crm_outreach_approval_state")
      .select("draft_id, is_approved")
      .eq("current_revision_id", current.revision_id)
      .single(),
  );
  const attempts = unwrap(
    await adminSupabase
      .from("crm_delivery_attempts")
      .select("id")
      .eq("draft_id", state.draft_id),
  );
  return {
    versions: recipients.length,
    address: current.recipient_address,
    text: { subject: current.subject, body: current.body },
    isApproved: state.is_approved,
    attempts: attempts.length,
  };
};

const seedDraft = async (
  client: SupabaseClient,
  { id, address }: Provider,
  text: Text,
) =>
  unwrap(
    await client
      .rpc("create_outreach_draft", {
        p_draft: {
          channel: "email",
          recipients: [{ contact_id: id, recipient_address: address, ...text }],
        },
      })
      .single<{
        draft_id: number;
        revision_id: number;
        content_hash: string;
      }>(),
  );

const seedApprovedDraft = async (
  { emails, devon }: Workspace,
  text: Text,
): Promise<void> => {
  const draft = await seedDraft(
    await signInClient(emails.operator),
    devon,
    text,
  );
  const approver = await signInClient(emails.approver);
  const { error } = await approver.rpc("decide_outreach_draft", {
    p_draft_id: draft.draft_id,
    p_revision_id: draft.revision_id,
    p_content_hash: draft.content_hash,
    p_decision: "approved",
  });
  if (error) throw error;
};

const writeFor = (name: string): Text => ({
  subject: `Intro for ${name}`,
  body: `Hello Dr. ${name},\n\nThis synthetic text is only for ${name}.`,
});

for (const viewport of VIEWPORTS) {
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport });

    test("saves a personalized draft for each of two providers and delivers nothing", async ({
      page,
      workspace,
    }) => {
      const drafts = [
        { provider: workspace.devon, text: writeFor("Devon") },
        { provider: workspace.emery, text: writeFor("Emery") },
      ];
      await signIn(page, workspace.emails.operator);

      for (const { provider, text } of drafts) {
        await openProvider(page, provider);
        await expect(page.getByText("No outreach draft yet.")).toBeVisible();
        await composeButton(page).click();
        await writeText(page, text);
        await expectExactDraft(page.getByRole("dialog"), provider, text);
        await page.getByRole("button", { name: "Save draft" }).click();
        await expect(draftCard(page, 1)).toBeVisible();
      }

      for (const { provider, text } of drafts) {
        await openProvider(page, provider);
        const card = await openDraft(page, 1);
        await expectExactDraft(card, provider, text);
        await expect(card.getByText(PENDING)).toBeVisible();
        await expect(card.getByText(DELIVERY_OFF)).toBeVisible();
        await expect(page.getByRole("article")).toHaveCount(1);
        expect(await readSavedDraft(provider)).toEqual({
          versions: 1,
          address: provider.address,
          text,
          isApproved: false,
          attempts: 0,
        });
      }
    });

    test("names why a suppressed and an unresolved shared address are restricted", async ({
      page,
      workspace,
    }) => {
      await signIn(page, workspace.emails.operator);

      for (const { provider, restriction } of [
        { provider: workspace.casey, restriction: SUPPRESSED },
        { provider: workspace.avery, restriction: UNRESOLVED },
      ]) {
        await openProvider(page, provider);
        await expect(page.getByText(restriction).last()).toBeVisible();
        if (provider === workspace.casey) {
          await expect(composeButton(page)).toBeDisabled();
          await expect(
            page.getByRole("button", { name: "Call", exact: true }),
          ).toBeDisabled();
          await expect(page.locator('a[href^="tel:"]')).toHaveCount(0);
        }
        await composeInDrafts(page).click();
        const dialog = page.getByRole("dialog");
        await expect(dialog.getByText(restriction)).toBeVisible();
        await writeText(page, writeFor("the practice"));
        await expect(dialog.getByText(restriction)).toBeVisible();
        await page.getByRole("button", { name: "Save draft" }).click();

        const card = await openDraft(page, 1);
        await expect(card.getByText(restriction)).toBeVisible();
        await expect(page.locator('a[href^="mailto:"]')).toHaveCount(0);
        expect(await readSavedDraft(provider)).toMatchObject({
          isApproved: false,
          attempts: 0,
        });
      }
    });

    test("needs a fresh decision once approved copy is edited", async ({
      page,
      workspace,
    }) => {
      const { devon, emails } = workspace;
      const revised = { ...writeFor("Devon"), body: "Hello again, Dr. Devon." };
      await seedApprovedDraft(workspace, writeFor("Devon"));
      await signIn(page, emails.operator);
      await openProvider(page, devon);
      await expect(
        draftCard(page, 1).getByText("Approved", { exact: true }),
      ).toBeVisible();

      await editDraft(page, 1);
      await writeText(page, revised);
      await expect(
        page.getByRole("dialog").getByText(APPROVAL_LOST),
      ).toBeVisible();
      await page.getByRole("button", { name: "Save as v2" }).click();
      await expect(draftCard(page, 2)).toBeVisible();
      await reloadDrafts(page);

      const card = await openDraft(page, 2);
      await expectExactDraft(card, devon, revised);
      await expect(card.getByText(PENDING)).toBeVisible();
      await expect(card.getByText(APPROVAL_LOST)).toBeVisible();
      expect(await readSavedDraft(devon)).toEqual({
        versions: 2,
        address: devon.address,
        text: revised,
        isApproved: false,
        attempts: 0,
      });
    });

    test("keeps the text and the saved version when the draft changed in the meantime", async ({
      page,
      workspace,
    }) => {
      const { devon, emails } = workspace;
      const newer = { ...writeFor("Devon"), subject: "A newer subject" };
      const refused = { ...writeFor("Devon"), subject: "A late subject" };
      const operator = await signInClient(emails.operator);
      const draft = await seedDraft(operator, devon, writeFor("Devon"));
      await signIn(page, emails.operator);
      await openProvider(page, devon);
      await editDraft(page, 1);
      await writeText(page, refused);
      unwrap(
        await operator.rpc("revise_outreach_draft", {
          p_draft_id: draft.draft_id,
          p_expected_revision_id: draft.revision_id,
          p_recipients: [
            {
              contact_id: devon.id,
              recipient_address: devon.address,
              ...newer,
            },
          ],
        }),
      );

      await page.getByRole("button", { name: "Save as v2" }).click();

      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("alert")).toHaveText(STALE);
      await expectExactDraft(dialog, devon, refused);
      expect(await readSavedDraft(devon)).toMatchObject({
        versions: 2,
        text: newer,
        attempts: 0,
      });
    });

    test("offers an agent no send or approve action", async ({
      page,
      workspace,
    }) => {
      const { devon, emails } = workspace;
      await seedApprovedDraft(workspace, writeFor("Devon"));
      const decisive = page.getByRole("button", { name: /send|approve/i });
      await signIn(page, emails.agent);
      await openProvider(page, devon);
      await expect(
        page.getByText(
          "Agent sessions can prepare drafts, but cannot approve or send them.",
        ),
      ).toBeVisible();
      await expect(draftCard(page, 1)).toBeVisible();
      await expect(decisive).toHaveCount(0);

      await editDraft(page, 1);
      await expect(
        page.getByRole("button", { name: "Review draft" }),
      ).toBeVisible();
      await expect(decisive).toHaveCount(0);
      await writeText(page, { ...writeFor("Devon"), subject: "Agent edit" });

      await expect(
        page.getByRole("button", { name: "Save as v2" }),
      ).toBeVisible();
      await expect(decisive).toHaveCount(0);
      await expect(page.locator('a[href^="mailto:"]')).toHaveCount(0);
    });
  });
}
