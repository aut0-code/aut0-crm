import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { buildContact, StoryWrapper } from "@/test/StoryWrapper";

const WHITE = "rgb(255, 255, 255)";

describe("MobileHeader", () => {
  beforeEach(async () => {
    await page.viewport(390, 844);
    return () => page.viewport(1280, 800);
  });

  it.each([
    { path: "/contacts", names: ["Add filter", "Search"] },
    {
      path: "/contacts/1/show",
      names: ["Back to contacts", "More contact actions"],
    },
  ])(
    "draws the buttons of $path white and at least 44 px on the navy bar",
    async ({ path, names }) => {
      const screen = await render(
        <StoryWrapper
          data={{ contacts: [buildContact()] }}
          initialEntries={[path]}
        >
          {null}
        </StoryWrapper>,
      );
      const buttons = screen.getByRole("banner").getByRole("button");
      await expect
        .poll(() =>
          buttons
            .elements()
            .map((button) => button.ariaLabel ?? button.textContent),
        )
        .toEqual(names);

      const looks = buttons.elements().map((button) => {
        const { width, height } = button.getBoundingClientRect();
        return { color: getComputedStyle(button).color, width, height };
      });

      expect(looks).toEqual(
        names.map(() => ({ color: WHITE, width: 44, height: 44 })),
      );
    },
  );
});
