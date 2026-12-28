import { beforeEach, describe, expect, it, vi } from "vitest";

import { getAuthProvider, isHostedSupabase } from "./authProvider";

const IS_INITIALIZED_KEY = "RaStore.auth.is_initialized";
const CURRENT_SALE_KEY = "RaStore.auth.current_sale";
const LOOPBACK_URL = "http://127.0.0.1:54341";
const HOSTED_URL = "https://abc.supabase.co";

const { signOut, getSession, getUser, selectInitState, fetchSale, config } =
  vi.hoisted(() => ({
    signOut: vi.fn(),
    getSession: vi.fn(),
    getUser: vi.fn(),
    selectInitState: vi.fn(),
    fetchSale: vi.fn(),
    config: { supabaseUrl: "" },
  }));

vi.mock("../../root/config", () => ({ config }));

vi.mock("./supabase", () => ({
  getSupabaseClient: () => ({
    auth: { signOut, getSession, getUser },
    from: (table: string) => ({
      select: (columns: string) =>
        table === "init_state"
          ? selectInitState()
          : {
              match: (filter: { user_id: string }) => ({
                maybeSingle: () => fetchSale(filter.user_id, columns),
              }),
            },
    }),
  }),
}));

const buildSale = (overrides = {}) => ({
  id: 1,
  first_name: "Avery",
  last_name: "Test",
  avatar: null,
  administrator: false,
  disabled: false,
  user_id: "user-a",
  ...overrides,
});

const signInAs = (userId: string) => {
  const user = { id: userId };
  getSession.mockResolvedValue({ data: { session: { user } }, error: null });
  getUser.mockResolvedValue({ data: { user }, error: null });
};

const respondWithSale = (sale: object | null) =>
  fetchSale.mockResolvedValue({ data: sale, error: null, status: 200 });

const respondWithError = (status: number) =>
  fetchSale.mockResolvedValue({
    data: null,
    error: { message: "Request failed" },
    status,
  });

const cacheSale = (sale: object) =>
  localStorage.setItem(CURRENT_SALE_KEY, JSON.stringify(sale));

const readCachedSale = () =>
  JSON.parse(localStorage.getItem(CURRENT_SALE_KEY) ?? "null");

const listContacts = { action: "list", resource: "contacts" };

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.removeItem(IS_INITIALIZED_KEY);
  localStorage.removeItem(CURRENT_SALE_KEY);
  config.supabaseUrl = LOOPBACK_URL;
  signOut.mockResolvedValue({ error: null });
  selectInitState.mockResolvedValue({ data: [{ is_initialized: 1 }] });
  signInAs("user-a");
  respondWithSale(buildSale());
});

describe("Supabase session isolation", () => {
  it("logs out only the browser session and clears the identity cache", async () => {
    localStorage.setItem(IS_INITIALIZED_KEY, "true");
    cacheSale(buildSale());

    await getAuthProvider().logout({});

    expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
    expect(localStorage.getItem(IS_INITIALIZED_KEY)).toBeNull();
    expect(readCachedSale()).toBeNull();
  });

  it("propagates logout errors", async () => {
    const error = new Error("Sign-out failed");
    signOut.mockResolvedValue({ error });

    await expect(getAuthProvider().logout({})).rejects.toBe(error);
    expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
  });

  it.each([
    { name: "loopback", url: LOOPBACK_URL, redirectTo: "/sign-up" },
    { name: "hosted", url: HOSTED_URL, redirectTo: "/login" },
  ])(
    "preserves other sessions when redirecting an uninitialized $name CRM to $redirectTo",
    async ({ url, redirectTo }) => {
      config.supabaseUrl = url;
      selectInitState.mockResolvedValue({ data: [{ is_initialized: 0 }] });

      await expect(getAuthProvider().checkAuth({})).rejects.toEqual({
        redirectTo,
        message: false,
      });

      expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
    },
  );
});

