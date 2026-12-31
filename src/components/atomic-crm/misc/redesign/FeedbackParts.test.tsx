import { ListFilter, Plus, RefreshCw, Stethoscope, Upload } from "lucide-react";
import type { ReactElement } from "react";
import { render } from "vitest-browser-react";

import { Button } from "@/components/ui/button";

import alertBannerSource from "./AlertBanner.tsx?raw";
import emptyStateSource from "./EmptyState.tsx?raw";
import { AlertBanner, EmptyState, ListSkeleton, Toast } from "./index";
import listSkeletonSource from "./ListSkeleton.tsx?raw";
import toastSource from "./Toast.tsx?raw";

const THEMES = ["light", "dark"] as const;

type Specimen = {
  region: string;
  element: ReactElement;
  text: string;
  role?: "status" | "alert";
  colors: {
    background: string;
    border: string;
    icon?: string;
    text?: string;
  };
};

const SPECIMENS: Specimen[] = [
  {
    region: "loading-a-list",
    element: <ListSkeleton data-region="loading-a-list" />,
    text: "",
    role: "status",
    colors: { background: "--card", border: "--border" },
  },
  {
    region: "no-contacts-yet",
    element: (
      <EmptyState
        data-region="no-contacts-yet"
        icon={Stethoscope}
        title="No contacts yet"
        description="Import a list or add the first person by hand."
        actions={
          <>
            <Button>
              <Upload />
              Import contacts
            </Button>
            <Button variant="secondary">
              <Plus />
              New contact
            </Button>
          </>
        }
      />
    ),
    text: "Import a list or add the first person by hand.",
    colors: {
      background: "--card",
      border: "--border",
      icon: "--link",
      text: "--foreground-soft",
    },
  },
  {
    region: "filters-match-nothing",
    element: (
      <EmptyState
        data-region="filters-match-nothing"
        icon={ListFilter}
        title="No contacts match these filters"
        description="Remove a filter to see more people."
        actions={<Button variant="secondary">Clear filters</Button>}
      />
    ),
    text: "Remove a filter to see more people.",
    colors: {
      background: "--card",
      border: "--border",
      icon: "--link",
      text: "--foreground-soft",
    },
  },
  {
    region: "a-list-did-not-load",
    element: (
      <AlertBanner
        data-region="a-list-did-not-load"
        tone="error"
        action={
          <Button variant="secondary">
            <RefreshCw />
            Retry
          </Button>
        }
      >
        Contacts could not be loaded.
      </AlertBanner>
    ),
    text: "Contacts could not be loaded.",
    role: "alert",
    colors: {
      background: "--chip-red-bg",
      border: "--chip-red-border",
      icon: "--chip-red-fg",
      text: "--foreground",
    },
  },
  {
    region: "the-draft-changed-while-open",
    element: (
      <AlertBanner
        data-region="the-draft-changed-while-open"
        tone="warning"
        action={<Button variant="secondary">Load the new version</Button>}
      >
        This draft changed after you opened it. Nothing was approved or sent.
        Review the new version.
      </AlertBanner>
    ),
    text: "This draft changed after you opened it. Nothing was approved or sent. Review the new version.",
    role: "alert",
    colors: {
      background: "--chip-orange-bg",
      border: "--chip-orange-border",
      icon: "--chip-orange-fg",
      text: "--foreground",
    },
  },
  {
    region: "a-recipient-is-blocked",
    element: (
      <AlertBanner
        data-region="a-recipient-is-blocked"
        tone="error"
        action={<Button variant="secondary">Reject</Button>}
      >
        This draft cannot be approved because it has a do-not-contact recipient.
        You can still reject it.
      </AlertBanner>
    ),
    text: "This draft cannot be approved because it has a do-not-contact recipient. You can still reject it.",
    role: "alert",
    colors: {
      background: "--chip-red-bg",
      border: "--chip-red-border",
      icon: "--chip-red-fg",
      text: "--foreground",
    },
  },
  {
    region: "saved-with-undo",
    element: (
      <Toast
        data-region="saved-with-undo"
        type="success"
        message="Follow-up marked done"
        action={{ label: "Undo", onClick: () => {} }}
      />
    ),
    text: "Follow-up marked done",
    role: "status",
    colors: {
      background: "--card",
      border: "--border",
      icon: "--chip-green-fg",
      text: "--foreground",
    },
  },
];

