import { Building2, type LucideIcon, Stethoscope } from "lucide-react";
import {
  RecordContextProvider,
  useCreatePath,
  useListContext,
  useTranslate,
} from "ra-core";
import { Link } from "react-router";

import { ReferenceField } from "@/components/admin/reference-field";
import { cn } from "@/lib/utils";

import { CHIP_TONES, type ChipTone } from "../misc/redesign/chipTones";
import { TableShell } from "../misc/redesign/TableShell";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Company, CompanyType } from "../types";
import { CompanyAvatar } from "./CompanyAvatar";

const TILE_SIZE = 36;

const TYPE_PILLS: Record<CompanyType, { tone: ChipTone; icon: LucideIcon }> = {
  provider: { tone: "green", icon: Stethoscope },
  rcm: { tone: "blue", icon: Building2 },
};

const NARROW_COLUMNS = cn(
  "max-xl:[&_:is(th,td):is(:nth-child(3),:nth-child(5),:nth-child(6))]:hidden",
  "max-xl:[&_thead_th:nth-child(1)]:w-auto!",
  "max-xl:[&_thead_th:nth-child(2)]:w-[148px]!",
  "max-xl:[&_thead_th:nth-child(4)]:w-[30%]!",
  "max-xl:[&_thead_th:nth-child(7)]:w-[20%]!",
  "max-lg:[&_:is(th,td):nth-child(7)]:hidden",
);

const TypePill = ({ type }: { type: CompanyType }) => {
  const translate = useTranslate();
  const { tone, icon: Icon } = TYPE_PILLS[type];
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center gap-[5px] rounded-full border px-[9px] text-[12.5px] font-medium whitespace-nowrap",
        CHIP_TONES[tone],
      )}
    >
      <Icon aria-hidden size={13} strokeWidth={2} className="shrink-0" />
      {translate(`resources.companies.company_types.${type}`)}
    </span>
  );
};

const CurrentVendor = ({ company }: { company: Company }) => {
  const translate = useTranslate();
  const { company_type, vendor_arrangement, vendor_name } = company;

  if (company_type === "rcm") {
    return (
      <span className="text-muted-foreground">
        {translate("crm.companies.table.vendor_does_not_apply")}
      </span>
    );
  }
  if (!vendor_arrangement || vendor_arrangement === "not_known") {
    return (
      <span className="text-muted-foreground">
        {translate("resources.companies.vendor_arrangements.not_known")}
      </span>
    );
  }
  const arrangement = translate(
    `resources.companies.vendor_arrangements.${vendor_arrangement}`,
  );
  if (vendor_arrangement === "in_house") return arrangement;
  return (
    vendor_name || (
      <ReferenceField
        source="vendor_company_id"
        reference="companies"
        link={false}
        empty={arrangement}
      />
    )
  );
};

// Outfit draws other glyphs for even-width digits, such as a "1" with a foot. The
// design shows a single digit with the normal glyph, and one digit needs no alignment.
const CountCell = ({ count = 0 }: { count?: number }) => (
  <td className={cn("text-right", count > 9 && "tabular-nums")}>{count}</td>
);

const CompanyRow = ({ company }: { company: Company }) => {
  const createPath = useCreatePath();
  const { companySectors } = useConfigurationContext();
  const sector =
    companySectors.find(({ value }) => value === company.sector)?.label ??
    company.sector;

  return (
    <tr>
      <th scope="row">
        <Link
          to={createPath({
            resource: "companies",
            id: company.id,
            type: "show",
          })}
          className="flex items-center gap-[11px] text-inherit no-underline"
        >
          <span aria-hidden className="flex shrink-0">
            <CompanyAvatar width={TILE_SIZE} />
          </span>
          <span className="flex min-w-0 flex-col gap-px">
            <span className="truncate font-medium text-foreground">
              {company.name}
            </span>
            {sector && (
              <span className="truncate text-[13.5px] text-muted-foreground">
                {sector}
              </span>
            )}
          </span>
        </Link>
      </th>
      <td>
        <TypePill type={company.company_type ?? "provider"} />
      </td>
      <td className="truncate">
        {[company.city, company.state_abbr].filter(Boolean).join(", ")}
      </td>
      <td className="truncate">
        <CurrentVendor company={company} />
      </td>
      <CountCell count={company.nb_contacts} />
      <CountCell count={company.nb_deals} />
      <td className="truncate">
        <ReferenceField source="sales_id" reference="sales" link={false} />
      </td>
    </tr>
  );
};

export const CompanyTable = () => {
  const translate = useTranslate();
  const { data = [] } = useListContext<Company>();

  return (
    <TableShell
      data-region="table"
      label={translate("crm.companies.title")}
      className={NARROW_COLUMNS}
      columns={[
        {
          id: "company",
          header: translate("crm.companies.table.company"),
          width: "25%",
        },
        {
          id: "type",
          header: translate("resources.companies.fields.company_type"),
          width: "14%",
        },
        {
          id: "location",
          header: translate("crm.companies.table.location"),
          width: "14%",
        },
        {
          id: "vendor",
          header: translate("resources.companies.vendor.title"),
          width: "17%",
        },
        {
          id: "contacts",
          header: translate("crm.contacts.title"),
          width: "8%",
          align: "right",
        },
        {
          id: "deals",
          header: translate("crm.deals.title"),
          width: "7%",
          align: "right",
        },
        {
          id: "manager",
          header: translate("resources.companies.fields.sales_id"),
          width: "15%",
        },
      ]}
    >
      {data.map((company) => (
        <RecordContextProvider key={company.id} value={company}>
          <CompanyRow company={company} />
        </RecordContextProvider>
      ))}
    </TableShell>
  );
};
