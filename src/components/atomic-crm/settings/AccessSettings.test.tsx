import type { AuthProvider } from "ra-core";
import { page } from "vitest/browser";
import { render, type RenderResult } from "vitest-browser-react";

import { createCrmDb, StoryWrapper } from "@/test/StoryWrapper";
import { canAccess } from "../providers/commons/canAccess";
import { createDataProvider } from "../providers/fakerest";
import { DEFAULT_USER } from "../providers/fakerest/authProvider";
import { getDataProvider } from "../providers/supabase/dataProvider";
import type { WorkspaceMember } from "../providers/supabase/workspace-access";
import { defaultConfiguration } from "../root/defaultConfiguration";

vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://localhost:54321",
    supabasePublishableKey: "test-key",
  };
});

const DESKTOP = { size: "desktop", width: 1280, height: 800 };
const MOBILE = { size: "mobile", width: 390, height: 844 };
const SIZES = [DESKTOP, MOBILE];

const SITE_VISIT = { value: "site-visit", label: "Site visit" };

const buildMember = (
  overrides: Partial<WorkspaceMember> & Pick<WorkspaceMember, "saleId">,
): WorkspaceMember => ({
  firstName: "Olive",
  lastName: "Ordinary",
  email: `member-${overrides.saleId}@example.invalid`,
  administrator: false,
  isApprover: false,
  status: "active",
  ...overrides,
});

const me = buildMember({
  saleId: DEFAULT_USER.id,
  firstName: "Jane",
  lastName: "Doe",
  administrator: true,
});
const approver = buildMember({
  saleId: 1,
  firstName: "Avery",
  lastName: "Approver",
  isApprover: true,
});
const ordinary = buildMember({ saleId: 2, status: "invited" });

type Refusal = { status: number; code?: string; email?: string };

let members: WorkspaceMember[];
let refusals: Partial<Record<string, Refusal>>;

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const passThrough = window.fetch.bind(window);

const fakeUsersFunction = async (
  input: RequestInfo | URL,
  init?: RequestInit,
) => {
  const url = new URL(
    input instanceof Request ? input.url : input,
    window.location.href,
  );
  if (url.pathname !== "/functions/v1/users") return passThrough(input, init);

  const method = init?.method ?? "GET";
  const refusal = refusals[method];
  if (refusal) {
    return reply(refusal.status, { ...refusal, message: "raw server text" });
  }
  if (method === "GET") return reply(200, { data: { members } });

  const body = JSON.parse(String(init?.body));
  const { administrator, disabled } = body;
  if (method === "POST") {
    if (typeof administrator !== "boolean") return reply(500, {});
    members = [
      ...members,
      buildMember({
        saleId: members.length,
        firstName: body.first_name,
        lastName: body.last_name,
        email: body.email,
        administrator,
        status: "invited",
      }),
    ];
  } else {
    members = members.map((member) =>
      member.saleId === body.sales_id
        ? {
            ...member,
            firstName: body.first_name ?? member.firstName,
            lastName: body.last_name ?? member.lastName,
            email: body.email ?? member.email,
            administrator: administrator ?? member.administrator,
            status: disabled ? "revoked" : "active",
          }
        : member,
    );
  }
  return reply(200, { data: { id: 1 } });
};

const logout = vi.fn(async () => undefined);

const renderSettings = async (
  { width, height }: { width: number; height: number },
  { role = "admin" }: { role?: "admin" | "user" } = {},
) => {
  await page.viewport(width, height);
  const { salesCreate, salesUpdate } = getDataProvider();
  const dataProvider = createDataProvider({
    db: createCrmDb({
      configuration: [
        {
          id: 1,
          config: {
            ...defaultConfiguration,
            taskTypes: [...defaultConfiguration.taskTypes, SITE_VISIT],
          },
        },
      ],
    }),
    latency: 0,
    silent: true,
  });
  const screen = await render(
    <StoryWrapper
      initialEntries={["/settings"]}
      authProvider={{
        canAccess: async (params) => canAccess(role, params),
        checkError: (async ({ status }) => {
          if (status === 401 || status === 403) throw new Error();
        }) as AuthProvider["checkError"],
        logout,
      }}
      dataProvider={{ ...dataProvider, salesCreate, salesUpdate }}
    >
      {null}
    </StoryWrapper>,
  );
  return { screen, dataProvider };
};

const accessSection = (screen: RenderResult) =>
  screen.getByRole("region", { name: "Access" });

const memberRow = (screen: RenderResult, name: string) =>
  accessSection(screen).getByRole("listitem").filter({ hasText: name });

