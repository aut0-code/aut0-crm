import type { Meta } from "@storybook/react-vite";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { CoreAdminContext, Form } from "ra-core";
import { type CSSProperties, type ReactNode, useEffect, useId } from "react";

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
import { StoryWrapper } from "@/test/StoryWrapper";

import parityData from "../../../../docs/design/crm-redesign/parity-data.json";
import pack from "../../../../docs/design/crm-redesign/regions.json";
import { FormSaveBar } from "../layout/FormToolbar";
import { Layout } from "../layout/Layout";
import { TopbarBreadcrumb } from "../layout/Topbar";
import {
  FormCard,
  FormChannelRow,
  FormRow,
  FormSection,
} from "../misc/redesign/FormSection";
import { PageTitle } from "../misc/redesign/PageTitle";
import { toLayoutStep } from "../misc/redesign/parts.stories";
import { PENDING_APPROVAL_COUNT_QUERY_KEY } from "../providers/supabase/approval-queue";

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

const DrawnForm = ({ style }: { style?: CSSProperties }) => (
  <Form>
    <FormCard
      data-region="form"
      style={style}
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
      <FormSection title="Context" note="Anything the next person should know.">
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
);

export const Drawn = () => (
  <CoreAdminContext>
    <DrawnForm style={{ position: "absolute", left, top, width }} />
  </CoreAdminContext>
);

const LENA_ROUTE = "/contacts/1";
const viewer = parityData.sales.find(({ key }) => key === parityData.viewer)!;

const DrawnPage = () => {
  const queryClient = useQueryClient();
  useEffect(() => {
    // Storybook has no Supabase backend, so the sidebar never asks for this number.
    queryClient.setQueryData(
      PENDING_APPROVAL_COUNT_QUERY_KEY,
      parityData.expected_totals.pending_drafts,
    );
  }, [queryClient]);

  return (
    <Layout>
      <div className="flex flex-col gap-6">
        <TopbarBreadcrumb
          links={[
            { to: "/contacts", label: "Contacts" },
            { to: `${LENA_ROUTE}/show`, label: "Lena Ortiz" },
          ]}
          current="Edit"
        />
        <PageTitle data-region="title" title="Edit contact" />
        <DrawnForm />
      </div>
    </Layout>
  );
};

/** The drawn form in the real shell. The layout stands in for the page at the route. */
export const DrawnScreen = () => (
  <StoryWrapper
    authProvider={{
      getIdentity: async () => ({
        id: viewer.key,
        fullName: `${viewer.first_name} ${viewer.last_name}`,
        administrator: viewer.administrator,
        crmRole: viewer.crm_role,
      }),
    }}
    initialEntries={[LENA_ROUTE]}
    layout={DrawnPage}
  >
    {null}
  </StoryWrapper>
);
