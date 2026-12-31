import { Globe, Linkedin, Phone, RotateCcw } from "lucide-react";
import {
  useGetIdentity,
  useLocaleState,
  useRecordContext,
  useTranslate,
} from "ra-core";
import { Link } from "react-router";
import { EditButton } from "@/components/admin/edit-button";
import { DeleteButton } from "@/components/admin/delete-button";
import { ShowButton } from "@/components/admin/show-button";
import { TextField } from "@/components/admin/text-field";
import { UrlField } from "@/components/admin/url-field";
import { SelectField } from "@/components/admin/select-field";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import {
  formatEstimate,
  getProgressStep,
  PROGRESS_STEPS,
} from "../deals/dealBoard";
import { findDealLabel, getDealEstimate } from "../deals/dealUtils";
import { formatLocalizedDate } from "../misc/RelativeDate";
import { AsideSection } from "../misc/AsideSection";
import { AgreementProgressMini } from "../misc/redesign/AgreementProgress";
import { AlertBanner } from "../misc/redesign/AlertBanner";
import { DetailItem, DetailList } from "../misc/redesign/DetailList";
import { ListSkeleton } from "../misc/redesign/ListSkeleton";
import { SectionCard } from "../misc/redesign/SectionCard";
import { useDateLabel } from "../misc/redesign/useDateLabel";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Company, Deal } from "../types";
import { CurrentVendorCard } from "./CurrentVendorCard";
import { getTranslatedCompanySizeLabel } from "./getTranslatedCompanySizeLabel";
import { ProvidersUsingCard } from "./ProvidersUsingCard";
import { sizes } from "./sizes";
import { useCompanyDeals } from "./useCompanyDeals";
import { useGetSalesName } from "../sales/useGetSalesName";

interface CompanyAsideProps {
  link?: string;
}

export const CompanyAside = ({ link = "edit" }: CompanyAsideProps) => {
  const record = useRecordContext<Company>();
  const translate = useTranslate();
  if (!record) return null;

  return (
    <div className="hidden sm:block w-92 min-w-92 space-y-4">
      <div className="flex flex-row space-x-1">
        {link === "edit" ? (
          <EditButton label={translate("resources.companies.action.edit")} />
        ) : (
          <ShowButton label={translate("resources.companies.action.show")} />
        )}
      </div>

      <CompanyInfo record={record} />

      <AddressInfo record={record} />

      <ContextInfo record={record} />

      <AdditionalInfo record={record} />

      {link !== "edit" && (
        <div className="mt-6 pt-6 border-t hidden sm:flex flex-col gap-2 items-start">
          <DeleteButton
            className="h-6 cursor-pointer hover:bg-destructive/10! text-destructive! border-destructive! focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40"
            size="sm"
          />
        </div>
      )}
    </div>
  );
};

export const CompanyInfo = ({ record }: { record: Company }) => {
  const translate = useTranslate();
  if (!record.website && !record.linkedin_url && !record.phone_number) {
    return null;
  }

  return (
    <AsideSection
      title={translate("resources.companies.field_categories.contact")}
    >
      {record.website && (
        <div className="flex flex-row items-center gap-1 min-h-[24px]">
          <Globe className="w-4 h-4" />
          <UrlField
            source="website"
            target="_blank"
            rel="noopener"
            content={record.website
              .replace("http://", "")
              .replace("https://", "")}
          />
        </div>
      )}
      {record.linkedin_url && (
        <div className="flex flex-row items-center gap-1 min-h-[24px]">
          <Linkedin className="w-4 h-4" />
          <a
            className="underline hover:no-underline"
            href={record.linkedin_url}
            target="_blank"
            rel="noopener noreferrer"
            title={record.linkedin_url}
          >
            LinkedIn
          </a>
        </div>
      )}
      {record.phone_number && (
        <div className="flex flex-row items-center gap-1 min-h-[24px]">
          <Phone className="w-4 h-4" />
          <TextField source="phone_number" />
        </div>
      )}
    </AsideSection>
  );
};

