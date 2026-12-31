import type { Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { expect, test as base } from "./fixtures";

const adminSupabase = createClient(
  process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54341",
  process.env.SERVICE_ROLE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

const PASSWORD = "synthetic-password";
const DIRECT_PHONE = "+1 555 010 0177";
const NO_CHANNEL_IN_FORM =
  "No email or phone number yet. You can save without one.";
const NO_CHANNEL_ON_RECORD = "No email or phone number on file.";
const CHANNEL_READ = /\/rest\/v1\/contact_outreach_eligibility/;
// The record page only gives up on the read after its automatic retries.
const RETRIES_TIMEOUT = 20_000;

const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];

interface Operator {
  salesId: number;
  marker: string;
}

const test = base.extend<{ operator: Operator }>({
  // Restricted contacts outlive resetDb, so each test only looks at its own marker.
  operator: async ({ page, createSales }, cb) => {
    const marker = crypto.randomUUID().slice(0, 8);
    const email = `operator-${marker}@example.invalid`;
    const { id: salesId } = await createSales({
      first_name: "Riley",
      last_name: "Operator",
      email,
      password: PASSWORD,
    });
    await page.goto("/");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(
      page.getByRole("link", { name: "Contacts", exact: true }),
    ).toBeVisible();

    await cb({ salesId, marker });
  },
});

const isMobile = (page: Page) => page.viewportSize()!.width < 768;

const readRows = async <Row>(
  query: PromiseLike<{ data: Row[] | null; error: Error | null }>,
): Promise<Row[]> => {
  const { data, error } = await query;
  if (error) throw new Error(`Failed to read the rows: ${error.message}`);
  return data!;
};

const readSaved = async (lastName: string) => {
  const contacts = await readRows(
    adminSupabase
      .from("contacts")
      .select("id, company_id")
      .eq("last_name", lastName),
  );
  expect(contacts).toHaveLength(1);
  const [{ id, company_id }] = contacts;
  const channels = await readRows(
    adminSupabase
      .from("contact_channels")
      .select("contact_id, company_id, kind, value, retired_at")
      .or(`contact_id.eq.${id},company_id.eq.${company_id}`)
      .order("id"),
  );
  return { id, company_id, channels };
};

const seed = async (table: string, row: object) => {
  const { error } = await adminSupabase.from(table).insert(row);
  if (error) throw new Error(`Failed to seed ${table}: ${error.message}`);
};

const seedProtectedRows = async (contactId: number, marker: string) => {
  await seed("contact_sources", {
    source: "provider-edit",
    source_id: marker,
    contact_id: contactId,
  });
  const [{ id: sourceId }] = await readRows(
    adminSupabase
      .from("contact_sources")
      .select("id")
      .eq("contact_id", contactId),
  );
  await seed("contact_research_snapshots", {
    contact_source_id: sourceId,
    snapshot_key: marker,
    captured_at: new Date().toISOString(),
    sales_profile: "Synthetic research",
  });
  await seed("contact_identifiers", {
    contact_id: contactId,
    type: "synthetic_id",
    value: marker,
  });
  await seed("contact_restrictions", {
    contact_id: contactId,
    source: "manual",
    reason_code: "requested",
  });
};

const readProtectedRows = async (contactId: number) => {
  const readOwned = (table: string) =>
    readRows(adminSupabase.from(table).select().eq("contact_id", contactId));
  const sources = await readOwned("contact_sources");
  const rows = {
    sources,
    identifiers: await readOwned("contact_identifiers"),
    restrictions: await readOwned("contact_restrictions"),
    snapshots: await readRows(
      adminSupabase
        .from("contact_research_snapshots")
        .select()
        .in(
          "contact_source_id",
          sources.map(({ id }) => id),
        ),
    ),
  };
  Object.values(rows).forEach((owned) => expect(owned).toHaveLength(1));
  return rows;
};

const readEditable = async (contactId: number) => ({
  contact: await readRows(
    adminSupabase
      .from("contacts")
      .select("id, title, background")
      .eq("id", contactId),
  ),
  channels: await readRows(
    adminSupabase
      .from("contact_channels")
      .select("kind, value")
      .eq("contact_id", contactId),
  ),
});

const openCreate = async (page: Page) => {
  if (isMobile(page)) {
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.getByRole("menuitem", { name: "Contact", exact: true }).click();
  } else {
    await page.goto("/#/contacts/create");
  }
};

const openEdit = async (page: Page) => {
  if (isMobile(page)) {
    await page.getByRole("button", { name: "Edit", exact: true }).click();
  } else {
    await page.getByRole("button", { name: "More contact actions" }).click();
    await page.getByRole("menuitem", { name: "Edit contact" }).click();
  }
};

const openDetails = async (page: Page) => {
  if (isMobile(page)) await page.getByRole("tab", { name: "Details" }).click();
};

const VALUE_LABELS = { email: "Email address", phone: "Phone number" };

const addChannel = async (
  page: Page,
  {
    scope,
    kind,
    value,
  }: { scope: string; kind: keyof typeof VALUE_LABELS; value: string },
) => {
  await page.getByRole("button", { name: `Add ${kind}` }).click();
  const type = page.getByRole("combobox", { name: "Type", exact: true });
  await type.click();
  await page.getByRole("option", { name: scope }).click();
  await expect(type).toHaveText(scope);
  await page.getByLabel(VALUE_LABELS[kind], { exact: true }).fill(value);
};

const savedChannels = (page: Page) =>
  page
    .getByRole("list", { name: "Saved emails and phone numbers" })
    .getByRole("listitem");

const channelOnRecord = (page: Page, value: string) =>
  page.getByRole("group", { name: value, exact: true });

/** The desktop record leaves this line to the channels that Reach lists. */
const expectContactability = (page: Page, text: string) =>
  expect(page.getByText(text, { exact: true })).toHaveCount(
    isMobile(page) ? 1 : 0,
  );

const saveButton = (page: Page) =>
  page.getByRole("button", { name: /^Save( contact)?$/ });

const refuseChannelReads = (page: Page) =>
  page.route(CHANNEL_READ, (route) =>
    route.fulfill({ status: 400, json: { message: "synthetic failure" } }),
  );

for (const viewport of VIEWPORTS) {
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport });

    test("creates a provider without a channel, then adds a shared and a direct one", async ({
      page,
      operator: { marker, salesId },
      dismissToast,
    }) => {
      test.slow();
      const lastName = `Provider-${marker}`;
      const practice = `Harbor ${marker}`;
      const officeEmail = `office-${marker}@example.invalid`;
      const save = async (toast: string) => {
        await saveButton(page).click();
        // Mobile shows no success snackbar
        if (!isMobile(page)) await dismissToast(toast);
        await expect(page).toHaveURL(/\/contacts\/\d+\/show/);
        await expect(saveButton(page)).toBeHidden();
        await openDetails(page);
      };

      await openCreate(page);
      await expect(page.getByText(NO_CHANNEL_IN_FORM)).toBeVisible();
      await page.getByLabel("First name").fill("Avery");
      await page.getByLabel("Last name").fill(lastName);
      const company = page.getByRole("combobox", { name: "Practice" });
      await company.click();
      await page.getByPlaceholder("Search...", { exact: true }).fill(practice);
      await page.getByText(`Create ${practice}`).click();
      await expect(company).toContainText(practice);
      await expect(
        page.getByLabel("Account manager", { exact: true }),
      ).toHaveText("Riley Operator");
      await save("Element created");

      await expect(page.getByText(NO_CHANNEL_ON_RECORD)).toBeVisible();
      await expect(page.getByText("No channel", { exact: true })).toBeVisible();
      await expectContactability(page, "Not contactable");
      const created = await readSaved(lastName);
      expect(created.company_id).not.toBeNull();
      expect(created.channels).toEqual([]);

      await openEdit(page);
      await expect(page.getByText(NO_CHANNEL_IN_FORM)).toBeVisible();
      await addChannel(page, {
        scope: "Shared office",
        kind: "email",
        value: officeEmail,
      });
      await save("Element updated");

      await expect(channelOnRecord(page, officeEmail)).toContainText(
        "Shared office",
      );
      await expect(page.getByText("Shared", { exact: true })).toBeVisible();
      await expectContactability(page, "Contactable");
      const sharedRow = {
        contact_id: null,
        company_id: created.company_id,
        kind: "email",
        value: officeEmail,
        retired_at: null,
      };
      expect(await readSaved(lastName)).toEqual({
        ...created,
        channels: [sharedRow],
      });

      await openEdit(page);
      await expect(savedChannels(page)).toHaveText([
        `${officeEmail}Shared office`,
      ]);
      await addChannel(page, {
        scope: "Direct",
        kind: "phone",
        value: DIRECT_PHONE,
      });
      await save("Element updated");
      await expect(channelOnRecord(page, DIRECT_PHONE)).toContainText("Direct");
      const saved = await readSaved(lastName);

      await page.reload();
      await openDetails(page);

      await expect(page).toHaveURL(
        new RegExp(`/contacts/${created.id}/show(\\?|$)`),
      );
      await expect(channelOnRecord(page, officeEmail)).toContainText(
        "Shared office",
      );
      await expect(channelOnRecord(page, DIRECT_PHONE)).toContainText("Direct");
      await expectContactability(page, "Contactable");
      expect(saved).toEqual({
        ...created,
        channels: [
          sharedRow,
          {
            contact_id: created.id,
            company_id: null,
            kind: "phone",
            value: DIRECT_PHONE,
            retired_at: null,
          },
        ],
      });

      const filter = encodeURIComponent(JSON.stringify({ sales_id: salesId }));
      await page.goto(`/#/contacts?filter=${filter}`);
      await expect(
        page.getByText(
          isMobile(page) ? "1 prospect" : /^1 of \d+ (person|people)$/,
          { exact: true },
        ),
      ).toBeVisible();
      await expect(
        page.getByRole(isMobile(page) ? "link" : "row", {
          name: `Avery ${lastName}`,
        }),
      ).toContainText("Direct");
    });

    test("refuses an invalid channel, then resolves a conflict without losing input or protected rows", async ({
      page,
      operator: { marker, salesId },
      createContact,
      dismissToast,
    }) => {
      test.slow();
      const { id } = await createContact({
        first_name: "Casey",
        last_name: `Provider-${marker}`,
        title: "Original title",
        sales_id: salesId,
      });
      await seedProtectedRows(id, marker);
      const protectedRows = await readProtectedRows(id);
      const original = await readEditable(id);
      const title = page.getByLabel("Title or specialty");
      const channel = page.getByLabel("Email address", { exact: true });
      const conflict = page
        .getByRole("alert")
        .filter({ hasText: "Someone else changed this provider" });
      const emailValue = `casey-${marker}@example.invalid`;

      await page.goto(`/#/contacts/${id}/show`);
      await openEdit(page);
      await title.fill("My title");
      await addChannel(page, {
        scope: "Direct",
        kind: "email",
        value: "not-an-email",
      });
      await saveButton(page).click();

      await expect(channel).toHaveAccessibleDescription(
        "Enter a valid email address.",
      );
      await expect(channel).toHaveValue("not-an-email");
      expect(await readEditable(id)).toEqual(original);
      await dismissToast("The form is not valid. Please check for errors");

      await channel.fill(emailValue);
      const theirs = {
        title: "Their title",
        background: "Their background",
      };
      const { error } = await adminSupabase
        .from("contacts")
        .update(theirs)
        .eq("id", id);
      expect(error).toBeNull();
      await saveButton(page).click();

      await expect(conflict.getByRole("listitem")).toHaveText(
        "Title: Their title",
      );
      await expect(conflict).toBeFocused();
      await expect(title).toHaveValue("My title");
      await expect(channel).toHaveValue(emailValue);
      await expect(page.getByLabel("Background", { exact: true })).toHaveValue(
        theirs.background,
      );
      expect(await readEditable(id)).toEqual({
        contact: [{ id, ...theirs }],
        channels: [],
      });

      await saveButton(page).click();
      await expect(page).toHaveURL(new RegExp(`/contacts/${id}/show`));
      await expect(saveButton(page)).toBeHidden();
      await page.reload();
      await openDetails(page);

      await expect(
        page
          .getByText("Do not contact: this person asked not to be contacted.")
          .first(),
      ).toBeVisible();
      await expect(page.getByText(emailValue).first()).toBeVisible();
      await expect(
        page.locator('a[href^="mailto:"], a[href^="tel:"]'),
      ).toHaveCount(0);
      expect(await readEditable(id)).toEqual({
        contact: [{ id, ...theirs, title: "My title" }],
        channels: [{ kind: "email", value: emailValue }],
      });
      expect(await readProtectedRows(id)).toEqual(protectedRows);
    });

    test("recovers from a failed channel read on the form and on the record", async ({
      page,
      operator: { marker, salesId },
      createContact,
    }) => {
      test.slow();
      const { id } = await createContact({
        first_name: "Blake",
        last_name: `Provider-${marker}`,
        sales_id: salesId,
      });
      const retry = page.getByRole("button", { name: "Retry" });
      await page.goto(`/#/contacts/${id}/show`);
      await openDetails(page);
      await expect(page.getByText(NO_CHANNEL_ON_RECORD)).toBeVisible();

      await refuseChannelReads(page);
      await openEdit(page);
      await expect(page.getByText("Error loading contact")).toBeVisible();
      await expect(saveButton(page)).toBeHidden();
      await expect(page).toHaveURL(new RegExp(`/contacts/${id}`));

      await page.unroute(CHANNEL_READ);
      await retry.click();
      await expect(page.getByText(NO_CHANNEL_IN_FORM)).toBeVisible();
      await expect(saveButton(page)).toBeVisible();

      await refuseChannelReads(page);
      await page.goto(`/#/contacts/${id}/show`);
      await page.reload();
      await openDetails(page);
      await expect(
        page.getByText("Contact restrictions could not be loaded", {
          exact: false,
        }),
      ).toBeVisible({ timeout: RETRIES_TIMEOUT });
      await expect(page).toHaveURL(new RegExp(`/contacts/${id}/show`));

      await page.unroute(CHANNEL_READ);
      await retry.click();
      await expect(page.getByText(NO_CHANNEL_ON_RECORD)).toBeVisible();
      await expectContactability(page, "Not contactable");
      await expect(retry).toBeHidden();
    });
  });
}
