import { useGetMany, useRecordContext, useUpdate } from "ra-core";

import { useTags } from "../tags/useTags";
import type { Contact, Tag } from "../types";

export const useContactTagEdits = () => {
  const record = useRecordContext<Contact>();
  const { data: allTags, isPending: isPendingAllTags } = useTags({
    perPage: 10,
  });
  const { data: tags, isPending: isPendingRecordTags } = useGetMany<Tag>(
    "tags",
    { ids: record?.tags },
    { enabled: record && record.tags && record.tags.length > 0 },
  );
  const [update] = useUpdate<Contact>();
  const tagIds: number[] = record?.tags ?? [];

  const saveTags = async (ids: number[]) => {
    if (!record) {
      throw new Error("No contact record found");
    }
    await update("contacts", {
      id: record.id,
      data: { tags: ids },
      previousData: record,
    });
  };

  return {
    tags,
    unselectedTags: allTags?.filter(({ id }) => !tagIds.includes(id)),
    isPending: isPendingRecordTags || isPendingAllTags,
    addTag: (id: number) => saveTags([...tagIds, id]),
    removeTag: (id: number) => saveTags(tagIds.filter((tagId) => tagId !== id)),
  };
};
