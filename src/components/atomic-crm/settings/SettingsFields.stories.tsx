import type { Meta } from "@storybook/react-vite";
import { CoreAdminContext, Form } from "ra-core";
import { useEffect, type CSSProperties } from "react";
import { useFormContext } from "react-hook-form";

import { SelectInput } from "@/components/admin/select-input";
import { TextInput } from "@/components/admin/text-input";

import pack from "../../../../docs/design/crm-redesign/regions.json";
import { toLayoutStep } from "../misc/redesign/parts.stories";

const specimenOf = (region: "default" | "error") => {
  const [left, top, width] = pack.components.regions[region].map(toLayoutStep);
  return {
    "data-region": region,
    style: { position: "absolute", left, top, width } satisfies CSSProperties,
  };
};

const InvalidDateInputWithoutMessage = () => {
  const { setError } = useFormContext();
  useEffect(() => {
    setError("signature_date", { type: "manual", message: "" });
  }, [setError]);
  return <TextInput source="signature_date" label="Signature date" />;
};

const RECORD = { id: 1, signature_date: "Jan 14, 2027" };
const RESET_OPTIONS = { keepErrors: true };

const meta = {
  title: "Settings/Fields",
  beforeEach: () => {
    const isDark = matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.classList.toggle("dark", isDark);
    return () => document.documentElement.classList.remove("dark");
  },
} satisfies Meta;

export default meta;

export const Drawn = () => (
  <CoreAdminContext>
    <Form record={RECORD} resetOptions={RESET_OPTIONS}>
      <div {...specimenOf("default")}>
        <SelectInput
          source="practice"
          label="Practice"
          emptyText="Select a practice"
          choices={[]}
        />
      </div>
      <div {...specimenOf("error")}>
        <InvalidDateInputWithoutMessage />
      </div>
    </Form>
  </CoreAdminContext>
);
