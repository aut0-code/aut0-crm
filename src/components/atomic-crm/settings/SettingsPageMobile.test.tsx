import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { StoryWrapper } from "@/test/StoryWrapper";
import type { CrmDataProvider } from "../providers/types";

vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://localhost:54321",
    supabasePublishableKey: "test-key",
  };
});

const passThrough = window.fetch.bind(window);

beforeEach(() => {
  vi.spyOn(window, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.includes("/functions/v1/")
      ? new Response("{}", { status: 500 })
      : passThrough(input, init);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const renderSettings = async ({
  logout = vi.fn(async () => undefined),
  dataProvider,
}: {
  logout?: () => Promise<undefined>;
  dataProvider?: Partial<CrmDataProvider>;
} = {}) => {
  await page.viewport(390, 844);
  return render(
    <StoryWrapper
      initialEntries={["/settings"]}
      authProvider={{ logout }}
      dataProvider={dataProvider}
    >
      {null}
    </StoryWrapper>,
  );
};

describe("SettingsPageMobile", () => {
  it("shows the profile, then access, then the Google connections", async () => {
    const screen = await renderSettings();
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "Settings" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("region", { name: "Profile" }))
      .toBeVisible();

    const headings = screen
      .getByRole("heading", { level: 2 })
      .elements()
      .map(({ textContent }) => textContent);

    expect(headings.slice(0, 3)).toEqual([
      "Profile",
      "Access",
      "Google connections",
    ]);
  });

  it("logs out", async () => {
    const logout = vi.fn(async () => undefined);
    const screen = await renderSettings({ logout });

    await screen.getByRole("button", { name: "Log out" }).click();

    await expect.poll(() => logout.mock.calls.length).toBe(1);
  });

  it("saves a name edited in place and drops one that is cancelled", async () => {
    const salesUpdate = vi.fn(async (_id, data) => data);
    const screen = await renderSettings({ dataProvider: { salesUpdate } });
    const profile = screen.getByRole("region", { name: "Profile" });

    await profile.getByRole("button", { name: /^First name/ }).click();
    await profile.getByLabelText("First name").fill("Janet");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => salesUpdate.mock.calls.at(-1)?.[1].first_name)
      .toBe("Janet");

    await profile.getByRole("button", { name: /^Last name/ }).click();
    await profile.getByLabelText("Last name").fill("Discarded");
    await userEvent.keyboard("{Escape}");

    await expect
      .element(profile.getByRole("button", { name: /^Last name\s*Doe$/ }))
      .toBeVisible();
    expect(salesUpdate).toHaveBeenCalledTimes(1);
  });
});
