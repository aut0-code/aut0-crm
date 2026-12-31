import type { Meta } from "@storybook/react-vite";
import { ListFilter, Plus, RefreshCw, Stethoscope, Upload } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

import { Button } from "@/components/ui/button";

import pack from "../../../../../docs/design/crm-redesign/regions.json";
import { AgreementProgress, AgreementProgressMini } from "./AgreementProgress";
import { AlertBanner } from "./AlertBanner";
import { EmptyState } from "./EmptyState";
import { AppliedFilterPill, FilterPill } from "./FilterPill";
import { ListSkeleton } from "./ListSkeleton";
import { SegmentedControl } from "./SegmentedControl";
import { Toast } from "./Toast";
import { UnderlineTabs } from "./UnderlineTabs";

/**
 * Chromium lays out in steps of 1/64 px and drops the rest. The boxes in the
 * pack are rounded to 1/100 px, so some would land one step before the board's.
 */
const LAYOUT_STEPS_PER_PX = 64;
export const toLayoutStep = (length: number) =>
  Math.round(length * LAYOUT_STEPS_PER_PX) / LAYOUT_STEPS_PER_PX;

const specimensOf =
  <Region extends string>(regions: Record<Region, number[]>) =>
  (region: Region) => {
    const [left, top, width] = regions[region].map(toLayoutStep);
    return {
      "data-region": region,
      style: { position: "absolute", left, top, width } satisfies CSSProperties,
    };
  };

const component = specimensOf(pack.components.regions);
const state = specimensOf(pack.states.regions);

const ignore = () => {};

const Sheet = ({ children }: { children: ReactNode }) => (
  <div className="text-[15px] leading-[1.45]">{children}</div>
);

const meta = {
  title: "Redesign/Parts",
  excludeStories: ["toLayoutStep"],
  beforeEach: () => {
    const isDark = matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.classList.toggle("dark", isDark);
    return () => document.documentElement.classList.remove("dark");
  },
} satisfies Meta;

export default meta;

export const Components = () => (
  <Sheet>
    <div {...component("segmented-control")}>
      <SegmentedControl
        aria-label="Contacts shown"
        options={[
          { value: "all", label: "All" },
          { value: "priority", label: "Priority" },
        ]}
        value="all"
        onChange={ignore}
      />
    </div>
    <div
      className="flex flex-wrap gap-2"
      {...component("filters-unset-and-applied")}
    >
      <FilterPill>Practice</FilterPill>
      <AppliedFilterPill
        label="Contactable"
        removeLabel="Remove filter Contactable"
        onRemove={ignore}
      />
    </div>
    <UnderlineTabs
      tabs={[
        { value: "overview", label: "Overview" },
        { value: "contacts", label: "Contacts 4" },
        { value: "deals", label: "Deals 2" },
      ]}
      value="overview"
      onChange={ignore}
      {...component("tabs")}
    />
    <AgreementProgress
      steps={[
        { key: "initial", label: "Initial", detail: "Dec 2" },
        { key: "in-discussion", label: "In discussion" },
        { key: "won", label: "Won", detail: "Signed Dec 22" },
        { key: "onboarded", label: "Onboarded", detail: "Not yet" },
        { key: "first-use", label: "First use", detail: "Not yet" },
      ]}
      current={2}
      {...component("agreement-progress-on-a-deal")}
    />
    <AgreementProgressMini
      stepCount={5}
      current={0}
      label="Step 1 of 5: Initial"
      {...component("agreement-progress-on-a-deal-2")}
    />
  </Sheet>
);

export const States = () => (
  <Sheet>
    <ListSkeleton aria-label="Loading contacts" {...state("loading-a-list")} />
    <EmptyState
      icon={Stethoscope}
      title="No contacts yet"
      description="Import a list or add the first person by hand."
      actions={
        <>
          <Button>
            <Upload />
            Import contacts
          </Button>
          <Button variant="secondary">
            <Plus />
            New contact
          </Button>
        </>
      }
      {...state("no-contacts-yet")}
    />
    <EmptyState
      icon={ListFilter}
      title="No contacts match these filters"
      description="Remove a filter to see more people."
      actions={<Button variant="secondary">Clear filters</Button>}
      {...state("filters-match-nothing")}
    />
    <AlertBanner
      tone="error"
      action={
        <Button variant="secondary">
          <RefreshCw />
          Retry
        </Button>
      }
      {...state("a-list-did-not-load")}
    >
      Contacts could not be loaded.
    </AlertBanner>
    <AlertBanner
      tone="warning"
      action={<Button variant="secondary">Load the new version</Button>}
      {...state("the-draft-changed-while-open")}
    >
      This draft changed after you opened it. Nothing was approved or sent.
      Review the new version.
    </AlertBanner>
    <AlertBanner
      tone="error"
      action={<Button variant="secondary">Reject</Button>}
      {...state("a-recipient-is-blocked")}
    >
      This draft cannot be approved because it has a do-not-contact recipient.
      You can still reject it.
    </AlertBanner>
    <Toast
      type="success"
      message="Follow-up marked done"
      action={{ label: "Undo", onClick: ignore }}
      {...state("saved-with-undo")}
    />
  </Sheet>
);
