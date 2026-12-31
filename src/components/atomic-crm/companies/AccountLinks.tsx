import { ChevronsUpDown, RotateCcw, Unlink } from "lucide-react";
import { useTranslate, type Identifier } from "ra-core";
import { useId, useRef, useState, type RefObject } from "react";
import { Link } from "react-router";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  formatAccountLinkError,
  linkRcmPractice,
  unlinkRcmPractice,
  type AccountLinks as LinkedAccounts,
  type LinkedCompany,
} from "../providers/supabase/account-roster";
import { useConfigurationContext } from "../root/ConfigurationContext";
import {
  isSupabaseBackend,
  useAccountLinks,
  useChangeLink,
  useLinkableCompanies,
  useTranslateLinks,
  type Direction,
} from "./useAccountLinks";

const DIRECTIONS: { value: Direction; label: string; option: string }[] = [
  { value: "billingFirms", label: "billing_firms", option: "billing_firm" },
  {
    value: "clientPractices",
    label: "client_practices",
    option: "client_practice",
  },
];

export const AccountLinks = ({ companyId }: { companyId: Identifier }) =>
  isSupabaseBackend() ? (
    // The key drops the selected company when a link leads to another account.
    <AccountLinksCard key={companyId} companyId={companyId} />
  ) : null;

const AccountLinksCard = ({ companyId }: { companyId: Identifier }) => {
  const translate = useTranslateLinks();
  const headingRef = useRef<HTMLHeadingElement>(null);

  return (
    <Card className="font-sans text-foreground">
      <CardContent className="gap-6">
        <div>
          <h2
            ref={headingRef}
            tabIndex={-1}
            className="font-heading text-xl font-semibold"
          >
            {translate("title")}
          </h2>
          <p className="text-muted-foreground">{translate("description")}</p>
        </div>
        <AccountLinksBody companyId={companyId} headingRef={headingRef} />
      </CardContent>
    </Card>
  );
};

type AccountLinksDialogProps = {
  companyId: Identifier;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export const AccountLinksDialog = ({
  companyId,
  open,
  onOpenChange,
}: AccountLinksDialogProps) => {
  const translate = useTranslateLinks();
  const headingRef = useRef<HTMLHeadingElement>(null);
  if (!isSupabaseBackend()) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] gap-6 overflow-y-auto *:min-w-0 sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle ref={headingRef} tabIndex={-1}>
            {translate("title")}
          </DialogTitle>
          <DialogDescription>{translate("description")}</DialogDescription>
        </DialogHeader>
        <AccountLinksBody
          key={companyId}
          companyId={companyId}
          headingRef={headingRef}
          onNavigate={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
};

const AccountLinksBody = ({
  companyId,
  headingRef,
  onNavigate,
}: {
  companyId: Identifier;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onNavigate?: () => void;
}) => {
  const translate = useTranslateLinks();
  const { data, error, isPending, refetch } = useAccountLinks(companyId);
  // Unlink and Retry disappear once used, which would lose the keyboard focus.
  const focusHeading = () => headingRef.current?.focus();

  return (
    <>
      {error && (
        <LoadError
          message={translate("load_error")}
          onRetry={() => {
            focusHeading();
            refetch();
          }}
        />
      )}
      {isPending && (
        <div
          role="status"
          aria-label={translate("loading")}
          className="grid gap-6 md:grid-cols-2"
        >
          <Skeleton className="h-20" />
          <Skeleton className="h-20" />
        </div>
      )}
      {data && (
        <>
          <div className="grid gap-6 md:grid-cols-2">
            {DIRECTIONS.map(({ value, label }) => (
              <LinkedCompanies
                key={value}
                companyId={companyId}
                direction={value}
                label={label}
                companies={data[value]}
                onUnlinked={focusHeading}
                onNavigate={onNavigate}
              />
            ))}
          </div>
          <LinkCompany companyId={companyId} links={data} />
        </>
      )}
    </>
  );
};

export const LoadError = ({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) => {
  const translate = useTranslate();
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-3 text-destructive"
    >
      {message}
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        <RotateCcw />
        {translate("crm.common.retry")}
      </Button>
    </div>
  );
};

const LinkedCompanies = ({
  companyId,
  direction,
  label,
  companies,
  onUnlinked,
  onNavigate,
}: {
  companyId: Identifier;
  direction: Direction;
  label: string;
  companies: LinkedCompany[];
  onUnlinked: () => void;
  onNavigate?: () => void;
}) => {
  const translate = useTranslateLinks();
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <h3 id={headingId} className="border-b pb-1 font-heading text-base">
        {translate(label)}
      </h3>
      {companies.length ? (
        <ul className="divide-y">
          {companies.map((company) => (
            <LinkedCompanyItem
              key={company.id}
              companyId={companyId}
              direction={direction}
              company={company}
              onUnlinked={onUnlinked}
              onNavigate={onNavigate}
            />
          ))}
        </ul>
      ) : (
        <p className="py-2 text-muted-foreground">
          {translate(`${label}_empty`)}
        </p>
      )}
    </section>
  );
};

