import { CalendarDays, Folder, Mail, type LucideIcon } from "lucide-react";

import {
  GOOGLE_CAPABILITY_SCOPES,
  type GoogleCapability,
  type GoogleConnection,
} from "../providers/supabase/workspace-access";

export type GoogleService = {
  name: "gmail" | "calendar" | "drive";
  Icon: LucideIcon;
  capabilities: readonly GoogleCapability[];
};

export const SERVICES: readonly GoogleService[] = [
  { name: "gmail", Icon: Mail, capabilities: ["read_mail", "send_mail"] },
  {
    name: "calendar",
    Icon: CalendarDays,
    capabilities: ["read_calendar", "write_calendar"],
  },
  { name: "drive", Icon: Folder, capabilities: ["files"] },
];

export type ServiceStatus =
  "connected" | "partly_connected" | "reconnect_needed" | "not_connected";

export const getGrantedCapabilities = (
  connection: GoogleConnection | undefined,
  { capabilities }: GoogleService,
) =>
  capabilities.filter((capability) =>
    connection?.scopes.includes(GOOGLE_CAPABILITY_SCOPES[capability]),
  );

// The server lists no scopes once an account needs reconnecting, so every
// service then offers it.
export const getServiceStatus = (
  connection: GoogleConnection | undefined,
  service: GoogleService,
): ServiceStatus => {
  if (connection?.status === "reconnect_needed") return "reconnect_needed";
  const granted = getGrantedCapabilities(connection, service);
  if (connection?.status !== "connected" || granted.length === 0) {
    return "not_connected";
  }
  return granted.length === service.capabilities.length
    ? "connected"
    : "partly_connected";
};

export type OtherAccount = GoogleConnection & {
  status: "connected" | "reconnect_needed";
};

/** An approver also owns the shared accounts they connected. Those are not personal. */
export const isOtherAccount = (
  connection: GoogleConnection,
  address: string,
): connection is OtherAccount =>
  connection.accountEmail !== address &&
  !connection.isDesignated &&
  (connection.status === "connected" ||
    connection.status === "reconnect_needed");
