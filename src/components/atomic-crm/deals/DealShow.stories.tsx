import type { Meta } from "@storybook/react-vite";
import { ResourceContextProvider } from "ra-core";

import type { Company, Deal, DealNote } from "../types";
import pack from "../../../../docs/design/crm-redesign/regions.json";
import { toLayoutStep } from "../misc/redesign/parts.stories";
import { DealShow } from "./DealShow";
import { EstimateCard } from "./EstimateCard";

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

export const LINKED_VENDOR_ID = 2;

const OpenDeal = ({
  company,
  deal,
  notes = [],
}: {
  company?: Partial<Company>;
  deal?: Partial<Deal>;
  notes?: DealNote[];
}) => (
  <StoryWrapper
    data={{
      companies: [
        buildCompany(company),
        buildCompany({
          id: LINKED_VENDOR_ID,
          name: "Example RCM",
          company_type: "rcm",
        }),
      ],
      deals: [buildDeal({ fee_percent: 15, term_months: 12, ...deal })],
      deal_notes: notes,
    }}
  >
    <ResourceContextProvider value="deals">
      <DealShow open id="1" />
    </ResourceContextProvider>
  </StoryWrapper>
);

export const Terms = ({ deal }: { deal?: Partial<Deal> }) => (
  <OpenDeal deal={deal} />
);

export const VendorKnown = ({ company }: { company?: Partial<Company> }) => (
  <OpenDeal
    company={{
      vendor_arrangement: "outside_vendor",
      vendor_name: "Example Claims Law",
      vendor_handles: "NSA disputes",
      ...company,
    }}
  />
);

export const RcmCompany = () => (
  <VendorKnown company={{ company_type: "rcm" }} />
);

export const WithNotes = ({ notes }: { notes?: Partial<DealNote>[] }) => (
  <OpenDeal
    notes={(notes ?? [{}]).map((note, index) => ({
      id: index + 1,
      deal_id: 1,
      sales_id: 0,
      date: "2025-01-10T09:00:00.000Z",
      text: "Earlier note",
      ...note,
    }))}
  />
);

/** The deal of the design board, with the same rows in every section. */
export const BoardDeal = () => (
  <StoryWrapper
    data={{
      companies: [
        buildCompany({
          vendor_arrangement: "outside_vendor",
          vendor_name: "Example Claims Law",
          vendor_handles: "NSA disputes",
        }),
      ],
      contacts: [
        buildContact({ id: 1, status: "hot" }),
        buildContact({ id: 2, status: "in-contract" }),
      ],
      deals: [
        buildDeal({
          stage: "in-discussion",
          fee_percent: 15,
          term_months: 12,
          cases_per_month: 60,
          win_rate_percent: 70,
          average_award: 1200,
          amount: 90720,
          description: "Four surgeons at two locations.",
          contact_ids: [1, 2],
        }),
      ],
      deal_notes: [
        {
          id: 1,
          deal_id: 1,
          sales_id: 0,
          date: "2025-01-10T09:00:00.000Z",
          text: "Earlier note",
        },
      ],
    }}
  >
    <ResourceContextProvider value="deals">
      <DealShow open id="1" />
    </ResourceContextProvider>
  </StoryWrapper>
);

const [left, top, width] =
  pack.components.regions["not-enough-to-estimate-yet"].map(toLayoutStep);

export const NotEnoughToEstimate = () => (
  <StoryWrapper>
    <div style={{ position: "absolute", left, top, width }}>
      <EstimateCard deal={buildDeal({ amount: null })} />
    </div>
  </StoryWrapper>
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
