import type { I18nProvider } from "ra-core";
import { memoryStore } from "ra-core";
import { toast } from "sonner";
import { cleanup, render, type RenderResult } from "vitest-browser-react";

import {
  createFakeSupabaseServer,
  FAKE_PASSWORD,
} from "@/test/fakeSupabaseServer";
import { buildSale, createCrmDb } from "@/test/StoryWrapper";
import callbackPage from "../../../../public/auth-callback.html?raw";
import recoveryEmail from "../../../../supabase/templates/recovery.html?raw";
import {
  i18nProvider,
  testI18nProvider,
} from "../providers/commons/i18nProvider";
import { createDataProvider } from "../providers/fakerest";
import { getAuthProvider } from "../providers/supabase/authProvider";
import { CRM } from "../root/CRM";

vi.mock("../root/config", () => ({
  config: {
    supabaseUrl: "http://127.0.0.1:54341",
    supabasePublishableKey: "synthetic-key",
    googleSignInDomain: "aut0.io",
  },
}));

const EXPIRED = "This link no longer works";
const PAST_TOKEN_LIFETIME_MS = 3_610_000;
const OTHER_ADDRESS = "someone.else@aut0.io";

const invitee = {
  id: 1,
  user_id: "user-invitee",
  first_name: "Ivy",
  last_name: "Invitee",
  email: "ivy.invitee@aut0.io",
  avatar: undefined,
};
const outsider = {
  ...invitee,
  id: 2,
  user_id: "user-outsider",
  email: "outsider@team.aut0.io",
};
const members = [invitee, outsider];

let server: ReturnType<typeof createFakeSupabaseServer>;

const followCallback = (fragment: string, search = "") => {
  const script = callbackPage.match(/<script>([\s\S]*)<\/script>/)![1];
  let target = "";
  const location = {
    hash: `#${fragment}`,
    search,
    replace: (url: string) => {
      target = url;
    },
  };
  new Function("window", script)({ location });
  return target.replace("./#", "");
};

