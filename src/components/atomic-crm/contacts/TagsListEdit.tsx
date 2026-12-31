import { Edit, Plus } from "lucide-react";
import { useTranslate } from "ra-core";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { TagChip } from "../tags/TagChip";
import { TagCreateModal } from "../tags/TagCreateModal";
import { getTagStyle } from "../tags/getTagStyle";
import { useContactTagEdits } from "./useContactTagEdits";

export const TagsListEdit = () => {
  const [open, setOpen] = useState(false);
  const translate = useTranslate();
  const { tags, unselectedTags, isPending, addTag, removeTag } =
    useContactTagEdits();

  const openTagCreateDialog = () => {
    setOpen(true);
  };

  const handleTagCreateClose = () => {
    setOpen(false);
  };

  if (isPending) return null;

  return (
    <div className="flex flex-wrap gap-2">
      {tags?.map((tag) => (
        <div key={tag.id}>
          <TagChip tag={tag} onUnlink={() => removeTag(tag.id)} />
        </div>
      ))}

      <div>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="outline"
                size="sm"
                className="h-9 md:h-6 cursor-pointer"
              />
            }
          >
            <Plus className="w-4 h-4 md:w-3 md:h-3 mr-1" />
            {translate("resources.tags.action.add")}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center">
            {unselectedTags?.map((tag) => (
              <DropdownMenuItem key={tag.id} onClick={() => addTag(tag.id)}>
                <Badge
                  variant="secondary"
                  className="text-sm md:text-xs font-normal text-black"
                  style={getTagStyle(tag.color)}
                >
                  {tag.name}
                </Badge>
              </DropdownMenuItem>
            ))}
            <DropdownMenuItem onClick={openTagCreateDialog}>
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-start p-0 cursor-pointer text-base md:text-sm"
              >
                <Edit className="w-4 h-4 md:w-3 md:h-3 mr-2" />
                {translate("resources.tags.action.create")}
              </Button>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <TagCreateModal
        open={open}
        onClose={handleTagCreateClose}
        onSuccess={(tag) => addTag(tag.id)}
      />
    </div>
  );
};