const resolveStyle = (property: "color" | "boxShadow", variable: string) => {
  const probe = document.createElement("div");
  probe.style[property] = `var(${variable})`;
  document.body.append(probe);
  const value = getComputedStyle(probe)[property];
  probe.remove();
  return value;
};

const renderRegion = async (region: string) => {
  const { element } = SPECIMENS.find((specimen) => specimen.region === region)!;
  const screen = await render(element);
  const root = screen.container.querySelector<HTMLElement>(
    `[data-region="${region}"]`,
  )!;
  return { screen, root };
};

const setTheme = (theme: (typeof THEMES)[number]) =>
  document.documentElement.classList.toggle("dark", theme === "dark");

afterEach(() => setTheme("light"));

describe.each(THEMES)("feedback parts in the %s theme", (theme) => {
  it.each(SPECIMENS)(
    "draws $region in the theme colors",
    async ({ region, text, role, colors }) => {
      setTheme(theme);

      const { screen, root } = await renderRegion(region);

      await expect.element(root).toBeVisible();
      expect(root.getAttribute("role")).toBe(role ?? null);
      const style = getComputedStyle(root);
      expect(style.backgroundColor).toBe(
        resolveStyle("color", colors.background),
      );
      expect(style.borderTopColor).toBe(resolveStyle("color", colors.border));
      expect(style.borderTopWidth).toBe("1px");
      if (colors.icon) {
        expect(getComputedStyle(root.querySelector("svg")!).stroke).toBe(
          resolveStyle("color", colors.icon),
        );
      }
      if (colors.text) {
        const copy = getComputedStyle(screen.getByText(text).element());
        expect(copy.color).toBe(resolveStyle("color", colors.text));
        expect(copy.fontSize).toBe("15px");
      }
    },
  );
});

describe("board measurements", () => {
  it.each([
    ["loading-a-list", "12px", "20px"],
    ["no-contacts-yet", "12px", "24px"],
    ["a-list-did-not-load", "10px", "16px"],
    ["saved-with-undo", "10px", "14px 16px"],
  ])("gives %s a %s radius and %s padding", async (region, radius, padding) => {
    const { root } = await renderRegion(region);

    const style = getComputedStyle(root);
    expect(style.borderRadius).toBe(radius);
    expect(style.padding).toBe(padding);
  });

  it("lifts the toast above the page", async () => {
    const { root } = await renderRegion("saved-with-undo");

    expect(getComputedStyle(root).boxShadow).toContain(
      resolveStyle("boxShadow", "--shadow-lifted"),
    );
  });

  it("draws still skeleton bars for the requested number of rows", async () => {
    const screen = await render(
      <ListSkeleton rows={2} aria-label="Loading contacts" />,
    );

    const list = screen.getByRole("status", { name: "Loading contacts" });
    await expect.element(list).toHaveAttribute("aria-busy", "true");
    const shapes = [...list.element().querySelectorAll("*")].filter(
      (shape) =>
        getComputedStyle(shape).backgroundColor ===
        resolveStyle("color", "--track"),
    );
    expect(shapes).toHaveLength(6);
    expect(
      shapes.every((shape) => getComputedStyle(shape).animationName === "none"),
    ).toBe(true);
  });
});

describe("toast without actions", () => {
  it("has no button when it cannot be undone or closed", async () => {
    const screen = await render(<Toast type="info" message="Saved" />);

    await expect.element(screen.getByText("Saved")).toBeVisible();
    expect(screen.container.querySelector("button")).toBeNull();
  });
});

it.each([
  ["AlertBanner", alertBannerSource],
  ["EmptyState", emptyStateSource],
  ["ListSkeleton", listSkeletonSource],
  ["Toast", toastSource],
])("%s contains no raw hex color", (_name, source) => {
  expect(source).not.toMatch(/#[0-9a-f]{3,8}\b/i);
});
