import { useState } from "react";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { resolveColor, setDarkTheme } from "@/test/themeColors";

import { AgreementProgress, AgreementProgressMini } from "./AgreementProgress";
import agreementProgressSource from "./AgreementProgress.tsx?raw";
import { AppliedFilterPill, FilterPill } from "./FilterPill";
import filterPillSource from "./FilterPill.tsx?raw";
import { SegmentedControl } from "./SegmentedControl";
import segmentedControlSource from "./SegmentedControl.tsx?raw";
import { UnderlineTabs } from "./UnderlineTabs";
import underlineTabsSource from "./UnderlineTabs.tsx?raw";

const TRANSPARENT = "rgba(0, 0, 0, 0)";
const COLUMN_WIDTH = 432;
const PROGRESS_WIDTH = 853.33;

const movePointerOffEarlierClick = () => userEvent.unhover(document.body);

const styleOf = (locator: { element: () => Element }) =>
  getComputedStyle(locator.element());

const regionOf = (container: Element, region: string) =>
  container.querySelector<HTMLElement>(`[data-region="${region}"]`)!;

const resolveShadow = (variable: string) => {
  const probe = document.createElement("div");
  probe.style.boxShadow = `var(${variable})`;
  document.body.append(probe);
  const { boxShadow } = getComputedStyle(probe);
  probe.remove();
  return boxShadow;
};

const ContactsSwitch = () => {
  const [value, setValue] = useState<"all" | "priority">("all");
  return (
    <SegmentedControl
      aria-label="Contacts shown"
      data-region="segmented-control"
      options={[
        { value: "all", label: "All" },
        { value: "priority", label: "Priority" },
      ]}
      value={value}
      onChange={setValue}
    />
  );
};

const Filters = () => {
  const [isApplied, setIsApplied] = useState(true);
  return (
    <div
      className="flex flex-wrap gap-2"
      style={{ width: COLUMN_WIDTH }}
      data-region="filters-unset-and-applied"
    >
      <FilterPill>Practice</FilterPill>
      {isApplied && (
        <AppliedFilterPill
          label="Contactable"
          removeLabel="Remove filter Contactable"
          onRemove={() => setIsApplied(false)}
        />
      )}
    </div>
  );
};

const CompanyTabs = () => {
  const [value, setValue] = useState<"overview" | "contacts" | "deals">(
    "overview",
  );
  return (
    <div style={{ width: COLUMN_WIDTH }}>
      <UnderlineTabs
        data-region="tabs"
        tabs={[
          { value: "overview", label: "Overview" },
          { value: "contacts", label: "Contacts 4" },
          { value: "deals", label: "Deals 2" },
        ]}
        value={value}
        onChange={setValue}
      />
    </div>
  );
};

const AGREEMENT_STEPS = [
  { key: "initial", label: "Initial", detail: "Dec 2" },
  { key: "in-discussion", label: "In discussion" },
  { key: "won", label: "Won", detail: "Signed Dec 22" },
  { key: "onboarded", label: "Onboarded", detail: "Not yet" },
  { key: "first-use", label: "First use", detail: "Not yet" },
];

