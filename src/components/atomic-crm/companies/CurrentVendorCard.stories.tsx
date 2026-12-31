import type { Meta } from "@storybook/react-vite";

import { Dialog } from "@/components/ui/dialog";

import pack from "../../../../docs/design/crm-redesign/regions.json";
import { toLayoutStep } from "../misc/redesign/parts.stories";
import { CurrentVendorCard } from "./CurrentVendorCard";
import { CurrentVendorDialogPanel } from "./CurrentVendorDialog";

import { StoryWrapper, buildCompany } from "@/test/StoryWrapper";

const boxOf = (region: keyof typeof pack.components.regions) => {
  const [left, top, width] = pack.components.regions[region].map(toLayoutStep);
  return { left, top, width };
};

const meta = {
  title: "Atomic CRM/Companies/Current Vendor Card",
  beforeEach: () => {
    const isDark = matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.classList.toggle("dark", isDark);
    return () => document.documentElement.classList.remove("dark");
  },
} satisfies Meta;

export default meta;

export const NotKnownYet = () => (
  <StoryWrapper>
    <div className="absolute" style={boxOf("not-known-yet")}>
      <CurrentVendorCard company={buildCompany()} />
    </div>
  </StoryWrapper>
);

const ignore = () => {};

export const AddWhoAProviderUsesToday = () => (
  <StoryWrapper>
    <Dialog>
      <div className="absolute" style={boxOf("add-who-a-provider-uses-today")}>
        <CurrentVendorDialogPanel
          company={buildCompany({
            vendor_arrangement: "outside_vendor",
            vendor_name: "Meridian Claims Law",
            vendor_type: "law_firm",
            vendor_handles: "NSA disputes",
            vendor_known:
              "Works on contingency. The group says updates are slow.",
            vendor_source: "Call",
            vendor_learned_on: "2026-12-23",
          })}
          onCancel={ignore}
          onSave={ignore}
        />
      </div>
    </Dialog>
  </StoryWrapper>
);
