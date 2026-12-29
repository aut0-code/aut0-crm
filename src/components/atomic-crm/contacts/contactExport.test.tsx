import { RecordContextProvider, ResourceContextProvider } from "ra-core";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";

import { buildContact, StoryWrapper } from "@/test/StoryWrapper";
import type { Contact } from "../types";
import { ContactList } from "./ContactList";
import { ExportVCardButton } from "./ExportVCardButton";

const { serveView } = vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
  return {
    serveView: vi.fn<(view: string, scope: string | null) => Response>(),
  };
});
vi.mock("../providers/supabase/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input) => {
        const { pathname, searchParams } = new URL(String(input));
        return serveView(pathname.split("/").pop()!, searchParams.get("scope"));
      },
    },
  });
  return { getSupabaseClient: () => client };
});

const DIRECT_PHONE = "5550100177";
const DIRECT_EMAIL = "avery@direct.example.invalid";
const OFFICE_EMAIL = "office@harbor.example.invalid";
const RECORD_PHONE = "+1 (555) 010-0100";

const provider = buildContact({
  id: 1,
  first_name: "Avery",
  last_name: "Provider",
  email_jsonb: null as unknown as Contact["email_jsonb"],
  phone_jsonb: null as unknown as Contact["phone_jsonb"],
});
const legacy = buildContact({
  id: 2,
  first_name: "Blake",
  last_name: "Legacy",
  email_jsonb: [{ email: "blake@example.invalid", type: "Work" }],
  phone_jsonb: [{ number: RECORD_PHONE, type: "Work" }],
});

const channels = [
  { contact_id: 1, scope: "direct", kind: "email", value: DIRECT_EMAIL },
  { contact_id: 1, scope: "direct", kind: "phone", value: DIRECT_PHONE },
  { contact_id: 1, scope: "shared", kind: "email", value: OFFICE_EMAIL },
  // The record's own number, saved again as a channel in another format.
  { contact_id: 2, scope: "direct", kind: "phone", value: "555-010-0100" },
  { contact_id: 2, scope: "direct", kind: "phone", value: DIRECT_PHONE },
];

let downloads: Blob[] = [];

beforeEach(async () => {
  await page.viewport(1280, 800);
  downloads = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    downloads = [...downloads, blob as Blob];
    return "#download";
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  serveView.mockImplementation((view, scope) =>
    Response.json(
      view === "contact_reachable_channels"
        ? channels.filter(
            (channel) => !scope || scope === `eq.${channel.scope}`,
          )
        : [],
    ),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

const failChannelReads = () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  serveView.mockImplementation((view) =>
    view === "contact_reachable_channels"
      ? Response.json({ message: "synthetic failure" }, { status: 400 })
      : Response.json([]),
  );
};

const readDownload = async () => {
  await expect.poll(() => downloads.length).toBe(1);
  return downloads[0].text();
};

const renderList = () =>
  render(
    <StoryWrapper data={{ contacts: [provider, legacy] }}>
      <ResourceContextProvider value="contacts">
        <ContactList />
      </ResourceContextProvider>
    </StoryWrapper>,
  );

const exportVCard = async (contact: Contact) => {
  const screen = await render(
    <StoryWrapper data={{ contacts: [contact] }}>
      <ResourceContextProvider value="contacts">
        <RecordContextProvider value={contact}>
          <ExportVCardButton />
        </RecordContextProvider>
      </ResourceContextProvider>
    </StoryWrapper>,
  );
  await screen.getByRole("button", { name: "Export to vCard" }).click();
  return screen;
};

/** Good enough for these rows: only the JSON columns hold commas, inside quotes. */
const parseCsv = (csv: string) => {
  const [header, ...lines] = csv
    .trim()
    .split(/\r?\n/)
    .map((line) =>
      [...line.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)].map(([, cell]) =>
        cell.replace(/^"|"$/g, "").replaceAll('""', '"'),
      ),
    );
  return lines.map((cells) =>
    Object.fromEntries(header.map((name, index) => [name, cells[index]])),
  );
};

const byFirstName = (rows: Record<string, string>[], name: string) =>
  rows.find((row) => row.first_name === name)!;

const expectBothContactsExported = (csv: string) => {
  const rows = parseCsv(csv);
  expect(byFirstName(rows, "Avery")).toMatchObject({
    email_other: DIRECT_EMAIL,
    phone_other: DIRECT_PHONE,
  });
  const exported = byFirstName(rows, "Blake");
  expect(exported).toMatchObject({
    email_work: "blake@example.invalid",
    phone_work: RECORD_PHONE,
    phone_other: DIRECT_PHONE,
  });
  expect(JSON.parse(exported.phone_jsonb)).toEqual([
    { number: RECORD_PHONE, type: "Work" },
    { number: DIRECT_PHONE, type: "Other" },
  ]);
  expect(csv).not.toContain(OFFICE_EMAIL);
};

describe("contact list CSV export", () => {
  it("has the direct channels next to the ones on the record, without the shared one", async () => {
    const screen = await renderList();

    await screen.getByRole("button", { name: "Export", exact: true }).click();

    expectBothContactsExported(await readDownload());
  });

  it("has them for the selected contacts too", async () => {
    const screen = await renderList();
    await expect.element(screen.getByText("Avery Provider")).toBeVisible();
    for (const checkbox of screen.container.querySelectorAll<HTMLElement>(
      '[data-slot="checkbox"]',
    )) {
      checkbox.click();
    }

    await screen
      .getByRole("button", { name: "Export", exact: true })
      .last()
      .click();

    expectBothContactsExported(await readDownload());
  });

  it("reports a failed channel read instead of exporting without the channels", async () => {
    failChannelReads();
    const screen = await renderList();

    await screen.getByRole("button", { name: "Export", exact: true }).click();

    await expect.element(screen.getByText("HTTP Error")).toBeVisible();
    expect(downloads).toEqual([]);
  });
});

describe("vCard export", () => {
  it("has the direct channels of a provider, without the shared one", async () => {
    await exportVCard(provider);

    const lines = (await readDownload()).split("\r\n");
    expect(lines.filter((line) => /^(TEL|EMAIL)/.test(line))).toEqual([
      `EMAIL;TYPE=OTHER:${DIRECT_EMAIL}`,
      `TEL;TYPE=OTHER:${DIRECT_PHONE}`,
    ]);
  });

  it("keeps the record's own channels, and lists each number once", async () => {
    await exportVCard(legacy);

    const lines = (await readDownload()).split("\r\n");
    expect(lines.filter((line) => /^(TEL|EMAIL)/.test(line))).toEqual([
      "EMAIL;TYPE=WORK:blake@example.invalid",
      `TEL;TYPE=WORK:${RECORD_PHONE}`,
      `TEL;TYPE=OTHER:${DIRECT_PHONE}`,
    ]);
  });

  it("reports a failed channel read instead of exporting without the channels", async () => {
    failChannelReads();

    const screen = await exportVCard(provider);

    await expect
      .element(screen.getByText("Server communication error"))
      .toBeVisible();
    expect(downloads).toEqual([]);
  });
});
