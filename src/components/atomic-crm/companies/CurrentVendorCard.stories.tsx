import type { Meta } from "@storybook/react-vite";

import pack from "../../../../docs/design/crm-redesign/regions.json";
import { toLayoutStep } from "../misc/redesign/parts.stories";
import { CurrentVendorCard } from "./CurrentVendorCard";

import { StoryWrapper, buildCompany } from "@/test/StoryWrapper";

const [left, top, width] =
  pack.components.regions["not-known-yet"].map(toLayoutStep);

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
    <div className="absolute" style={{ left, top, width }}>
      <CurrentVendorCard company={buildCompany()} />
    </div>
  </StoryWrapper>
);
