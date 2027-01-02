import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import {
  buildCompany,
  buildDeal,
  buildFile,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { createDataProvider } from "../providers/fakerest";
import type { CrmFile, CrmFileAgreementState, Deal } from "../types";

const { serveFiles, removeFile, setAgreement, writes } = vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
  return {
    serveFiles: vi.fn<(url: URL) => Response | Promise<Response>>(),
    removeFile: vi.fn<(body: unknown) => Response>(),
    setAgreement: vi.fn<(body: unknown) => Response>(),
    writes: [] as string[],
  };
});
vi.mock("../providers/supabase/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        if (init?.method !== "GET") writes.push(url.pathname);
        if (url.pathname === "/rest/v1/rpc/set_crm_file_agreement") {
          return setAgreement(JSON.parse(String(init?.body)));
        }
        if (url.pathname === "/rest/v1/rpc/remove_crm_file") {
          return removeFile(JSON.parse(String(init?.body)));
        }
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

const refuse = (status: number, code: string, hint: string) => () =>
  Response.json(
    { code, hint, message: "raw error", details: null },
    { status },
  );

const refuseRemoval = (status: number, code: string, hint: string) =>
  removeFile.mockImplementation(refuse(status, code, hint));

const storeAgreements = (rows: CrmFile[]) => {
  serveRows(rows);
  setAgreement.mockImplementation((body) => {
    const { p_file_id, p_state } = body as {
      p_file_id: number;
      p_state: CrmFileAgreementState;
    };
    storeAgreements(
      rows.map((row) =>
        row.id === p_file_id ? { ...row, agreement_state: p_state } : row,
      ),
    );
    return new Response(null, { status: 204 });
  });
};

const renderFiles = async (
  { width, height }: Pick<(typeof SIZES)[number], "width" | "height"> = DESKTOP,
  deals: Deal[] = [PILOT],
  dataProvider?: ReturnType<typeof createDataProvider>,
) => {
  await page.viewport(width, height);
  return render(
    <StoryWrapper
      data={{ companies: [buildCompany({ id: 1 })], deals }}
      dataProvider={dataProvider}
      initialEntries={["/companies/1/show/files"]}
    >
      {null}
    </StoryWrapper>,
  );
};

type Screen = Awaited<ReturnType<typeof renderFiles>>;

const fileRow = (screen: Screen, name: string) =>
  screen.getByRole("row").filter({ hasText: name });

const agreementMenu = (screen: Screen, name: string) =>
  screen.getByRole("button", {
    name: `Agreement state for ${name}: `,
    exact: false,
  });

const chooseAgreement = async (screen: Screen, name: string, state: string) => {
  await agreementMenu(screen, name).click();
  await screen.getByRole("menuitemradio", { name: state, exact: true }).click();
};

const markWonLink = (screen: Screen) =>
  screen.getByRole("link", { name: "Mark won" });

const removeButton = (screen: Screen, name: string) =>
  screen.getByRole("button", { name: `Remove ${name} from the CRM` });

const removeDialog = (screen: Screen) =>
  screen.getByRole("dialog", {
    name: "Remove from the CRM? The file stays in Google Drive.",
  });

const confirmRemoval = async (screen: Screen, name: string) => {
  await removeButton(screen, name).click();
  await removeDialog(screen)
    .getByRole("button", { name: "Remove", exact: true })
    .click();
};

const expectFocusOnFiles = (screen: Screen, content: string) =>
  expect
    .poll(() => {
      const focused = document.activeElement;
      return (
        focused !== document.body &&
        focused?.contains(screen.getByText(content).element())
      );
    })
    .toBe(true);

const expectNoSidewaysScroll = (width: number) =>
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);

