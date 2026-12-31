import { memoryStore, type AuthProvider } from "ra-core";
import { toast } from "sonner";
import { page } from "vitest/browser";
import { render, type RenderResult } from "vitest-browser-react";

import {
  buildCompany,
  buildContact,
  createCrmDb,
  createTestAuthProvider,
} from "@/test/StoryWrapper";
import { testI18nProvider } from "../providers/commons/i18nProvider";
import { createDataProvider } from "../providers/fakerest";
import { CRM } from "../root/CRM";

const createSessionAuthProvider = ({
  isSignedIn,
}: {
  isSignedIn: boolean;
}): AuthProvider => {
  let hasSession = isSignedIn;
  let hasRejectedLogin = false;
  return {
    ...createTestAuthProvider(),
    getIdentity: async () => ({ id: 0, fullName: "Jane Doe" }),
    checkAuth: async () => {
      if (!hasSession) throw new Error("Not authenticated");
    },
    login: async () => {
      if (!hasRejectedLogin) {
        hasRejectedLogin = true;
        throw new Error("Invalid login credentials");
      }
      hasSession = true;
    },
    logout: async () => {
      hasSession = false;
    },
  };
};

const openCrm = (path: string, { isSignedIn = true } = {}) => {
  window.location.hash = path;
  const db = createCrmDb({
    companies: [buildCompany()],
    contacts: [buildContact({ company_id: 1 })],
  });
  return render(
    <CRM
      authProvider={createSessionAuthProvider({ isSignedIn })}
      dataProvider={createDataProvider({ db, silent: true })}
      i18nProvider={testI18nProvider}
      dashboard={() => <p>Dashboard page</p>}
      store={memoryStore()}
      disableTelemetry
    />,
  );
};

const expectPath = (path: string) =>
  expect.poll(() => window.location.hash).toBe(`#${path}`);

const failSignInThenRetry = async (screen: RenderResult) => {
  const signIn = screen.getByRole("button", { name: "Sign in" });
  await expectPath("/login");
  await screen.getByLabelText(/^Email/).fill("avery@example.invalid");
  await screen.getByLabelText(/^Password/).fill("synthetic-password");
  await signIn.click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await signIn.click();
};

describe("page opened by a sign-in retry", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    window.location.hash = "";
    toast.dismiss();
  });

  it("is the dashboard after logging out from the mobile settings", async () => {
    await page.viewport(390, 844);
    const screen = await openCrm("/settings");

    await screen.getByRole("button", { name: "Log out" }).click();
    await failSignInThenRetry(screen);

    await expect.element(screen.getByText("Dashboard page")).toBeVisible();
    await expectPath("/");
  });

  it("is the dashboard after logging out from the desktop user menu", async () => {
    await page.viewport(1280, 800);
    const screen = await openCrm("/profile");

    await screen.getByRole("button", { name: /^Jane Doe/ }).click();
    await screen.getByRole("menuitem", { name: "Log out" }).click();
    await failSignInThenRetry(screen);

    await expect.element(screen.getByText("Dashboard page")).toBeVisible();
    await expectPath("/");
  });

  it.each([
    { path: "/contacts", content: "Ada Lovelace" },
    { path: "/contacts/1/show", content: "Background info" },
    { path: "/companies/1/show", content: "Activity" },
  ])(
    "is the dashboard after logging out from $path on desktop",
    async ({ path, content }) => {
      await page.viewport(1280, 800);
      const screen = await openCrm(path);
      await expect
        .element(screen.getByRole("main").getByText(content).first())
        .toBeVisible();

      await screen.getByRole("button", { name: /^Jane Doe/ }).click();
      await screen.getByRole("menuitem", { name: "Log out" }).click();
      await failSignInThenRetry(screen);

      await expectPath("/");
      await expect.element(screen.getByText("Dashboard page")).toBeVisible();
    },
  );

  it.each([
    { size: "mobile", width: 390, height: 844 },
    { size: "desktop", width: 1280, height: 800 },
  ])(
    "is the protected page a signed-out visitor asked for on $size",
    async ({ width, height }) => {
      await page.viewport(width, height);
      const screen = await openCrm("/settings", { isSignedIn: false });

      await failSignInThenRetry(screen);

      await expectPath("/settings");
    },
  );
});
