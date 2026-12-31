import type { Meta } from "@storybook/react-vite";
import { CreateBase } from "ra-core";

import { Dialog } from "@/components/ui/dialog";
import { StoryWrapper } from "@/test/StoryWrapper";

import pack from "../../../../docs/design/crm-redesign/regions.json";
import { toLayoutStep } from "../misc/redesign/parts.stories";
import { DealForm, DealFormContent } from "./DealDialog";
import {
  DealCompanyInput,
  DealFeeTermInputs,
  DealNameInput,
} from "./DealInputs";
import { NEW_DEAL_TERMS } from "./dealUtils";

const [left, top, width] =
  pack.components.regions["new-deal"].map(toLayoutStep);

const HIDE_BACKDROP_CSS = '[data-slot="dialog-overlay"] { display: none }';

const meta = {
  title: "Redesign/Deal dialogs",
  beforeEach: () => {
    const isDark = matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.classList.toggle("dark", isDark);
    return () => document.documentElement.classList.remove("dark");
  },
} satisfies Meta;

export default meta;

export const NewDeal = () => (
  <StoryWrapper>
    <style>{HIDE_BACKDROP_CSS}</style>
    <CreateBase resource="deals">
      <Dialog open>
        <DealFormContent
          data-region="new-deal"
          initialFocus={false}
          style={{
            position: "absolute",
            left,
            top,
            width,
            maxHeight: "none",
            translate: "none",
          }}
        >
          <DealForm title="New deal" defaultValues={NEW_DEAL_TERMS}>
            <DealNameInput />
            <DealCompanyInput />
            <DealFeeTermInputs />
          </DealForm>
        </DealFormContent>
      </Dialog>
    </CreateBase>
  </StoryWrapper>
);
