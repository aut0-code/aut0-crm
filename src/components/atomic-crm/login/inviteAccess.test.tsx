import { HttpError, localStorageStore, type DataProvider } from "ra-core";
import { toast } from "sonner";
import { page } from "vitest/browser";
import { cleanup, render, type RenderResult } from "vitest-browser-react";

import {
  createFakeSupabaseServer,
  FAKE_PASSWORD,
} from "@/test/fakeSupabaseServer";
import {
  buildCompany,
  buildContact,
  buildSale,
  createCrmDb,
} from "@/test/StoryWrapper";
import { testI18nProvider } from "../providers/commons/i18nProvider";
import { createDataProvider } from "../providers/fakerest";
import { getAuthProvider } from "../providers/supabase/authProvider";
import { CRM } from "../root/CRM";
import type { ContactNote } from "../types";

vi.mock("../root/config", () => ({
  config: {
    supabaseUrl: "http://127.0.0.1:54341",
    supabasePublishableKey: "synthetic-key",
  },
}));

const CURRENT_SALE_KEY = "RaStore.auth.current_sale";
const OFFLINE_CACHE_KEY = "REACT_QUERY_OFFLINE_CACHE";
const SAVE_INTERVAL = 1000;
const ACCESS_DENIED =
  "This account can't sign in. Check your email and password, or ask an administrator for an invitation.";

const invited = {
  id: 1,
  user_id: "user-invited",
  first_name: "Iris",
  last_name: "Invited",
  email: "invited@example.invalid",
  avatar: undefined,
};
const teammate = {
  id: 2,
  user_id: "user-teammate",
  first_name: "Bram",
  last_name: "Teammate",
  email: "teammate@example.invalid",
  avatar: undefined,
};
const revoked = {
  id: 3,
  user_id: "user-revoked",
  first_name: "Remy",
  last_name: "Revoked",
  email: "revoked@example.invalid",
};
const unknown = { email: "unknown@example.invalid" };

const ACCESS_REMOVED_PATH = "/login?reason=access_removed";
const RECORD_PATH = "/contacts/1/show";
const NOTE = "Private invite-access note";
const PRIVATE_TEXTS = ["Prospect", NOTE, "Invite Access Clinic", "Iris"];

const MOBILE = { size: "mobile", width: 390, height: 844 };
const DESKTOP = { size: "desktop", width: 1280, height: 800 };

const createDb = () =>
  createCrmDb({
    sales: [buildSale(invited), buildSale(teammate)],
    companies: [buildCompany({ name: "Invite Access Clinic" })],
    contacts: [
      buildContact({
        first_name: "Jordan",
        last_name: "Prospect",
        company_id: 1,
        company_name: "Invite Access Clinic",
        sales_id: invited.id,
      }),
    ],
    contact_notes: [
      {
        id: 1,
        contact_id: 1,
        text: NOTE,
        date: "2025-01-01T09:00:00.000Z",
        sales_id: invited.id,
        status: "cold",
      } as ContactNote,
    ],
  });

let server: ReturnType<typeof createFakeSupabaseServer>;

const requireSession = <T extends DataProvider>(dataProvider: T): T =>
  new Proxy(dataProvider, {
    get: (target, method) => {
      const call: unknown = Reflect.get(target, method);
      const isAnonReadable = method === "isInitialized";
      if (typeof call !== "function" || isAnonReadable) return call;
      return async (...args: unknown[]) => {
        if (getSessionKey() == null) {
          throw new HttpError("permission denied for table", 401);
        }
        return call.apply(target, args);
      };
    },
  });

const openApp = (path: string) => {
  window.location.hash = path;
  return render(
    <CRM
      authProvider={getAuthProvider()}
      dataProvider={requireSession(
        createDataProvider({ db: createDb(), silent: true }),
      )}
      i18nProvider={testI18nProvider}
      store={localStorageStore()}
      disableTelemetry
    />,
  );
};

const waitForPendingSave = () =>
  new Promise((resolve) => setTimeout(resolve, SAVE_INTERVAL + 100));

// Unlike a real reload, unmounting leaves the last throttled save running.
const reloadApp = async (screen: RenderResult, path = RECORD_PATH) => {
  await screen.unmount();
  await waitForPendingSave();
  return openApp(path);
};

