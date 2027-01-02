import { FileText, Link2, Settings, Upload, User, Users } from "lucide-react";
import { CanAccess, useTranslate, useUserMenu } from "ra-core";
import { Link, matchPath, useLocation } from "react-router";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

import { useDataImportContext } from "../dataImport/DataImportProvider";
import { ImportPage } from "../misc/ImportPage";
import { ChangelogPage } from "../misc/ChangelogPage";
import { GoogleConnectionsPage } from "../settings/GoogleConnectionsPage";

export const UserMenuEntries = () => (
  <>
    <ProfileMenu />
    <CanAccess resource="sales" action="list">
      <UsersMenu />
    </CanAccess>
    <CanAccess resource="configuration" action="edit">
      <SettingsMenu />
    </CanAccess>
    <GoogleConnectionsMenu />
    <ImportFromJsonMenuItem />
    <ImportCompaniesMenuItem />
    <ChangelogMenuItem />
  </>
);

const UsersMenu = () => {
  const translate = useTranslate();
  const userMenuContext = useUserMenu();
  if (!userMenuContext) {
    throw new Error("<UsersMenu> must be used inside <UserMenu?");
  }
  return (
    <DropdownMenuItem
      onClick={userMenuContext.onClose}
      render={<Link to="/sales" />}
    >
      <Users />
      {translate("resources.sales.name", { smart_count: 2 })}
    </DropdownMenuItem>
  );
};

const ProfileMenu = () => {
  const translate = useTranslate();
  const userMenuContext = useUserMenu();
  if (!userMenuContext) {
    throw new Error("<ProfileMenu> must be used inside <UserMenu?");
  }
  return (
    <DropdownMenuItem
      onClick={userMenuContext.onClose}
      render={<Link to="/profile" />}
    >
      <User />
      {translate("crm.profile.title")}
    </DropdownMenuItem>
  );
};

const SettingsMenu = () => {
  const translate = useTranslate();
  const userMenuContext = useUserMenu();
  if (!userMenuContext) {
    throw new Error("<SettingsMenu> must be used inside <UserMenu>");
  }
  return (
    <DropdownMenuItem
      onClick={userMenuContext.onClose}
      render={<Link to="/settings" />}
    >
      <Settings />
      {translate("crm.settings.title")}
    </DropdownMenuItem>
  );
};

const GoogleConnectionsMenu = () => {
  const translate = useTranslate();
  const userMenuContext = useUserMenu();
  if (!userMenuContext) {
    throw new Error("<GoogleConnectionsMenu> must be used inside <UserMenu>");
  }
  return (
    <DropdownMenuItem
      onClick={userMenuContext.onClose}
      render={<Link to={GoogleConnectionsPage.path} />}
    >
      <Link2 />
      {translate("crm.settings.sections.google_connections")}
    </DropdownMenuItem>
  );
};

const ImportFromJsonMenuItem = () => {
  const translate = useTranslate();
  const userMenuContext = useUserMenu();
  if (!userMenuContext) {
    throw new Error("<ImportFromJsonMenuItem> must be used inside <UserMenu>");
  }
  return (
    <DropdownMenuItem
      onClick={userMenuContext.onClose}
      render={<Link to={ImportPage.path} />}
    >
      <Upload />
      {translate("crm.header.import_data")}
    </DropdownMenuItem>
  );
};

/** The design leaves no import button on a companies page that has records. */
const ImportCompaniesMenuItem = () => {
  const translate = useTranslate();
  const { isImporting, openDialog } = useDataImportContext();
  const { pathname } = useLocation();
  if (!matchPath("/companies", pathname)) return null;
  return (
    <DropdownMenuItem
      disabled={isImporting}
      onClick={() => openDialog("companies")}
    >
      <Upload />
      {translate("resources.companies.import.title")}
    </DropdownMenuItem>
  );
};

const ChangelogMenuItem = () => {
  const translate = useTranslate();
  const userMenuContext = useUserMenu();
  if (!userMenuContext) {
    throw new Error("<ChangelogMenuItem> must be used inside <UserMenu>");
  }
  return (
    <DropdownMenuItem
      onClick={userMenuContext.onClose}
      render={<Link to={ChangelogPage.path} />}
    >
      <FileText />
      {translate("crm.changelog.title")}
    </DropdownMenuItem>
  );
};
