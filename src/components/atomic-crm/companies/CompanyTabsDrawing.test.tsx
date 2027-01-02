import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { buildCompany, buildDeal, StoryWrapper } from "@/test/StoryWrapper";
import darkCompany from "../../../../docs/design/crm-redesign/boards/dark/company.html?raw";
import darkRcmCompany from "../../../../docs/design/crm-redesign/boards/dark/rcm-company.html?raw";
import lightCompany from "../../../../docs/design/crm-redesign/boards/light/company.html?raw";
import lightRcmCompany from "../../../../docs/design/crm-redesign/boards/light/rcm-company.html?raw";
import type { CompanyType } from "../types";

const DRAWN_COUNTS = { nb_contacts: 4, nb_deals: 2 };
const DEALS = [1, 2].map((id) => buildDeal({ id, company_id: 1 }));

const tabsIn = (root: ParentNode) =>
  [...root.querySelectorAll('[data-region="tabs"] button')].map(
    ({ textContent }) => textContent,
  );

it.each<{ board: string; html: string; company_type: CompanyType }>([
  { board: "light company", html: lightCompany, company_type: "provider" },
  { board: "dark company", html: darkCompany, company_type: "provider" },
  { board: "light rcm-company", html: lightRcmCompany, company_type: "rcm" },
  { board: "dark rcm-company", html: darkRcmCompany, company_type: "rcm" },
])(
  "shows the tabs of the $board drawing, in its order",
  async ({ html, company_type }) => {
    await page.viewport(1440, 900);
    const drawnTabs = tabsIn(
      new DOMParser().parseFromString(html, "text/html"),
    );

    await render(
      <StoryWrapper
        data={{
          companies: [buildCompany({ id: 1, company_type, ...DRAWN_COUNTS })],
          deals: DEALS,
        }}
        initialEntries={["/companies/1/show"]}
      >
        {null}
      </StoryWrapper>,
    );

    await expect.poll(() => tabsIn(document)).toEqual(drawnTabs);
  },
);