const LinkedCompanyItem = ({
  companyId,
  direction,
  company,
  onUnlinked,
  onNavigate,
}: {
  companyId: Identifier;
  direction: Direction;
  company: LinkedCompany;
  onUnlinked: () => void;
  onNavigate?: () => void;
}) => {
  const translate = useTranslateLinks();
  const { error, isPending, mutate } = useChangeLink(
    unlinkRcmPractice,
    companyId,
    direction,
    onUnlinked,
  );
  return (
    <li className="py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 wrap-anywhere">
          <Link
            to={`/companies/${company.id}/show`}
            onClick={onNavigate}
            className="rounded-sm font-medium text-link underline-offset-4 hover:underline"
          >
            {company.name}
          </Link>
          <CompanyDetails company={company} />
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={translate("unlink_company", { name: company.name })}
          disabled={isPending}
          focusableWhenDisabled
          onClick={() => mutate(company.id)}
        >
          <Unlink />
          {translate("unlink")}
        </Button>
      </div>
      {error && <ChangeError error={error} />}
    </li>
  );
};

const CompanyDetails = ({ company }: { company: LinkedCompany }) => {
  const { companySectors } = useConfigurationContext();
  const sector = companySectors.find(({ value }) => value === company.sector);
  const details = [sector?.label, company.city, company.state_abbr]
    .filter(Boolean)
    .join(", ");
  return details && <div className="text-muted-foreground">{details}</div>;
};

const ChangeError = ({ error }: { error: Error }) => (
  <p role="alert" className="pt-1 text-destructive">
    {formatAccountLinkError(error)}
  </p>
);

const LinkCompany = ({
  companyId,
  links,
}: {
  companyId: Identifier;
  links: LinkedAccounts;
}) => {
  const translate = useTranslateLinks();
  const directionLabelId = useId();
  const [direction, setDirection] = useState<Direction>("billingFirms");
  const [company, setCompany] = useState<LinkedCompany | null>(null);
  const { error, isPending, mutate, reset } = useChangeLink(
    linkRcmPractice,
    companyId,
    direction,
    () => setCompany(null),
  );
  const isLinked = (id: Identifier, to: Direction) =>
    links[to].some((linked) => linked.id === id);

  const handleDirectionChange = (next: Direction) => {
    setDirection(next);
    if (company && isLinked(company.id, next)) setCompany(null);
    reset();
  };

  return (
    <div>
      <div className="grid items-end gap-3 md:grid-cols-[1fr_1fr_auto]">
        <div className="flex min-w-0 flex-col gap-2">
          <Label id={directionLabelId}>{translate("direction")}</Label>
          <Select
            value={direction}
            onValueChange={(value) => value && handleDirectionChange(value)}
            items={DIRECTIONS.map(({ value, option }) => ({
              value,
              label: translate(option),
            }))}
            disabled={isPending}
          >
            <SelectTrigger
              aria-labelledby={directionLabelId}
              className="w-full"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DIRECTIONS.map(({ value, option }) => (
                <SelectItem key={value} value={value}>
                  {translate(option)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <CompanySelector
          companyId={companyId}
          company={company}
          isDisabled={isPending}
          isSelectable={({ id }) => !isLinked(id, direction)}
          onSelect={(selected) => {
            setCompany(selected);
            reset();
          }}
        />
        <Button
          type="button"
          disabled={!company || isPending}
          focusableWhenDisabled
          onClick={() => company && mutate(company.id)}
        >
          {translate("link")}
        </Button>
      </div>
      {error && <ChangeError error={error} />}
    </div>
  );
};

const CompanySelector = ({
  companyId,
  company,
  isDisabled,
  isSelectable,
  onSelect,
}: {
  companyId: Identifier;
  company: LinkedCompany | null;
  isDisabled: boolean;
  isSelectable: (company: LinkedCompany) => boolean;
  onSelect: (company: LinkedCompany) => void;
}) => {
  const translate = useTranslate();
  const translateLinks = useTranslateLinks();
  const labelId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const { data, error, isPending, refetch } = useLinkableCompanies(
    companyId,
    isOpen,
  );

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Label id={labelId}>
        {translate("resources.companies.forcedCaseName")}
      </Label>
      <Popover open={isOpen} onOpenChange={setIsOpen}>
        <PopoverTrigger
          disabled={isDisabled}
          render={
            <Button
              type="button"
              variant="outline"
              role="combobox"
              aria-expanded={isOpen}
              aria-labelledby={labelId}
              className="w-full justify-between font-normal"
            >
              <span className="truncate">
                {company?.name ?? translateLinks("select_company")}
              </span>
              <ChevronsUpDown className="opacity-50" />
            </Button>
          }
        />
        <PopoverContent
          aria-labelledby={labelId}
          className="w-(--anchor-width) p-0"
        >
          <Command>
            <CommandInput placeholder={translateLinks("search_company")} />
            <CommandList>
              {error && (
                <div className="p-3">
                  <LoadError
                    message={translateLinks("companies_error")}
                    onRetry={refetch}
                  />
                </div>
              )}
              {isPending && (
                <p role="status" className="py-6 text-center">
                  {translate("crm.common.loading")}
                </p>
              )}
              {data && (
                <>
                  <CommandEmpty>
                    {translateLinks("companies_empty")}
                  </CommandEmpty>
                  <CommandGroup>
                    {data.filter(isSelectable).map((choice) => (
                      <CommandItem
                        key={choice.id}
                        value={String(choice.id)}
                        keywords={[choice.name]}
                        onSelect={() => {
                          onSelect(choice);
                          setIsOpen(false);
                        }}
                      >
                        <div className="min-w-0 wrap-anywhere">
                          {choice.name}
                          <CompanyDetails company={choice} />
                        </div>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  );
};
