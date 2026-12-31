import { Handshake } from "lucide-react";
import { useGetList, useTranslate } from "ra-core";
import { matchPath, useLocation, Link } from "react-router";
import type { ReactNode } from "react";
import { CreateButton } from "@/components/admin/create-button";

import { DataImportButton } from "../dataImport/DataImportButton";
import { EmptyState, ListSkeleton } from "../misc/redesign";
import type { Contact } from "../types";
import { DealCreate } from "./DealCreate";

export const DealEmpty = ({ children }: { children?: ReactNode }) => {
  const translate = useTranslate();
  const location = useLocation();
  const matchCreate = matchPath("/deals/create", location.pathname);

  // get Contact data
  const { data: contacts, isPending: contactsLoading } = useGetList<Contact>(
    "contacts",
    {
      pagination: { page: 1, perPage: 1 },
    },
  );

  if (contactsLoading)
    return <ListSkeleton aria-label={translate("crm.common.loading")} />;

  if (!contacts?.length)
    return (
      <EmptyState
        icon={Handshake}
        title={translate("resources.deals.empty.title")}
        description={
          <>
            {translate("resources.contacts.empty.description")}{" "}
            <Link
              to="/contacts/create"
              className="text-link underline-offset-4 hover:underline"
            >
              {translate("resources.contacts.action.add_first")}
            </Link>{" "}
            {translate("resources.deals.empty.before_create")}
          </>
        }
      />
    );

  return (
    <>
      <EmptyState
        icon={Handshake}
        title={translate("resources.deals.empty.title")}
        description={translate("resources.deals.empty.description")}
        actions={
          <>
            <CreateButton label="resources.deals.action.create" />
            <DataImportButton resource="deals" />
          </>
        }
      />
      <DealCreate open={!!matchCreate} />
      {children}
    </>
  );
};