const signIn = async (screen: RenderResult, { email }: { email: string }) => {
  await screen.getByLabelText(/^Email/).fill(email);
  await screen.getByLabelText(/^Password/).fill(FAKE_PASSWORD);
  await screen.getByRole("button", { name: "Sign in" }).click();
};

const openRecordAsInvited = async () => {
  const screen = await openApp(RECORD_PATH);
  await signIn(screen, invited);
  await expectRecord(screen);
  return screen;
};

const findPrivateTexts = (content: string) =>
  PRIVATE_TEXTS.filter((text) => content.includes(text));

const readOfflineCache = () => localStorage.getItem(OFFLINE_CACHE_KEY) ?? "";

const expectPath = (path: string) =>
  expect.poll(() => window.location.hash).toBe(`#${path}`);

const expectRecord = async (screen: RenderResult) => {
  await expect.element(screen.getByText(NOTE)).toBeVisible();
  await expectPath(RECORD_PATH);
};

const expectSignedOut = async (screen: RenderResult, path = "/login") => {
  await expectPath(path);
  await expect
    .element(screen.getByRole("button", { name: "Sign in" }))
    .toBeEnabled();
  expect(findPrivateTexts(document.body.innerText)).toEqual([]);
  expect(findPrivateTexts(readOfflineCache())).toEqual([]);
};

const expectRecordSavedForOfflineUse = () =>
  expect
    .poll(() => findPrivateTexts(readOfflineCache()))
    .toEqual(expect.arrayContaining(["Prospect", NOTE]));

