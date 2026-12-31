import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { resolveColor, setDarkTheme } from "@/test/themeColors";

import { FormSaveBar } from "../../layout/FormToolbar";
import { FormCard, FormChannelRow, FormRow, FormSection } from "./FormSection";

const DESKTOP = { width: 1440, height: 1110 };
const CHANNEL_TYPES = [
  { value: "direct", label: "Direct" },
  { value: "shared", label: "Shared office" },
];

const boxOf = (locator: { element: () => Element }) =>
  locator.element().getBoundingClientRect();

const SampleForm = ({
  onTypeChange,
  onRemove,
  error,
}: {
  onTypeChange?: (value: string) => void;
  onRemove?: () => void;
  error?: string;
}) => (
  <FormCard
    data-testid="card"
    footer={
      <FormSaveBar data-testid="bar" start={<Button size="lg">Delete</Button>}>
        <Button size="lg">Cancel</Button>
        <Button size="lg">Save</Button>
      </FormSaveBar>
    }
  >
    <FormSection title="Person" note="Who they are.">
      <FormRow>
        <Input aria-label="First name" className="flex-[1_1_220px]" />
        <Input aria-label="Last name" className="flex-[1_1_220px]" />
      </FormRow>
    </FormSection>
    <FormSection title="Reach">
      <FormChannelRow
        valueId="email"
        valueLabel="Email address"
        valueControl={<Input id="email" type="email" />}
        typeId="email-type"
        typeLabel="Type"
        typeValue="direct"
        typeOptions={CHANNEL_TYPES}
        onTypeChange={onTypeChange}
        removeLabel="Remove email"
        onRemove={onRemove}
        error={error}
      />
    </FormSection>
  </FormCard>
);

describe("form parts", () => {
  beforeEach(async () => {
    await page.viewport(DESKTOP.width, DESKTOP.height);
  });

  afterEach(() => {
    setDarkTheme(false);
  });

  it("puts the heading and note of a section on the left of its fields", async () => {
    const screen = await render(<SampleForm />);

    const heading = boxOf(
      screen.getByRole("heading", { level: 2, name: "Person" }),
    );
    const firstName = boxOf(screen.getByLabelText("First name"));
    const lastName = boxOf(screen.getByLabelText("Last name"));

    expect(boxOf(screen.getByTestId("card")).width).toBe(1000);
    expect(firstName.left - heading.left).toBe(300);
    expect([firstName.width, lastName.width]).toEqual([313, 313]);
    expect(lastName.top).toBe(firstName.top);
    await expect.element(screen.getByText("Who they are.")).toBeVisible();
  });

  it("offers the channel types it is given and reports the choice", async () => {
    const onTypeChange = vi.fn();
    const screen = await render(<SampleForm onTypeChange={onTypeChange} />);
    const type = screen.getByLabelText("Type");
    await expect.element(type).toHaveTextContent("Direct");

    await type.click();
    await screen.getByRole("option", { name: "Shared office" }).click();

    expect(onTypeChange).toHaveBeenCalledExactlyOnceWith("shared");
  });

  it("removes a channel only when it can be removed", async () => {
    const onRemove = vi.fn();
    const screen = await render(<SampleForm onRemove={onRemove} />);

    await screen.getByRole("button", { name: "Remove email" }).click();

    expect(onRemove).toHaveBeenCalledOnce();
    await screen.rerender(<SampleForm />);
    await expect
      .element(screen.getByRole("button", { name: "Remove email" }))
      .not.toBeInTheDocument();
  });

  it("shows a channel error below the row and keeps its controls aligned", async () => {
    const screen = await render(
      <SampleForm error="Enter a valid email" onRemove={() => {}} />,
    );

    const error = screen.getByText("Enter a valid email");
    const bottoms = [
      screen.getByLabelText("Email address"),
      screen.getByLabelText("Type"),
      screen.getByRole("button", { name: "Remove email" }),
    ].map((control) => boxOf(control).bottom);
    expect(new Set(bottoms).size).toBe(1);
    expect(boxOf(error).top).toBeGreaterThan(bottoms[0]);
    expect(getComputedStyle(error.element()).color).toBe(
      resolveColor("--destructive"),
    );
  });

  it("keeps the save actions on the right with and without a left action", async () => {
    const screen = await render(<SampleForm />);
    const right = boxOf(screen.getByRole("button", { name: "Save" })).right;
    const bar = boxOf(screen.getByTestId("bar"));

    expect(bar.height).toBe(73);
    expect(bar.right - right).toBe(24);
    expect(
      boxOf(screen.getByRole("button", { name: "Delete" })).left - bar.left,
    ).toBe(24);

    await screen.rerender(
      <FormCard
        footer={
          <FormSaveBar>
            <Button size="lg">Save</Button>
          </FormSaveBar>
        }
      >
        {null}
      </FormCard>,
    );

    expect(boxOf(screen.getByRole("button", { name: "Save" })).right).toBe(
      right,
    );
  });

  it.each(["light", "dark"])("uses the %s theme colors", async (theme) => {
    setDarkTheme(theme === "dark");
    const screen = await render(<SampleForm />);

    const card = getComputedStyle(screen.getByTestId("card").element());
    const bar = getComputedStyle(screen.getByTestId("bar").element());

    expect(card.backgroundColor).toBe(resolveColor("--card"));
    expect(card.borderTopColor).toBe(resolveColor("--border"));
    expect(bar.backgroundColor).toBe(resolveColor("--panel"));
    expect(bar.borderTopColor).toBe(resolveColor("--border"));
  });

  it("stacks into one column of 44 px fields on a phone", async () => {
    await page.viewport(390, 844);
    const screen = await render(<SampleForm onRemove={() => {}} />);

    const heading = boxOf(screen.getByRole("heading", { name: "Person" }));
    const firstName = boxOf(screen.getByLabelText("First name"));
    const lastName = boxOf(screen.getByLabelText("Last name"));

    expect(firstName.top).toBeGreaterThan(heading.bottom);
    expect(firstName.left).toBe(heading.left);
    expect(lastName.top).toBeGreaterThan(firstName.bottom);
    for (const label of ["First name", "Email address", "Type"]) {
      expect(boxOf(screen.getByLabelText(label)).height).toBe(44);
    }
  });

  it.each([320, 390, 768, 1024, 1440, 1920])(
    "never scrolls sideways at %i px",
    async (width) => {
      await page.viewport(width, 900);
      const screen = await render(
        <SampleForm onRemove={() => {}} error="Enter a valid email" />,
      );

      const card = screen.getByTestId("card").element();

      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
      expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
    },
  );
});
