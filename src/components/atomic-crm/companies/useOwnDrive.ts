import { HttpError } from "ra-core";

import { usePersonalConnections } from "../settings/GoogleConnectionsPage";
import { getServiceStatus, SERVICES } from "../settings/googleServices";
import { isSupabaseBackend } from "./useAccountLinks";

const DRIVE_SERVICES = SERVICES.filter(({ name }) => name === "drive");

export type OwnDrive =
  | { status: "loading" | "not_connected" }
  | { status: "error"; refetch: () => void }
  | { status: "connected"; accountEmail: string };

const isTurnedOff = (error: unknown) =>
  error instanceof HttpError && error.body?.code === "config_invalid";

export const useOwnDrive = (): OwnDrive => {
  const hasGoogle = isSupabaseBackend();
  const { data, error, refetch } = usePersonalConnections(hasGoogle);

  if (!hasGoogle || isTurnedOff(error)) return { status: "not_connected" };
  // After a failed read, the last result may be out of date.
  if (error) return { status: "error", refetch };
  if (!data) return { status: "loading" };
  const isConnected = DRIVE_SERVICES.every(
    (service) => getServiceStatus(data.connection, service) === "connected",
  );
  return isConnected
    ? { status: "connected", accountEmail: data.accountEmail }
    : { status: "not_connected" };
};
