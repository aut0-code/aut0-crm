import { Pencil } from "lucide-react";
import { RecordContextProvider, useTranslate } from "ra-core";
import { useState } from "react";
import { DeleteButton } from "@/components/admin/delete-button";
import { Button } from "@/components/ui/button";

import { FormSection } from "../misc/redesign/FormSection";
import { TagEditModal } from "../tags/TagEditModal";
import { getTagStyle } from "../tags/getTagStyle";
import { useTags } from "../tags/useTags";
import type { Tag } from "../types";

export const SettingsTags = () => {
  const translate = useTranslate();
  const { data: tags } = useTags();
  const [editedTag, setEditedTag] = useState<Tag>();

  return (
    <FormSection
      id="tags"
      title={translate("resources.tags.name", { smart_count: 2 })}
    >
      {tags?.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {translate("resources.tags.empty")}
        </p>
      )}
      {tags?.map((tag) => (
        <div key={tag.id} className="flex flex-wrap items-center gap-2">
          <span
            className="inline-flex min-h-6 min-w-0 items-center rounded-full px-[9px] text-[12.5px] font-medium wrap-anywhere"
            style={getTagStyle(tag.color)}
          >
            {tag.name}
          </span>
          <div className="ml-auto flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setEditedTag(tag)}
            >
              <Pencil />
              {translate("ra.action.edit")}
            </Button>
            <RecordContextProvider value={tag}>
              <DeleteButton
                resource="tags"
                redirect={false}
                variant="destructive"
                className=""
              />
            </RecordContextProvider>
          </div>
        </div>
      ))}
      {editedTag && (
        <TagEditModal
          tag={editedTag}
          open
          onClose={() => setEditedTag(undefined)}
        />
      )}
    </FormSection>
  );
};
