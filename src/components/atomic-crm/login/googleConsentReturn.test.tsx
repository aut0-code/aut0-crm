import { StrictMode } from "react";
import { memoryStore } from "ra-core";
import { toast } from "sonner";
import { cleanup, render, type RenderResult } from "vitest-browser-react";

import {
  createFakeSupabaseServer,
  FAKE_PASSWORD,
  FAKE_SUPABASE_URL,
} from "@/test/fakeSupabaseServer";
import { leaveForGoogle } from "@/test/leaveForGoogle";
import { testI18nProvider } from "../providers/commons/i18nProvider";
import type * as SupabaseExports from "../providers/supabase/supabase";
import { CRM } from "../root/CRM";
import type * as ConsentExports from "./googleConsentReturn";

type SupabaseModule = typeof SupabaseExports;
type ConsentModule = typeof ConsentExports;

/** What a real page load starts without: the shared client and the running return. */
const pageLoad = vi.hoisted(() => ({
  count: 0,
  supabase: undefined as unknown as SupabaseModule,
  consent: undefined as unknown as ConsentModule,
  clientAddress: undefined as string | undefined,
}));

vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://127.0.0.1:54341",
    supabasePublishableKey: "synthetic-key",
    googleSignInDomain: "aut0.io",
  };
});

vi.mock("../providers/supabase/supabase", () => ({
  getSupabaseClient: () => {
    pageLoad.clientAddress ??= window.location.href;
    return pageLoad.supabase.getSupabaseClient();
  },
}));

vi.mock("./googleConsentReturn", () => ({
  catchGoogleConsentReturn: () => pageLoad.consent.catchGoogleConsentReturn(),
  rememberGoogleConsent: (state: string, returnHash: string) =>
    pageLoad.consent.rememberGoogleConsent(state, returnHash),
  readCapturedConsent: () => pageLoad.consent.readCapturedConsent(),
  settleConsentReturn: (
    consentReturn: Parameters<ConsentModule["settleConsentReturn"]>[0],
  ) => pageLoad.consent.settleConsentReturn(consentReturn),
  markConsentReported: () => pageLoad.consent.markConsentReported(),
}));

const SALES = "sales@example.invalid";
const INVITATION_KEY = "aut0.crm.pending_invitation";
const SIGN_IN = "Sign in with Google";
const member = {
  id: 1,
  user_id: "user-member",
  first_name: "Mira",
  last_name: "Member",
  email: "member@aut0.io",
  avatar: undefined,
};

const vitestSearch = window.location.search;

let server: ReturnType<typeof createFakeSupabaseServer>;
let status: "connected" | "not_connected";
let callbacks: { code: string; state: string }[];
let callbackGate: Promise<void>;

const reply = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json", "Content-Range": "0-0/0" },
  });

const readConnection = () => ({
  accountId: "a".repeat(64),
  accountEmail: SALES,
  status,
  scopes: [],
  connectedAt: null,
  disconnectedAt: null,
  reconnectReason: null,
  isDesignated: true,
});

const fakeGoogleConnect = async (init?: RequestInit) => {
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  switch (body.action) {
    case "start":
      return reply({
        data: {
          authorizationUrl: `${FAKE_SUPABASE_URL}/consent?state=${crypto.randomUUID()}`,
        },
      });
    case "callback":
      callbacks.push({ code: body.code, state: body.state });
      await callbackGate;
      status = "connected";
      return reply({ data: { connection: readConnection() } });
    default:
      return reply({ data: { connections: [readConnection()] } });
  }
};

const fakeFetch: typeof fetch = async (input, init) => {
  const url = new URL(
    input instanceof Request ? input.url : input,
    window.location.href,
  );
  if (url.origin !== FAKE_SUPABASE_URL) return server.fetch(input, init);
  if (url.pathname === "/functions/v1/google-connect") {
    return fakeGoogleConnect(init);
  }
  if (url.pathname === "/functions/v1/users") {
    return reply({ data: { members: [] } });
  }
  const response = await server.fetch(input, init);
  if (url.pathname === "/auth/v1/user") {
    const user = await response.json();
    return reply({ ...user, app_metadata: { crm_role: "approver" } });
  }
  return response.status === 404 ? reply([]) : response;
};

