import { createContext, useContext, type RefObject } from "react";

import type { OutreachDraft } from "../providers/supabase/compose-draft";
import type { useContactOutreach } from "./useContactOutreach";
import type { DraftContent } from "./useOutreachDrafts";

export type EditedDraft = { draft: OutreachDraft; saved: DraftContent };

type OutreachDraftContextValue = {
  status: ReturnType<typeof useContactOutreach>;
  /** Null starts a new draft. */
  openEditor: (edited: EditedDraft | null) => void;
  draftsRef: RefObject<HTMLDivElement | null>;
};

export const OutreachDraftContext =
  createContext<OutreachDraftContextValue | null>(null);

export const useOutreachDraftContext = () => {
  const context = useContext(OutreachDraftContext);
  if (!context) {
    throw new Error(
      "useOutreachDraftContext must be used within an OutreachDraftProvider",
    );
  }
  return context;
};
