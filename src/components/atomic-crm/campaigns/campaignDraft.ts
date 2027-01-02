import type { Identifier } from "ra-core";

import {
  readAudienceFilter,
  writeAudienceFilter,
  type CampaignAudienceState,
} from "../providers/supabase/campaigns";

export type CampaignDraft = {
  name: string;
  audience: CampaignAudienceState;
  /** Building the people deletes their messages, so a rename must not do it. */
  mustBuildPeople: boolean;
  /** Missing on a new campaign, and when a retried create found other content saved. */
  baseVersion?: string;
};

/** Teammates can share a browser, and must not see or save each other's drafts. */
export const getDraftScope = (
  ownerId: Identifier | undefined,
  campaignId: Identifier = "new",
) => `aut0-crm.campaign-draft.${ownerId}.${campaignId}.`;

/** Each draft has its own id, so that two tabs never write or clear the same one. */
export const getDraftKey = (scope: string, draftId: string) => scope + draftId;

export const getDraftId = (key: string) => key.slice(key.lastIndexOf(".") + 1);

type StoredDraft = Omit<CampaignDraft, "audience"> & {
  audienceFilter: unknown;
  savedAt: number;
};

const isStoredDraft = (value: unknown): value is StoredDraft => {
  if (typeof value !== "object" || value === null) return false;
  const { name, mustBuildPeople, baseVersion, savedAt } =
    value as Partial<StoredDraft>;
  return (
    typeof name === "string" &&
    typeof mustBuildPeople === "boolean" &&
    typeof savedAt === "number" &&
    ["undefined", "string"].includes(typeof baseVersion)
  );
};

const readStoredDraft = (key: string): StoredDraft | null => {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    return isStoredDraft(stored) ? stored : null;
  } catch {
    return null;
  }
};

export const readDraft = (key: string): CampaignDraft | null => {
  const stored = readStoredDraft(key);
  if (!stored) return null;
  const { audienceFilter, savedAt: _savedAt, ...draft } = stored;
  return { ...draft, audience: readAudienceFilter(audienceFilter) };
};

/** The draft this tab wrote last comes first, then the newest. */
export const listDraftKeys = (scope: string): string[] => {
  try {
    const ownKey = sessionStorage.getItem(scope);
    const getOrder = (key: string) =>
      key === ownKey ? Infinity : (readStoredDraft(key)?.savedAt ?? 0);
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(scope))
      .sort((a, b) => getOrder(b) - getOrder(a));
  } catch {
    return [];
  }
};

export const isOwnDraft = (scope: string, key: string) => {
  try {
    return sessionStorage.getItem(scope) === key;
  } catch {
    return false;
  }
};

export const writeDraft = (
  key: string,
  { audience, ...draft }: CampaignDraft,
) => {
  try {
    localStorage.setItem(
      key,
      JSON.stringify({
        ...draft,
        audienceFilter: writeAudienceFilter(audience),
        savedAt: Date.now(),
      } satisfies StoredDraft),
    );
    sessionStorage.setItem(key.slice(0, -getDraftId(key).length), key);
  } catch {
    // Storage can be full or blocked. The draft then lives as long as the page.
  }
};

export const clearDraft = (key: string) => {
  try {
    localStorage.removeItem(key);
  } catch {
    // Storage is blocked, so there is no draft to remove.
  }
};