describe("Supabase session membership", () => {
  it("accepts an active member and refreshes the cached sale", async () => {
    cacheSale(buildSale({ administrator: true }));

    await expect(getAuthProvider().checkAuth({})).resolves.toBeUndefined();

    expect(signOut).not.toHaveBeenCalled();
    expect(readCachedSale()).toEqual(buildSale());
  });

  it.each([
    { name: "missing", sale: null },
    { name: "disabled", sale: buildSale({ disabled: true }) },
  ])("ends the local session when the sales row is $name", async ({ sale }) => {
    cacheSale(buildSale());
    respondWithSale(sale);

    await expect(getAuthProvider().checkAuth({})).rejects.toEqual({
      redirectTo: "/login",
      message: "crm.auth.access_removed",
    });

    expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
    expect(readCachedSale()).toBeNull();
  });

  it("fails closed when the server rejects the membership query", async () => {
    cacheSale(buildSale());
    respondWithError(500);

    await expect(getAuthProvider().checkAuth({})).rejects.toEqual({
      redirectTo: "/login",
    });

    expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
    expect(readCachedSale()).toBeNull();
  });

  it("keeps a verified member signed in while the server is unreachable", async () => {
    cacheSale(buildSale());
    respondWithError(0);

    await expect(getAuthProvider().checkAuth({})).resolves.toBeUndefined();

    expect(signOut).not.toHaveBeenCalled();
    expect(readCachedSale()).toEqual(buildSale());
  });

  it("fails closed when the server is unreachable and the cached sale belongs to another user", async () => {
    cacheSale(buildSale({ user_id: "user-b" }));
    respondWithError(0);

    await expect(getAuthProvider().checkAuth({})).rejects.toEqual({
      redirectTo: "/login",
    });

    expect(readCachedSale()).toBeNull();
  });

  it("rejects without a membership query when there is no session", async () => {
    getSession.mockResolvedValue({ data: { session: null }, error: null });

    await expect(getAuthProvider().checkAuth({})).rejects.toBeUndefined();

    expect(fetchSale).not.toHaveBeenCalled();
  });

  it("denies access to a disabled sale and allows an active one", async () => {
    respondWithSale(buildSale({ disabled: true }));
    await expect(getAuthProvider().canAccess!(listContacts)).resolves.toBe(
      false,
    );

    respondWithSale(buildSale());
    await expect(getAuthProvider().canAccess!(listContacts)).resolves.toBe(
      true,
    );
  });
});

describe("Supabase current sale cache", () => {
  it("caches the current sale with its user_id", async () => {
    await getAuthProvider().getIdentity!();

    expect(readCachedSale()).toEqual(buildSale());
    expect(fetchSale).toHaveBeenCalledExactlyOnceWith(
      "user-a",
      "id, first_name, last_name, avatar, administrator, disabled, user_id",
    );
  });

  it("reuses the cached sale of the session user", async () => {
    cacheSale(buildSale({ first_name: "Cached" }));

    const identity = await getAuthProvider().getIdentity!();

    expect(identity.fullName).toBe("Cached Test");
    expect(fetchSale).not.toHaveBeenCalled();
  });

  it.each([
    { name: "belongs to another user", user_id: "user-b" },
    { name: "has no user_id", user_id: undefined },
  ])("refetches when the cached sale $name", async ({ user_id }) => {
    cacheSale(buildSale({ first_name: "Stale", user_id }));

    const identity = await getAuthProvider().getIdentity!();

    expect(identity.fullName).toBe("Avery Test");
    expect(readCachedSale()).toEqual(buildSale());
  });
});

describe("isHostedSupabase", () => {
  it.each([
    undefined,
    "",
    "http://127.0.0.1:54341",
    "http://127.1.2.3:54341",
    "http://localhost:54321",
    "http://api.localhost",
    "http://[::1]:54321",
  ])("treats %s as local", (url) => {
    expect(isHostedSupabase(url)).toBe(false);
  });

  it.each([
    "https://abc.supabase.co",
    "http://10.0.0.5:8000",
    "https://127.0.0.1.example.invalid",
    "https://localhost.example.invalid",
    "not a url",
  ])("treats %s as hosted", (url) => {
    expect(isHostedSupabase(url)).toBe(true);
  });
});
