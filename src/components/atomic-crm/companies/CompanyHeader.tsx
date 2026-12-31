import { Handshake, Link2, MoreHorizontal, Plus } from "lucide-react";
import { type Identifier, useTranslate } from "ra-core";
import { useState } from "react";
import { Link } from "react-router";

import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

import { ContactCreateSheet } from "../contacts/ContactCreateSheet";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Company } from "../types";
import { AccountLinksDialog } from "./AccountLinks";
import { CompanyAvatar } from "./CompanyAvatar";
import { CompanyTypePill } from "./CompanyTypePill";
import { companyLocation } from "./companyWording";
import { isSupabaseBackend } from "./useAccountLinks";

const TILE_SIZE = 68;

export const CompanyHeader = ({ record }: { record: Company }) => {
  const translate = useTranslate();
  const newRecord = { company_id: record.id };

  return (
    <div
      data-region="header"
      className="flex flex-wrap items-center justify-between gap-5"
    >
      <div className="flex min-w-0 items-center gap-[18px]">
        <span aria-hidden className="flex shrink-0">
          <CompanyAvatar record={record} width={TILE_SIZE} />
        </span>
        <div className="flex min-w-0 flex-col gap-[5px]">
          <div className="flex flex-wrap items-center gap-2.5 leading-[1.45]">
            <h1 className="min-w-0 text-[30px] leading-[1.15] font-semibold tracking-[-0.02em] wrap-anywhere">
              {record.name}
            </h1>
            <CompanyTypePill type={record.company_type ?? "provider"} />
          </div>
          <CompanySubtitle record={record} />
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <AddContactButton defaultValues={newRecord} />
        <Link
          to="/deals/create"
          state={newRecord}
          className={cn(buttonVariants())}
        >
          <Handshake aria-hidden />
          {translate("crm.companies.show.new_deal")}
        </Link>
        {isSupabaseBackend() && <CompanyActionsMenu companyId={record.id} />}
      </div>
    </div>
  );
};

const CompanySubtitle = ({ record }: { record: Company }) => {
  const translate = useTranslate();
  const { companySectors } = useConfigurationContext();
  const sector =
    record.company_type !== "rcm" &&
    (companySectors.find(({ value }) => value === record.sector)?.label ??
      record.sector);
  const place = companyLocation(record);
  const subtitle = [
    sector && place
      ? translate("crm.companies.show.sector_in_place", { sector, place })
      : sector || place,
    record.size &&
      translate(`crm.companies.show.sizes.${record.size}`, { _: "" }),
  ]
    .filter(Boolean)
    .join(", ");
  if (!subtitle) return null;

  return (
    <span className="text-[15px] leading-[1.45] text-foreground-soft wrap-anywhere">
      {subtitle}
    </span>
  );
};

const AddContactButton = ({
  defaultValues,
}: {
  defaultValues: { company_id: Identifier };
}) => {
  const translate = useTranslate();
  const hasCreatePage = !useIsMobile();
  const [isOpen, setIsOpen] = useState(false);
  const content = (
    <>
      <Plus aria-hidden />
      {translate("resources.contacts.action.add")}
    </>
  );

  return hasCreatePage ? (
    <Link
      to="/contacts/create"
      state={{ record: defaultValues }}
      className={cn(buttonVariants({ variant: "outline" }))}
    >
      {content}
    </Link>
  ) : (
    <>
      <Button type="button" variant="outline" onClick={() => setIsOpen(true)}>
        {content}
      </Button>
      <ContactCreateSheet
        open={isOpen}
        onOpenChange={setIsOpen}
        defaultValues={defaultValues}
      />
    </>
  );
};

const CompanyActionsMenu = ({ companyId }: { companyId: Identifier }) => {
  const translate = useTranslate();
  const [isLinksOpen, setIsLinksOpen] = useState(false);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={translate("crm.companies.show.more_actions")}
            />
          }
        >
          <MoreHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto">
          <DropdownMenuItem onClick={() => setIsLinksOpen(true)}>
            <Link2 />
            {translate("resources.companies.billing_links.title")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AccountLinksDialog
        companyId={companyId}
        open={isLinksOpen}
        onOpenChange={setIsLinksOpen}
      />
    </>
  );
};
