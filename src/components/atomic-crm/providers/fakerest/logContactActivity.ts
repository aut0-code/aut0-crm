import type { DataProvider, Identifier } from "ra-core";

import { isSalesSummary } from "../../companies/vendorTextRule";
import { MAX_VENDOR_TEXT_LENGTH } from "../../companies/vendorFacts";
import type {
  Contact,
  CrmActivityEvent,
  Deal,
  LogContactActivityParams,
  LogContactActivityResult,
  Sale,
  Task,
} from "../../types";
import {
  ContactActivityError,
  isValidActivityOutcome,
} from "../commons/contactActivity";
import { ALL_RECORDS } from "./contactTimeline";

const MAX_MS_AHEAD = 5 * 60 * 1000;

type SavedIds = Omit<LogContactActivityResult, "replayed">;

// The summary is left out, because a retry can be reworded.
const getFingerprint = ({ activity, followUp }: LogContactActivityParams) =>
  JSON.stringify([
    activity.contact_id,
    activity.deal_id ?? null,
    activity.channel,
    activity.direction,
    Date.parse(activity.occurred_at),
    activity.outcome ?? null,
    followUp
      ? [
          followUp.text,
          Date.parse(followUp.due_date),
          followUp.type ?? null,
          followUp.sales_id ?? null,
        ]
      : null,
  ]);

const assertText = (text: string) => {
  if (!/\S/.test(text) || Array.from(text).length > MAX_VENDOR_TEXT_LENGTH) {
    throw new ContactActivityError("invalid", "invalid activity");
  }
  if (!isSalesSummary(text)) {
    throw new ContactActivityError(
      "sensitive",
      "leave out patient, claim or account details",
    );
  }
};

/** Mirrors public.log_contact_activity in supabase/schemas/02_functions.sql. */
export const createContactActivityLogger = ({
  baseDataProvider,
  withContactLock,
  getUserId,
}: {
  baseDataProvider: DataProvider;
  withContactLock: <T>(
    contactIds: Identifier[],
    write: () => Promise<T>,
  ) => Promise<T>;
  getUserId: () => Promise<Identifier | null>;
}) => {
  const requests = new Map<
    string,
    { fingerprint: string; saved: Promise<SavedIds> }
  >();

  const findById = async <T extends Contact | Deal | Sale>(
    resource: string,
    id: Identifier,
  ): Promise<T | undefined> => {
    const { data } = await baseDataProvider.getList<T>(resource, {
      ...ALL_RECORDS,
      filter: { id },
    });
    return data[0];
  };

  const save = async (
    { activity, followUp }: LogContactActivityParams,
    userId: Identifier | null,
  ): Promise<SavedIds> => {
    const occurredAt = Date.parse(activity.occurred_at);
    const contact = await findById<Contact>("contacts", activity.contact_id);
    const isDealMissing =
      activity.deal_id != null &&
      !(await findById<Deal>("deals", activity.deal_id));
    if (Number.isNaN(occurredAt) || !contact || isDealMissing) {
      throw new ContactActivityError("invalid", "invalid activity");
    }
    if (occurredAt > Date.now() + MAX_MS_AHEAD) {
      throw new ContactActivityError(
        "future",
        "activity time is in the future",
      );
    }
    assertText(activity.summary);
    if (followUp) assertText(followUp.text);
    if (!isValidActivityOutcome(activity.channel, activity.outcome)) {
      throw new ContactActivityError("outcome", "invalid activity outcome");
    }
    const ownerId = followUp?.sales_id ?? userId;
    if (followUp) {
      const owner =
        ownerId === null ? undefined : await findById<Sale>("sales", ownerId);
      if (!owner || owner.disabled) {
        throw new ContactActivityError(
          "followup_owner",
          "follow-up needs an active owner",
        );
      }
    }

    const isNewest =
      !contact.last_seen || Date.parse(contact.last_seen) < occurredAt;
    // No await between these writes, so nobody sees or stops only some of them.
    const [{ data: event }, task] = await Promise.all([
      baseDataProvider.create<CrmActivityEvent>("crm_activity_events", {
        data: {
          ...activity,
          deal_id: activity.deal_id ?? null,
          outcome: activity.outcome ?? null,
          summary: activity.summary.trim(),
          actor_sales_id: userId,
        },
      }),
      followUp &&
        baseDataProvider.create<Task>("tasks", {
          data: {
            ...followUp,
            type: followUp.type ?? "none",
            contact_id: activity.contact_id,
            sales_id: ownerId!,
            created_at: new Date().toISOString(),
          },
        }),
      baseDataProvider.update<Contact>("contacts", {
        id: contact.id,
        data: {
          ...(isNewest && { last_seen: activity.occurred_at }),
          ...(followUp && { nb_tasks: (contact.nb_tasks ?? 0) + 1 }),
        },
        previousData: contact,
      }),
    ]);
    return { event_id: event.id, task_id: task?.data.id ?? null };
  };

  return async (
    params: LogContactActivityParams,
  ): Promise<LogContactActivityResult> => {
    const userId = await getUserId();
    const key = JSON.stringify([userId, params.requestKey]);
    const fingerprint = getFingerprint(params);
    const earlier = requests.get(key);
    if (earlier) {
      if (earlier.fingerprint !== fingerprint) {
        throw new ContactActivityError(
          "conflict",
          "the request key was used for another request",
          409,
        );
      }
      return { ...(await earlier.saved), replayed: true };
    }

    const saved = withContactLock([params.activity.contact_id], () =>
      save(params, userId),
    );
    requests.set(key, { fingerprint, saved });
    try {
      return { ...(await saved), replayed: false };
    } catch (error) {
      requests.delete(key);
      throw error;
    }
  };
};
