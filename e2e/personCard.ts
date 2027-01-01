import type { Page } from "@playwright/test";

/** Scoped to the sidebar, because pages also name the signed-in user, for example as a contact's account manager. */
export const personCard = (page: Page, name: string) =>
  page.getByRole("complementary").getByRole("button", { name });
