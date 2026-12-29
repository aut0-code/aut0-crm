import { QueryClient } from "@tanstack/react-query";
import {
  CoreAdminContext,
  memoryStore,
  TestMemoryRouter,
  type AuthProvider,
  type DataProvider,
} from "ra-core";
import type { ReactNode } from "react";
import { Route, Routes } from "react-router";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, type RenderResult } from "vitest-browser-react";

import { testI18nProvider } from "../providers/commons/i18nProvider";
import { config } from "../root/config";
import { LoginPage } from "./LoginPage";
import { StartPage } from "./StartPage";

const initialSupabaseUrl = config.supabaseUrl;
const initialGoogleSignInDomain = config.googleSignInDomain;

const renderLogin = (
  children: ReactNode,
  {
    login = async () => undefined,
    isInitialized = async () => true,
    initialEntry = "/login",
  }: {
    login?: AuthProvider["login"];
    isInitialized?: () => Promise<boolean>;
    initialEntry?: string;
  } = {},
) =>
  render(
    <TestMemoryRouter initialEntries={[initialEntry]}>
      <CoreAdminContext
        authProvider={{
          login,
          logout: async () => undefined,
          checkAuth: async () => undefined,
          checkError: async () => undefined,
          getPermissions: async () => undefined,
        }}
        dataProvider={{ isInitialized } as unknown as DataProvider}
        i18nProvider={testI18nProvider}
        queryClient={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
        store={memoryStore()}
      >
        <Routes>
          <Route path="/login" element={children} />
          <Route path="/sign-up" element={<p>Sign-up page</p>} />
          <Route path="/" element={<p>Dashboard page</p>} />
        </Routes>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );

const signInButton = (screen: RenderResult) =>
  screen.getByRole("button", { name: "Sign in", exact: true });

const googleButton = (screen: RenderResult) =>
  screen.getByRole("button", { name: "Sign in with Google" });

const submitCredentials = async (screen: RenderResult) => {
  await screen.getByLabelText(/^Email/).fill("avery@example.invalid");
  await screen.getByLabelText(/^Password/).fill("synthetic-password");
  await signInButton(screen).click();
};

afterEach(() => {
  config.supabaseUrl = initialSupabaseUrl;
  config.googleSignInDomain = initialGoogleSignInDomain;
  toast.dismiss();
});

describe("LoginPage", () => {
  it.each([
    {
      failure: "invalid_credentials",
      error: Object.assign(new Error("Invalid login credentials"), {
        code: "invalid_credentials",
      }),
    },
    {
      failure: "user_banned",
      error: Object.assign(new Error("User is banned"), {
        code: "user_banned",
      }),
    },
    { failure: "unknown", error: new Error("Unexpected backend failure") },
    { failure: "empty", error: undefined },
  ])(
    "shows one access alert and lets the user retry after a failure: $failure",
    async ({ error }) => {
      const screen = await renderLogin(<LoginPage />, {
        login: () => Promise.reject(error),
      });

      await submitCredentials(screen);

      const alert = screen.getByRole("alert");
      await expect
        .element(alert)
        .toHaveTextContent(
          "This account can't sign in. Check your email and password, or ask an administrator for an invitation.",
        );
      expect(alert.elements()).toHaveLength(1);
      expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(0);
      if (error) {
        expect(document.body.textContent).not.toContain(error.message);
      }
      await expect.element(screen.getByLabelText(/^Email/)).toBeEnabled();
      await expect.element(screen.getByLabelText(/^Password/)).toBeEnabled();
      await expect.element(signInButton(screen)).toBeEnabled();
    },
  );

  it("clears the alert while a retry is pending and opens the dashboard once it succeeds", async () => {
    let resolveRetry = () => {};
    const retry = new Promise<void>((resolve) => {
      resolveRetry = resolve;
    });
    const login = vi
      .fn<AuthProvider["login"]>()
      .mockRejectedValueOnce(new Error("Invalid login credentials"))
      .mockRejectedValueOnce(new Error("Invalid login credentials"))
      .mockReturnValueOnce(retry);
    const screen = await renderLogin(<LoginPage />, { login });
    const alert = screen.getByRole("alert");

    await submitCredentials(screen);
    await expect.element(alert).toBeVisible();
    await signInButton(screen).click();
    await expect.poll(() => login.mock.calls.length).toBe(2);
    await expect.element(alert).toBeVisible();
    expect(alert.elements()).toHaveLength(1);

    await signInButton(screen).click();
    await expect.element(alert).not.toBeInTheDocument();
    await expect.element(signInButton(screen)).toBeDisabled();

    resolveRetry();
    await expect.element(screen.getByText("Dashboard page")).toBeVisible();
  });

  it("still confirms a password recovery email without an access alert", async () => {
    const screen = await renderLogin(<LoginPage />, {
      initialEntry: "/login?passwordRecoveryEmailSent=1",
    });

    await expect
      .element(screen.getByText(/you should receive a password recovery email/))
      .toBeVisible();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });

  it("hides the Google button when Google sign-in is not configured", async () => {
    const screen = await renderLogin(<LoginPage />);

    await expect.element(signInButton(screen)).toBeVisible();
    await expect.element(googleButton(screen)).not.toBeInTheDocument();
  });

  describe("with Google sign-in enabled", () => {
    beforeEach(() => {
      config.googleSignInDomain = "aut0.io";
    });

    it("starts Google sign-in for the configured domain and stays on the login page", async () => {
      const login = vi.fn<AuthProvider["login"]>(async () => undefined);
      const screen = await renderLogin(<LoginPage />, { login });

      await googleButton(screen).click();

      await expect.element(googleButton(screen)).toBeDisabled();
      expect(login).toHaveBeenCalledExactlyOnceWith({
        googleDomain: "aut0.io",
      });
      await expect.element(signInButton(screen)).toBeVisible();
    });

    it("keeps email sign-in working when Google sign-in is enabled", async () => {
      const login = vi.fn<AuthProvider["login"]>(async () => undefined);
      const screen = await renderLogin(<LoginPage />, { login });

      await submitCredentials(screen);

      await expect.element(screen.getByText("Dashboard page")).toBeVisible();
      expect(login).toHaveBeenCalledExactlyOnceWith({
        email: "avery@example.invalid",
        password: "synthetic-password",
      });
    });
  });
});

describe("StartPage", () => {
  describe.each([
    { mode: "hosted", supabaseUrl: "https://abc.supabase.co" },
    { mode: "malformed", supabaseUrl: "abc.supabase.co" },
  ])("with a $mode Supabase URL", ({ supabaseUrl }) => {
    beforeEach(() => {
      config.supabaseUrl = supabaseUrl;
    });

    it("shows the login form without checking whether the CRM is initialized", async () => {
      const isInitialized = vi.fn(async () => false);

      const screen = await renderLogin(<StartPage />, { isInitialized });

      await expect.element(signInButton(screen)).toBeVisible();
      await expect
        .element(screen.getByText("Sign-up page"))
        .not.toBeInTheDocument();
      expect(isInitialized).not.toHaveBeenCalled();
    });
  });

  describe.each([
    { host: "loopback IP", supabaseUrl: "http://127.0.0.1:54341" },
    { host: "absolute localhost", supabaseUrl: "http://localhost.:54341" },
  ])("with the $host as Supabase URL", ({ supabaseUrl }) => {
    beforeEach(() => {
      config.supabaseUrl = supabaseUrl;
    });

    it("opens the first-run sign-up when the CRM is not initialized", async () => {
      const screen = await renderLogin(<StartPage />, {
        isInitialized: async () => false,
      });

      await expect.element(screen.getByText("Sign-up page")).toBeVisible();
    });

    it.each([
      { state: "is initialized", isInitialized: async () => true },
      {
        state: "cannot be checked",
        isInitialized: () => Promise.reject(new Error("Network failure")),
      },
    ])(
      "shows the login form when the CRM $state",
      async ({ isInitialized }) => {
        const screen = await renderLogin(<StartPage />, { isInitialized });

        await expect.element(signInButton(screen)).toBeVisible();
      },
    );
  });
});