const fillInvite = async (screen: RenderResult, email: string) => {
  const section = accessSection(screen);
  await section.getByLabelText(/First name/).fill("Nora");
  await section.getByLabelText(/Last name/).fill("Newcomer");
  await section.getByLabelText(/Email/).fill(email);
};

const inviteButton = (screen: RenderResult) =>
  accessSection(screen).getByRole("button", { name: "Invite" });

const revokeButton = (screen: RenderResult, name: string) =>
  accessSection(screen).getByRole("button", { name: `Revoke ${name}` });

beforeEach(() => {
  members = [me, approver, ordinary];
  refusals = {};
  logout.mockClear();
  vi.stubGlobal("fetch", fakeUsersFunction);
  vi.spyOn(console, "error").mockImplementation(() => {});
  return () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  };
});

describe("workspace roster", () => {
  it.each(SIZES)(
    "shows each member's status and role badges on $size",
    async (size) => {
      members = [
        ...members,
        buildMember({ saleId: 3, firstName: "Remy", status: "revoked" }),
      ];
      const { screen } = await renderSettings(size);

      const jane = memberRow(screen, "Jane Doe");
      await expect.element(jane).toMatchTextContent("Active");
      await expect.element(jane).toMatchTextContent("Admin");
      const avery = memberRow(screen, "Avery Approver");
      await expect
        .element(avery.getByText("Approver", { exact: true }))
        .toBeVisible();
      await expect.element(avery).not.toMatchTextContent("Admin");
      await expect
        .element(memberRow(screen, "Olive Ordinary"))
        .toMatchTextContent("Invited");
      const remy = memberRow(screen, "Remy");
      await expect.element(remy).toMatchTextContent("Revoked");
      await expect.element(remy.getByRole("button")).not.toBeInTheDocument();
    },
  );

  it.each(SIZES)(
    "is read-only for an ordinary member on $size",
    async (size) => {
      const { screen } = await renderSettings(size, { role: "user" });

      await expect
        .element(
          memberRow(screen, "Avery Approver").getByText("Approver", {
            exact: true,
          }),
        )
        .toBeVisible();
      expect(accessSection(screen).getByRole("button").all()).toHaveLength(0);
      expect(accessSection(screen).getByRole("textbox").all()).toHaveLength(0);
      expect(screen.getByLabelText("App Title").all()).toHaveLength(0);
      expect(screen.getByRole("button", { name: "Save" }).all()).toHaveLength(
        0,
      );
    },
  );

  it("says when there are no members", async () => {
    members = [];
    const { screen } = await renderSettings(DESKTOP);

    await expect
      .element(accessSection(screen))
      .toMatchTextContent("No members yet.");
  });

  it("explains a refused read, stays signed in and recovers on retry", async () => {
    refusals = { GET: { status: 403, code: "human_required" } };
    const { screen } = await renderSettings(DESKTOP);
    const alert = accessSection(screen).getByRole("alert");
    await expect
      .element(alert)
      .toMatchTextContent("Only people can view workspace members.");
    expect(logout).not.toHaveBeenCalled();

    refusals = {};
    await alert.getByRole("button", { name: "Retry" }).click();

    await expect.element(memberRow(screen, "Avery Approver")).toBeVisible();
    await expect.element(alert).not.toBeInTheDocument();
  });

  it("signs out when the session has expired", async () => {
    refusals = { GET: { status: 401 } };
    await renderSettings(DESKTOP);

    await expect.poll(() => logout.mock.calls.length).toBeGreaterThan(0);
  });

  it("is never saved for offline use on mobile", async () => {
    const { screen } = await renderSettings(MOBILE);
    await expect.element(memberRow(screen, "Avery Approver")).toBeVisible();

    const readCache = () =>
      localStorage.getItem("REACT_QUERY_OFFLINE_CACHE") ?? "";
    await expect.poll(readCache).toContain("janedoe@atomic.dev");

    expect(readCache()).not.toContain(approver.email);
  });
});

