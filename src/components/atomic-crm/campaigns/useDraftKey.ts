import { useEffect, useState } from "react";

import {
  getDraftKey,
  isOwnDraft,
  listDraftKeys,
  readDraft,
  type CampaignDraft,
} from "./campaignDraft";

/** After a reload, the browser may still be releasing the lock of the previous page. */
const OWN_LOCK_WAIT_MS = 1000;
const LOCK_WAIT_MS = 250;

/**
 * Holds the draft until `signal` aborts. The browser also releases it when the tab closes, so a draft
 * without a lock is one that nobody has open.
 */
const lockDraft = (
  key: string,
  signal: AbortSignal,
  waitMs: number,
): Promise<boolean> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    const hold = () =>
      new Promise<void>((release) => {
        resolve(!signal.aborted);
        if (signal.aborted) return release();
        signal.addEventListener("abort", () => release(), { once: true });
      });
    const giveUp = AbortSignal.any([signal, AbortSignal.timeout(waitMs)]);
    navigator.locks
      .request(key, { signal: giveUp }, hold)
      .catch(() => resolve(false));
  });

const claimDraft = async (
  scope: string,
  canResume: (draft: CampaignDraft) => boolean,
  signal: AbortSignal,
): Promise<string> => {
  const isResumable = (key: string) => {
    const draft = readDraft(key);
    return draft !== null && canResume(draft);
  };
  for (const key of listDraftKeys(scope).filter(isResumable)) {
    const waitMs = isOwnDraft(scope, key) ? OWN_LOCK_WAIT_MS : LOCK_WAIT_MS;
    const isLocked = await lockDraft(key, signal, waitMs);
    // Another tab may have saved the draft before it released the lock.
    if (isLocked && isResumable(key)) return key;
  }
  const key = getDraftKey(scope, crypto.randomUUID());
  await lockDraft(key, signal, LOCK_WAIT_MS);
  return key;
};

/** Resumes a draft that no other tab has open, or starts a new one. Null while it looks for one. */
export const useDraftKey = (
  scope: string,
  canResume: (draft: CampaignDraft) => boolean,
): string | null => {
  const [draftKey, setDraftKey] = useState<string | null>(null);
  const [canResumeAtStart] = useState(() => canResume);

  useEffect(() => {
    const controller = new AbortController();
    claimDraft(scope, canResumeAtStart, controller.signal).then((key) => {
      if (!controller.signal.aborted) setDraftKey(key);
    });
    return () => controller.abort();
  }, [scope, canResumeAtStart]);

  return draftKey;
};
