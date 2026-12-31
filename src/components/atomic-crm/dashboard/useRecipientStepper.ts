import { useState } from "react";

import type { ApprovalDraft } from "../providers/supabase/approval-queue";

export const useRecipientStepper = ({ recipients }: ApprovalDraft) => {
  const [index, setIndex] = useState(0);
  const count = recipients.length;
  const step = (offset: number) => setIndex((index + offset + count) % count);
  return { recipient: recipients[index], position: index + 1, count, step };
};
