import { render } from "vitest-browser-react";

import { contrastRatio, resolveColor, setDarkTheme } from "@/test/themeColors";

import { defaultNoteStatuses } from "../../root/defaultConfiguration";
import { StatusChip } from "./StatusChip";

const MINIMUM_TEXT_CONTRAST = 4.5;

const CHIPS = [
  { meaning: "direct", label: "Direct", tone: "blue", icon: "user" },
  { meaning: "shared", label: "Shared office", tone: "violet", icon: "users" },
  { meaning: "blocked", label: "Do not contact", tone: "red", icon: "ban" },
  { meaning: "none", label: "No channel", tone: "grey", icon: "circle-dashed" },
  { meaning: "pending", label: "Pending", tone: "violet", icon: "clock" },
  {
    meaning: "waiting-signature",
    label: "Waiting for signature",
    tone: "orange",
    icon: "clock",
  },
  { meaning: "approved", label: "Approved", tone: "green", icon: "check" },
  { meaning: "rejected", label: "Rejected", tone: "grey", icon: "x" },
  { meaning: "draft", label: "Draft", tone: "grey", icon: "pencil" },
  { meaning: "running", label: "Running", tone: "blue", icon: "send" },
  { meaning: "paused", label: "Paused", tone: "orange", icon: "pause" },
  { meaning: "interested", label: "Interested", tone: "blue", icon: "reply" },
  {
    meaning: "meeting-accepted",
    label: "Meeting accepted",
    tone: "green",
    icon: "calendar-days",
  },
  { meaning: "hot", label: "Hot", tone: "orange", icon: "dot" },
  { meaning: "warm", label: "Warm", tone: "blue", icon: "dot" },
  { meaning: "cold", label: "Cold", tone: "grey", icon: "dot" },
  { meaning: "in-contract", label: "In contract", tone: "green", icon: "dot" },
  { meaning: "email", label: "Email", tone: "grey", icon: "mail" },
  { meaning: "text", label: "Text message", tone: "grey", icon: "phone" },
  { meaning: "tag", label: "Colorado", tone: "grey", icon: null },
] as const;

const THEMED_CHIPS = (["light", "dark"] as const).flatMap((theme) =>
  CHIPS.map((chip) => ({ theme, ...chip })),
);

describe("StatusChip", () => {
  afterEach(() => {
    setDarkTheme(false);
  });

  it.each(THEMED_CHIPS)(
    "shows readable $label text for $meaning in the $theme theme",
    async ({ theme, meaning, label, tone }) => {
      setDarkTheme(theme === "dark");

      const screen = await render(
        <StatusChip meaning={meaning} label={label} />,
      );

      const chip = screen.getByText(label, { exact: true });
      await expect.element(chip).toBeVisible();
      const { color, backgroundColor, borderTopColor } = getComputedStyle(
        chip.element(),
      );
      expect(contrastRatio(color, backgroundColor)).toBeGreaterThanOrEqual(
        MINIMUM_TEXT_CONTRAST,
      );
      expect({ color, backgroundColor, borderTopColor }).toEqual({
        color: resolveColor(`--chip-${tone}-fg`),
        backgroundColor: resolveColor(`--chip-${tone}-bg`),
        borderTopColor: resolveColor(`--chip-${tone}-border`),
      });
    },
  );

  it.each(CHIPS)(
    "draws the $meaning chip at the design size with its marker",
    async ({ meaning, label, icon }) => {
      const screen = await render(
        <StatusChip meaning={meaning} label={label} />,
      );

      const chip = screen.getByText(label, { exact: true }).element();
      const { fontSize, fontWeight } = getComputedStyle(chip);
      expect(chip.getBoundingClientRect().height).toBe(24);
      expect([fontSize, fontWeight]).toEqual(["12.5px", "500"]);

      const marker = chip.firstElementChild;
      if (icon === null) {
        expect(marker).toBeNull();
        return;
      }
      const size = icon === "dot" ? 6 : 13;
      const box = marker!.getBoundingClientRect();
      expect([box.width, box.height]).toEqual([size, size]);
      expect(marker!.getAttribute("aria-hidden")).toBe("true");
      if (icon === "dot") {
        const dot = getComputedStyle(marker!);
        expect(dot.backgroundColor).toBe(getComputedStyle(chip).color);
      } else {
        expect(marker!.classList).toContain(`lucide-${icon}`);
        expect(getComputedStyle(marker!).strokeWidth).toBe("2px");
      }
    },
  );

  it.each([
    { blank: "an empty", label: "" },
    { blank: "a whitespace-only", label: " \t\u00a0 " },
    { blank: "a cleared", label: null },
  ])("draws no chip for $blank label", async ({ label }) => {
    const screen = await render(
      <>
        {CHIPS.map(({ meaning }) => (
          <StatusChip key={meaning} meaning={meaning} label={label} />
        ))}
      </>,
    );

    expect(screen.container.childElementCount).toBe(0);
  });

  it("keeps the chip when spaces surround its text", async () => {
    const screen = await render(<StatusChip meaning="hot" label="  Hot  " />);

    await expect
      .element(screen.getByText("Hot", { exact: true }))
      .toBeVisible();
  });

  it("labels the stored in-contract status In contract", async () => {
    const status = defaultNoteStatuses.find(
      ({ value }) => value === "in-contract",
    )!;

    const screen = await render(
      <StatusChip meaning="in-contract" label={status.label} />,
    );

    await expect
      .element(screen.getByText("In contract", { exact: true }))
      .toBeVisible();
  });
});
