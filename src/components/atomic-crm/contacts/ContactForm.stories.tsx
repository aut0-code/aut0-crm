import type { Meta } from "@storybook/react-vite";
import { Plus, Trash2 } from "lucide-react";
import { CoreAdminContext, Form } from "ra-core";
import { useId, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

import pack from "../../../../docs/design/crm-redesign/regions.json";
import { FormSaveBar } from "../layout/FormToolbar";
import {
  FormCard,
  FormChannelRow,
  FormRow,
  FormSection,
} from "../misc/redesign/FormSection";
import { toLayoutStep } from "../misc/redesign/parts.stories";

const CHANNEL_TYPES = ["Work", "Home", "Other"].map((type) => ({
  value: type,
  label: type,
}));

const [left, top, width] = pack["contact-form"].regions.form.map(toLayoutStep);

const ignore = () => {};

const Field = ({
  label,
  children,
}: {
  label: string;
  children: (id: string) => ReactNode;
}) => {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-[1_1_220px] flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
    </div>
  );
};

const TextField = ({
  label,
  value,
  placeholder,
}: {
  label: string;
  value?: string;
  placeholder?: string;
}) => (
  <Field label={label}>
    {(id) => <Input id={id} defaultValue={value} placeholder={placeholder} />}
  </Field>
);

const SelectField = ({
  label,
  value = null,
  placeholder,
}: {
  label: string;
  value?: string | null;
  placeholder?: string;
}) => (
  <Field label={label}>
    {(id) => (
      <Select defaultValue={value}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {value && <SelectItem value={value}>{value}</SelectItem>}
        </SelectContent>
      </Select>
    )}
  </Field>
);

const AddButton = ({ children }: { children: ReactNode }) => (
  <Button type="button" variant="secondary" className="self-start">
    <Plus />
    {children}
  </Button>
);

const meta = {
  title: "Redesign/Contact form",
  beforeEach: () => {
    const isDark = matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.classList.toggle("dark", isDark);
    return () => document.documentElement.classList.remove("dark");
  },
} satisfies Meta;

export default meta;

export const Drawn = () => (
  <CoreAdminContext>
    <Form>
      <FormCard
        data-region="form"
        style={{ position: "absolute", left, top, width }}
        footer={
          <FormSaveBar
            start={
              <Button type="button" variant="destructive" size="lg">
                <Trash2 />
                Delete contact
              </Button>
            }
          >
            <Button type="button" variant="secondary" size="lg">
              Cancel
            </Button>
            <Button type="button" size="lg">
              Save contact
            </Button>
          </FormSaveBar>
        }
      >
        <FormSection title="Person" note="Who they are and where they work.">
          <FormRow>
            <TextField label="First name (required)" value="Lena" />
            <TextField label="Last name (required)" value="Ortiz" />
          </FormRow>
          <FormRow>
            <TextField label="Title or specialty" value="Orthopedic surgery" />
            <SelectField label="Practice" value="Summit Ortho" />
          </FormRow>
          <FormRow>
            <SelectField label="Gender" placeholder="Choose" />
            <TextField
              label="LinkedIn"
              placeholder="https://www.linkedin.com/in/"
            />
          </FormRow>
        </FormSection>
        <FormSection
          title="Reach"
          note="A direct channel reaches this person. A shared office inbox is read by several people."
        >
          <FormChannelRow
            valueId="email"
            valueLabel="Email address"
            valueControl={
              <Input
                id="email"
                type="email"
                defaultValue="lena.ortiz@example.com"
              />
            }
            typeId="email-type"
            typeLabel="Type"
            typeValue="Work"
            typeOptions={CHANNEL_TYPES}
            removeLabel="Remove email"
            onRemove={ignore}
          />
          <AddButton>Add email</AddButton>
          <FormChannelRow
            valueId="phone"
            valueLabel="Phone number"
            valueControl={
              <Input id="phone" type="tel" defaultValue="(555) 010-0142" />
            }
            typeId="phone-type"
            typeLabel="Type"
            typeValue="Work"
            typeOptions={CHANNEL_TYPES}
            removeLabel="Remove phone"
            onRemove={ignore}
          />
          <AddButton>Add phone</AddButton>
        </FormSection>
        <FormSection
          title="Context"
          note="Anything the next person should know."
        >
          <FormRow>
            <Field label="Background">
              {(id) => (
                <Textarea
                  id={id}
                  className="h-20 resize-y"
                  defaultValue="Surgeon owner. Shares buying decisions with one partner."
                />
              )}
            </Field>
          </FormRow>
          <FormRow>
            <SelectField label="Account manager" value="Riley Chen" />
            <SelectField label="Tags" value="Owner operator, Colorado" />
          </FormRow>
        </FormSection>
      </FormCard>
    </Form>
  </CoreAdminContext>
);
