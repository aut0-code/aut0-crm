import { useQuery } from "@tanstack/react-query";
import { useTranslate } from "ra-core";
import { useRef } from "react";
import { Link } from "react-router";

import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import { CardLoadFailure, CardSkeleton } from "../misc/redesign/CardLoadStates";
import { DetailItem, DetailList } from "../misc/redesign/DetailList";
import { SectionCard } from "../misc/redesign/SectionCard";
import { StatusChip } from "../misc/redesign/StatusChip";
import { useDateLabel } from "../misc/redesign/useDateLabel";
import { formatMembershipRole } from "../providers/supabase/account-roster";
import {
  fetchProviderProfile,
  type YesNoOrUnknown,
  type ProviderAccount,
  type ProviderProfile,
  type ResearchSource,
} from "../providers/supabase/provider-profile";
import type { Contact } from "../types";
import { useOutreachDraftContext } from "./outreachDraftContext";

type ResearchPanelProps = { contact: Contact; className?: string };

export const ResearchPanel = (props: ResearchPanelProps) =>
  isSupabaseBackend() ? <ResearchCard {...props} /> : null;

const useTranslateResearch = () => {
  const translate = useTranslate();
  return (key: string, options?: Record<string, unknown>) =>
    translate(`crm.contacts.research.${key}`, options);
};

const useProviderProfile = ({ id, company_id }: Contact) => {
  const rejectExpiredSession = useRejectExpiredSession();
  return useQuery({
    queryKey: ["provider-profile", String(id), company_id],
    queryFn: () =>
      fetchProviderProfile(id, company_id).catch(rejectExpiredSession),
  });
};

const ResearchCard = ({ contact, className }: ResearchPanelProps) => {
  const translate = useTranslateResearch();
  const cardRef = useRef<HTMLDivElement>(null);
  const { data, isError, isPending, refetch } = useProviderProfile(contact);
  const focusCardAndRetry = () => {
    cardRef.current?.focus();
    refetch();
  };

  return (
    <SectionCard
      ref={cardRef}
      role="region"
      aria-label={translate("title")}
      tabIndex={-1}
      data-region="provider-research"
      title={translate("title")}
      className={className}
    >
      <DetailList>
        <DetailItem label={translate("suppression.label")}>
          <SuppressionChip />
        </DetailItem>
        {data && <ProfileRows profile={data} />}
      </DetailList>
      {isError && (
        <CardLoadFailure
          message={translate("load_error")}
          onRetry={focusCardAndRetry}
        />
      )}
      {isPending && <CardSkeleton label={translate("loading")} />}
      {data && <ResearchSources research={data.research} />}
    </SectionCard>
  );
};

const SuppressionChip = () => {
  const translate = useTranslateResearch();
  const {
    status: { outreach, isError, isTrusted },
  } = useOutreachDraftContext();
  if (outreach?.restrictionCodes.length) {
    return (
      <StatusChip
        meaning="blocked"
        label={translate("suppression.suppressed")}
      />
    );
  }
  if (isError || !isTrusted) {
    return (
      <StatusChip
        meaning="none"
        className="border-dashed"
        label={translate(`suppression.${isError ? "unchecked" : "checking"}`)}
      />
    );
  }
  return (
    <StatusChip
      meaning="rejected"
      label={translate("suppression.not_suppressed")}
    />
  );
};

const AnswerChip = ({ answer }: { answer: YesNoOrUnknown }) => {
  const translate = useTranslateResearch();
  if (answer === null) {
    return (
      <StatusChip
        meaning="none"
        className="border-dashed"
        label={translate("answers.unknown")}
      />
    );
  }
  return (
    <StatusChip
      meaning={answer ? "approved" : "rejected"}
      label={translate(`answers.${answer ? "yes" : "no"}`)}
    />
  );
};

const ProfileRows = ({
  profile: { isPriority, npis, accounts },
}: {
  profile: ProviderProfile;
}) => {
  const translate = useTranslateResearch();
  return (
    <>
      <DetailItem label={translate("priority")}>
        <AnswerChip answer={isPriority} />
      </DetailItem>
      <DetailItem label={translate("npi")}>{npis.join(", ")}</DetailItem>
      {accounts.length > 0 && (
        <DetailItem label={translate("accounts")}>
          <Accounts accounts={accounts} />
        </DetailItem>
      )}
    </>
  );
};

const Accounts = ({ accounts }: { accounts: ProviderAccount[] }) => {
  const translate = useTranslateResearch();
  return (
    <ul className="flex flex-col gap-1.5">
      {accounts.map(({ id, name, role }) => (
        <li key={`${id}-${role}`}>
          <Link to={`/companies/${id}/show`} className="hover:underline">
            {name}
          </Link>
          <span className="block text-[13.5px] text-muted-foreground">
            {role === null
              ? translate("billing_firm")
              : formatMembershipRole(role)}
          </span>
        </li>
      ))}
    </ul>
  );
};

const ResearchSources = ({ research }: { research: ResearchSource[] }) => {
  const translate = useTranslateResearch();
  const hasScores = research.some(
    ({ scores }) => Object.keys(scores).length > 0,
  );
  return (
    <>
      {research.map((source, index) => (
        <ResearchSourceDetails key={index} source={source} />
      ))}
      {!hasScores && (
        <p className="pt-3 text-muted-foreground">{translate("unavailable")}</p>
      )}
    </>
  );
};

const ResearchSourceDetails = ({
  source: {
    source,
    capturedAt,
    scores,
    salesProfile,
    relationshipFlags,
    editedFields,
  },
}: {
  source: ResearchSource;
}) => {
  const translate = useTranslateResearch();
  const formatDate = useDateLabel();
  const translateName = (group: "flags" | "scores", name: string) =>
    translate(`${group}.${name}`, { _: formatMembershipRole(name) });

  return (
    <section className="mt-4">
      {source && (
        <h3 className="text-[15px] font-semibold wrap-anywhere">
          {formatMembershipRole(source)}
        </h3>
      )}
      {capturedAt && (
        <p className="text-[13.5px] text-muted-foreground">
          {translate("captured", {
            date: formatDate(capturedAt, { kind: "day" }),
          })}
        </p>
      )}
      {editedFields.length > 0 && (
        <p className="text-[13.5px] text-muted-foreground">
          {translate("edited", {
            fields: editedFields
              .map((field) => translate(`edited_fields.${field}`))
              .join(", "),
          })}
        </p>
      )}
      <DetailList>
        {Object.entries(relationshipFlags).map(([name, answer]) => (
          <DetailItem key={name} label={translateName("flags", name)}>
            <AnswerChip answer={answer} />
          </DetailItem>
        ))}
        <DetailItem label={translate("sales_profile")}>
          {salesProfile}
        </DetailItem>
        {Object.entries(scores).map(([name, score]) => (
          <DetailItem
            key={name}
            label={translate("score", { name: translateName("scores", name) })}
          >
            {score}
          </DetailItem>
        ))}
      </DetailList>
    </section>
  );
};
