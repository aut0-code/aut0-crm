import type { PersistedClient } from "@tanstack/react-query-persist-client";

import { createOfflineCache, type OfflineCache } from "./offlineCache";

const CACHE_KEY = "REACT_QUERY_OFFLINE_CACHE";
const PREVIOUS_RECORD = "Prospect-previous";
const OWN_RECORD = "Prospect-own";

/** Saves are throttled, but the first one of a tab is written immediately. */
const save = async (tab: OfflineCache, record: string) => {
  await tab.persistOptions.persister.persistClient({
    buster: "",
    timestamp: 0,
    clientState: { mutations: [], queries: [{ record }] },
  } as unknown as PersistedClient);
  await new Promise((resolve) => setTimeout(resolve));
};

const readSaved = () => localStorage.getItem(CACHE_KEY) ?? "";

describe("offline cache shared by several tabs", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it("refuses the records of a tab left open after another tab signed out", async () => {
    const tab = createOfflineCache();
    const staleTab = createOfflineCache();
    tab.endSession();

    await save(staleTab, PREVIOUS_RECORD);

    expect(readSaved()).not.toContain(PREVIOUS_RECORD);
  });

  it("refuses the records of the previous person after the next one signed in", async () => {
    const tab = createOfflineCache();
    tab.startSession();
    const staleTab = createOfflineCache();
    tab.endSession();
    tab.startSession();
    await save(tab, OWN_RECORD);

    await save(staleTab, PREVIOUS_RECORD);

    expect(readSaved()).toContain(OWN_RECORD);
    expect(readSaved()).not.toContain(PREVIOUS_RECORD);
  });

  it("refuses the previous records after a page that nobody signed in to was opened", async () => {
    const staleTab = createOfflineCache();
    createOfflineCache().endSession();
    createOfflineCache();

    await save(staleTab, PREVIOUS_RECORD);

    expect(readSaved()).not.toContain(PREVIOUS_RECORD);
  });

  it("saves the records of every tab opened during the same session", async () => {
    createOfflineCache().startSession();
    const secondTab = createOfflineCache();

    await save(secondTab, OWN_RECORD);

    expect(readSaved()).toContain(OWN_RECORD);
  });
});
