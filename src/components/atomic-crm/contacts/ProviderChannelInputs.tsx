import { Mail, Phone, Plus } from "lucide-react";
import get from "lodash/get";
import { useSimpleFormIterator, useTranslate, type Validator } from "ra-core";
import { useId } from "react";
import { useWatch } from "react-hook-form";
import { ArrayInput } from "@/components/admin/array-input";
import { RadioButtonGroupInput } from "@/components/admin/radio-button-group-input";
import { SimpleFormIterator } from "@/components/admin/simple-form-iterator";
import { TextInput } from "@/components/admin/text-input";
import { Button } from "@/components/ui/button";

import {
  isValidChannel,
  type ProviderChannel,
} from "../providers/supabase/provider-edit";
import { ChannelScopeBadge } from "./ChannelScopeBadge";

const SCOPE_CHOICES = [
  { id: "direct", name: "resources.contacts.channels.scope.direct" },
  { id: "shared", name: "resources.contacts.channels.scope.shared" },
];

const KIND_CHOICES = [
  { id: "email", name: "resources.contacts.channels.kind.email" },
  { id: "phone", name: "resources.contacts.channels.kind.phone" },
];

const validateChannel: Validator = (value, values, { finalSource }) => {
  if (!value?.trim()) return;
  const { kind, scope } = get(values, finalSource.replace(/\.value$/, ""));
  if (!isValidChannel({ kind, value })) {
    return `resources.contacts.channels.invalid.${kind}`;
  }
  if (scope === "shared" && values.company_id == null) {
    return "resources.contacts.channels.invalid.company";
  }
};

/** Saved channels are read-only: the server only accepts new ones. */
export const ProviderChannelInputs = () => {
  const translate = useTranslate();
  return (
    <>
      <SavedChannels />
      <ArrayInput
        source="channels_to_add"
        label="resources.contacts.channels.to_add"
        helperText={false}
      >
        <SimpleFormIterator
          disableReordering
          disableClear
          addButton={<AddChannelButton />}
        >
          <RadioButtonGroupInput
            row
            source="scope"
            label={false}
            aria-label={translate("resources.contacts.channels.scope.label")}
            choices={SCOPE_CHOICES}
            defaultValue="direct"
            helperText={false}
          />
          <RadioButtonGroupInput
            row
            source="kind"
            label={false}
            aria-label={translate("resources.contacts.channels.kind.label")}
            choices={KIND_CHOICES}
            defaultValue="email"
            helperText={false}
          />
          <TextInput
            source="value"
            label="resources.contacts.channels.value"
            helperText={false}
            validate={validateChannel}
          />
        </SimpleFormIterator>
      </ArrayInput>
    </>
  );
};

const AddChannelButton = () => {
  const translate = useTranslate();
  const { add } = useSimpleFormIterator();
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => add()}>
      <Plus aria-hidden />
      {translate("resources.contacts.channels.add")}
    </Button>
  );
};

const SavedChannels = () => {
  const translate = useTranslate();
  const labelId = useId();
  // Not from the record, which stays as it was opened when a conflict updates the form.
  const channels: ProviderChannel[] =
    useWatch({ name: "provider_channels" }) ?? [];

  return (
    <div className="flex flex-col gap-2 text-sm">
      <p id={labelId} className="text-muted-foreground">
        {translate("resources.contacts.channels.saved")}
      </p>
      {channels.length === 0 ? (
        <p>{translate("resources.contacts.channels.empty")}</p>
      ) : (
        <ul aria-labelledby={labelId} className="flex flex-col gap-2">
          {channels.map(({ scope, company_id, kind, value }) => {
            const Icon = kind === "email" ? Mail : Phone;
            return (
              <li
                key={`${scope}:${company_id}:${kind}:${value}`}
                className="flex flex-wrap items-center gap-2"
              >
                <Icon aria-hidden className="size-4 text-muted-foreground" />
                <span className="min-w-0 wrap-anywhere">{value}</span>
                <ChannelScopeBadge scope={scope} />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
