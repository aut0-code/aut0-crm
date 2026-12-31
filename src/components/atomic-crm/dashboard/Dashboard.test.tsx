import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { buildContact, StoryWrapper } from "@/test/StoryWrapper";
import { Layout } from "../layout/Layout";
import type { ContactNote } from "../types";
import { Dashboard } from "./Dashboard";

const contact = buildContact({ id: 1 });
const note: ContactNote = {
  id: 1,
  contact_id: 1,
  text: "Synthetic note",
  date: "2025-01-02T10:00:00.000Z",
  sales_id: 0,
  status: "warm",
};

describe("Dashboard", () => {
  beforeEach(async () => {
    await page.viewport(1440, 900);
  });

  it.each([
    {
      state: "with activity",
      data: { contacts: [contact], contact_notes: [note] },
      landmark: "Latest Activity",
    },
    {
      state: "without any note",
      data: { contacts: [contact] },
      landmark: "What's next?",
    },
    {
      state: "without any contact",
      data: {},
      landmark: "What's next?",
    },
  ])(
    "has Today as its only level 1 heading $state",
    async ({ data, landmark }) => {
      const screen = await render(
        <StoryWrapper data={data} layout={Layout}>
          <Dashboard />
        </StoryWrapper>,
      );
      await expect.element(screen.getByText(landmark)).toBeVisible();

      const headings = screen.getByRole("heading", { level: 1 });

      expect(headings.elements()).toHaveLength(1);
      await expect.element(headings).toHaveTextContent("Today");
    },
  );
});