/** Collects the private texts that reach the screen, even for one frame. */
const watchForPrivateTexts = () => {
  const seen = new Set<string>();
  const observer = new MutationObserver(() => {
    findPrivateTexts(document.body.innerText).forEach((text) => seen.add(text));
  });
  observer.observe(document.body, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  return () => {
    observer.disconnect();
    return [...seen];
  };
};

const getSessionKey = () =>
  Object.keys(localStorage).find((key) => /^sb-.*-auth-token$/.test(key));

const expireSession = () => {
  const key = getSessionKey()!;
  const session = JSON.parse(localStorage.getItem(key)!);
  localStorage.setItem(key, JSON.stringify({ ...session, expires_at: 1 }));
};

const openIdentity = async (
  screen: RenderResult,
  { first_name, email }: { first_name: string; email: string },
) => {
  if (window.innerWidth === MOBILE.width) {
    window.location.hash = "/settings";
    await expect.element(screen.getByText(email)).toBeVisible();
    return screen.getByRole("main");
  }
  await screen
    .getByRole("button", { name: new RegExp(`^${first_name} `) })
    .click();
  return screen.getByRole("menu");
};

const logOut = async (screen: RenderResult, member: typeof invited) => {
  await openIdentity(screen, member);
  const role = window.innerWidth === MOBILE.width ? "button" : "menuitem";
  await screen.getByRole(role, { name: /^Log ?out$/i }).click();
};

const readCachedUserId = () =>
  JSON.parse(localStorage.getItem(CURRENT_SALE_KEY) ?? "null")?.user_id;

const revokeInvited = () => server.revoke(invited);

describe("invite access", () => {
  const vitestSearch = window.location.search;

  beforeEach(() => {
    server = createFakeSupabaseServer([invited, teammate, revoked]);
    server.revoke(revoked);
    vi.stubGlobal("fetch", server.fetch);
  });

  afterEach(async () => {
    await cleanup();
    await waitForPendingSave();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.history.replaceState(null, "", `${vitestSearch}#`);
    toast.dismiss();
  });

  it.each([DESKTOP, MOBILE])(
    "opens a deep-linked record for the invited user only on $size",
    async ({ width, height }) => {
      await page.viewport(width, height);
      const screen = await openApp(RECORD_PATH);
      await expectSignedOut(screen);

      for (const denied of [revoked, unknown]) {
        await signIn(screen, denied);
        await expect
          .element(screen.getByRole("alert"))
          .toHaveTextContent(ACCESS_DENIED);
        await expectSignedOut(screen);
      }

      await signIn(screen, invited);
      await expectRecord(screen);
    },
  );

  it.each([
    {
      ...DESKTOP,
      reason: "expired",
      endSession: expireSession,
      path: "/login",
    },
    { ...MOBILE, reason: "expired", endSession: expireSession, path: "/login" },
    {
      ...DESKTOP,
      reason: "revoked",
      endSession: revokeInvited,
      path: ACCESS_REMOVED_PATH,
    },
    {
      ...MOBILE,
      reason: "revoked",
      endSession: revokeInvited,
      path: ACCESS_REMOVED_PATH,
    },
  ])(
    "never shows the record when a session is $reason and the server is slow on $size",
    async ({ width, height, endSession, path }) => {
      await page.viewport(width, height);
      const screen = await openRecordAsInvited();
      if (width === MOBILE.width) await expectRecordSavedForOfflineUse();
      endSession();

      const releaseReplies = server.holdReplies();
      await screen.unmount();
      const stopWatching = watchForPrivateTexts();
      const reloaded = await reloadApp(screen);
      await waitForPendingSave();
      releaseReplies();
      await expectPath(path);

      expect(stopWatching()).toEqual([]);
      await expectSignedOut(reloaded, path);
    },
  );

  it.each([DESKTOP, MOBILE])(
    "opens the home page as the next user after a logout on $size",
    async ({ width, height }) => {
      await page.viewport(width, height);
      const screen = await openRecordAsInvited();
      await logOut(screen, invited);
      await expectSignedOut(screen);
      expect(getSessionKey()).toBeUndefined();
      expect(readCachedUserId()).toBeUndefined();

      await signIn(screen, teammate);

      await expect.element(screen.getByText("Latest activity")).toBeVisible();
      await expectPath("/");
      const identity = await openIdentity(screen, teammate);
      await expect.element(identity).toMatchTextContent("Bram");
      await expect.element(identity).toMatchTextContent("Teammate");
      await expect.element(identity).not.toMatchTextContent(/Iris|Invited/);
      expect(readCachedUserId()).toBe(teammate.user_id);
      expect(document.querySelector("[data-sonner-toast]")).toBeNull();
    },
  );

  it("drops the records saved for offline use as soon as the user logs out", async () => {
    await page.viewport(MOBILE.width, MOBILE.height);
    const screen = await openRecordAsInvited();
    await expectRecordSavedForOfflineUse();
    window.location.hash = "/settings";
    const savedContents: string[] = [];
    const logOut = screen.getByRole("button", { name: "Log out" });
    await expect.element(logOut).toBeVisible();
    const releaseReplies = server.holdReplies();

    await logOut.click();
    const sampling = setInterval(
      () => savedContents.push(readOfflineCache()),
      20,
    );
    await waitForPendingSave();
    releaseReplies();
    await expectSignedOut(screen);
    await waitForPendingSave();
    clearInterval(sampling);

    expect(findPrivateTexts(savedContents.join())).toEqual([]);
    await expectSignedOut(await reloadApp(screen));
  });

  it.each([
    {
      name: "signs in over an expired session",
      getPath: () => "/login",
      startSession: (screen: RenderResult) => signIn(screen, teammate),
    },
    {
      name: "accepts an invitation",
      getPath: () => server.createInvitationLink(teammate),
      startSession: async (screen: RenderResult) => {
        for (const label of ["New password", "Confirm password"]) {
          await screen.getByLabelText(label).fill(FAKE_PASSWORD);
        }
        await screen
          .getByRole("button", { name: "Save password and continue" })
          .click();
      },
    },
  ])(
    "shows only the new account after another user $name on the same phone",
    async ({ getPath, startSession }) => {
      await page.viewport(MOBILE.width, MOBILE.height);
      const screen = await openRecordAsInvited();
      window.location.hash = "/settings";
      await expect.element(screen.getByText("Iris")).toBeVisible();
      await expect
        .poll(() => findPrivateTexts(readOfflineCache()))
        .toContain("Iris");
      expireSession();
      const reloaded = await reloadApp(screen, getPath());

      const stopWatching = watchForPrivateTexts();
      await startSession(reloaded);
      await expect.element(reloaded.getByText("Latest activity")).toBeVisible();
      await expectPath("/");
      window.location.hash = "/settings";

      await expect.element(reloaded.getByText("Bram")).toBeVisible();
      expect(stopWatching()).not.toContain("Iris");
    },
  );

  it("still opens a saved record when a signed-in user reloads offline", async () => {
    await page.viewport(MOBILE.width, MOBILE.height);
    const screen = await openRecordAsInvited();
    await expectRecordSavedForOfflineUse();
    server.goOffline();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);

    const reloaded = await reloadApp(screen);

    await expectRecord(reloaded);
  });
});