/** Supabase Auth keeps the query of the address that the email asks for. */
const followRecoveryEmail = (fragment: string) => {
  const [, page] = recoveryEmail.match(/{{ \.ConfirmationURL }}([^"]*)"/)!;
  return followCallback(fragment, new URL(page, window.origin).search);
};

const EXPIRED_LINK_ERROR =
  "error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid&sb=";

const toFragment = (link: string) => link.slice(link.indexOf("?") + 1);

const openApp = (path: string, i18n: I18nProvider = testI18nProvider) => {
  window.location.hash = path;
  return render(
    <CRM
      authProvider={getAuthProvider()}
      dataProvider={createDataProvider({
        db: createCrmDb({ sales: members.map((member) => buildSale(member)) }),
        silent: true,
      })}
      i18nProvider={i18n}
      store={memoryStore()}
      disableTelemetry
    />,
  );
};

const savePassword = async (screen: RenderResult, button: string) => {
  await screen.getByLabelText("New password").fill(FAKE_PASSWORD);
  await screen.getByLabelText("Confirm password").fill(FAKE_PASSWORD);
  await screen.getByRole("button", { name: button }).click();
};

const saveInvitation = (screen: RenderResult) =>
  savePassword(screen, "Save password and continue");

const expectToday = async (screen: RenderResult) => {
  await expect
    .element(screen.getByRole("heading", { name: "Today", level: 1 }))
    .toBeVisible();
  await expect.poll(() => window.location.hash).toBe("#/");
};

const expectDeadLink = async (screen: RenderResult) => {
  await expect
    .element(screen.getByRole("heading", { name: EXPIRED }))
    .toBeVisible();
  await expect
    .element(screen.getByLabelText("New password"))
    .not.toBeInTheDocument();
};

const expectExpired = async (screen: RenderResult) => {
  await expectDeadLink(screen);
  await expect
    .element(screen.getByText("Invitation links expire and can be used once."))
    .toBeVisible();
  await screen.getByRole("link", { name: "Go to sign in" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Sign in", exact: true }))
    .toBeVisible();
};

const expectExpiredRecovery = async (screen: RenderResult) => {
  await expectDeadLink(screen);
  expect(document.body.textContent).toContain(
    "Password reset links expire and can be used once.",
  );
  expect(document.body.textContent).not.toMatch(/invitation/i);
};

const letAccessTokenExpire = () => {
  const now = Date.now.bind(Date);
  vi.spyOn(Date, "now").mockImplementation(
    () => now() + PAST_TOKEN_LIFETIME_MS,
  );
};

describe("invitation and recovery links", () => {
  const vitestSearch = window.location.search;

  beforeEach(() => {
    server = createFakeSupabaseServer(members);
    vi.stubGlobal("fetch", server.fetch);
  });

  afterEach(async () => {
    await cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, "", `${vitestSearch}#`);
    toast.dismiss();
  });

  it("shows who the server says is invited, hides the tokens and opens Today", async () => {
    const link = `${toFragment(server.createInvitationLink(invitee))}&email=${OTHER_ADDRESS}`;

    const screen = await openApp(followCallback(link));

    await expect
      .element(screen.getByRole("heading", { name: "Join aut0 CRM" }))
      .toBeVisible();
    await expect.element(screen.getByText("Ivy Invitee")).toBeVisible();
    await expect.element(screen.getByText(invitee.email)).toBeVisible();
    expect(document.body.textContent).not.toContain(OTHER_ADDRESS);
    expect(window.location.hash).toBe("#/set-password");

    await saveInvitation(screen);

    await expectToday(screen);
  });

  it.each([
    {
      reason: "Supabase Auth refuses it as expired or used",
      getPath: () => followCallback(EXPIRED_LINK_ERROR),
    },
    { reason: "it has no tokens", getPath: () => followCallback("") },
    {
      reason: "its token has expired",
      getPath: () => server.createExpiredInvitationLink(invitee),
    },
    {
      reason: "the member was disabled",
      getPath: () => {
        server.revoke(invitee);
        return server.createInvitationLink(invitee);
      },
    },
    {
      reason: "the member was disabled and its token has expired",
      getPath: () => {
        server.revoke(invitee);
        server.allowRefresh(invitee);
        return server.createExpiredInvitationLink(invitee);
      },
    },
  ])(
    "explains that a link no longer works when $reason",
    async ({ getPath }) => {
      const screen = await openApp(getPath());

      await expectExpired(screen);
    },
  );

  it("explains that the link no longer works when it expires before the save", async () => {
    const screen = await openApp(server.createInvitationLink(invitee));
    await expect.element(screen.getByText("Ivy Invitee")).toBeVisible();
    server.revokeTokens();

    await saveInvitation(screen);

    await expectExpired(screen);
  });

  it("forgets an open invitation once a dead link is opened in the same tab", async () => {
    const screen = await openApp(server.createInvitationLink(invitee));
    await expect.element(screen.getByText("Ivy Invitee")).toBeVisible();
    await screen.unmount();

    const reopened = await openApp(followCallback("error=access_denied"));

    await expectExpired(reopened);
  });

  it("keeps the invitation usable after a reload in the same tab", async () => {
    const screen = await openApp(server.createInvitationLink(invitee));
    await expect.element(screen.getByText("Ivy Invitee")).toBeVisible();
    await screen.unmount();

    const reloaded = await openApp("/set-password");
    await saveInvitation(reloaded);

    await expectToday(reloaded);
  });

  it.each([
    {
      type: "invitation",
      createLink: () => server.createInvitationLink(invitee),
      heading: "Join aut0 CRM",
      button: "Save password and continue",
    },
    {
      type: "recovery",
      createLink: () => server.createRecoveryLink(invitee),
      heading: "Choose your password",
      button: "Save",
    },
  ])(
    "keeps the $type usable after reloads once its access token expired",
    async ({ createLink, heading, button }) => {
      server.allowRefresh(invitee);
      const screen = await openApp(createLink());
      const title = { name: heading };
      await expect.element(screen.getByRole("heading", title)).toBeVisible();
      await screen.unmount();
      letAccessTokenExpire();

      const reloaded = await openApp("/set-password");
      await expect.element(reloaded.getByRole("heading", title)).toBeVisible();
      await reloaded.unmount();
      const reloadedAgain = await openApp("/set-password");
      await savePassword(reloadedAgain, button);

      await expectToday(reloadedAgain);
    },
  );

  it("offers a retry while the server cannot be reached", async () => {
    server.goOffline();
    const screen = await openApp(server.createInvitationLink(invitee));
    await expect
      .element(screen.getByRole("alert"))
      .toMatchTextContent("The link could not be opened.");

    server.goOnline();
    await screen.getByRole("button", { name: "Retry" }).click();

    await expect.element(screen.getByText("Ivy Invitee")).toBeVisible();
  });

  it("says why a password is refused and accepts another try", async () => {
    const reason = "Password should be at least 12 characters.";
    server.refusePasswords(reason);
    const screen = await openApp(server.createInvitationLink(invitee));
    await saveInvitation(screen);
    await expect.element(screen.getByRole("alert")).toHaveTextContent(reason);

    server.refusePasswords();
    await saveInvitation(screen);

    await expectToday(screen);
  });

  it("tells an address outside the Google domain to use a password", async () => {
    const screen = await openApp(server.createInvitationLink(outsider));

    await expect
      .element(screen.getByText("Google sign-in is only for aut0.io accounts."))
      .toBeVisible();
    await saveInvitation(screen);

    await expectToday(screen);
  });

  it("offers a new reset link when Supabase Auth refuses an expired one", async () => {
    const screen = await openApp(followRecoveryEmail(EXPIRED_LINK_ERROR));

    await expectExpiredRecovery(screen);
    expect(window.location.hash).toBe("#/set-password");
    await screen.getByRole("link", { name: "Request a new link" }).click();
    await expect
      .element(screen.getByRole("button", { name: "Reset Password" }))
      .toBeVisible();
  });

  it("shows the invitation text when an expired invitation follows an expired reset", async () => {
    const reset = await openApp(followRecoveryEmail(EXPIRED_LINK_ERROR));
    await expectExpiredRecovery(reset);
    await reset.unmount();

    const invitation = await openApp(followCallback(EXPIRED_LINK_ERROR));

    await expectExpired(invitation);
  });

  it("recovers a password without a Google button or an invitation", async () => {
    const screen = await openApp(
      followRecoveryEmail(toFragment(server.createRecoveryLink(invitee))),
    );
    await expect
      .element(screen.getByRole("heading", { name: "Choose your password" }))
      .toBeVisible();
    expect(document.body.textContent).not.toMatch(/Google|Join|Ivy/);
    expect(window.location.hash).toBe("#/set-password");

    await savePassword(screen, "Save");

    await expectToday(screen);
  });

  it("sends the member to a new password reset when recovery dies before the save", async () => {
    const screen = await openApp(server.createRecoveryLink(invitee));
    await expect
      .element(screen.getByRole("heading", { name: "Choose your password" }))
      .toBeVisible();
    server.revokeTokens();

    await savePassword(screen, "Save");

    await expectExpiredRecovery(screen);
    await screen.unmount();
    const reloaded = await openApp("/set-password");
    await expectExpiredRecovery(reloaded);
    await reloaded.getByRole("link", { name: "Request a new link" }).click();
    await expect
      .element(reloaded.getByRole("button", { name: "Reset Password" }))
      .toBeVisible();
  });

  it("sends the member to a new password reset when recovery can no longer refresh", async () => {
    const screen = await openApp(server.createRecoveryLink(invitee));
    await expect
      .element(screen.getByRole("heading", { name: "Choose your password" }))
      .toBeVisible();
    await screen.unmount();
    letAccessTokenExpire();

    const reloaded = await openApp("/set-password");

    await expectExpiredRecovery(reloaded);
  });

  it("explains a dead link in French", async () => {
    const locale = i18nProvider.getLocale();
    onTestFinished(async () => {
      await i18nProvider.changeLocale(locale);
    });
    await i18nProvider.changeLocale("fr");

    const screen = await openApp("/set-password", i18nProvider);

    await expect
      .element(
        screen.getByRole("heading", { name: "Ce lien ne fonctionne plus" }),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Aller à la connexion" }))
      .toBeVisible();
  });
});

describe("the callback page", () => {
  it("still hands other sign-ins to the app's callback route", () => {
    expect(followCallback("access_token=a&refresh_token=r&type=signup")).toBe(
      "/auth-callback?access_token=a&refresh_token=r&type=signup",
    );
  });
});
