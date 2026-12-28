import { QueryClient } from "@tanstack/react-query";
import { CoreAdminContext, type AuthProvider } from "ra-core";
import { MemoryRouter, Route, Routes, useParams } from "react-router";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { testI18nProvider } from "../providers/commons/i18nProvider";
import { AccountLinks } from "./AccountLinks";

// Hoisted: config is read once, when the imports above load.
vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://localhost:54321",
    supabasePublishableKey: "test-key",
  };
});

type Link = { rcm_company_id: number; practice_company_id: number };

const GROUP = 1;
const SOLO = 2;
const FIRM = 3;

const companies = [
  { id: GROUP, name: "Test Group", city: "Austin", state_abbr: "TX" },
  { id: SOLO, name: "Test Solo Practice", city: null, state_abbr: null },
  { id: FIRM, name: "Test RCM Firm", city: null, state_abbr: null },
];

let links: Link[] = [];
let failure: { method: string; status: number; code: string } | null = null;

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const fakePostgrest = async (input: RequestInfo | URL, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  if (failure?.method === method) {
    return reply(failure.status, { code: failure.code, message: "raw error" });
  }
  const { pathname, searchParams } = new URL(String(input));
  if (method === "POST") {
    // Postgres stores the ids as numbers, whatever the client sends.
    const { rcm_company_id, practice_company_id } = JSON.parse(
      String(init?.body),
    );
    links = [
      ...links,
      {
        rcm_company_id: Number(rcm_company_id),
        practice_company_id: Number(practice_company_id),
      },
    ];
    return new Response(null, { status: 201 });
  }
  const isMatch = (row: object) =>
    Object.entries(row).every(([column, value]) => {
      const [, operator, operand] =
        searchParams.get(column)?.match(/^(\w+)\.(.*)$/) ?? [];
      if (operator === "eq") return String(value) === operand;
      if (operator === "neq") return String(value) !== operand;
      if (operator === "in") {
        return operand.slice(1, -1).split(",").includes(String(value));
      }
      return true;
    });
  if (method === "DELETE") {
    links = links.filter((link) => !isMatch(link));
    return new Response(null, { status: 204 });
  }
  const rows = pathname.endsWith("/companies") ? companies : links;
  return reply(200, (rows as object[]).filter(isMatch));
};

const logout = vi.fn(async () => undefined);

// Signs out on 401 and 403, like the Supabase auth provider.
const authProvider = {
  checkAuth: async () => undefined,
  checkError: async ({ status }: { status: number }) => {
    if (status === 401 || status === 403) throw new Error();
  },
  login: async () => undefined,
  logout,
  getPermissions: async () => undefined,
} as AuthProvider;

const AccountPage = () => <AccountLinks companyId={useParams().id!} />;

const renderAccount = (id: number, onSubmit = vi.fn()) =>
  render(
    <MemoryRouter initialEntries={[`/companies/${id}/show`]}>
      <CoreAdminContext
        authProvider={authProvider}
        i18nProvider={testI18nProvider}
        queryClient={
          new QueryClient({
            defaultOptions: {
              // Never stale: only an invalidation can refresh a visited account.
              queries: { retry: false, staleTime: Infinity },
            },
          })
        }
      >
        <form onSubmit={onSubmit}>
          <Routes>
            <Route path="/companies/:id/show" element={<AccountPage />} />
            <Route path="*" element={null} />
          </Routes>
        </form>
      </CoreAdminContext>
    </MemoryRouter>,
  );

type Screen = Awaited<ReturnType<typeof renderAccount>>;

const billingFirms = (screen: Screen) =>
  screen.getByRole("region", { name: "Billing / RCM firms" });
const clientPractices = (screen: Screen) =>
  screen.getByRole("region", { name: "Client practices" });
const companySelector = (screen: Screen) =>
  screen.getByRole("combobox", { name: "Company" });
const linkButton = (screen: Screen) =>
  screen.getByRole("button", { name: "Link", exact: true });

const selectCompany = async (screen: Screen, name: string) => {
  await companySelector(screen).click();
  await screen.getByRole("option", { name }).click();
};

