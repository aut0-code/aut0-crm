import type { Meta } from "@storybook/react-vite";
import { ResourceContextProvider } from "ra-core";

import type { Deal } from "../types";
import { DealShow } from "./DealShow";

import {
  StoryWrapper,
  buildCompany,
  buildContact,
  buildDeal,
} from "@/test/StoryWrapper";

const meta = {
  title: "Atomic CRM/Deals/Deal Show",
  parameters: {
    layout: "fullscreen",
  },
} satisfies Meta;

export default meta;

export const ClosingDate = ({
  expectedClosingDate = "2020-01-15",
}: {
  expectedClosingDate?: string | null;
}) => (
  <StoryWrapper
    data={{
      companies: [buildCompany()],
      deals: [buildDeal({ expected_closing_date: expectedClosingDate })],
    }}
  >
    <ResourceContextProvider value="deals">
      <DealShow open id="1" />
    </ResourceContextProvider>
  </StoryWrapper>
);

const ClosedDeal = ({ outcome }: { outcome: Partial<Deal> }) => (
  <StoryWrapper
    data={{ companies: [buildCompany()], deals: [buildDeal(outcome)] }}
  >
    <ResourceContextProvider value="deals">
      <DealShow open id="1" />
    </ResourceContextProvider>
  </StoryWrapper>
);

export const Won = ({
  onboardedOn = "2026-02-10",
}: {
  onboardedOn?: string | null;
}) => (
  <ClosedDeal
    outcome={{
      stage: "won",
      signed_on: "2026-01-15",
      signature_evidence: "Countersigned agreement on file",
      onboarded_on: onboardedOn,
      first_used_on: null,
    }}
  />
);

export const Lost = () => (
  <ClosedDeal
    outcome={{ stage: "lost", lost_reason: "Chose another vendor" }}
  />
);

const DELETED_CONTACT_ID = 99;

export const WithDeletedContact = ({ path = "/deals/1/show" }) => (
  <StoryWrapper
    data={{
      companies: [buildCompany()],
      contacts: [
        buildContact({ id: 1, first_name: "Avery", last_name: "Doctor" }),
        buildContact({ id: 2, first_name: "Blake", last_name: "Doctor" }),
      ],
      deals: [buildDeal({ contact_ids: [1, 2, DELETED_CONTACT_ID] })],
    }}
    initialEntries={[path]}
  >
    {null}
  </StoryWrapper>
);
