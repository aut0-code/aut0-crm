import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { StoryWrapper } from "@/test/StoryWrapper";
import type { CrmDataProvider } from "../providers/types";

vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://localhost:54321",
    supabasePublishableKey: "test-key",
    inboundEmail: "inbound@example.invalid",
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

const MAX_TABS = 40;

const tabTo = async (element: Element) => {
  for (let tabs = 0; tabs < MAX_TABS; tabs++) {
    if (document.activeElement === element) return;
    await userEvent.keyboard("{Tab}");
  }
  throw new Error(`Tab never reaches ${element.textContent}`);
};

/** Lists the sides on which an ancestor cuts off the focus outline. */
const readClippedOutline = (element: Element) => {
  const { outlineStyle, outlineWidth, outlineOffset } =
    getComputedStyle(element);
  if (outlineStyle === "none") return ["no outline"];
  const reach = parseFloat(outlineWidth) + parseFloat(outlineOffset);
  const inner = element.getBoundingClientRect();
  let clip = element.parentElement!;
  while (getComputedStyle(clip).overflowX === "visible")
    clip = clip.parentElement!;
  const outer = clip.getBoundingClientRect();
  const room = {
    top: inner.top - outer.top - clip.clientTop,
    left: inner.left - outer.left - clip.clientLeft,
    bottom: outer.bottom - clip.clientTop - inner.bottom,
    right: outer.right - clip.clientLeft - inner.right,
  };
  return Object.entries(room)
    .filter(([, space]) => space < reach)
    .map(([side]) => side);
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

  it("keeps the whole focus outline of every row inside its list", async () => {
    const screen = await renderSettings();
    const rows = [
      screen.getByRole("button", { name: /^First name/ }),
      screen.getByRole("button", { name: /^Last name/ }),
      screen.getByRole("button", { name: /^Email/ }),
      screen.getByRole("button", { name: "Add an email" }),
      screen.getByRole("button", { name: "inbound@example.invalid" }),
      screen.getByRole("button", { name: /functions\/v1\/mcp$/ }),
      screen.getByRole("link", { name: "Changelog" }),
    ];

    for (const row of rows) {
      await expect.element(row).toBeVisible();
      await tabTo(row.element());

      expect(readClippedOutline(row.element())).toEqual([]);
    }
  });
});
