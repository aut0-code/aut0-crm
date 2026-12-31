import { useInput, useTranslate, type Identifier } from "ra-core";
import { useId } from "react";
import { FormField, FormLabel } from "@/components/admin/form";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { useTags } from "../tags/useTags";

export const ContactTagsInput = ({ className }: { className?: string }) => {
  const translate = useTranslate();
  const labelId = useId();
  const { id, field } = useInput({ source: "tags" });
  const { data: tags, isPending, error } = useTags();
  const selected: Identifier[] = field.value || [];
  const placeholder = error
    ? "crm.forms.contact.tags_error"
    : "crm.forms.contact.gender_placeholder";

  const toNames = (ids: Identifier[]) =>
    ids
      .map((tagId) => tags?.find((tag) => tag.id === tagId)?.name)
      .filter(Boolean)
      .join(", ");

  return (
    <FormField id={id} name={field.name} className={className}>
      <FormLabel id={labelId}>{translate("crm.forms.contact.tags")}</FormLabel>
      <Select multiple value={selected} onValueChange={field.onChange}>
        <SelectTrigger
          ref={field.ref}
          className="w-full min-w-0"
          disabled={!tags}
          aria-labelledby={labelId}
        >
          <SelectValue>
            {(ids: Identifier[]) => (
              <span className="truncate">
                {toNames(ids) || (!isPending && translate(placeholder))}
              </span>
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {tags?.length === 0 && (
            <p className="px-2.5 py-1.5 text-sm text-muted-foreground">
              {translate("resources.tags.empty")}
            </p>
          )}
          {tags?.map((tag) => (
            <SelectItem key={tag.id} value={tag.id}>
              {tag.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FormField>
  );
};
