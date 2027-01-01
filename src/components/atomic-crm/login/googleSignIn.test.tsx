import { StrictMode } from "react";
import { memoryStore } from "ra-core";
import { toast } from "sonner";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";

import {
  createFakeSupabaseServer,
  FAKE_PASSWORD,
} from "@/test/fakeSupabaseServer";
import { leaveForGoogle } from "@/test/leaveForGoogle";
import { buildSale, createCrmDb } from "@/test/StoryWrapper";
import { testI18nProvider } from "../providers/commons/i18nProvider";
import { createDataProvider } from "../providers/fakerest";
import { getAuthProvider } from "../providers/supabase/authProvider";
import { getSupabaseClient } from "../providers/supabase/supabase";
import { CRM } from "../root/CRM";

vi.mock("../root/config", () => ({
  config: {
    supabaseUrl: "http://127.0.0.1:54341",
    supabasePublishableKey: "synthetic-key",
    googleSignInDomain: "aut0.io",
  },
}));

const REFUSAL =
  "This Google account can't sign in. Use your invited aut0.io account, or ask an administrator for an invitation.";

const member = {
  id: 1,
  user_id: "user-member",
  first_name: "Mira",
  last_name: "Member",
  email: "member@aut0.io",
  avatar: undefined,
};

// Supabase Auth repeats the error in the query string and in the fragment.
const SERVER_ERROR = "Database error saving new user";
const ERROR_PARAMS = new URLSearchParams({
  error: "server_error",
  error_code: "unexpected_failure",
  error_description: SERVER_ERROR,
}).toString();

describe("return from a refused Google sign-in", () => {
  const vitestSearch = window.location.search;

  beforeEach(() => {
    vi.stubGlobal("fetch", createFakeSupabaseServer([member]).fetch);
  });

  afterEach(async () => {
    await cleanup();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", `${vitestSearch || "?"}#`);
    toast.dismiss();
  });

  it("shows a clear refusal, then lets the member sign in by email", async () => {
    window.history.replaceState(
      null,
      "",
      `?${ERROR_PARAMS}#${ERROR_PARAMS}&sb=`,
    );

    const screen = await render(
      <CRM
        authProvider={getAuthProvider()}
        dataProvider={createDataProvider({
          db: createCrmDb({ sales: [buildSale(member)] }),
          silent: true,
        })}
        i18nProvider={testI18nProvider}
        store={memoryStore()}
        disableTelemetry
      />,
    );

    await expect.element(screen.getByRole("alert")).toHaveTextContent(REFUSAL);
    expect(document.body.textContent).not.toContain(SERVER_ERROR);
    await expect.poll(() => window.location.href).not.toContain("error");

    await screen.getByLabelText(/^Email/).fill(member.email);
    await screen.getByLabelText(/^Password/).fill(FAKE_PASSWORD);
    await screen.getByRole("button", { name: "Sign in", exact: true }).click();

    await expect.poll(() => window.location.hash).toBe("#/");
    await expect
      .element(screen.getByRole("button", { name: /^Mira / }))
      .toBeVisible();
  });
});

