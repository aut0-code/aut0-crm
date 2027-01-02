import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import {
  buildCompany,
  buildDeal,
  buildFile,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { config } from "../root/config";
import type { CrmCompanyDriveFolder, CrmFile } from "../types";

const { google, serveFiles, serveFolder, removeFile } = vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
  return {
    google: {
      address: "olive@example.invalid",
      connect: vi.fn<() => Response | Promise<Response>>(),
      drive: vi.fn<(command: Record<string, unknown>) => Response>(),
    },
    serveFiles: vi.fn<(url: URL) => Response | Promise<Response>>(),
    serveFolder: vi.fn<() => Response | Promise<Response>>(),
    removeFile: vi.fn<(body: unknown) => Response>(),
  };
});
vi.mock("../providers/supabase/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const user = { id: "synthetic-user", email: google.address };
        switch (url.pathname) {
          case "/auth/v1/token":
            return Response.json({
              access_token: "synthetic-session",
              refresh_token: "synthetic-refresh",
              token_type: "bearer",
              expires_in: 3600,
              user,
            });
          case "/auth/v1/user":
            return Response.json(user);
          case "/rest/v1/crm_files":
            return serveFiles(url);
          case "/rest/v1/rpc/remove_crm_file":
            return removeFile(JSON.parse(String(init?.body)));
          case "/rest/v1/crm_company_drive_folders":
            return serveFolder();
          case "/functions/v1/google-connect":
            return google.connect();
          case "/functions/v1/google-drive":
            return google.drive(JSON.parse(String(init?.body)));
          default:
            return Response.json([]);
        }
      },
    },
  });
  await client.auth.signInWithPassword({
    email: google.address,
    password: "synthetic-password",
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
const PICKER_SCRIPT = 'script[src="https://apis.google.com/js/api.js"]';
const FOLDER_LINK = "https://drive.google.com/drive/folders/synthetic-folder-1";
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

const refuse = (status: number, code: string) =>
  Response.json({ status, code, message: "raw error" }, { status });

const serveConnections = (
  ...connections: { accountEmail: string; status?: string }[]
) =>
  google.connect.mockImplementation(() =>
    Response.json({
      data: {
        connections: connections.map((connection, index) => ({
          accountId: `synthetic-account-${index}`,
          status: "connected",
          scopes: ["https://www.googleapis.com/auth/drive.file"],
          connectedAt: "2026-12-01T09:00:00.000Z",
          disconnectedAt: null,
          reconnectReason: null,
          isDesignated: false,
          isOwn: true,
          ownerName: "Olive Member",
          ...connection,
        })),
      },
    }),
  );

const buildFolder = (
  overrides: Partial<CrmCompanyDriveFolder> = {},
): CrmCompanyDriveFolder => ({
  id: 1,
  company_id: 1,
  google_file_id: "synthetic-folder-1",
  owner_account_id: "synthetic-account",
  status: "created",
  web_view_link: FOLDER_LINK,
  created_by_sales_id: 0,
  created_at: "2026-12-01T09:00:00.000Z",
  ...overrides,
});

const refuseRemoval = (status: number, code: string, hint: string) =>
  removeFile.mockImplementation(() =>
    Response.json(
      { code, hint, message: "raw error", details: null },
      { status },
    ),
  );

const renderFiles = async ({
  width,
  height,
  routing,
}: Partial<(typeof SIZES)[number]> & {
  routing?: "hash";
} = DESKTOP) => {
  await page.viewport(width ?? DESKTOP.width, height ?? DESKTOP.height);
  return render(
    <StoryWrapper
      routing={routing}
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
    serveConnections();
    serveFolder.mockImplementation(() => Response.json([]));
    config.googlePickerApiKey = "synthetic-picker-key";
    config.googleCloudProjectNumber = "123456789012";
    return async () => {
      vi.resetAllMocks();
      vi.restoreAllMocks();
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
      ["Photo File", "", "—", "Today", ""],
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

  describe("Google Drive", () => {
    type PickerAnswer = { action: string; docs?: object[] };

    const PICKED_FILE = { id: "synthetic-picked-1", name: "Signed agreement" };
    const PICKED = { action: "picked", docs: [PICKED_FILE] };

    const attachButton = (screen: Screen) =>
      screen.getByRole("button", { name: "Attach from Drive" });
    const createButton = (screen: Screen) =>
      screen.getByRole("button", { name: "Create folder" });
    const noFolder = (screen: Screen) =>
      screen.getByText("This company has no Drive folder yet.");
    const openFolder = (screen: Screen) =>
      screen.getByRole("link", { name: "Open in Drive" });

    const openPicker = () =>
      page.getByRole("dialog", { name: "Synthetic Google picker" });
    const returnToPage = () =>
      window.dispatchEvent(new Event("visibilitychange"));

    /** Without an answer, the picker stays open. */
    const fakeGoogle = (answer?: PickerAnswer, { failedLoads = 0 } = {}) => {
      const settings: Record<string, unknown> = {};
      let failuresLeft = failedLoads;

      class DocsView {
        setIncludeFolders = () => this;
      }
      class PickerBuilder {
        callback = (_answer: PickerAnswer) => {};
        set = (name: string) => (value: unknown) => {
          settings[name] = value;
          return this;
        };
        addView = () => this;
        setOAuthToken = this.set("token");
        setDeveloperKey = this.set("key");
        setAppId = this.set("projectNumber");
        setLocale = this.set("locale");
        setCallback = (callback: (answer: PickerAnswer) => void) => {
          this.callback = callback;
          return this;
        };
        build = () => {
          const overlay = document.createElement("div");
          overlay.role = "dialog";
          overlay.ariaLabel = "Synthetic Google picker";
          overlay.textContent = "Synthetic picker";
          return {
            setVisible: (isVisible: boolean) => {
              if (!isVisible) return;
              document.body.append(overlay);
              if (answer) this.callback(answer);
            },
            dispose: () => overlay.remove(),
          };
        };
      }

      const append = document.head.append.bind(document.head);
      vi.spyOn(document.head, "append").mockImplementation((...nodes) => {
        const script = nodes[0] as HTMLScriptElement;
        script.type = "text/plain";
        append(script);
        setTimeout(() => {
          if (failuresLeft > 0) {
            failuresLeft -= 1;
            script.dispatchEvent(new Event("error"));
            return;
          }
          Object.assign(window, {
            gapi: {
              load: (_name: string, options: { callback: () => void }) =>
                options.callback(),
            },
            google: {
              picker: {
                Action: { PICKED: "picked", CANCEL: "cancel", ERROR: "error" },
                DocsView,
                PickerBuilder,
              },
            },
          });
          script.dispatchEvent(new Event("load"));
        });
      });
      return settings;
    };

    const serveDrive = (attach: () => Response) =>
      google.drive.mockImplementation(({ action }) =>
        action === "picker_token"
          ? Response.json({
              data: {
                accessToken: "synthetic-picker-token",
                expiresAt: "2027-01-02T10:00:00.000Z",
              },
            })
          : attach(),
      );

    beforeEach(() => () => {
      document.querySelectorAll(PICKER_SCRIPT).forEach((node) => node.remove());
      delete window.gapi;
      delete window.google;
    });

    it.each(SIZES)(
      "hides Attach from Drive and links to Google settings when Drive is not connected on $device",
      async ({ width, height }) => {
        const initialUrl = window.location.href;
        window.history.replaceState(null, "", "#/companies/1/show/files");
        serveConnections({ accountEmail: "olive.former@example.invalid" });

        const screen = await renderFiles({ width, height, routing: "hash" });

        await expect
          .element(screen.getByText("Google Drive is not connected."))
          .toBeVisible();
        await expect
          .element(screen.getByText("No files yet"))
          .toBeInTheDocument();
        await expect.element(attachButton(screen)).not.toBeInTheDocument();
        await expect.element(createButton(screen)).not.toBeInTheDocument();
        expectNoSidewaysScroll(width);
        await screen
          .getByRole("link", { name: "Open Google settings" })
          .click();
        expect(window.location.hash).toBe("#/settings/google");
        window.history.replaceState(null, "", initialUrl);
      },
    );

    it("loads the Google picker script only when Attach is pressed", async () => {
      const settings = fakeGoogle(PICKED);
      serveConnections({ accountEmail: google.address });
      serveDrive(() => {
        serveRows([buildFile({ name: PICKED_FILE.name, deal_id: PILOT.id })]);
        return Response.json({ data: {} });
      });
      const screen = await renderFiles();
      await expect.element(attachButton(screen)).toBeVisible();
      expect(document.querySelector(PICKER_SCRIPT)).toBeNull();

      await attachButton(screen).click();

      const dialog = screen.getByRole("dialog");
      await expect.element(dialog.getByText(PICKED_FILE.name)).toBeVisible();
      expect(document.querySelector(PICKER_SCRIPT)).not.toBeNull();
      expect(settings).toEqual({
        token: "synthetic-picker-token",
        key: "synthetic-picker-key",
        projectNumber: "123456789012",
        locale: "en",
      });
      await dialog.getByRole("combobox", { name: "Deal (optional)" }).click();
      await screen.getByRole("option", { name: "Acme pilot" }).click();
      await dialog.getByRole("button", { name: "Attach" }).click();
      await expect.element(fileRow(screen, PICKED_FILE.name)).toBeVisible();
      await expect.element(dialog).not.toBeInTheDocument();
      await expect.element(attachButton(screen)).toHaveFocus();
      expect(google.drive.mock.calls.map(([command]) => command)).toEqual([
        { action: "picker_token", account_email: google.address },
        {
          action: "attach",
          account_email: google.address,
          file_id: PICKED_FILE.id,
          company_id: 1,
          deal_id: PILOT.id,
        },
      ]);
    });

    it("explains a failed picker, opens it on the next press, and attaches nothing after a cancel", async () => {
      fakeGoogle({ action: "cancel" }, { failedLoads: 1 });
      serveConnections({ accountEmail: google.address });
      serveDrive(() => Response.json({ data: {} }));
      const screen = await renderFiles();
      await attachButton(screen).click();
      const message = screen.getByText(
        "Google's file picker could not be opened. Try again.",
      );
      await expect.element(message).toBeVisible();

      await attachButton(screen).click();

      await expect.element(message).not.toBeInTheDocument();
      await expect.element(attachButton(screen)).toBeEnabled();
      await expect.element(attachButton(screen)).toHaveFocus();
      await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
      expect(google.drive).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: "attach" }),
      );
    });

    it("closes an open picker when the person leaves the Files tab", async () => {
      fakeGoogle();
      serveConnections({ accountEmail: google.address });
      serveDrive(() => Response.json({ data: {} }));
      const screen = await renderFiles();
      await attachButton(screen).click();
      await expect.element(openPicker()).toBeVisible();

      await screen.getByRole("button", { name: "Overview" }).click();

      await expect.element(attachButton(screen)).not.toBeInTheDocument();
      await expect.element(openPicker()).not.toBeInTheDocument();
    });

    it.each([
      {
        code: "file_unavailable",
        message: "You cannot open this file in Google Drive.",
      },
      {
        code: "reconnect_required",
        message: "Google Drive needs to be connected again.",
      },
      {
        code: "internal_error",
        message: "The file could not be attached. Try again.",
      },
    ])(
      "keeps the dialog open and explains $code when the file is refused",
      async ({ code, message }) => {
        fakeGoogle(PICKED);
        serveConnections({ accountEmail: google.address });
        serveDrive(() => refuse(409, code));
        const screen = await renderFiles();
        await attachButton(screen).click();
        const dialog = screen.getByRole("dialog");

        await dialog.getByRole("button", { name: "Attach" }).click();

        await expect.element(dialog.getByText(message)).toBeVisible();
        expect(
          dialog.getByRole("link", { name: "Open Google settings" }).elements(),
        ).toHaveLength(code === "reconnect_required" ? 1 : 0);
      },
    );

    it.each(["googlePickerApiKey", "googleCloudProjectNumber"] as const)(
      "hides Attach from Drive without %s",
      async (key) => {
        config[key] = undefined;
        serveConnections({ accountEmail: google.address });

        const screen = await renderFiles();

        await expect.element(createButton(screen)).toBeVisible();
        await expect.element(attachButton(screen)).not.toBeInTheDocument();
      },
    );

    it("creates the company folder after a failed try and then offers Open in Drive", async () => {
      serveConnections({ accountEmail: google.address });
      google.drive.mockImplementationOnce(() => refuse(409, "folder_pending"));
      google.drive.mockImplementationOnce(() => {
        serveFolder.mockImplementation(() => Response.json([buildFolder()]));
        return Response.json({ data: {} });
      });
      const screen = await renderFiles();
      await createButton(screen).click();
      await expect
        .element(
          screen.getByText("A teammate is already creating this folder."),
        )
        .toBeVisible();

      await createButton(screen).click();

      await expect
        .element(openFolder(screen))
        .toHaveAttribute("href", FOLDER_LINK);
      await expect.element(createButton(screen)).not.toBeInTheDocument();
      const command = {
        action: "create_folder",
        account_email: google.address,
        company_id: 1,
      };
      expect(google.drive.mock.calls).toEqual([[command], [command]]);
    });

    it("shows Open in Drive for an existing folder without a Drive connection", async () => {
      serveFolder.mockImplementation(() => Response.json([buildFolder()]));

      const screen = await renderFiles();

      const link = openFolder(screen);
      await expect.element(link).toHaveAttribute("href", FOLDER_LINK);
      await expect.element(link).toHaveAttribute("target", "_blank");
      await expect.element(link).toHaveAttribute("rel", "noopener noreferrer");
      await expect
        .element(screen.getByText("Google Drive is not connected."))
        .toBeVisible();
    });

    it("keeps Open in Drive when only the Drive connection cannot be checked", async () => {
      serveFolder.mockImplementation(() => Response.json([buildFolder()]));
      google.connect.mockImplementation(() => refuse(500, "storage_error"));

      const screen = await renderFiles();

      await expect
        .element(
          screen.getByText(
            "Your Google Drive connection could not be checked.",
          ),
        )
        .toBeVisible();
      await expect.element(openFolder(screen)).toBeVisible();
    });

    it("offers Retry, not a missing connection, when the Drive connection cannot be checked", async () => {
      google.connect.mockImplementation(() => refuse(500, "storage_error"));
      const screen = await renderFiles();
      await expect
        .element(
          screen.getByText(
            "Your Google Drive connection could not be checked.",
          ),
        )
        .toBeVisible();
      await expect
        .element(screen.getByText("Google Drive is not connected."))
        .not.toBeInTheDocument();
      serveConnections({ accountEmail: google.address });

      await screen.getByRole("button", { name: "Retry" }).click();

      await expect.element(attachButton(screen)).toBeVisible();
    });

    it.each([
      { before: "connected", accountEmail: google.address },
      { before: "not connected", accountEmail: "olive.former@example.invalid" },
    ])(
      "replaces a $before Drive with Retry when a later check fails",
      async ({ before, accountEmail }) => {
        serveConnections({ accountEmail });
        const screen = await renderFiles();
        const notConnected = screen.getByText("Google Drive is not connected.");
        await expect
          .element(before === "connected" ? attachButton(screen) : notConnected)
          .toBeVisible();
        google.connect.mockImplementation(() => refuse(500, "storage_error"));

        returnToPage();

        const message = screen.getByText(
          "Your Google Drive connection could not be checked.",
        );
        await expect.element(message).toBeVisible();
        await expect.element(attachButton(screen)).not.toBeInTheDocument();
        await expect.element(createButton(screen)).not.toBeInTheDocument();
        await expect.element(notConnected).not.toBeInTheDocument();
        await expect.element(noFolder(screen)).not.toBeInTheDocument();
        serveConnections({ accountEmail: google.address });
        await screen.getByRole("button", { name: "Retry" }).click();
        await expect.element(attachButton(screen)).toBeVisible();
        await expect.element(message).not.toBeInTheDocument();
      },
    );

    it.each([
      { slow: "connection", server: google.connect },
      { slow: "folder", server: serveFolder },
    ])(
      "shows only a full-width skeleton while the $slow loads",
      async ({ server }) => {
        let release = () => {};
        const gate = new Promise<void>((resolve) => (release = resolve));
        const answer = server.getMockImplementation()!;
        server.mockImplementation(async () => {
          await gate;
          return answer();
        });
        const screen = await renderFiles();
        const notConnected = screen.getByText("Google Drive is not connected.");
        // Until the files show, their list has a skeleton of its own.
        await expect.element(screen.getByText("No files yet")).toBeVisible();

        const skeleton = screen.getByRole("status", { name: "Loading..." });
        await expect.element(skeleton).toBeVisible();

        await expect.element(noFolder(screen)).not.toBeInTheDocument();
        await expect.element(notConnected).not.toBeInTheDocument();
        const widthOf = (element: Element) =>
          element.getBoundingClientRect().width;
        const bar = skeleton.element().querySelector(".h-3")!;
        expect(widthOf(skeleton.element())).toBe(
          widthOf(skeleton.element().parentElement!),
        );
        expect(widthOf(bar)).toBeGreaterThan(100);
        release();
        await expect.element(noFolder(screen)).toBeVisible();
        await expect.element(notConnected).toBeVisible();
        await expect.element(skeleton).not.toBeInTheDocument();
      },
    );

    it(
      "replaces an existing folder with Retry when it cannot be loaded again",
      { timeout: QUERY_RETRIES_TIMEOUT_MS * 2 },
      async () => {
        serveConnections({ accountEmail: google.address });
        serveFolder.mockImplementation(() => Response.json([buildFolder()]));
        const screen = await renderFiles();
        await expect.element(openFolder(screen)).toBeVisible();
        serveFolder.mockImplementation(() => refuse(500, "raw"));

        returnToPage();

        await expect
          .element(screen.getByText("The Drive folder could not be loaded."), {
            timeout: QUERY_RETRIES_TIMEOUT_MS,
          })
          .toBeVisible();
        await expect.element(openFolder(screen)).not.toBeInTheDocument();
        await expect
          .element(screen.getByText(/^The CRM sees only this folder/))
          .not.toBeInTheDocument();
        serveFolder.mockImplementation(() => Response.json([buildFolder()]));
        await screen.getByRole("button", { name: "Retry" }).click();
        await expect.element(openFolder(screen)).toBeVisible();
      },
    );

    it(
      "shows Retry when the Drive folder cannot be loaded",
      { timeout: QUERY_RETRIES_TIMEOUT_MS * 2 },
      async () => {
        serveConnections({ accountEmail: google.address });
        serveFolder.mockImplementation(() => refuse(500, "raw"));
        const screen = await renderFiles();
        await expect
          .element(screen.getByText("The Drive folder could not be loaded."), {
            timeout: QUERY_RETRIES_TIMEOUT_MS,
          })
          .toBeVisible();
        await expect.element(createButton(screen)).not.toBeInTheDocument();
        serveFolder.mockImplementation(() => Response.json([buildFolder()]));

        await screen.getByRole("button", { name: "Retry" }).click();

        await expect.element(openFolder(screen)).toBeVisible();
      },
    );
  });
});
