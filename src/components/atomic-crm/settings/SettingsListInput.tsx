import { Plus, Trash2 } from "lucide-react";
import {
  useSimpleFormIterator,
  useSimpleFormIteratorItem,
  useTranslate,
  type InputProps,
} from "ra-core";
import type { ReactElement } from "react";

import { ArrayInput } from "@/components/admin/array-input";
import { SimpleFormIterator } from "@/components/admin/simple-form-iterator";
import { TextInput } from "@/components/admin/text-input";
import { Button } from "@/components/ui/button";

export const SettingsListInput = ({
  source,
  label,
  validate,
  isReorderable = false,
  extraInput,
}: {
  source: string;
  label: string;
  validate?: InputProps["validate"];
  isReorderable?: boolean;
  extraInput?: ReactElement;
}) => {
  const labelInput = (
    <TextInput
      key="label"
      source="label"
      label={false}
      helperText={false}
      className="flex-1"
    />
  );
  return (
    <ArrayInput
      source={source}
      label={label}
      helperText={false}
      validate={validate}
      className="*:data-[slot=label]:leading-[1.45] *:data-[slot=label]:text-foreground"
    >
      <SimpleFormIterator
        inline
        disableClear
        disableReordering={!isReorderable}
        addButton={<AddButton />}
        removeButton={<RemoveButton />}
        className="flex flex-col gap-3 [&_.simple-form-iterator-item-actions]:h-10 [&>ul>li]:border-b-0 [&>ul>li]:pb-0"
      >
        {extraInput ? [labelInput, extraInput] : labelInput}
      </SimpleFormIterator>
    </ArrayInput>
  );
};

const AddButton = () => {
  const translate = useTranslate();
  const { add } = useSimpleFormIterator();
  return (
    <Button type="button" variant="secondary" onClick={() => add()}>
      <Plus />
      {translate("ra.action.add")}
    </Button>
  );
};

const RemoveButton = () => {
  const translate = useTranslate();
  const { remove } = useSimpleFormIteratorItem();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-lg"
      aria-label={translate("ra.action.remove")}
      onClick={() => remove()}
    >
      <Trash2 />
    </Button>
  );
};
