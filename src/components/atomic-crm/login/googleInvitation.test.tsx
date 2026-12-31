import { StrictMode } from "react";
import { memoryStore } from "ra-core";
import { toast } from "sonner";
import { cleanup, render, type RenderResult } from "vitest-browser-react";

import {
  createFakeSupabaseServer,
  FAKE_PASSWORD,
  FAKE_SUPABASE_URL,
} from "@/test/fakeSupabaseServer";
import { buildSale, createCrmDb } from "@/test/StoryWrapper";
import { testI18nProvider } from "../providers/commons/i18nProvider";
import { createDataProvider } from "../providers/fakerest";
import { getAuthProvider } from "../providers/supabase/authProvider";
import { getSupabaseClient } from "../providers/supabase/supabase";
import { config } from "../root/config";
import { CRM } from "../root/CRM";

vi.mock("../root/config", () => ({
  config: {
    supabaseUrl: "http://127.0.0.1:54341",
    supabasePublishableKey: "synthetic-key",
    googleSignInDomain: "aut0.io",
  },
}));

const GOOGLE = "Continue with Google";
const HINT = "Pick the Google account for the address above.";
const DIVIDER = "or choose a password";
const SERVER_ERROR = "Database error saving new user";

const invitee = {
  id: 1,
  user_id: "user-invitee",
  first_name: "Ivy",
  last_name: "Invitee",
  email: "ivy.invitee@aut0.io",
  avatar: undefined,
};
const colleague = {
  ...invitee,
  id: 2,
  user_id: "user-colleague",
  first_name: "Cole",
  last_name: "League",
  email: "cole.league@aut0.io",
};
const members = [invitee, colleague];

const MISMATCH = `That Google account doesn't match this invitation. Use ${invitee.email}, or choose a password.`;

let server: ReturnType<typeof createFakeSupabaseServer>;

const loadPage = () =>
  render(
    <StrictMode>
      <CRM
        authProvider={getAuthProvider()}
        dataProvider={createDataProvider({
          db: createCrmDb({
            sales: members.map((member) => buildSale(member)),
          }),
          silent: true,
        })}
        i18nProvider={testI18nProvider}
        store={memoryStore()}
        disableTelemetry
      />
    </StrictMode>,
  );

const openInvitation = async () => {
  window.location.hash = server.createInvitationLink(invitee);
  const screen = await loadPage();
  await expect.element(screen.getByText(invitee.email)).toBeVisible();
  return screen;
};

/**
 * Presses the button and stops the browser from leaving the test page. A page
 * that was left does nothing more, so this waits until the app has settled.
 */
const leaveForGoogle = async (screen: RenderResult) => {
  const { navigation } = window as unknown as { navigation: EventTarget };
  const request = new Promise<URL>((resolve) => {
    let requested: URL | undefined;
    const follow = (event: Event) => {
      const { destination } = event as Event & { destination: { url: string } };
      const url = new URL(destination.url);
      if (url.origin === FAKE_SUPABASE_URL) {
        event.preventDefault();
        requested = url;
      } else if (requested) {
        navigation.removeEventListener("navigate", follow);
        resolve(requested);
      }
    };
    navigation.addEventListener("navigate", follow);
  });
  await screen.getByRole("button", { name: GOOGLE }).click();
  return request;
};

const returnFromGoogle = (
  params: Record<string, string>,
  fragment: string = "",
) => {
  const search = new URLSearchParams(window.location.search);
  Object.entries(params).forEach(([name, value]) => search.set(name, value));
  window.history.replaceState(null, "", `?${search}#${fragment}`);
  return loadPage();
};

const goToGoogleAndBack = async (
  params: Record<string, string>,
  fragment?: string,
) => {
  const screen = await openInvitation();
  await leaveForGoogle(screen);
  await screen.unmount();
  return returnFromGoogle(params, fragment);
};

const refusal = {
  error: "server_error",
  error_code: "unexpected_failure",
  error_description: SERVER_ERROR,
};

const readSharedSession = async () =>
  (await getSupabaseClient().auth.getSession()).data.session;

const expectToday = async (screen: RenderResult, firstName: string) => {
  await expect
    .element(screen.getByRole("heading", { name: "Today", level: 1 }))
    .toBeVisible();
  await expect.poll(() => window.location.hash).toBe("#/");
  await expect
    .element(screen.getByRole("button", { name: new RegExp(`^${firstName} `) }))
    .toBeVisible();
};