const selectDirection = async (screen: Screen, name: string) => {
  await screen.getByRole("combobox", { name: "Add as" }).click();
  await screen.getByRole("option", { name }).click();
};

beforeEach(() => {
  links = [{ rcm_company_id: FIRM, practice_company_id: GROUP }];
  failure = null;
  logout.mockClear();
  vi.stubGlobal("fetch", fakePostgrest);
  return () => vi.unstubAllGlobals();
});

describe("AccountLinks navigation", () => {
  it("leads from a practice to its billing firm and back with the keyboard", async () => {
    const screen = await renderAccount(GROUP);
    const firmLink = billingFirms(screen).getByRole("link", {
      name: "Test RCM Firm",
    });
    await expect
      .element(firmLink)
      .toHaveAttribute("href", `/companies/${FIRM}/show`);

    await userEvent.tab();
    await expect.element(firmLink).toHaveFocus();
    expect(getComputedStyle(firmLink.element()).outlineStyle).toBe("solid");
    await userEvent.keyboard("{Enter}");

    const practiceLink = clientPractices(screen).getByRole("link", {
      name: "Test Group",
    });
    await expect
      .element(practiceLink)
      .toHaveAttribute("href", `/companies/${GROUP}/show`);
    await expect
      .element(clientPractices(screen).getByText("Austin, TX"))
      .toBeVisible();
    await practiceLink.click();
    await expect.element(firmLink).toBeVisible();
  });

  it("does not carry a selected company over to the next account", async () => {
    const screen = await renderAccount(GROUP);
    // A visited account shows at once, without the loading state in between.
    await billingFirms(screen).getByRole("link").click();
    await clientPractices(screen).getByRole("link").click();
    await selectCompany(screen, "Test Solo Practice");

    await billingFirms(screen).getByRole("link").click();

    await expect
      .element(clientPractices(screen).getByRole("link"))
      .toBeVisible();
    await expect
      .element(companySelector(screen))
      .toHaveTextContent("Select a company");
  });
});

describe("AccountLinks states", () => {
  it("shows a loading state until the links arrive", async () => {
    let respond = () => {};
    const gate = new Promise<void>((resolve) => (respond = resolve));
    vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
      await gate;
      return fakePostgrest(...args);
    });
    const screen = await renderAccount(GROUP);
    const loading = screen.getByRole("status", {
      name: "Loading billing relationships",
    });
    await expect.element(loading).toBeVisible();

    respond();

    await expect.element(billingFirms(screen).getByRole("link")).toBeVisible();
    await expect.element(loading).not.toBeInTheDocument();
  });

  it("explains that an account has no link in either direction", async () => {
    const screen = await renderAccount(SOLO);

    await expect
      .element(screen.getByText("No billing or RCM firm is linked yet."))
      .toBeVisible();
    await expect
      .element(screen.getByText("No client practice is linked yet."))
      .toBeVisible();
  });

  it("recovers from a failed load with Retry", async () => {
    failure = { method: "GET", status: 500, code: "XX000" };
    const screen = await renderAccount(GROUP);
    await expect
      .element(
        screen
          .getByRole("alert")
          .filter({ hasText: "Billing relationships could not be loaded." }),
      )
      .toBeVisible();

    failure = null;
    await screen.getByRole("button", { name: "Retry" }).click();

    await expect.element(billingFirms(screen).getByRole("link")).toBeVisible();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });

  it("recovers from a failed company list with Retry", async () => {
    const screen = await renderAccount(GROUP);
    await expect.element(billingFirms(screen).getByRole("link")).toBeVisible();
    failure = { method: "GET", status: 500, code: "XX000" };
    await companySelector(screen).click();
    await expect
      .element(
        screen
          .getByRole("alert")
          .filter({ hasText: "Companies could not be loaded." }),
      )
      .toBeVisible();

    failure = null;
    await screen.getByRole("button", { name: "Retry" }).click();

    await expect
      .element(screen.getByRole("option", { name: "Test Solo Practice" }))
      .toBeVisible();
  });

  it("ends an expired session", async () => {
    failure = { method: "GET", status: 401, code: "PGRST303" };

    await renderAccount(GROUP);

    await expect.poll(() => logout).toHaveBeenCalled();
  });
});

