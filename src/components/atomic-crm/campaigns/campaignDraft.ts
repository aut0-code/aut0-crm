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
  /** Set once the server created the campaign but has not built its people yet. */
  pendingId?: Identifier;
  baseVersion?: string;
};

/** Teammates can share a browser, and must not see or save each other's drafts. */
export const getDraftKey = (
  ownerId: Identifier | undefined,
  campaignId: string = "new",
) => `aut0-crm.campaign-draft.${ownerId}.${campaignId}`;

type StoredDraft = Omit<CampaignDraft, "audience"> & {
  audienceFilter: unknown;
};

const isStoredDraft = (value: unknown): value is StoredDraft => {
  if (typeof value !== "object" || value === null) return false;
  const { name, mustBuildPeople, pendingId, baseVersion } =
    value as Partial<StoredDraft>;
  return (
    typeof name === "string" &&
    typeof mustBuildPeople === "boolean" &&
    ["undefined", "number", "string"].includes(typeof pendingId) &&
    ["undefined", "string"].includes(typeof baseVersion)
  );
};

export const readDraft = (key: string): CampaignDraft | null => {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!isStoredDraft(stored)) return null;
    const { audienceFilter, ...draft } = stored;
    return { ...draft, audience: readAudienceFilter(audienceFilter) };
  } catch {
    return null;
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
      } satisfies StoredDraft),
    );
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