describe.each(["light", "dark"])(
  "navigation parts in the %s theme",
  (theme) => {
    beforeEach(async () => {
      await movePointerOffEarlierClick();
      setDarkTheme(theme === "dark");
    });

    afterEach(() => {
      setDarkTheme(false);
    });

    it("raises the selected segment and moves it to the one clicked", async () => {
      const screen = await render(<ContactsSwitch />);

      const root = regionOf(screen.container, "segmented-control");
      const group = getComputedStyle(root);
      expect(root.getBoundingClientRect().height).toBe(40);
      expect([group.padding, group.columnGap, group.borderRadius]).toEqual([
        "3px",
        "2px",
        "9px",
      ]);
      expect(group.backgroundColor).toBe(resolveColor("--muted"));
      expect(group.borderTopColor).toBe(resolveColor("--border"));
      const all = screen.getByRole("button", { name: "All" });
      const priority = screen.getByRole("button", { name: "Priority" });
      await expect.element(all).toHaveAttribute("aria-pressed", "true");
      expect(styleOf(all).backgroundColor).toBe(resolveColor("--card"));
      expect(styleOf(all).color).toBe(resolveColor("--foreground"));
      expect(styleOf(all).lineHeight).toBe("normal");
      expect(styleOf(all).boxShadow).toContain(
        resolveShadow("--shadow-raised"),
      );
      expect(styleOf(priority).backgroundColor).toBe(TRANSPARENT);
      expect(styleOf(priority).color).toBe(resolveColor("--foreground-soft"));
      expect(styleOf(priority).boxShadow).toBe("none");

      await priority.click();

      await expect.element(priority).toHaveAttribute("aria-pressed", "true");
      await expect.element(all).toHaveAttribute("aria-pressed", "false");
    });

    it("tells an applied filter from an unset one and removes it", async () => {
      const screen = await render(<Filters />);

      const row = regionOf(screen.container, "filters-unset-and-applied");
      expect(row.getBoundingClientRect().height).toBe(36);
      const unset = screen.getByRole("button", { name: "Practice" });
      await expect.element(unset).toHaveAttribute("aria-haspopup", "listbox");
      expect(styleOf(unset).borderTopColor).toBe(resolveColor("--input"));
      expect(styleOf(unset).backgroundColor).toBe(resolveColor("--card"));
      expect(styleOf(unset).color).toBe(resolveColor("--foreground"));
      expect(styleOf(unset).lineHeight).toBe("normal");
      expect(
        getComputedStyle(unset.element().querySelector("svg")!).stroke,
      ).toBe(resolveColor("--muted-foreground"));
      const applied = screen.getByText("Contactable");
      expect(styleOf(applied).borderTopColor).toBe(
        resolveColor("--selected-border"),
      );
      expect(styleOf(applied).backgroundColor).toBe(resolveColor("--selected"));
      expect(styleOf(applied).color).toBe(resolveColor("--chip-blue-fg"));
      expect(styleOf(applied).fontWeight).toBe("500");
      const remove = screen.getByRole("button", {
        name: "Remove filter Contactable",
      });
      const { width, height } = remove.element().getBoundingClientRect();
      expect([width, height]).toEqual([34, 34]);

      await remove.click();

      await expect.element(applied).not.toBeInTheDocument();
      await expect.element(unset).toBeVisible();
    });

    it("underlines the current tab and moves the line to the one clicked", async () => {
      const screen = await render(<CompanyTabs />);

      const root = regionOf(screen.container, "tabs");
      const bar = getComputedStyle(root);
      expect(root.getBoundingClientRect().height).toBe(44);
      expect([bar.columnGap, bar.borderBottomWidth]).toEqual(["24px", "1px"]);
      expect(bar.borderBottomColor).toBe(resolveColor("--border"));
      const overview = screen.getByRole("button", { name: "Overview" });
      const contacts = screen.getByRole("button", { name: "Contacts 4" });
      await expect.element(overview).toHaveAttribute("aria-current", "true");
      expect([
        styleOf(overview).borderBottomWidth,
        styleOf(overview).borderBottomColor,
        styleOf(overview).fontWeight,
        styleOf(overview).color,
      ]).toEqual([
        "2px",
        resolveColor("--brand"),
        "600",
        resolveColor("--foreground"),
      ]);
      expect([
        styleOf(contacts).borderBottomColor,
        styleOf(contacts).fontWeight,
        styleOf(contacts).color,
      ]).toEqual([TRANSPARENT, "500", resolveColor("--foreground-soft")]);
      expect(styleOf(contacts).lineHeight).toBe("normal");

      await contacts.click();

      await expect.element(contacts).toHaveAttribute("aria-current", "true");
      await expect.element(overview).not.toHaveAttribute("aria-current");
    });

    it("fills the agreement steps up to the current one", async () => {
      const screen = await render(
        <div style={{ width: PROGRESS_WIDTH }}>
          <AgreementProgress
            data-region="agreement-progress-on-a-deal"
            steps={AGREEMENT_STEPS}
            current={2}
          />
        </div>,
      );

      const root = regionOf(screen.container, "agreement-progress-on-a-deal");
      expect(root.getBoundingClientRect().height).toBeCloseTo(97.14, 1);
      expect(getComputedStyle(root).backgroundColor).toBe(
        resolveColor("--card"),
      );
      expect(getComputedStyle(root).borderTopColor).toBe(
        resolveColor("--border"),
      );
      const bars = screen
        .getByRole("listitem")
        .elements()
        .map((step) => step.firstElementChild!);
      expect(bars.map((bar) => bar.getBoundingClientRect().height)).toEqual(
        AGREEMENT_STEPS.map(() => 6),
      );
      const [brand, track] = [resolveColor("--brand"), resolveColor("--track")];
      expect(bars.map((bar) => getComputedStyle(bar).backgroundColor)).toEqual([
        brand,
        brand,
        brand,
        track,
        track,
      ]);
      const [text, muted] = [
        resolveColor("--foreground"),
        resolveColor("--muted-foreground"),
      ];
      const labels = AGREEMENT_STEPS.map(({ label }) => {
        const { color, fontWeight } = styleOf(
          screen.getByText(label, { exact: true }),
        );
        return [color, fontWeight];
      });
      expect(labels).toEqual([
        [text, "500"],
        [text, "500"],
        [text, "600"],
        [muted, "500"],
        [muted, "500"],
      ]);
      const detail = styleOf(screen.getByText("Signed Dec 22"));
      expect([detail.fontSize, detail.color]).toEqual(["13px", muted]);
    });

    it("sums the agreement up as thin bars with a spoken label", async () => {
      const screen = await render(
        <div style={{ width: PROGRESS_WIDTH }}>
          <AgreementProgressMini
            data-region="agreement-progress-on-a-deal-2"
            stepCount={5}
            current={0}
            label="Step 1 of 5: Initial"
          />
        </div>,
      );

      const mini = screen.getByRole("img", { name: "Step 1 of 5: Initial" });
      const root = regionOf(screen.container, "agreement-progress-on-a-deal-2");
      expect(mini.element()).toBe(root);
      expect(root.getBoundingClientRect().height).toBe(38);
      const row = root.firstElementChild!;
      expect(getComputedStyle(row).columnGap).toBe("4px");
      const bars = [...row.children];
      expect(bars.map((bar) => bar.getBoundingClientRect().height)).toEqual([
        4, 4, 4, 4, 4,
      ]);
      const track = resolveColor("--track");
      expect(bars.map((bar) => getComputedStyle(bar).backgroundColor)).toEqual([
        resolveColor("--brand"),
        track,
        track,
        track,
        track,
      ]);
    });
  },
);

it("marks no step as reached before the agreement starts", async () => {
  const screen = await render(
    <AgreementProgress steps={AGREEMENT_STEPS} current={-1} />,
  );

  const bars = screen
    .getByRole("listitem")
    .elements()
    .map((step) => getComputedStyle(step.firstElementChild!).backgroundColor);
  expect(new Set(bars)).toEqual(new Set([resolveColor("--track")]));
});

it.each([
  ["SegmentedControl", segmentedControlSource],
  ["FilterPill", filterPillSource],
  ["UnderlineTabs", underlineTabsSource],
  ["AgreementProgress", agreementProgressSource],
])("uses no raw hex colours in %s", (_part, source) => {
  expect(source).not.toMatch(/#[0-9a-f]{3,8}\b/i);
});
