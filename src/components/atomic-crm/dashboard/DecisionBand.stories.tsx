import type { Meta } from "@storybook/react-vite";
import { CoreAdminContext } from "ra-core";
import { MemoryRouter } from "react-router";

import pack from "../../../../docs/design/crm-redesign/regions.json";
import { testI18nProvider } from "../providers/commons/i18nProvider";
import { DecisionBandView } from "./DecisionBand";

const [left, top, width] =
  pack.states.regions["decision-band-when-nothing-is-pending"];

const meta = {
  title: "Atomic CRM/Dashboard/DecisionBand",
  beforeEach: () => {
    const isDark = matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.classList.toggle("dark", isDark);
    return () => document.documentElement.classList.remove("dark");
  },
} satisfies Meta;

export default meta;

export const NothingPending = () => (
  <MemoryRouter>
    <CoreAdminContext i18nProvider={testI18nProvider}>
      <div className="absolute" style={{ left, top, width }}>
        <DecisionBandView
          state={{ status: "ready", drafts: [], total: 0, canApprove: true }}
          variant="desktop"
        />
      </div>
    </CoreAdminContext>
  </MemoryRouter>
);