export const ContextInfo = ({ record }: { record: Company }) => {
  const { companySectors } = useConfigurationContext();
  const translate = useTranslate();
  if (!record.revenue && !record.id) {
    return null;
  }

  const sector = companySectors.find((s) => s.value === record.sector);
  const sectorLabel = sector?.label;
  const translatedSizes = sizes.map((size) => ({
    ...size,
    name: getTranslatedCompanySizeLabel(size, translate),
  }));

  return (
    <AsideSection
      title={translate("resources.companies.field_categories.context")}
    >
      {sectorLabel && (
        <span>
          {translate("resources.companies.fields.sector")}: {sectorLabel}
        </span>
      )}
      {record.size && (
        <span>
          {translate("resources.companies.fields.size")}:{" "}
          <SelectField source="size" choices={translatedSizes} />
        </span>
      )}
      {record.revenue && (
        <span>
          {translate("resources.companies.fields.revenue")}:{" "}
          <TextField source="revenue" />
        </span>
      )}
      {record.tax_identifier && (
        <span>
          {translate("resources.companies.fields.tax_identifier", {})}
          : <TextField source="tax_identifier" />
        </span>
      )}
    </AsideSection>
  );
};

export const AddressInfo = ({ record }: { record: Company }) => {
  const translate = useTranslate();
  if (
    !record.address &&
    !record.city &&
    !record.zipcode &&
    !record.state_abbr &&
    !record.country
  ) {
    return null;
  }

  return (
    <AsideSection
      title={translate("resources.companies.field_categories.address")}
      noGap
    >
      <TextField source="address" />
      <TextField source="city" />
      <TextField source="zipcode" />
      <TextField source="state_abbr" />
      <TextField source="country" />
    </AsideSection>
  );
};

export const AdditionalInfo = ({ record }: { record: Company }) => {
  const translate = useTranslate();
  const [locale = "en"] = useLocaleState();
  const { identity } = useGetIdentity();
  const isCurrentUser = record.sales_id === identity?.id;
  const salesName = useGetSalesName(record.sales_id, {
    enabled: !isCurrentUser,
  });
  if (
    !record.created_at &&
    !record.sales_id &&
    !record.description &&
    !record.context_links
  ) {
    return null;
  }
  const getBaseURL = (url: string) => {
    const urlObject = new URL(url.startsWith("http") ? url : `https://${url}`);
    return urlObject.hostname;
  };

  return (
    <AsideSection
      title={translate("resources.companies.field_categories.additional_info")}
    >
      {record.description && (
        <p className="text-sm  mb-1">{record.description}</p>
      )}
      {record.context_links && (
        <div className="flex flex-col">
          {record.context_links.map((link, index) =>
            link ? (
              <a
                key={index}
                className="text-sm underline hover:no-underline mb-1"
                href={link.startsWith("http") ? link : `https://${link}`}
                target="_blank"
                rel="noopener noreferrer"
                title={link}
              >
                {getBaseURL(link)}
              </a>
            ) : null,
          )}
        </div>
      )}
      {record.sales_id !== null && (
        <div className="inline-flex text-sm text-muted-foreground mb-1">
          {translate(
            isCurrentUser
              ? "resources.companies.followed_by_you"
              : "resources.companies.followed_by",
            { name: salesName },
          )}
        </div>
      )}
      {record.created_at && (
        <p className="text-sm text-muted-foreground mb-1">
          {translate("resources.companies.added_on", {
            date: formatLocalizedDate(record.created_at, locale),
          })}{" "}
        </p>
      )}
    </AsideSection>
  );
};

export const CompanyRightColumn = ({
  record,
  className,
}: {
  record: Company;
  className?: string;
}) => (
  <div
    className={cn("flex min-w-0 flex-[2_1_330px] flex-col gap-6", className)}
  >
    <CompanyDealsCard record={record} />
    <CurrentVendorCard company={record} />
    <ProvidersUsingCard company={record} />
    <CompanyDetailsCard record={record} />
    <CompanyAboutCard record={record} />
  </div>
);

