import { QueryClient } from "@tanstack/react-query";
import {
  CoreAdminContext,
  HttpError,
  TestMemoryRouter,
  testDataProvider,
  useDataProvider,
  useLogout,
  type RouterLocation,
} from "ra-core";
import { render } from "vitest-browser-react";

import {
  createFakeSupabaseServer,
  FAKE_PASSWORD,
} from "@/test/fakeSupabaseServer";
import { getAuthProvider } from "../providers/supabase/authProvider";

vi.mock("../root/config", () => ({
  config: {
    supabaseUrl: "http://127.0.0.1:54341",
    supabasePublishableKey: "synthetic-key",
  },
}));

const RECORD_PATH = "/contacts/1/show";
const CONTACT_KEY = ["contacts", "getOne", { id: "1" }];
const member = {
  id: 1,
  user_id: "user-invited",
  email: "invited@example.invalid",
};

const RecordPage = () => {
  const logout = useLogout();
  const dataProvider = useDataProvider();
  const logOut = () => logout({}, undefined, false).catch(() => {});
  const loadNotes = () =>
    dataProvider
      .getList("contact_notes", {
        filter: {},
        pagination: { page: 1, perPage: 25 },
        sort: { field: "date", order: "DESC" },
      })
      .catch(() => {});
  return (
    <>
      <button onClick={logOut}>Log out</button>
      <button onClick={loadNotes}>Load notes</button>
    </>
  );
};

const openRecordAsMember = async () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(CONTACT_KEY, { data: { id: 1 } });
  const getList = vi
    .fn()
    .mockRejectedValue(new HttpError("permission denied for table", 401));
  const authProvider = getAuthProvider();
  await authProvider.login({ email: member.email, password: FAKE_PASSWORD });
  await authProvider.checkAuth({});

  let location: RouterLocation | undefined;
  const screen = await render(
    <TestMemoryRouter
      initialEntries={[RECORD_PATH]}
      locationCallback={(current) => {
        location = current;
      }}
    >
      <CoreAdminContext
        authProvider={authProvider}
        dataProvider={testDataProvider({ getList })}
        queryClient={queryClient}
      >
        <RecordPage />
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
  const hasSession = () =>
    Object.keys(localStorage).some((key) => /^sb-.*-auth-token$/.test(key));

  return {
    getList,
    getLocation: () => location,
    hasCachedContact: () => queryClient.getQueryData(CONTACT_KEY) != null,
    logOut: async () => {
      await screen.getByRole("button", { name: "Log out" }).click();
      await expect.poll(hasSession).toBe(false);
    },
    loadNotes: () => screen.getByRole("button", { name: "Load notes" }).click(),
  };
};

describe("a request refused after a logout", () => {
  let server: ReturnType<typeof createFakeSupabaseServer>;

  beforeEach(() => {
    localStorage.clear();
    server = createFakeSupabaseServer([member]);
    vi.stubGlobal("fetch", server.fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("leaves the record and drops its data when the server failed the logout", async () => {
    server.failLogout(503);
    const record = await openRecordAsMember();
    await record.logOut();

    await record.loadNotes();

    await expect.poll(() => record.getLocation()?.pathname).toBe("/login");
    await expect.poll(record.hasCachedContact).toBe(false);
  });

  it("does not log out again when the logout succeeded", async () => {
    const record = await openRecordAsMember();
    await record.logOut();
    await expect.poll(() => record.getLocation()?.pathname).toBe("/login");

    await record.loadNotes();
    await expect.poll(() => record.getList.mock.settledResults).toHaveLength(1);
    // The redirect of a second logout would come from a timer.
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(record.getLocation()?.pathname).toBe("/login");
    expect(record.getLocation()?.state?.nextPathname).toBeUndefined();
    expect(record.hasCachedContact()).toBe(false);
  });
});