const startPageLoad = async () => {
  pageLoad.count += 1;
  const load = (path: string) =>
    import(/* @vite-ignore */ `${path}?load=${pageLoad.count}`);
  pageLoad.supabase = await load(
    "/src/components/atomic-crm/providers/supabase/supabase.ts",
  );
  pageLoad.consent = await load(
    "/src/components/atomic-crm/login/googleConsentReturn.ts",
  );
  pageLoad.clientAddress = undefined;
};

const loadPage = async () => {
  await startPageLoad();
  return render(
    <StrictMode>
      <CRM
        i18nProvider={testI18nProvider}
        dashboard={() => <p>Dashboard page</p>}
        store={memoryStore()}
        disableTelemetry
      />
    </StrictMode>,
  );
};

const returnToRoot = (params: Record<string, string>) => {
  const search = new URLSearchParams({
    ...Object.fromEntries(new URLSearchParams(vitestSearch)),
    ...params,
  });
  window.history.pushState(null, "", `?${search}#`);
  return loadPage();
};

const signIn = () =>
  pageLoad.supabase.getSupabaseClient().auth.signInWithPassword({
    email: member.email,
    password: FAKE_PASSWORD,
  });

const readUserId = async () => {
  const { data } = await pageLoad.supabase
    .getSupabaseClient()
    .auth.getSession();
  return data.session?.user.id;
};

const leaveForConsent = async () => {
  await signIn();
  window.location.hash = "#/settings";
  const screen = await loadPage();
  const url = await leaveForGoogle(screen, `Connect ${SALES}`);
  await screen.unmount();
  return url.searchParams.get("state")!;
};

const expectConnected = (screen: RenderResult) =>
  expect
    .element(screen.getByRole("button", { name: `Disconnect ${SALES}` }))
    .toBeVisible();

const readHistory = () =>
  (
    window as unknown as { navigation: { entries: () => { url: string }[] } }
  ).navigation
    .entries()
    .map(({ url }) => url)
    .join();

const expectNoReturnInHistory = () => {
  const { searchParams } = new URL(window.location.href);
  expect(searchParams.has("code") || searchParams.has("state")).toBe(false);
  expect(readHistory()).not.toMatch(/[?&](code|state)=/);
};

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  server = createFakeSupabaseServer([member]);
  status = "not_connected";
  callbacks = [];
  callbackGate = Promise.resolve();
  vi.stubGlobal("fetch", fakeFetch);
  await startPageLoad();
});

afterEach(async () => {
  await cleanup();
  await pageLoad.supabase.getSupabaseClient().auth.signOut({ scope: "local" });
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", `${vitestSearch || "?"}#`);
  toast.dismiss();
});

it("handles an invitation return at the app root without triggering sign-in or consent", async () => {
  window.location.hash = server.createInvitationLink(member);
  const invitation = await loadPage();
  await leaveForGoogle(invitation, "Continue with Google");
  await invitation.unmount();

  const screen = await returnToRoot({ error: "access_denied" });

  await expect.element(screen.getByText(member.email)).toBeVisible();
  expect(window.location.hash).toBe("#/set-password");
  expect(window.location.search).not.toContain("error");
  expect(await readUserId()).toBeUndefined();
  expect(callbacks).toEqual([]);
});

it("handles a normal sign-in return at the app root without triggering invitation or consent", async () => {
  window.location.hash = "#/login";
  const login = await loadPage();
  await leaveForGoogle(login, SIGN_IN);
  await login.unmount();
  server.pickGoogleAccount(member);
  const invitation = JSON.stringify({ type: "invite" });
  sessionStorage.setItem(INVITATION_KEY, invitation);

  const screen = await returnToRoot({ code: "sign-in-code" });

  await expect.element(screen.getByText("Dashboard page")).toBeVisible();
  expect(await readUserId()).toBe(member.user_id);
  expect(sessionStorage.getItem(INVITATION_KEY)).toBe(invitation);
  expect(callbacks).toEqual([]);
  expectNoReturnInHistory();
});