const MAX_VISIBLE_DEALS = 5;
const STAGE_ORDER = ["in-discussion", "initial", "won", "lost"];

const compareDeals = (dealA: Deal, dealB: Deal) =>
  STAGE_ORDER.indexOf(dealA.stage) - STAGE_ORDER.indexOf(dealB.stage) ||
  (dealA.index ?? 0) - (dealB.index ?? 0) ||
  Number(dealA.id) - Number(dealB.id);

const CompanyDealsCard = ({ record }: { record: Company }) => {
  const translate = useTranslate();
  const { data: deals, total = 0, error, refetch } = useCompanyDeals(record.id);

  return (
    <SectionCard title={translate("crm.deals.title")} data-region="deals">
      {!deals && !error && (
        <ListSkeleton
          rows={2}
          aria-label={translate("crm.common.loading")}
          className="rounded-none border-0 p-0"
        />
      )}
      {!deals && error && (
        <AlertBanner
          tone="error"
          className="mt-2"
          action={
            <Button
              type="button"
              variant="secondary"
              onClick={() => void refetch()}
            >
              <RotateCcw aria-hidden />
              {translate("crm.common.retry")}
            </Button>
          }
        >
          {translate("resources.deals.load_error")}
        </AlertBanner>
      )}
      {deals?.length === 0 && (
        <p className="mt-2 text-[15px] text-foreground-soft">
          {translate("crm.companies.deals.empty")}
        </p>
      )}
      {deals &&
        [...deals]
          .sort(compareDeals)
          .slice(0, MAX_VISIBLE_DEALS)
          .map((deal) => <CompanyDeal key={deal.id} deal={deal} />)}
      {total > MAX_VISIBLE_DEALS && (
        <Link
          to={`/companies/${record.id}/show/deals`}
          className="mt-3 inline-block text-[14px] font-medium text-link"
        >
          {translate("crm.companies.deals.view_all", { total })}
        </Link>
      )}
    </SectionCard>
  );
};

const CompanyDeal = ({ deal }: { deal: Deal }) => (
  <Link
    to={`/deals/${deal.id}/show`}
    className="flex flex-col gap-[9px] border-b py-3.5 last:border-b-0"
  >
    <span className="flex justify-between gap-3">
      <span className="min-w-0 text-[15px] font-medium wrap-anywhere">
        {deal.name}
      </span>
      <span className="shrink-0 font-medium">
        <DealFee deal={deal} />
      </span>
    </span>
    <DealProgress deal={deal} />
    <span className="text-[13.5px] text-muted-foreground wrap-anywhere">
      <DealStatus deal={deal} />. <DealEstimate deal={deal} />
    </span>
  </Link>
);

const DealProgress = ({ deal }: { deal: Deal }) => {
  const translate = useTranslate();
  const step = getProgressStep(deal);
  if (!step) return null;

  const current = PROGRESS_STEPS.indexOf(step);
  return (
    <AgreementProgressMini
      stepCount={PROGRESS_STEPS.length}
      current={current}
      label={translate("crm.deals.card.progress", {
        step: translate(`crm.deals.card.steps.${step}`),
        current: current + 1,
        total: PROGRESS_STEPS.length,
      })}
      className="rounded-none border-0 bg-transparent p-0"
    />
  );
};

const getDealMilestone = (deal: Deal) => {
  if (deal.stage !== "won") {
    return { key: "expected", date: deal.expected_closing_date };
  }
  if (deal.first_used_on) {
    return { key: "in_use_since", date: deal.first_used_on };
  }
  return deal.onboarded_on
    ? { key: "onboarded", date: deal.onboarded_on }
    : { key: "signed", date: deal.signed_on };
};

