import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import {
  buildCompany,
  buildDeal,
  buildFile,
  StoryWrapper,
} from "@/test/StoryWrapper";
import type { CrmFile } from "../types";

const { serveFiles } = vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
  return { serveFiles: vi.fn<(url: URL) => Response | Promise<Response>>() };
});
vi.mock("../providers/supabase/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input) => {
        const url = new URL(String(input));
        return url.pathname === "/rest/v1/crm_files"
          ? serveFiles(url)
          : Response.json([]);
      },
    },
  });
  return { getSupabaseClient: () => client };
});

const QUERY_RETRIES_TIMEOUT_MS = 20000;
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const SIZES = [
  { device: "desktop", ...DESKTOP },
  { device: "a phone", ...PHONE },
];
const PILOT = buildDeal({ id: 5, company_id: 1, name: "Acme pilot" });

const serveRows = (rows: CrmFile[]) =>
  serveFiles.mockImplementation(({ searchParams }) =>
    Response.json(
      rows.filter(
        ({ company_id }) =>
          searchParams.get("company_id") === `eq.${company_id}`,
      ),
    ),
  );

const renderFiles = async ({
  width,
  height,
}: Pick<(typeof SIZES)[number], "width" | "height"> = DESKTOP) => {
  await page.viewport(width, height);
  return render(
    <StoryWrapper
      data={{ companies: [buildCompany({ id: 1 })], deals: [PILOT] }}
      initialEntries={["/companies/1/show/files"]}
    >
      {null}
    </StoryWrapper>,
  );
};

type Screen = Awaited<ReturnType<typeof renderFiles>>;

const fileRow = (screen: Screen, name: string) =>
  screen.getByRole("row").filter({ hasText: name });

const expectNoSidewaysScroll = (width: number) =>
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);

describe("CompanyFiles", () => {
  beforeEach(() => {
    serveRows([]);
    return async () => {
      serveFiles.mockReset();
      await page.viewport(DESKTOP.width, DESKTOP.height);
    };
  });

  describe.each(SIZES)("on $device", ({ width, height }) => {
    it("explains that files stay in Google Drive when the company has none", async () => {
      serveRows([buildFile({ company_id: 2 })]);

      const screen = await renderFiles({ width, height });

      await expect
        .element(screen.getByRole("heading", { name: "No files yet" }))
        .toBeVisible();
      await expect
        .element(screen.getByText(/^Files stay in Google Drive\./))
        .toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Files 0" }))
        .toHaveAttribute("aria-current", "true");
      await expect.element(screen.getByRole("table")).not.toBeInTheDocument();
      expectNoSidewaysScroll(width);
    });

    it("shows the deal and the attached date of a long-named file without scrolling sideways", async () => {
      const name = "Unbroken".repeat(25);
      serveRows([
        buildFile({
          name,
          agreement_state: "waiting",
          deal_id: PILOT.id,
          attached_at: new Date().toISOString(),
        }),
      ]);

      const screen = await renderFiles({ width, height });

      const row = fileRow(screen, name);
      await expect
        .element(row.getByText("Waiting for signature"))
        .toBeVisible();
      await expect
        .element(row.getByRole("link", { name: "Acme pilot" }))
        .toBeVisible();
      await expect
        .poll(() => (row.element() as HTMLElement).innerText)
        .toContain("Today");
      expectNoSidewaysScroll(width);
    });
  });

  it("lists each file's name, type, agreement state, deal and attached date, and opens Google links in a new tab", async () => {
    const DRIVE_LINK = "https://drive.google.com/file/d/synthetic-file-2/view";
    const attached_at = new Date().toISOString();
    serveRows([
      buildFile({
        id: 1,
        name: "Acme agreement",
        agreement_state: "waiting",
        deal_id: PILOT.id,
        attached_at,
      }),
      buildFile({
        id: 2,
        name: "Signed copy",
        mime_type: "application/pdf",
        agreement_state: "signed",
        web_view_link: DRIVE_LINK,
        attached_at,
      }),
      buildFile({
        id: 3,
        name: "Fee summary",
        mime_type: "application/vnd.google-apps.spreadsheet",
        agreement_state: "draft",
        attached_at,
      }),
      buildFile({ id: 4, name: "Photo", mime_type: "image/png", attached_at }),
    ]);

    const screen = await renderFiles();

    await expect
      .element(screen.getByRole("button", { name: "Files 4" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Acme pilot" }))
      .toHaveAttribute("href", `/deals/${PILOT.id}/show`);
    const cellsOf = (row: Element) =>
      [...row.querySelectorAll<HTMLElement>("th, td")].map(({ innerText }) =>
        innerText.replace(/\s+/g, " ").trim(),
      );
    expect(screen.getByRole("row").elements().map(cellsOf)).toEqual([
      ["File", "Status", "Deal", "Attached"],
      [
        "Acme agreement Google Docs",
        "Waiting for signature",
        "Acme pilot",
        "Today",
      ],
      ["Signed copy PDF", "Signed", "—", "Today"],
      ["Fee summary Google Sheets", "Draft", "—", "Today"],
      ["Photo File", "", "—", "Today"],
    ]);
    const link = screen.getByRole("link", { name: "Signed copy" });
    await expect.element(link).toHaveAttribute("href", DRIVE_LINK);
    await expect.element(link).toHaveAttribute("target", "_blank");
    await expect.element(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it.each([
    "javascript:alert(1)",
    "http://docs.google.com/document/d/1",
    "https://docs.google.com.example.invalid/document/d/1",
    "https://example.invalid/https://docs.google.com/",
    "not a link",
  ])(
    "shows the name without a link when the file points to %s",
    async (url) => {
      serveRows([buildFile({ name: "Odd file", web_view_link: url })]);

      const screen = await renderFiles();

      await expect.element(screen.getByText("Odd file")).toBeVisible();
      await expect
        .element(screen.getByRole("link", { name: "Odd file" }))
        .not.toBeInTheDocument();
    },
  );

  it("shows a skeleton while files load", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    serveFiles.mockImplementation(async () => {
      await gate;
      return Response.json([buildFile()]);
    });
    const screen = await renderFiles();
    const skeleton = screen.getByRole("status", { name: "Loading..." });
    await expect.element(skeleton).toBeVisible();

    release();

    await expect
      .element(screen.getByRole("link", { name: "Acme agreement" }))
      .toBeVisible();
    await expect.element(skeleton).not.toBeInTheDocument();
  });

  it(
    "offers Retry when the files fail to load and lists them after retrying",
    { timeout: QUERY_RETRIES_TIMEOUT_MS * 2 },
    async () => {
      serveFiles.mockImplementation(() =>
        Response.json({ message: "raw error" }, { status: 500 }),
      );
      const screen = await renderFiles();
      const message = screen.getByText("Files could not be loaded.");
      await expect
        .element(message, { timeout: QUERY_RETRIES_TIMEOUT_MS })
        .toBeVisible();
      await expect
        .element(screen.getByText("No files yet"))
        .not.toBeInTheDocument();
      serveRows([buildFile()]);

      (
        screen.getByRole("button", { name: "Retry" }).element() as HTMLElement
      ).focus();
      await userEvent.keyboard("{Enter}");

      const file = screen.getByRole("link", { name: "Acme agreement" });
      await expect.element(file).toBeVisible();
      await expect.element(message).not.toBeInTheDocument();
      await userEvent.keyboard("{Tab}");
      await expect.element(file).toHaveFocus();
    },
  );
});
