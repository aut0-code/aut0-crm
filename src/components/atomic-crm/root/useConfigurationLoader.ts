import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useDataProvider, useStoreContext } from "ra-core";

import type { CrmDataProvider } from "../providers/types";
import type { LabeledValue } from "../types";
import {
  CONFIGURATION_STORE_KEY,
  useConfigurationUpdater,
  type ConfigurationContextValue,
} from "./ConfigurationContext";
import { defaultTaskTypes } from "./defaultConfiguration";
import { upgradeLegacyDealStages } from "./legacyDealStages";

export const LEGACY_DEFAULT_TASK_TYPES: readonly LabeledValue[] = Object.freeze(
  [
    Object.freeze({ value: "none", label: "None" }),
    Object.freeze({ value: "email", label: "Email" }),
    Object.freeze({ value: "demo", label: "Demo" }),
    Object.freeze({ value: "lunch", label: "Lunch" }),
    Object.freeze({ value: "meeting", label: "Meeting" }),
    Object.freeze({ value: "follow-up", label: "Follow-up" }),
    Object.freeze({ value: "thank-you", label: "Thank you" }),
    Object.freeze({ value: "ship", label: "Ship" }),
    Object.freeze({ value: "call", label: "Call" }),
  ],
);

export const isLegacyDefaultTaskTypes = (
  taskTypes: readonly LabeledValue[] | undefined,
): boolean =>
  Array.isArray(taskTypes) &&
  taskTypes.length === LEGACY_DEFAULT_TASK_TYPES.length &&
  taskTypes.every(
    (item, index) =>
      item != null &&
      item.value === LEGACY_DEFAULT_TASK_TYPES[index].value &&
      item.label === LEGACY_DEFAULT_TASK_TYPES[index].label,
  );

const resolveTaskTypes = (
  cached: Partial<ConfigurationContextValue> | undefined,
  server: Partial<ConfigurationContextValue>,
): Partial<ConfigurationContextValue> | null => {
  if (server.taskTypes !== undefined) {
    return server;
  }

  if (Object.keys(server).length > 0) {
    if (isLegacyDefaultTaskTypes(cached?.taskTypes)) {
      return { ...server, taskTypes: defaultTaskTypes };
    }
    if (cached?.taskTypes !== undefined) {
      return { ...server, taskTypes: cached.taskTypes };
    }
    return server;
  }

  if (cached && isLegacyDefaultTaskTypes(cached.taskTypes)) {
    return { ...cached, taskTypes: defaultTaskTypes };
  }

  return null;
};

export const resolveConfiguration = (
  cached: Partial<ConfigurationContextValue> | undefined,
  server: Partial<ConfigurationContextValue>,
): Partial<ConfigurationContextValue> | null => {
  const resolved = resolveTaskTypes(cached, server);
  if (resolved) return upgradeLegacyDealStages(resolved);
  if (!cached) return null;

  const upgraded = upgradeLegacyDealStages(cached);
  return upgraded === cached ? null : upgraded;
};

const verifiedServerConfigs = new WeakSet<Partial<ConfigurationContextValue>>();

export const useConfigurationLoader = () => {
  const dataProvider = useDataProvider<CrmDataProvider>();
  const store = useStoreContext();
  const updateConfiguration = useConfigurationUpdater();

  const { data, error } = useQuery<Partial<ConfigurationContextValue>>({
    queryKey: ["configuration"],
    queryFn: async () => {
      const serverConfig = await dataProvider.getConfiguration();
      if (!serverConfig || typeof serverConfig !== "object") {
        return serverConfig;
      }
      const liveConfig = { ...serverConfig };
      verifiedServerConfigs.add(liveConfig);
      return liveConfig;
    },
    staleTime: 1000 * 60 * 5, // 5 minutes
    retry: false,
    structuralSharing: false,
    meta: { persist: false },
  });

  useEffect(() => {
    if (!data || error || !verifiedServerConfigs.has(data)) {
      return;
    }
    const cached = store.getItem<Partial<ConfigurationContextValue>>(
      CONFIGURATION_STORE_KEY,
    );
    const nextConfig = resolveConfiguration(cached, data);
    if (nextConfig) {
      updateConfiguration(nextConfig as ConfigurationContextValue);
    }
  }, [data, error, store, updateConfiguration]);
};