const DealStatus = ({ deal }: { deal: Deal }) => {
  const translate = useTranslate();
  const formatDate = useDateLabel();
  const { dealStages } = useConfigurationContext();
  const stage = findDealLabel(dealStages, deal.stage) ?? deal.stage;
  if (deal.stage === "lost") {
    return [stage, deal.lost_reason?.replace(/\.$/, "")]
      .filter(Boolean)
      .join(", ");
  }
  const { key, date } = getDealMilestone(deal);
  if (!date) return stage;
  return `${stage}, ${translate(`crm.companies.deals.${key}`, {
    date: formatDate(date, { kind: "day" }),
  })}`;
};

export const DealFee = ({ deal }: { deal: Deal }) => {
  const translate = useTranslate();
  const [locale = "en"] = useLocaleState();
  if (deal.fee_percent == null) return null;
  return translate("crm.deals.card.fee", {
    fee: deal.fee_percent.toLocaleString(locale),
  });
};

export const DealEstimate = ({ deal }: { deal: Deal }) => {
  const translate = useTranslate();
  const [locale = "en"] = useLocaleState();
  const { currency } = useConfigurationContext();
  const estimate = getDealEstimate(deal);
  if (estimate == null) return translate("crm.deals.card.no_estimate");
  return translate("crm.deals.card.estimate", {
    amount: formatEstimate(estimate, currency, locale),
  });
};

const toHref = (url: string) =>
  /^https?:\/\//i.test(url) ? url : `https://${url}`;

const formatAddress = ({
  address,
  city,
  state_abbr,
  zipcode,
  country,
}: Company) =>
  [address, city, [state_abbr, zipcode].filter(Boolean).join(" "), country]
    .filter(Boolean)
    .join(", ");

const CompanyDetailsCard = ({ record }: { record: Company }) => {
  const translate = useTranslate();
  const formatDate = useDateLabel();
  const accountManager = useGetSalesName(record.sales_id ?? undefined);
  const address = record.company_type !== "rcm" && formatAddress(record);

  return (
    <SectionCard
      title={translate("crm.companies.details.title")}
      action={
        <Link to={`/companies/${record.id}`}>
          {translate("ra.action.edit")}
        </Link>
      }
      data-region="details"
    >
      <DetailList>
        {record.website && (
          <DetailItem label={translate("resources.companies.fields.website")}>
            <a
              href={toHref(record.website)}
              target="_blank"
              rel="noopener noreferrer"
            >
              {record.website.replace(/^https?:\/\//i, "").replace(/\/$/, "")}
            </a>
          </DetailItem>
        )}
        {record.phone_number && (
          <DetailItem label={translate("crm.companies.details.phone")}>
            {record.phone_number}
          </DetailItem>
        )}
        {address && (
          <DetailItem label={translate("resources.companies.fields.address")}>
            {address}
          </DetailItem>
        )}
        {record.linkedin_url && (
          <DetailItem label="LinkedIn">
            <a
              href={toHref(record.linkedin_url)}
              target="_blank"
              rel="noopener noreferrer"
            >
              {record.linkedin_url
                .replace(/^https?:\/\/(www\.)?/i, "")
                .replace(/\/$/, "")}
            </a>
          </DetailItem>
        )}
        {record.sales_id != null && (
          <DetailItem label={translate("resources.companies.fields.sales_id")}>
            {accountManager}
          </DetailItem>
        )}
        {record.created_at && (
          <DetailItem label={translate("crm.companies.details.added")}>
            {formatDate(record.created_at, { kind: "day" })}
          </DetailItem>
        )}
      </DetailList>
    </SectionCard>
  );
};

const CompanyAboutCard = ({ record }: { record: Company }) => {
  const translate = useTranslate();
  if (!record.description) return null;
  return (
    <SectionCard
      title={translate("crm.companies.about.title")}
      data-region="about"
    >
      <p className="mt-2 text-[15px] text-foreground-soft wrap-anywhere">
        {record.description}
      </p>
    </SectionCard>
  );
};
