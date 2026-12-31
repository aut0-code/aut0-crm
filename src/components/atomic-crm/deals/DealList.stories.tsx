import type { Meta } from "@storybook/react-vite";
import type { DataProvider } from "ra-core";

import { createDataProvider } from "../providers/fakerest";

import {
  StoryWrapper,
  buildCompany,
  buildDeal,
  buildDealWithRequiredFieldsOnly,
  buildSale,
  createCrmDb,
} from "@/test/StoryWrapper";

const meta = {
  title: "Atomic CRM/Deals/Deal List",
  parameters: {
    layout: "fullscreen",
  },
} satisfies Meta;

export default meta;

export const OwnerFilter = ({ viewerHasDeals = true }) => (
  <StoryWrapper
    data={{
      companies: [buildCompany()],
      deals: [
        ...(viewerHasDeals ? [buildDeal({ id: 1, name: "Jane deal" })] : []),
        buildDeal({ id: 2, index: 1, name: "Marie deal", sales_id: 1 }),
      ],
      sales: [
        buildSale(),
        buildSale({
          administrator: false,
          email: "mariecurie@atomic.dev",
          first_name: "Marie",
          id: 1,
          last_name: "Curie",
          user_id: "1",
        }),
      ],
    }}
    initialEntries={["/deals"]}
  >
    {null}
  </StoryWrapper>
);

export const ArchivedDeals = ({
  canLoadArchived = () => true,
}: {
  canLoadArchived?: () => boolean;
}) => {
  const dataProvider = createDataProvider({
    db: createCrmDb({
      companies: [buildCompany()],
      deals: [
        buildDeal({ id: 1, name: "Open deal" }),
        buildDeal({
          id: 2,
          name: "Old deal",
          archived_at: "2025-03-01T09:00:00.000Z",
        }),
      ],
    }),
    latency: 0,
    silent: true,
  });
  const getList = ((resource, params) =>
    "archived_at@not.is" in (params.filter ?? {}) && !canLoadArchived()
      ? Promise.reject(new Error("Offline"))
      : dataProvider.getList(resource, params)) as DataProvider["getList"];
  return (
    <StoryWrapper
      dataProvider={{ ...dataProvider, getList }}
      initialEntries={["/deals"]}
    >
      {null}
    </StoryWrapper>
  );
};

// The path opens the board, a deal page (/deals/1/show) or its edit form (/deals/1)
export const RequiredFieldsOnly = ({ path = "/deals" }: { path?: string }) => (
  <StoryWrapper
    data={{ deals: [buildDealWithRequiredFieldsOnly()] }}
    initialEntries={[path]}
  >
    {null}
  </StoryWrapper>
);