describe("Google sign-in", () => {
  const vitestSearch = window.location.search;
  const GOOGLE = "Sign in with Google";
  const OFFLINE_CACHE_KEY = "REACT_QUERY_OFFLINE_CACHE";
  const PREVIOUS_RECORD = "Prospect-previous";
  const PREVIOUS_CACHE = JSON.stringify({
    buster: "2",
    timestamp: Date.now(),
    clientState: {
      mutations: [],
      queries: [
        {
          queryKey: ["previous"],
          queryHash: '["previous"]',
          state: {
            data: PREVIOUS_RECORD,
            dataUpdatedAt: Date.now(),
            status: "success",
            fetchStatus: "idle",
          },
        },
      ],
    },
  });
  let server: ReturnType<typeof createFakeSupabaseServer>;

  const readOfflineCache = () => localStorage.getItem(OFFLINE_CACHE_KEY) ?? "";

  const loadPage = () => {
    const dataProvider = createDataProvider({
      db: createCrmDb({ sales: [buildSale(member)] }),
      silent: true,
    });
    const getConfiguration = vi.spyOn(dataProvider, "getConfiguration");
    const screen = render(
      <StrictMode>
        <CRM
          authProvider={getAuthProvider()}
          dataProvider={dataProvider}
          i18nProvider={testI18nProvider}
          dashboard={() => <p>Dashboard page</p>}
          store={memoryStore()}
          disableTelemetry
        />
      </StrictMode>,
    );
    return { getConfiguration, screen };
  };

  const returnFromGoogle = (params: Record<string, string>) => {
    const search = new URLSearchParams({
      ...Object.fromEntries(new URLSearchParams(vitestSearch)),
      ...params,
    });
    window.history.pushState(null, "", `?${search}#`);
    return loadPage();
  };

  const goToGoogle = async () => {
    window.location.hash = "/login";
    const { getConfiguration, screen: opening } = loadPage();
    const screen = await opening;
    const url = await leaveForGoogle(screen, GOOGLE);
    await expect
      .element(screen.getByRole("button", { name: "Opening Google" }))
      .toBeDisabled();
    return { getConfiguration, screen, url };
  };

  const readHistory = () =>
    (
      window as unknown as { navigation: { entries: () => { url: string }[] } }
    ).navigation
      .entries()
      .map(({ url }) => url);

  beforeEach(() => {
    localStorage.clear();
    server = createFakeSupabaseServer([member]);
    vi.stubGlobal("fetch", server.fetch);
  });

  afterEach(async () => {
    await cleanup();
    await getSupabaseClient().auth.signOut({ scope: "local" });
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, "", `${vitestSearch || "?"}#`);
    toast.dismiss();
    await page.viewport(1280, 800);
  });

  it("asks for a code and touches neither the configuration nor the offline cache", async () => {
    localStorage.setItem(OFFLINE_CACHE_KEY, PREVIOUS_CACHE);

    const { getConfiguration, url } = await goToGoogle();

    expect(Object.fromEntries(url.searchParams)).toEqual({
      provider: "google",
      hd: "aut0.io",
      prompt: "select_account",
      redirect_to: `${window.location.origin}${window.location.pathname}`,
      code_challenge: expect.any(String),
      code_challenge_method: "s256",
    });
    expect(getConfiguration).not.toHaveBeenCalled();
    expect(readOfflineCache()).toBe(PREVIOUS_CACHE);
  });

  it.each([
    { size: "desktop", width: 1280, height: 800, savesRecords: false },
    { size: "mobile", width: 390, height: 844, savesRecords: true },
  ])(
    "opens the dashboard on $size without a token or code in the browser history",
    async ({ width, height, savesRecords }) => {
      await page.viewport(width, height);
      const { screen: left } = await goToGoogle();
      await left.unmount();
      localStorage.setItem(OFFLINE_CACHE_KEY, PREVIOUS_CACHE);
      server.pickGoogleAccount(member);

      const { getConfiguration, screen } = returnFromGoogle({
        code: "synthetic-code",
      });

      await expect
        .element((await screen).getByText("Dashboard page"))
        .toBeVisible();
      expect(getConfiguration).toHaveBeenCalled();
      expect(sessionStorage).toHaveLength(0);
      if (savesRecords) await expect.poll(readOfflineCache).not.toBe("");
      expect(readOfflineCache()).not.toContain(PREVIOUS_RECORD);
      const { data } = await getSupabaseClient().auth.getSession();
      expect(data.session?.user.id).toBe(member.user_id);
      expect(readHistory().join()).not.toMatch(
        /access_token|refresh_token|synthetic-code/,
      );

      window.history.back();
      await expect.poll(() => window.location.hash).toBe("#/login");
      expect(window.location.href).not.toMatch(/token|synthetic-code/);
    },
  );

  it("says that the sign-in failed when the code no longer works", async () => {
    const { screen: left } = await goToGoogle();
    await left.unmount();

    const screen = await returnFromGoogle({ code: "expired-code" }).screen;

    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Authentication failed, please retry");
    expect(window.location.href).not.toContain("expired-code");

    await screen.getByLabelText(/^Email/).fill(member.email);
    await screen.getByLabelText(/^Password/).fill(FAKE_PASSWORD);
    await screen.getByRole("button", { name: "Sign in", exact: true }).click();

    await expect.element(screen.getByText("Dashboard page")).toBeVisible();
  });

  it("does not sign in with the code of a Settings consent after an abandoned sign-in", async () => {
    const { screen: left } = await goToGoogle();
    await left.unmount();
    await getSupabaseClient().auth.signInWithPassword({
      email: member.email,
      password: FAKE_PASSWORD,
    });

    const screen = await returnFromGoogle({
      code: "consent-code",
      state: "synthetic-state",
    }).screen;

    await expect.element(screen.getByText("Dashboard page")).toBeVisible();
    expect(window.location.search).not.toMatch(/(code|state)=/);
  });
});
