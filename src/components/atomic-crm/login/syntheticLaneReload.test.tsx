import { memoryStore } from "ra-core";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";

import {
  createFakeSupabaseServer,
  FAKE_SUPABASE_URL,
} from "@/test/fakeSupabaseServer";
import { createCrmDb } from "@/test/StoryWrapper";
import { testI18nProvider } from "../providers/commons/i18nProvider";
import { createDataProvider } from "../providers/fakerest";
import {
  getAuthProvider,
  getIsInitialized,
} from "../providers/supabase/authProvider";
import { CRM } from "../root/CRM";

const { config } = vi.hoisted(() => ({
  config: {
    supabaseUrl: "",
    supabasePublishableKey: "synthetic-key",
    syntheticLane: true,
  },
}));

vi.mock("../root/config", () => ({ config }));

const MOBILE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
const EMPTY = { is_initialized: 0, has_fixture_sales: false };
const FIXTURES_ONLY = { is_initialized: 0, has_fixture_sales: true };
const SAVE_TIMEOUT = { timeout: 10_000 };

const openCrm = (path: string) => {
  window.location.hash = path;
  return render(
    <CRM
      authProvider={getAuthProvider()}
      dataProvider={{
        ...createDataProvider({ db: createCrmDb(), silent: true }),
        isInitialized: getIsInitialized,
      }}
      i18nProvider={testI18nProvider}
      store={memoryStore()}
      disableTelemetry
    />,
  );
};

interface SavedQuery {
  queryKey: unknown[];
  state: { data: unknown };
}

const readSavedInitialization = () => {
  const saved = localStorage.getItem("REACT_QUERY_OFFLINE_CACHE");
  const queries: SavedQuery[] = saved
    ? JSON.parse(saved).clientState.queries
    : [];
  return queries.find(({ queryKey }) => queryKey[0] === "init")?.state.data;
};

describe("a signed-out browser that has opened a fixture-only synthetic lane", () => {
  let server: ReturnType<typeof createFakeSupabaseServer>;

  beforeEach(() => {
    config.supabaseUrl = FAKE_SUPABASE_URL;
    config.syntheticLane = true;
    server = createFakeSupabaseServer([]);
    server.setInitState(FIXTURES_ONLY);
    vi.stubGlobal("fetch", server.fetch);
  });

  afterEach(async () => {
    // A mounted app would follow the hash reset and redirect to /login during the next test.
    await cleanup();
    vi.unstubAllGlobals();
    window.location.hash = "";
  });

  const openLoginThenClose = async ({ width, height }: typeof MOBILE) => {
    await page.viewport(width, height);
    const screen = await openCrm("/login");
    await expect
      .element(screen.getByRole("button", { name: "Sign in" }))
      .toBeVisible();
    // Only the mobile app saves its queries, and it does so with a delay.
    if (width === MOBILE.width) {
      await expect.poll(readSavedInitialization, SAVE_TIMEOUT).toBe(true);
    }
    await screen.unmount();
  };

  const transitions = [
    {
      change: "the last run is cleaned up",
      leaveLane: () => server.setInitState(EMPTY),
    },
    {
      change: "the lane flag is turned off",
      leaveLane: () => {
        config.syntheticLane = false;
      },
    },
  ];
  const cases = transitions.flatMap((transition) =>
    [
      { size: "desktop", viewport: DESKTOP },
      { size: "mobile", viewport: MOBILE },
    ].flatMap((device) =>
      ["/login", "/sign-up"].map((path) => ({
        ...transition,
        ...device,
        path,
      })),
    ),
  );

  it.each(cases)(
    "opens first-run sign-up from $path on $size once $change",
    async ({ viewport, path, leaveLane }) => {
      await openLoginThenClose(viewport);
      leaveLane();

      const screen = await openCrm(path);

      await expect
        .element(screen.getByRole("button", { name: "Create account" }))
        .toBeVisible();
      expect(window.location.hash).toBe("#/sign-up");
      if (viewport === MOBILE) {
        await expect.poll(readSavedInitialization, SAVE_TIMEOUT).toBe(false);
      }
    },
  );

  it("still opens sign-in while the lane holds fixtures", async () => {
    await openLoginThenClose(DESKTOP);

    const screen = await openCrm("/login");

    await expect
      .element(screen.getByRole("button", { name: "Sign in" }))
      .toBeVisible();
    expect(window.location.hash).toBe("#/login");
  });
});
