import { useQuery } from "@tanstack/react-query";
import { useTranslate } from "ra-core";
import { Link, useParams } from "react-router";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import { MobileBackButton } from "../misc/MobileBackButton";
import {
  fetchApprovalDraft,
  type ApprovalDraft,
  type ApprovalRecipient,
} from "../providers/supabase/approval-queue";
import {
  ApprovalLoadStatus,
  ApprovalPage,
  ApprovalQueue,
  DecisionBadge,
  DecisionSummary,
  PreparedBy,
  RecipientCount,
} from "./ApprovalQueue";

export const ApprovalDetail = () => {
  const translate = useTranslate();
  const rejectExpiredSession = useRejectExpiredSession();
  const draftId = Number(useParams().id);
  const canLoad = isSupabaseBackend() && Number.isSafeInteger(draftId);
  const {
    data: draft,
    error,
    refetch,
  } = useQuery({
    queryKey: ["approval-draft", draftId],
    queryFn: () => fetchApprovalDraft(draftId).catch(rejectExpiredSession),
    enabled: canLoad,
    // The text must not change while someone reads it, but reopening reloads it.
    staleTime: Infinity,
    gcTime: 0,
    // The Supabase client already retries dropped requests.
    retry: false,
    meta: { persist: false },
  });

  return (
    <ApprovalPage
      title={translate("crm.approvals.draft_title", { _: "Draft review" })}
      back={{
        mobile: <MobileBackButton to={ApprovalQueue.path} />,
        desktop: (
          <Link
            to={ApprovalQueue.path}
            className="w-fit text-sm text-primary underline-offset-4 hover:underline"
          >
            {translate("crm.approvals.back", { _: "Back to approvals" })}
          </Link>
        ),
      }}
    >
      {draft ? (
        <DraftReview draft={draft} />
      ) : !canLoad || draft === null ? (
        <p>
          {translate("crm.approvals.not_found", {
            _: "This draft does not exist or you cannot see it.",
          })}
        </p>
      ) : (
        <ApprovalLoadStatus
          error={error}
          message={translate("crm.approvals.draft_load_error", {
            _: "This draft could not be loaded.",
          })}
          onRetry={refetch}
        />
      )}
    </ApprovalPage>
  );
};

ApprovalDetail.path = `${ApprovalQueue.path}/:id`;

const DraftReview = ({ draft }: { draft: ApprovalDraft }) => {
  const translate = useTranslate();
  const recipientsTitle = translate("crm.approvals.recipients", {
    _: "Recipients",
  });
  const historyTitle = translate("crm.approvals.history", {
    _: "Decision history",
  });
  return (
    <>
      <div className="flex flex-col gap-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <DecisionBadge decision={draft.decision?.decision} />
          <Badge variant="outline">
            {draft.channel === "email"
              ? translate("crm.approvals.email", { _: "Email" })
              : translate("crm.approvals.text", { _: "Text message" })}
          </Badge>
          <RecipientCount count={draft.recipientCount} />
        </div>
        <PreparedBy version={draft} />
      </div>
      <section aria-label={recipientsTitle} className="flex flex-col gap-3">
        <h2 className="text-xl font-semibold">{recipientsTitle}</h2>
        <ul className="flex flex-col gap-3">
          {draft.recipients.map((recipient) => (
            <li key={recipient.id}>
              <RecipientMessage recipient={recipient} />
            </li>
          ))}
        </ul>
      </section>
      <section aria-label={historyTitle} className="flex flex-col gap-3">
        <h2 className="text-xl font-semibold">{historyTitle}</h2>
        {draft.history.length === 0 ? (
          <p className="text-muted-foreground">
            {translate("crm.approvals.no_history", {
              _: "No decisions recorded yet.",
            })}
          </p>
        ) : (
          <ul className="flex flex-col gap-3 text-sm wrap-anywhere">
            {draft.history.map((decision) => (
              <li key={decision.id}>
                <DecisionSummary decision={decision} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
};

const RecipientMessage = ({ recipient }: { recipient: ApprovalRecipient }) => {
  const translate = useTranslate();
  return (
    <Card size="sm">
      <CardContent className="flex flex-col gap-3 wrap-anywhere">
        <div className="flex flex-wrap items-center gap-2">
          {recipient.contactName && (
            <span className="font-medium">{recipient.contactName}</span>
          )}
          <span className="text-muted-foreground">{recipient.address}</span>
          <Badge variant="secondary">
            {recipient.channelScope === "direct"
              ? translate("crm.approvals.direct", { _: "Direct" })
              : translate("crm.approvals.shared", { _: "Shared" })}
          </Badge>
        </div>
        {recipient.subject && (
          <h3 className="text-base font-semibold">{recipient.subject}</h3>
        )}
        <p className="whitespace-pre-wrap">{recipient.body}</p>
      </CardContent>
    </Card>
  );
};