describe("managing members", () => {
  it.each(SIZES)(
    "invites a member and clears the form on $size",
    async (size) => {
      const { screen } = await renderSettings(size);
      await fillInvite(screen, "nora@example.invalid");

      await inviteButton(screen).click();

      const nora = memberRow(screen, "Nora Newcomer");
      await expect.element(nora).toMatchTextContent("nora@example.invalid");
      await expect.element(nora).toMatchTextContent("Invited");
      await expect.element(nora).not.toMatchTextContent("Admin");
      await expect
        .element(accessSection(screen).getByLabelText(/Email/))
        .toHaveValue("");
    },
  );

  it("invites an administrator only when asked to", async () => {
    const { screen } = await renderSettings(DESKTOP);
    await fillInvite(screen, "nora@example.invalid");
    await accessSection(screen).getByRole("switch", { name: "Admin" }).click();

    await inviteButton(screen).click();

    await expect
      .element(memberRow(screen, "Nora Newcomer"))
      .toMatchTextContent("Admin");
  });

  it.each([
    {
      refusal: { status: 403, code: "invite_domain_not_allowed" },
      message:
        "Only example.invalid addresses can be invited while invitation delivery is off.",
    },
    {
      refusal: {
        status: 409,
        code: "email_taken",
        email: "nora@example.invalid",
      },
      message: "nora@example.invalid is already used by another user",
    },
    {
      refusal: { status: 500 },
      message: "The invitation failed. Try again.",
    },
  ])(
    "keeps the typed invitation when the server refuses with $refusal.status",
    async ({ refusal, message }) => {
      refusals = { POST: refusal };
      const { screen } = await renderSettings(DESKTOP);
      await fillInvite(screen, "nora@example.invalid");

      await inviteButton(screen).click();

      await expect
        .element(accessSection(screen).getByRole("alert"))
        .toHaveTextContent(message);
      await expect
        .element(accessSection(screen).getByLabelText(/Email/))
        .toHaveValue("nora@example.invalid");
    },
  );

  it.each(SIZES)(
    "revokes a member without changing their name, email or roles on $size",
    async (size) => {
      members = [me, { ...approver, administrator: true }];
      const { screen } = await renderSettings(size);

      await revokeButton(screen, "Avery Approver").click();

      const avery = memberRow(screen, "Avery Approver");
      await expect.element(avery).toMatchTextContent("Revoked");
      await expect.element(avery).toMatchTextContent(approver.email);
      await expect.element(avery).toMatchTextContent("Admin");
      await expect.element(avery.getByRole("button")).not.toBeInTheDocument();
      await expect
        .element(accessSection(screen).getByRole("heading", { name: "Access" }))
        .toHaveFocus();
    },
  );

  it.each(SIZES)(
    "keeps profile and role changes made after the roster loaded when revoking on $size",
    async (size) => {
      const { screen } = await renderSettings(size);
      await expect
        .element(revokeButton(screen, "Avery Approver"))
        .toBeVisible();
      members = members.map((member) =>
        member.saleId === approver.saleId
          ? {
              ...member,
              firstName: "Updated",
              lastName: "Name",
              email: "updated@example.invalid",
              administrator: true,
            }
          : member,
      );

      await revokeButton(screen, "Avery Approver").click();

      const updated = memberRow(screen, "updated@example.invalid");
      await expect.element(updated).toMatchTextContent("Revoked");
      await expect.element(updated).toMatchTextContent("Updated Name");
      await expect.element(updated).toMatchTextContent("Admin");
    },
  );

  it("does not let admins revoke themselves", async () => {
    const { screen } = await renderSettings(DESKTOP);
    await expect.element(revokeButton(screen, "Avery Approver")).toBeVisible();

    expect(revokeButton(screen, "Jane Doe").all()).toHaveLength(0);
  });

  it("reports a failed revocation next to the member", async () => {
    refusals = { PATCH: { status: 500 } };
    const { screen } = await renderSettings(DESKTOP);

    await revokeButton(screen, "Avery Approver").click();

    const avery = memberRow(screen, "Avery Approver");
    await expect
      .element(avery.getByRole("alert"))
      .toHaveTextContent("Access was not revoked. Try again.");
    await expect.element(avery).toMatchTextContent("Active");
  });
});

it("keeps custom task types when an admin saves an unrelated company sector", async () => {
  const { screen, dataProvider } = await renderSettings(DESKTOP);
  await expect.element(memberRow(screen, "Avery Approver")).toBeVisible();
  const readConfig = async () =>
    (await dataProvider.getOne("configuration", { id: 1 })).data.config;
  const sector = page.elementLocator(
    await vi.waitUntil(() =>
      document.querySelector<HTMLInputElement>("#companies input"),
    ),
  );

  await sector.fill("Synthetic sector");
  const save = screen.getByRole("button", { name: "Save" });
  await expect.element(save).toBeEnabled();
  await save.click();

  await expect
    .poll(async () => (await readConfig()).companySectors[0].label)
    .toBe("Synthetic sector");
  expect((await readConfig()).taskTypes).toContainEqual(SITE_VISIT);
});
