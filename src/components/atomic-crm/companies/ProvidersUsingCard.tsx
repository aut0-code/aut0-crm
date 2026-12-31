import { useGetList, useTranslate } from "ra-core";
import { useRef, useState } from "react";
import { Link } from "react-router";

import { ListSkeleton } from "../misc/redesign/ListSkeleton";
import { SectionCard } from "../misc/redesign/SectionCard";
import { useDateLabel } from "../misc/redesign/useDateLabel";
import type { Company } from "../types";
import { CompanyAvatar } from "./CompanyAvatar";
import { RetryBanner } from "./CompanyRoster";

const MAX_VISIBLE_PROVIDERS = 5;
const MAX_LOADED_PROVIDERS = 1000;
const TILE_SIZE = 34;
const COLUMNS = ["id", "name", "logo", "vendor_source", "vendor_learned_on"];

export const ProvidersUsingCard = ({ company }: { company: Company }) =>
  company.company_type === "rcm" ? (
    <ProvidersUsing key={company.id} company={company} />
  ) : null;

const compareProviders = (providerA: Company, providerB: Company) =>
  (providerB.vendor_learned_on ?? "").localeCompare(
    providerA.vendor_learned_on ?? "",
  ) || providerA.name.localeCompare(providerB.name);

const ProvidersUsing = ({ company }: { company: Company }) => {
  const translate = useTranslate();
  const cardRef = useRef<HTMLDivElement>(null);
  const {
    data: providers,
    error,
    refetch,
  } = useGetList<Company>("companies", {
    filter: { vendor_company_id: company.id, company_type: "provider" },
    pagination: { page: 1, perPage: MAX_LOADED_PROVIDERS },
    sort: { field: "vendor_learned_on", order: "DESC" },
    meta: { columns: COLUMNS },
  });
  if (providers?.length === 0) return null;

  return (
    <SectionCard
      ref={cardRef}
      tabIndex={-1}
      title={translate("crm.companies.providers_using.title")}
      data-region="providers-using"
    >
      {!providers && !error && (
        <ListSkeleton
          rows={2}
          aria-label={translate("crm.common.loading")}
          className="rounded-none border-0 p-0"
        />
      )}
      {!providers && error && (
        <div className="mt-2">
          <RetryBanner
            message={translate("crm.companies.load_error")}
            onRetry={() => {
              cardRef.current?.focus();
              refetch();
            }}
          />
        </div>
      )}
      {providers && <ProviderList providers={providers} />}
    </SectionCard>
  );
};

const ProviderList = ({ providers }: { providers: Company[] }) => {
  const translate = useTranslate();
  const listRef = useRef<HTMLUListElement>(null);
  const [isExpanded, setIsExpanded] = useState(false);
  const visibleProviders = [...providers]
    .sort(compareProviders)
    .slice(0, isExpanded ? undefined : MAX_VISIBLE_PROVIDERS);

  return (
    <>
      <ul
        ref={listRef}
        tabIndex={-1}
        className="flex flex-col gap-1.5 pt-3 outline-none"
      >
        {visibleProviders.map((provider) => (
          <li key={provider.id} className="border-b py-[9px] last:border-b-0">
            <ProviderLink provider={provider} />
          </li>
        ))}
      </ul>
      {visibleProviders.length < providers.length && (
        <button
          type="button"
          onClick={() => {
            setIsExpanded(true);
            listRef.current?.focus();
          }}
          className="mt-3 cursor-pointer text-[14px] font-medium text-link"
        >
          {translate("crm.companies.providers_using.show_all")}
        </button>
      )}
      <p className="mt-3.5 border-t pt-3 text-[13.5px] text-muted-foreground">
        {translate("crm.companies.providers_using.description")}
      </p>
    </>
  );
};

const ProviderLink = ({ provider }: { provider: Company }) => {
  const formatDate = useDateLabel();
  const { id, name, vendor_source, vendor_learned_on } = provider;
  const source = [
    vendor_source,
    vendor_learned_on && formatDate(vendor_learned_on, { kind: "day" }),
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <Link to={`/companies/${id}/show`} className="flex items-center gap-[11px]">
      <span aria-hidden className="flex shrink-0">
        <CompanyAvatar record={provider} width={TILE_SIZE} />
      </span>
      <span className="flex min-w-0 flex-col gap-px wrap-anywhere">
        <span className="font-medium">{name}</span>
        {source && (
          <span className="text-[13.5px] text-muted-foreground">{source}</span>
        )}
      </span>
    </Link>
  );
};
