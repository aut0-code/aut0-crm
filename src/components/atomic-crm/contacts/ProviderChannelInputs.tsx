import { Mail, Phone, Plus } from "lucide-react";
import get from "lodash/get";
import {
  useInput,
  useTranslate,
  ValidationError,
  type Validator,
} from "ra-core";
import { useId, useRef } from "react";
import {
  useFieldArray,
  useWatch,
  type FieldArrayWithId,
} from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { FormChannelRow } from "../misc/redesign/FormSection";
import {
  isValidChannel,
  type ProviderChannel,
} from "../providers/supabase/provider-edit";
import { ChannelScopeBadge } from "./ChannelScopeBadge";

type ChannelKind = ProviderChannel["kind"];

const CHANNEL_KINDS: ChannelKind[] = ["email", "phone"];
const CHANNEL_SCOPES: ProviderChannel["scope"][] = ["direct", "shared"];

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
  const { fields, append, remove } = useFieldArray({ name: "channels_to_add" });
  const rows = fields as (FieldArrayWithId & Pick<ProviderChannel, "kind">)[];

  return (
    <>
      <SavedChannels />
      <div
        role="group"
        aria-label={translate("resources.contacts.channels.to_add")}
        className="flex flex-col gap-4"
      >
        {CHANNEL_KINDS.map((kind) => (
          <NewChannels
            key={kind}
            kind={kind}
            rows={rows
              .map((row, index) => ({ id: row.id, kind: row.kind, index }))
              .filter((row) => row.kind === kind)}
            onAdd={() => append({ kind, scope: "direct", value: "" })}
            onRemove={remove}
          />
        ))}
      </div>
    </>
  );
};

const NewChannels = ({
  kind,
  rows,
  onAdd,
  onRemove,
}: {
  kind: ChannelKind;
  rows: { id: string; index: number }[];
  onAdd: () => void;
  onRemove: (index: number) => void;
}) => {
  const translate = useTranslate();
  const addRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      {rows.map(({ id, index }) => (
        <NewChannelRow
          key={id}
          kind={kind}
          source={`channels_to_add.${index}`}
          onRemove={() => {
            onRemove(index);
            addRef.current?.focus();
          }}
        />
      ))}
      <Button
        ref={addRef}
        type="button"
        variant="secondary"
        className="self-start"
        onClick={onAdd}
      >
        <Plus aria-hidden />
        {translate(`resources.contacts.channels.${kind}.add`)}
      </Button>
    </>
  );
};

const NewChannelRow = ({
  kind,
  source,
  onRemove,
}: {
  kind: ChannelKind;
  source: string;
  onRemove: () => void;
}) => {
  const translate = useTranslate();
  const value = useInput({
    source: `${source}.value`,
    validate: validateChannel,
  });
  const scope = useInput({ source: `${source}.scope` });
  const { invalid, error } = value.fieldState;

  return (
    <FormChannelRow
      valueId={value.id}
      valueLabel={translate(`crm.forms.contact.${kind}`)}
      valueControl={
        <Input
          {...value.field}
          id={value.id}
          inputMode={kind === "email" ? "email" : "tel"}
          aria-invalid={invalid}
          aria-describedby={invalid ? `${value.id}-error` : undefined}
        />
      }
      typeId={scope.id}
      typeLabel={translate("resources.contacts.channels.scope.label")}
      typeValue={scope.field.value}
      typeOptions={CHANNEL_SCOPES.map((option) => ({
        value: option,
        label: translate(`resources.contacts.channels.scope.${option}`),
      }))}
      onTypeChange={scope.field.onChange}
      removeLabel={translate(`resources.contacts.channels.${kind}.remove`)}
      onRemove={onRemove}
      error={error?.message && <ValidationError error={error.message} />}
    />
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