const expectUsablePassword = async (screen: RenderResult) => {
  await screen.getByLabelText("New password").fill(FAKE_PASSWORD);
  await screen.getByLabelText("Confirm password").fill(FAKE_PASSWORD);
  await screen
    .getByRole("button", { name: "Save password and continue" })
    .click();
  await expectToday(screen, invitee.first_name);
};

const expectPlainInvitation = async (screen: RenderResult) => {
  await expect.element(screen.getByText(invitee.email)).toBeVisible();
  await expect.element(screen.getByText(HINT)).toBeVisible();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
};

describe("Continue with Google on the invitation", () => {
  const vitestSearch = window.location.search;

  beforeEach(() => {
    server = createFakeSupabaseServer(members);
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
    config.googleSignInDomain = "aut0.io";
  });

  it("asks Google for an account of the domain and a code for this tab", async () => {
    const screen = await openInvitation();

    const url = await leaveForGoogle(screen);

    expect(url.pathname).toBe("/auth/v1/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      provider: "google",
      hd: "aut0.io",
      prompt: "select_account",
      redirect_to: `${window.location.origin}${window.location.pathname}`,
      code_challenge: expect.any(String),
      code_challenge_method: "s256",
    });
    await expect
      .element(screen.getByRole("button", { name: "Opening Google" }))
      .toBeDisabled();
  });

  it("opens Today after joining with the invited Google account", async () => {
    server.pickGoogleAccount(invitee);

    const screen = await goToGoogleAndBack({ code: "synthetic-code" });

    await expectToday(screen, invitee.first_name);
    expect(window.location.href).not.toContain("code=");
    expect((await readSharedSession())?.user.id).toBe(invitee.user_id);
    expect(sessionStorage).toHaveLength(0);
  });

  it("ends the session of another member and shows the mismatch", async () => {
    server.pickGoogleAccount(colleague);

    const screen = await goToGoogleAndBack({ code: "synthetic-code" });

    await expect.element(screen.getByRole("alert")).toHaveTextContent(MISMATCH);
    expect(window.location.hash).toBe("#/set-password");
    expect(window.location.href).not.toContain("code=");
    expect(server.signedOutUserIds).toEqual([colleague.user_id]);
    expect(await readSharedSession()).toBeNull();
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(
      colleague.email,
    );

    window.location.hash = "/";
    await expect
      .element(screen.getByRole("button", { name: "Sign in", exact: true }))
      .toBeVisible();
  });

  it("returns a refused account to the invitation, which still accepts a password", async () => {
    const screen = await goToGoogleAndBack(
      refusal,
      `${new URLSearchParams(refusal)}&sb=`,
    );

    await expect.element(screen.getByRole("alert")).toHaveTextContent(MISMATCH);
    expect(window.location.href).not.toContain("error");
    expect(document.body.textContent).not.toContain(SERVER_ERROR);

    await expectUsablePassword(screen);
  });

  it("returns to the usable invitation after cancelling at Google", async () => {
    const screen = await goToGoogleAndBack(
      { error: "access_denied" },
      "error=access_denied&sb=",
    );

    await expectPlainInvitation(screen);
    expect(window.location.href).not.toContain("error");

    await expectUsablePassword(screen);
  });

  it("keeps the member who is signed in to this browser when Google is cancelled", async () => {
    await getSupabaseClient().auth.signInWithPassword({
      email: colleague.email,
      password: FAKE_PASSWORD,
    });

    const screen = await goToGoogleAndBack({ error: "access_denied" });

    await expectPlainInvitation(screen);
    expect((await readSharedSession())?.user.id).toBe(colleague.user_id);
  });

  it("says that the sign-in failed when the code no longer works", async () => {
    const screen = await goToGoogleAndBack({ code: "expired-code" });

    await expect
      .element(screen.getByText("Authentication failed, please retry"))
      .toBeVisible();
    await expect.element(screen.getByText(HINT)).toBeVisible();

    await expectUsablePassword(screen);
  });

  it("leaves a refused sign-in to the login page once the invitation was reopened", async () => {
    const invitation = await openInvitation();
    await leaveForGoogle(invitation);
    await invitation.unmount();
    const reopened = await loadPage();
    await expectPlainInvitation(reopened);
    await reopened.unmount();

    const screen = await returnFromGoogle(refusal);

    await expect
      .element(screen.getByRole("alert"))
      .toMatchTextContent("This Google account can't sign in.");
  });

  it("offers only a password while Google is not configured", async () => {
    config.googleSignInDomain = undefined;

    const screen = await openInvitation();

    await expect.element(screen.getByLabelText("New password")).toBeVisible();
    expect(document.body.textContent).not.toContain("Google");
    expect(document.body.textContent).not.toContain(DIVIDER);
  });
});
