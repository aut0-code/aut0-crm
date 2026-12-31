import { useNotify, useUpdate } from "ra-core";

import type { Contact } from "../types";

export const useContactStatusUpdate = (record?: Contact) => {
  const [update] = useUpdate<Contact>();
  const notify = useNotify();

  return (nextStatus: string) => {
    if (!record || nextStatus === record.status) return;

    update(
      "contacts",
      {
        id: record.id,
        data: { status: nextStatus },
        previousData: record,
      },
      {
        mutationMode: "optimistic",
        onError: (error) => {
          notify(
            typeof error === "string"
              ? error
              : error?.message || "ra.notification.http_error",
            {
              type: "error",
              messageArgs: {
                _: typeof error === "string" ? error : error?.message,
              },
            },
          );
        },
      },
    );
  };
};
