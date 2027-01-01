import { HttpError, memoryStore, type DataProvider } from "ra-core";
import { toast } from "sonner";
import { cleanup, render, type RenderResult } from "vitest-browser-react";

import {
  createFakeSupabaseServer,
  FAKE_PASSWORD,
} from "@/test/fakeSupabaseServer";
import { buildContact, buildSale, createCrmDb } from "@/test/StoryWrapper";
import { testI18nProvider } from "../providers/commons/i18nProvider";
import { createDataProvider } from "../providers/fakerest";
import { getAuthProvider } from "../providers/supabase/authProvider";
import { CRM } from "../root/CRM";

vi.mock("../root/config", () => ({
  config: {
    supabaseUrl: "http://127.0.0.1:54341",
    supabasePublishableKey: "synthetic-key",
  },
}));

const ACCESS_REMOVED = "Your access to this CRM has been removed.";
const ACCESS_DENIED =
  "This account can't sign in. Check your email and password, or ask an administrator for an invitation.";
const PAST_TOKEN_LIFETIME_MS = 3_610_000;

const member = {
  id: 1,
  user_id: "user-member",
  first_name: "Mira",
  last_name: "Member",
  email: "member@example.invalid",
  avatar: undefined,
};

let server: ReturnType<typeof createFakeSupabaseServer>;
let refusal: HttpError | undefined;

const refuseOnDemand = <T extends DataProvider>(dataProvider: T): T =>
  new Proxy(dataProvider, {
    get: (target, method) => {
      const call: unknown = Reflect.get(target, method);
      if (typeof call !== "function" || method === "isInitialized") return call;
      return async (...args: unknown[]) => {
        if (refusal) throw refusal;
        return call.apply(target, args);
      };
    },
  });

const openApp = (path: string) => {
  window.location.hash = path;
  return render(
    <CRM
      authProvider={getAuthProvider()}
      dataProvider={refuseOnDemand(
        createDataProvider({
          db: createCrmDb({
            sales: [buildSale(member)],
            contacts: [buildContact({ last_name: "Prospect" })],
          }),
          silent: true,
        }),
      )}
      i18nProvider={testI18nProvider}
      store={memoryStore()}
      disableTelemetry
    />,
  );
};

const signIn = async (screen: RenderResult) => {
  await screen.getByLabelText(/^Email/).fill(member.email);
  await screen.getByLabelText(/^Password/).fill(FAKE_PASSWORD);
  await screen.getByRole("button", { name: "Sign in" }).click();
};

const openContactsAsMember = async () => {
  const screen = await openApp("/contacts");
  await signIn(screen);
  await expect.element(screen.getByText(/Prospect/).first()).toBeVisible();
  return screen;
};

const letAccessTokenExpire = () => {
  const now = Date.now.bind(Date);
  vi.spyOn(Date, "now").mockImplementation(
    () => now() + PAST_TOKEN_LIFETIME_MS,
  );
};

const expectReason = async (screen: RenderResult) => {
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(ACCESS_REMOVED);
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  expect(document.body.textContent).not.toMatch(/Prospect|Mira/);
  expect(window.location.hash).toBe("#/login?reason=access_removed");
};

describe("a member whose access was removed", () => {
  beforeEach(() => {
    localStorage.clear();
    refusal = undefined;
    server = createFakeSupabaseServer([member]);
    vi.stubGlobal("fetch", server.fetch);
  });

  afterEach(async () => {
    await cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
    window.location.hash = "";
    toast.dismiss();
  });

  it("reads the reason on the sign-in page until the next attempt", async () => {
    const screen = await openContactsAsMember();
    server.revoke(member);
    await screen.unmount();

    const reloaded = await openApp("/contacts");

    await expectReason(reloaded);

    await signIn(reloaded);

    await expect
      .element(reloaded.getByRole("alert"))
      .toHaveTextContent(ACCESS_DENIED);
    expect(window.location.hash).toBe("#/login");
  });

  it("reads the reason after the access token expired too", async () => {
    const screen = await openContactsAsMember();
    server.allowRefresh(member);
    server.revoke(member);
    await screen.unmount();
    letAccessTokenExpire();

    const reloaded = await openApp("/contacts");

    await expectReason(reloaded);
  });

  it("reads the reason when the server refuses the page on screen", async () => {
    const screen = await openContactsAsMember();
    server.revoke(member);
    refusal = new HttpError("Forbidden", 403);

    await screen.getByRole("link", { name: "Companies" }).first().click();

    await expectReason(screen);
  });

  it("reads the reason when the access token expires on an open page", async () => {
    const screen = await openContactsAsMember();
    server.allowRefresh(member);
    server.revoke(member);
    letAccessTokenExpire();

    await screen.getByRole("link", { name: "Companies" }).first().click();

    await expectReason(screen);
  });

  it("gives no reason after an ordinary expiry", async () => {
    const screen = await openContactsAsMember();
    await screen.unmount();
    localStorage.clear();

    const reloaded = await openApp("/contacts");

    await expect
      .element(reloaded.getByRole("button", { name: "Sign in" }))
      .toBeVisible();
    await expect.element(reloaded.getByRole("alert")).not.toBeInTheDocument();
    expect(window.location.hash).toBe("#/login");
  });
});
