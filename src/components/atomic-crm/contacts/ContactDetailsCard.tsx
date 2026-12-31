import { Pencil, Plus, X } from "lucide-react";
import { useReference, useTranslate } from "ra-core";
import { Fragment, useState } from "react";
import { Link } from "react-router";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import {
  companyLocation,
  useVendorName,
  VENDOR_LABELS,
  vendorWording,
} from "../companies/companyWording";
import { CLOSED_STAGES } from "../deals/stages";
import { CardLoadFailure, CardSkeleton } from "../misc/redesign/CardLoadStates";
import { DetailItem, DetailList } from "../misc/redesign/DetailList";
import { SectionCard } from "../misc/redesign/SectionCard";
import { StatusChip } from "../misc/redesign/StatusChip";
import { useDateLabel } from "../misc/redesign/useDateLabel";
import { useGetSalesName } from "../sales/useGetSalesName";
import { TagCreateModal } from "../tags/TagCreateModal";
import { TagEditModal } from "../tags/TagEditModal";
import type { Company, Contact, Deal, Tag } from "../types";
import { useContactDeals } from "./useContactDeals";
import { useContactTagEdits } from "./useContactTagEdits";

export const ContactDetailsCard = ({ contact }: { contact: Contact }) => {
  const translate = useTranslate();
  const hasCompany = contact.company_id != null;
  const company = useReference<Company>({
    reference: "companies",
    id: contact.company_id as Company["id"],
    options: { enabled: hasCompany },
  });
  const deals = useContactDeals(contact.id);
  const isPending = (hasCompany && company.isPending) || deals.isPending;
  const hasError = Boolean(company.error || deals.error);

  return (
    <SectionCard
      data-region="details"
      title={translate("crm.common.details")}
      action={
        <Link to={`/contacts/${contact.id}`} className="hover:underline">
          {translate("ra.action.edit")}
        </Link>
      }
    >
      {hasError && (
        <CardLoadFailure
          message={translate("crm.contacts.details.load_error")}
          onRetry={() => {
            if (company.error) company.refetch();
            if (deals.error) deals.refetch();
          }}
        />
      )}
      {isPending ? (
        <CardSkeleton label={translate("crm.contacts.details.loading")} />
      ) : (
        <ContactDetailRows
          contact={contact}
          company={company.referenceRecord}
          deals={deals.data ?? []}
        />
      )}
    </SectionCard>
  );
};

const ContactDetailRows = ({
  contact,
  company,
  deals,
}: {
  contact: Contact;
  company: Company | undefined;
  deals: Deal[];
}) => {
  const translate = useTranslate();
  const formatDate = useDateLabel();
  const accountManager = useGetSalesName(contact.sales_id ?? undefined);
  const location = company && companyLocation(company);
  const isCompanyMissing = contact.company_id != null && !company;

  return (
    <DetailList>
      {contact.sales_id != null && (
        <DetailItem label={translate("resources.contacts.fields.sales_id")}>
          {accountManager}
        </DetailItem>
      )}
      {location && (
        <DetailItem label={translate("crm.contacts.details.practice_location")}>
          {location}
        </DetailItem>
      )}
      {!isCompanyMissing && (
        <DetailItem label={translate("resources.companies.vendor.title")}>
          {company && vendorWording(company) !== "not_known" ? (
            <KnownVendor company={company} />
          ) : (
            <span className="text-muted-foreground">
              {translate(VENDOR_LABELS.not_known)}
            </span>
          )}
        </DetailItem>
      )}
      <DetailItem label={translate("resources.tags.name", { smart_count: 2 })}>
        <ContactTagsMenu />
      </DetailItem>
      {deals.length > 0 && (
        <DetailItem
          label={translate("resources.deals.name", { smart_count: 1 })}
        >
          <ContactDeals deals={deals} />
        </DetailItem>
      )}
      {contact.first_seen && (
        <DetailItem label={translate("crm.contacts.details.first_seen")}>
          {formatDate(contact.first_seen, { kind: "day" })}
        </DetailItem>
      )}
    </DetailList>
  );
};

const KnownVendor = ({ company }: { company: Company }) => {
  const translate = useTranslate();
  const name = useVendorName(company);
  const wording = vendorWording(company);
  return wording === "does_not_apply"
    ? translate(VENDOR_LABELS[wording])
    : name;
};

const ContactDeals = ({ deals }: { deals: Deal[] }) => {
  const translate = useTranslate();
  const shownDeal =
    deals.find(({ stage }) => !CLOSED_STAGES.includes(stage)) ?? deals[0];
  const otherCount = deals.length - 1;
  return (
    <>
      <Link to={`/deals/${shownDeal.id}/show`} className="hover:underline">
        {shownDeal.name}
      </Link>
      {otherCount > 0 &&
        ` ${translate("crm.contacts.details.more_deals", { smart_count: otherCount })}`}
    </>
  );
};

const ContactTagsMenu = () => {
  const translate = useTranslate();
  const { tags, unselectedTags, isPending, addTag, removeTag } =
    useContactTagEdits();
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [editedTagId, setEditedTagId] = useState<Tag["id"]>();
  if (isPending) return null;

  const hasTags = tags != null && tags.length > 0;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={
            hasTags
              ? translate("crm.contacts.details.edit_tags", {
                  tags: tags.map(({ name }) => name).join(", "),
                })
              : undefined
          }
          className="inline-flex cursor-pointer flex-wrap justify-end gap-1.5 rounded-full"
        >
          {hasTags ? (
            tags.map((tag) => (
              <StatusChip key={tag.id} meaning="tag" label={tag.name} />
            ))
          ) : (
            <span className="text-[14px] font-medium text-link hover:underline">
              {translate("resources.tags.action.add")}
            </span>
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {tags?.map((tag) => (
            <Fragment key={tag.id}>
              <DropdownMenuItem onClick={() => setEditedTagId(tag.id)}>
                <Pencil aria-hidden />
                {translate("crm.contacts.details.edit_tag", { tag: tag.name })}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => removeTag(tag.id)}>
                <X aria-hidden />
                {translate("crm.contacts.details.remove_tag", {
                  tag: tag.name,
                })}
              </DropdownMenuItem>
            </Fragment>
          ))}
          {unselectedTags?.map((tag) => (
            <DropdownMenuItem key={tag.id} onClick={() => addTag(tag.id)}>
              <Plus aria-hidden />
              {tag.name}
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem onClick={() => setIsCreateOpen(true)}>
            <Pencil aria-hidden />
            {translate("resources.tags.action.create")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {tags?.map((tag) => (
        <TagEditModal
          key={tag.id}
          tag={tag}
          open={tag.id === editedTagId}
          onClose={() => setEditedTagId(undefined)}
        />
      ))}
      <TagCreateModal
        open={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        onSuccess={(tag) => addTag(tag.id)}
      />
    </>
  );
};
