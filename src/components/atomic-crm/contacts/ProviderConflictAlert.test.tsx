import { Form, RecordContextProvider } from "ra-core";
import { useFormContext } from "react-hook-form";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import {
  buildCompany,
  buildContact,
  buildSale,
  StoryWrapper,
} from "@/test/StoryWrapper";
import type { ProviderRecord } from "../providers/supabase/provider-edit";
import { ProviderConflictAlert } from "./ProviderConflictAlert";

const LAKESIDE = 11;
const BOB = 2;

const buildProvider = (
  revision: string,
  overrides: Partial<ProviderRecord> = {},
): ProviderRecord => ({
  ...buildContact({ company_id: 10, sales_id: 0 }),
  provider_revision: revision,
  provider_channels: [],
  ...overrides,
});

const OPENED = buildProvider("1");
const SAVED_BY_A_TEAMMATE = buildProvider("2", {
  company_id: LAKESIDE,
  sales_id: BOB,
});

const refuseSave = async () => ({
  root: { serverError: "This provider changed after you opened it" },
});

const EditBothAndSave = () => {
  const { setValue } = useFormContext();
  return (
    <button
      type="submit"
      onClick={() => {
        setValue("company_id", 12);
        setValue("sales_id", 3);
      }}
    >
      Edit and save
    </button>
  );
};

it.each([
  { surface: "desktop", width: 1280, height: 800 },
  { surface: "phone", width: 390, height: 844 },
])(
  "names the saved practice and teammate without a link on $surface",
  async ({ width, height }) => {
    await page.viewport(width, height);
    onTestFinished(() => page.viewport(1280, 800));
    const screen = await render(
      <StoryWrapper
        data={{
          companies: [buildCompany({ id: LAKESIDE, name: "Lakeside" })],
          contacts: [SAVED_BY_A_TEAMMATE],
          sales: [
            buildSale(),
            buildSale({ id: BOB, first_name: "Bob", last_name: "Rep" }),
          ],
        }}
      >
        <RecordContextProvider value={OPENED}>
          <Form record={OPENED} onSubmit={refuseSave}>
            <ProviderConflictAlert />
            <EditBothAndSave />
          </Form>
        </RecordContextProvider>
      </StoryWrapper>,
    );

    await screen.getByRole("button", { name: "Edit and save" }).click();

    const alert = screen.getByRole("alert");
    await expect.element(alert).toMatchTextContent(/Company: Lakeside/);
    await expect.element(alert).toMatchTextContent(/Account manager: Bob Rep/);
    await expect.element(alert).not.toMatchTextContent(/#\d/);
    expect(alert.getByRole("link").elements()).toHaveLength(0);
  },
);
