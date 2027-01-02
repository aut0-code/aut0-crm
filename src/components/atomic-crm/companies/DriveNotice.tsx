import { HttpError, useTranslate } from "ra-core";
import { Link } from "react-router";

import { AlertBanner } from "../misc/redesign/AlertBanner";
import { GOOGLE_SETTINGS_PATH } from "../settings/GoogleConnectionsPage";

const ERROR_KEYS = new Map([
  ["file_unavailable", "file_unavailable"],
  ["link_refused", "link_refused"],
  ["folder_pending", "folder_pending"],
  ["reconnect_required", "reconnect"],
  ["capability_missing", "reconnect"],
  ["connection_missing", "reconnect"],
  ["connection_disconnected", "reconnect"],
]);

export const GoogleSettingsLink = () => {
  const translate = useTranslate();
  return (
    <Link
      to={GOOGLE_SETTINGS_PATH}
      className="font-medium text-link hover:underline"
    >
      {translate("crm.companies.files.drive.open_settings")}
    </Link>
  );
};

export const DriveError = ({
  error,
  fallbackKey,
}: {
  error: unknown;
  fallbackKey: "picker" | "attach" | "create_folder";
}) => {
  const translate = useTranslate();
  const key =
    (error instanceof HttpError && ERROR_KEYS.get(error.body?.code)) ||
    fallbackKey;
  return (
    <AlertBanner
      tone="error"
      action={key === "reconnect" && <GoogleSettingsLink />}
    >
      {translate(`crm.companies.files.drive.errors.${key}`)}
    </AlertBanner>
  );
};