describe("CompanyFiles", () => {
  beforeEach(() => {
    serveRows([]);
    return async () => {
      serveFiles.mockReset();
      removeFile.mockReset();
      setAgreement.mockReset();
      writes.length = 0;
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

  it.each(SIZES)(
    "marking an agreement signed suggests Mark won and leaves the deal stage on $device",
    async ({ width, height }) => {
      const deal = { ...PILOT, stage: "in-discussion" };
      const dataProvider = createDataProvider({
        db: createCrmDb({
          companies: [buildCompany({ id: 1 })],
          deals: [deal],
        }),
        latency: 0,
        silent: true,
      });
      const update = vi.spyOn(dataProvider, "update");
      storeAgreements([
        buildFile({ agreement_state: "waiting", deal_id: deal.id }),
        buildFile({ id: 2, name: "Signed copy", agreement_state: "signed" }),
      ]);
      const screen = await renderFiles({ width, height }, [], dataProvider);
      const menu = agreementMenu(screen, "Acme agreement");
      await expect.element(menu).toHaveTextContent("Waiting for signature");
      await expect.element(markWonLink(screen)).not.toBeInTheDocument();

      (menu.element() as HTMLElement).focus();
      await userEvent.keyboard("{Enter}");
      await expect
        .element(
          screen.getByRole("menuitemradio", { name: "Waiting for signature" }),
        )
        .toHaveAttribute("aria-checked", "true");
      expectNoSidewaysScroll(width);
      await userEvent.keyboard("{End}{Enter}");

      await expect.element(menu).toHaveTextContent("Signed");
      await expect.element(menu).toHaveFocus();
      const chip = menu.getByText("Signed").element();
      const text = document.createRange();
      text.selectNode(chip.lastChild!);
      expect(text.getClientRects()).toHaveLength(1);
      await expect
        .element(
          screen.getByText(
            "Agreement signed for Acme pilot. Mark the deal won when you are ready.",
          ),
        )
        .toBeVisible();
      await expect
        .element(markWonLink(screen))
        .toHaveAttribute("href", `/deals/${deal.id}/show`);
      expectNoSidewaysScroll(width);

      await screen.unmount();
      const reloaded = await renderFiles({ width, height }, [], dataProvider);
      await expect
        .element(agreementMenu(reloaded, "Acme agreement"))
        .toHaveTextContent("Signed");
      await expect.element(markWonLink(reloaded)).toBeVisible();
      const { data: storedDeal } = await dataProvider.getOne("deals", {
        id: deal.id,
      });
      expect(storedDeal.stage).toBe("in-discussion");
      expect(update).not.toHaveBeenCalled();
      expect(setAgreement.mock.calls).toEqual([
        [{ p_file_id: 1, p_state: "signed" }],
      ]);
      expect(writes).toEqual(["/rest/v1/rpc/set_crm_file_agreement"]);
    },
  );

  it("suggests each open deal once, and no closed or archived deal", async () => {
    const deals = [
      PILOT,
      buildDeal({ id: 6, name: "Won deal", stage: "won" }),
      buildDeal({ id: 7, name: "Lost deal", stage: "lost" }),
      buildDeal({
        id: 8,
        name: "Archived deal",
        archived_at: "2025-02-01T09:00:00.000Z",
      }),
      buildDeal({ id: 9, name: "Unsigned deal" }),
    ];
    serveRows([
      ...deals.map(({ id, name }) =>
        buildFile({
          id,
          name: `${name} file`,
          deal_id: id,
          agreement_state: id === 9 ? "waiting" : "signed",
        }),
      ),
      buildFile({
        id: 10,
        name: "Second file",
        deal_id: PILOT.id,
        agreement_state: "signed",
      }),
    ]);

    const screen = await renderFiles(DESKTOP, deals);

    await expect.element(markWonLink(screen)).toBeVisible();
    for (const { name } of deals)
      await expect
        .element(screen.getByRole("link", { name, exact: true }).first())
        .toBeVisible();
    expect(
      markWonLink(screen)
        .elements()
        .map((link) => link.getAttribute("href")),
    ).toEqual([`/deals/${PILOT.id}/show`]);
  });

  it("clears the state and the suggestion when No agreement is chosen", async () => {
    storeAgreements([
      buildFile({ agreement_state: "signed", deal_id: PILOT.id }),
    ]);
    const screen = await renderFiles();
    await expect.element(markWonLink(screen)).toBeVisible();

    await chooseAgreement(screen, "Acme agreement", "No agreement");

    await expect
      .element(agreementMenu(screen, "Acme agreement"))
      .toHaveTextContent("No agreement");
    await expect.element(markWonLink(screen)).not.toBeInTheDocument();
  });

  it.each([
    {
      refusal: "the person may not change it",
      status: 403,
      code: "42501",
      hint: "crm_file_actor_forbidden",
      message: "You cannot change the agreement state.",
    },
    {
      refusal: "the server fails",
      status: 500,
      code: "XX000",
      hint: "",
      message: "The agreement state could not be saved. Try again.",
    },
  ])(
    "keeps the agreement state and explains it when $refusal",
    async ({ status, code, hint, message }) => {
      serveRows([buildFile({ agreement_state: "waiting", deal_id: PILOT.id })]);
      setAgreement.mockImplementation(refuse(status, code, hint));
      const screen = await renderFiles();

      await chooseAgreement(screen, "Acme agreement", "Signed");

      await expect.element(screen.getByText(message)).toBeVisible();
      await expect
        .element(agreementMenu(screen, "Acme agreement"))
        .toHaveTextContent("Waiting for signature");
      await expect.element(markWonLink(screen)).not.toBeInTheDocument();
    },
  );

  it("refreshes the list when the file is gone before its state is set", async () => {
    serveRows([buildFile()]);
    setAgreement.mockImplementation(refuse(404, "P0002", "crm_file_not_found"));
    const screen = await renderFiles();
    await expect.element(agreementMenu(screen, "Acme agreement")).toBeVisible();
    serveRows([]);

    await chooseAgreement(screen, "Acme agreement", "Signed");

    await expect
      .element(screen.getByText("This file is no longer in the CRM."))
      .toBeVisible();
    await expect.element(screen.getByText("No files yet")).toBeVisible();
    await expectFocusOnFiles(screen, "No files yet");
  });

  it("lists name, state, deal and date, links to Google in a new tab, removes after confirming", async () => {
    const DRIVE_LINK = "https://drive.google.com/file/d/synthetic-file-2/view";
    const attached_at = new Date().toISOString();
    let rows = [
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
    ];
    serveRows(rows);
    removeFile.mockImplementation((body) => {
      rows = rows.filter(
        ({ id }) => id !== (body as { p_file_id: number }).p_file_id,
      );
      serveRows(rows);
      return new Response(null, { status: 204 });
    });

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
      ["File", "Status", "Deal", "Attached", "Actions"],
      [
        "Acme agreement Google Docs",
        "Waiting for signature",
        "Acme pilot",
        "Today",
        "",
      ],
      ["Signed copy PDF", "Signed", "—", "Today", ""],
      ["Fee summary Google Sheets", "Draft", "—", "Today", ""],
      ["Photo File", "No agreement", "—", "Today", ""],
    ]);
    const link = screen.getByRole("link", { name: "Signed copy" });
    await expect.element(link).toHaveAttribute("href", DRIVE_LINK);
    await expect.element(link).toHaveAttribute("target", "_blank");
    await expect.element(link).toHaveAttribute("rel", "noopener noreferrer");

    await removeButton(screen, "Fee summary").click();
    await expect.element(removeDialog(screen)).toBeVisible();
    await removeDialog(screen).getByRole("button", { name: "Cancel" }).click();
    await expect.element(removeDialog(screen)).not.toBeInTheDocument();
    await expect.element(removeButton(screen, "Fee summary")).toHaveFocus();
    expect(removeFile).not.toHaveBeenCalled();

    await confirmRemoval(screen, "Fee summary");
    await expect
      .element(
        screen.getByText(
          "Removed from the CRM. The file stays in Google Drive.",
        ),
      )
      .toBeVisible();
    await expect
      .element(fileRow(screen, "Fee summary"))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Files 3" }))
      .toBeVisible();
    await expect.element(removeDialog(screen)).not.toBeInTheDocument();
    await expectFocusOnFiles(screen, "Signed copy");
    expect(removeFile.mock.calls).toEqual([[{ p_file_id: 3 }]]);

    await screen.unmount();
    const reloaded = await renderFiles();
    await expect
      .element(reloaded.getByRole("button", { name: "Files 3" }))
      .toBeVisible();
    await expect
      .element(fileRow(reloaded, "Fee summary"))
      .not.toBeInTheDocument();
  });

  it.each([
    {
      refusal: "the person may not remove files",
      status: 403,
      code: "42501",
      hint: "crm_file_actor_forbidden",
      message: "You cannot remove files from the CRM.",
    },
    {
      refusal: "the server fails",
      status: 500,
      code: "XX000",
      hint: "",
      message: "The file could not be removed. Try again.",
    },
  ])(
    "keeps the file and explains it when $refusal",
    async ({ status, code, hint, message }) => {
      serveRows([buildFile()]);
      refuseRemoval(status, code, hint);
      const screen = await renderFiles();

      await confirmRemoval(screen, "Acme agreement");

      await expect.element(screen.getByText(message)).toBeVisible();
      await expect.element(fileRow(screen, "Acme agreement")).toBeVisible();
      await expect
        .element(removeButton(screen, "Acme agreement"))
        .toHaveFocus();
    },
  );

  it("refreshes the list when a teammate already removed the file", async () => {
    serveRows([buildFile()]);
    refuseRemoval(404, "P0002", "crm_file_not_found");
    const screen = await renderFiles();
    await expect.element(removeButton(screen, "Acme agreement")).toBeVisible();
    serveRows([]);

    await confirmRemoval(screen, "Acme agreement");

    await expect
      .element(screen.getByText("This file was already removed from the CRM."))
      .toBeVisible();
    await expect.element(screen.getByText("No files yet")).toBeVisible();
    await expectFocusOnFiles(screen, "No files yet");
  });

  it("removes a file with the keyboard on a phone", async () => {
    serveRows([buildFile({ agreement_state: "waiting" })]);
    removeFile.mockImplementation(() => {
      serveRows([]);
      return new Response(null, { status: 204 });
    });
    const screen = await renderFiles(PHONE);
    const file = screen.getByRole("link", { name: "Acme agreement" });
    await expect.element(file).toBeVisible();
    (file.element() as HTMLElement).focus();

    await userEvent.keyboard("{Tab}");
    await expect.element(agreementMenu(screen, "Acme agreement")).toHaveFocus();
    await userEvent.keyboard("{Tab}");
    await expect.element(removeButton(screen, "Acme agreement")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const dialog = removeDialog(screen);
    await expect.element(dialog).toBeVisible();
    expectNoSidewaysScroll(PHONE.width);
    await expect
      .element(dialog.getByRole("button", { name: "Cancel" }))
      .toHaveFocus();
    await userEvent.keyboard("{Tab}{Enter}");

    await expect.element(screen.getByText("No files yet")).toBeVisible();
    await expectFocusOnFiles(screen, "No files yet");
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
