import type { DataProvider, Identifier, RaRecord } from "ra-core";

import type { Contact } from "../../types";
import { mergeContacts } from "../commons/mergeContacts";
import { ALL_RECORDS } from "./contactTimeline";

// The tables with an "on delete cascade" contact_id in supabase/schemas/01_tables.sql.
// FakeRest gives the id of a deleted contact to the next one, which would inherit these rows.
const CONTACT_CHILDREN = ["crm_activity_events", "contact_notes", "tasks"];

/**
 * Gives FakeRest the row locks and the cascade that PostgreSQL has for contacts.
 * FakeRest writes as soon as it is called and waits for the latency afterwards,
 * so writes that start together are atomic.
 */
export const createContactWrites = (baseDataProvider: DataProvider) => {
  const pending = new Map<string, Promise<unknown>>();

  /** Runs one write at a time per contact. Not reentrant: inside it, use baseDataProvider. */
  const withContactLock = <T>(
    contactIds: Identifier[],
    write: () => Promise<T>,
  ): Promise<T> => {
    const keys = contactIds.map(String);
    const result = Promise.all(keys.map((key) => pending.get(key))).then(write);
    const settled = result.catch(() => undefined);
    keys.forEach((key) => pending.set(key, settled));
    return result;
  };

  const deleteWithChildren: DataProvider["delete"] = async (
    resource,
    params,
  ) => {
    const children = await Promise.all(
      CONTACT_CHILDREN.map(async (child) => {
        const { data } = await baseDataProvider.getList<RaRecord>(child, {
          ...ALL_RECORDS,
          filter: { contact_id: params.id },
        });
        return { child, ids: data.map(({ id }) => id) };
      }),
    );
    const [deleted] = await Promise.all([
      baseDataProvider.delete(resource, params),
      ...children.map(({ child, ids }) =>
        baseDataProvider.deleteMany(child, { ids }),
      ),
    ]);
    return deleted;
  };

  const deleteContact: DataProvider["delete"] = (resource, params) =>
    withContactLock([params.id], () => deleteWithChildren(resource, params));

  const dataProvider: DataProvider = {
    ...baseDataProvider,
    update: (resource, params) =>
      resource === "contacts"
        ? withContactLock([params.id], () =>
            baseDataProvider.update(resource, params),
          )
        : baseDataProvider.update(resource, params),
    updateMany: (resource, params) =>
      resource === "contacts"
        ? withContactLock(params.ids, () =>
            baseDataProvider.updateMany(resource, params),
          )
        : baseDataProvider.updateMany(resource, params),
    delete: (resource, params) =>
      resource === "contacts"
        ? deleteContact(resource, params)
        : baseDataProvider.delete(resource, params),
    deleteMany: async (resource, params) => {
      if (resource !== "contacts") {
        return baseDataProvider.deleteMany(resource, params);
      }
      await Promise.all(
        params.ids.map((id) => deleteContact(resource, { id })),
      );
      return { data: params.ids };
    },
  };

  return {
    dataProvider,
    withContactLock,
    addToTaskCount: (contactId: Identifier, change: number) =>
      withContactLock([contactId], async () => {
        const { data: contact } = await baseDataProvider.getOne<Contact>(
          "contacts",
          { id: contactId },
        );
        await baseDataProvider.update<Contact>("contacts", {
          id: contactId,
          data: { nb_tasks: (contact.nb_tasks ?? 0) + change },
          previousData: contact,
        });
      }),
    mergeContacts: (sourceId: Identifier, targetId: Identifier) =>
      withContactLock([sourceId, targetId], () =>
        mergeContacts(sourceId, targetId, {
          ...baseDataProvider,
          delete: deleteWithChildren,
        }),
      ),
  };
};