it("handles a consent return at the app root before the shared Supabase client is created", async () => {
  const state = await leaveForConsent();

  const screen = await returnToRoot({
    code: "consent-code",
    state,
    scope: "https://www.googleapis.com/auth/gmail.readonly",
  });

  await expectConnected(screen);
  expect(pageLoad.clientAddress).not.toMatch(/code=|state=|scope=/);
  expect(window.location.hash).toBe("#/settings");
  expect(callbacks).toEqual([{ code: "consent-code", state }]);
  expectNoReturnInHistory();
});

it("says that nothing was connected when the person cancels, without a sign-in error", async () => {
  const state = await leaveForConsent();

  const screen = await returnToRoot({
    error: "access_denied",
    error_description: "Synthetic refusal",
    state,
  });

  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Google access was not granted. Nothing was connected.");
  expect(pageLoad.clientAddress).not.toMatch(/error|state=/);
  expect(window.location.hash).toBe("#/settings");
  expect(await readUserId()).toBe(member.user_id);
  expect(callbacks).toEqual([]);
});

it.each<{ kind: string; params: Record<string, string> }>([
  { kind: "an unknown", params: { code: "stray-code", state: "unknown" } },
  { kind: "a missing", params: { code: "stray-code" } },
])(
  "ignores a return with $kind state and leaves no code in the address or history",
  async ({ params }) => {
    const state = await leaveForConsent();

    const screen = await returnToRoot(params);

    await expect.element(screen.getByText("Dashboard page")).toBeVisible();
    expect(await readUserId()).toBe(member.user_id);
    expect(callbacks).toEqual([]);
    expectNoReturnInHistory();

    await screen.unmount();
    await expectConnected(await returnToRoot({ code: "consent-code", state }));
    expect(callbacks).toEqual([{ code: "consent-code", state }]);
  },
);

it("uses the consent code once when the page reloads during the return", async () => {
  const state = await leaveForConsent();
  let releaseCallback = () => {};
  callbackGate = new Promise((resolve) => {
    releaseCallback = resolve;
  });
  const interrupted = await returnToRoot({ code: "consent-code", state });
  await expect.poll(() => callbacks).toHaveLength(1);
  await interrupted.unmount();

  const screen = await loadPage();
  await expect
    .element(screen.getByRole("button", { name: `Connect ${SALES}` }))
    .toBeVisible();
  releaseCallback();
  await expect.poll(() => status).toBe("connected");
  await screen.unmount();

  const reloaded = await loadPage();
  await expectConnected(reloaded);
  expect(reloaded.getByRole("alert").all()).toHaveLength(0);
  expect(callbacks).toHaveLength(1);
  expectNoReturnInHistory();
});

it("uses the consent code once when the browser Back button returns to the page", async () => {
  const state = await leaveForConsent();
  const screen = await returnToRoot({ code: "consent-code", state });
  await expectConnected(screen);
  window.location.hash = "#/contacts";
  await expect
    .element(screen.getByRole("button", { name: `Disconnect ${SALES}` }))
    .not.toBeInTheDocument();

  window.history.back();

  await expectConnected(screen);
  expect(window.location.hash).toBe("#/settings");
  expect(screen.getByRole("alert").all()).toHaveLength(0);
  expect(callbacks).toHaveLength(1);
  expectNoReturnInHistory();

  await screen.unmount();
  const resent = await returnToRoot({ code: "consent-code", state });
  await expect.element(resent.getByText("Dashboard page")).toBeVisible();
  expect(callbacks).toHaveLength(1);
  expectNoReturnInHistory();
});