describe("AccountLinks changes", () => {
  it("links a billing firm by default and offers only unlinked companies", async () => {
    const onSubmit = vi.fn();
    const screen = await renderAccount(GROUP, onSubmit);
    await companySelector(screen).click();
    await expect
      .element(screen.getByRole("option", { name: "Test Solo Practice" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("option", { name: "Test RCM Firm" }))
      .not.toBeInTheDocument();

    await screen.getByRole("option", { name: "Test Solo Practice" }).click();
    await linkButton(screen).click();

    await expect
      .element(
        billingFirms(screen).getByRole("link", { name: "Test Solo Practice" }),
      )
      .toBeVisible();
    expect(links).toContainEqual({
      rcm_company_id: SOLO,
      practice_company_id: GROUP,
    });
    await expect
      .element(companySelector(screen))
      .toHaveTextContent("Select a company");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("links a client practice and refreshes the page of that practice", async () => {
    links = [
      { rcm_company_id: FIRM, practice_company_id: GROUP },
      { rcm_company_id: SOLO, practice_company_id: FIRM },
    ];
    const screen = await renderAccount(SOLO);
    await clientPractices(screen).getByRole("link").click();
    await selectDirection(screen, "Client practice");
    await selectCompany(screen, "Test Solo Practice");

    await linkButton(screen).click();
    await clientPractices(screen)
      .getByRole("link", { name: "Test Solo Practice" })
      .click();

    await expect
      .element(billingFirms(screen).getByRole("link"))
      .toHaveTextContent("Test RCM Firm");
  });

  it("unlinks only the chosen firm and refreshes both accounts", async () => {
    links = [
      { rcm_company_id: FIRM, practice_company_id: GROUP },
      { rcm_company_id: FIRM, practice_company_id: SOLO },
      { rcm_company_id: SOLO, practice_company_id: GROUP },
    ];
    const onSubmit = vi.fn();
    const screen = await renderAccount(SOLO, onSubmit);
    await billingFirms(screen).getByRole("link").click();
    await clientPractices(screen)
      .getByRole("link", { name: "Test Group" })
      .click();

    await screen.getByRole("button", { name: "Unlink Test RCM Firm" }).click();

    await expect
      .element(billingFirms(screen).getByRole("link"))
      .toHaveTextContent("Test Solo Practice");
    expect(links).toEqual([
      { rcm_company_id: FIRM, practice_company_id: SOLO },
      { rcm_company_id: SOLO, practice_company_id: GROUP },
    ]);
    await expect
      .element(screen.getByRole("heading", { name: "Billing relationships" }))
      .toHaveFocus();
    await billingFirms(screen).getByRole("link").click();
    await billingFirms(screen).getByRole("link").click();
    await expect
      .element(clientPractices(screen).getByRole("link"))
      .toHaveTextContent("Test Solo Practice");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps the selection and the session when a link is refused, then retries", async () => {
    const screen = await renderAccount(GROUP);
    await selectDirection(screen, "Client practice");
    await selectCompany(screen, "Test Solo Practice");
    failure = { method: "POST", status: 403, code: "42501" };

    await linkButton(screen).click();

    await expect
      .element(
        screen
          .getByRole("alert")
          .filter({ hasText: "You cannot change this link." }),
      )
      .toBeVisible();
    await expect
      .element(companySelector(screen))
      .toHaveTextContent("Test Solo Practice");
    await expect
      .element(screen.getByRole("combobox", { name: "Add as" }))
      .toHaveTextContent("Client practice");
    expect(logout).not.toHaveBeenCalled();

    failure = null;
    await linkButton(screen).click();

    await expect
      .element(clientPractices(screen).getByRole("link"))
      .toHaveTextContent("Test Solo Practice");
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the firm listed when it cannot be unlinked", async () => {
    const screen = await renderAccount(GROUP);
    failure = { method: "DELETE", status: 500, code: "XX000" };

    await screen.getByRole("button", { name: "Unlink Test RCM Firm" }).click();

    await expect
      .element(billingFirms(screen).getByRole("alert"))
      .toHaveTextContent("The billing link could not be updated. Try again.");
    await expect.element(billingFirms(screen).getByRole("link")).toBeVisible();
  });
});
