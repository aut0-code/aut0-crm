import { differenceInCalendarDays } from "date-fns";
import { CircleCheck, RefreshCw } from "lucide-react";
import { useTranslate } from "ra-core";
import { useId, useRef, type ReactNode } from "react";
import { Link } from "react-router";

import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

import { AlertBanner, useDateLabel } from "../misc/redesign";
import type { ApprovalQueueItem } from "../providers/supabase/approval-queue";
import { ApprovalQueue } from "./ApprovalQueue";
import {
  useDecisionBand,
  type DecisionBandState,
  type LoadedDrafts,
} from "./useDecisionBand";

type Variant = "desktop" | "phone";

const SHOWN_DRAFTS = 3;
const APPROVALS_PATH = ApprovalQueue.path;

const BAND = "bg-band-gradient leading-[1.45] text-white";
const DESKTOP_BAND = cn(
  BAND,
  "flex flex-wrap gap-x-12 gap-y-5 rounded-[16px] px-8 pt-7 pb-5",
);
const PHONE_BAND = cn(BAND, "flex flex-col gap-3.5 rounded-[14px] p-5");

const useTranslateBand = () => {
  const translate = useTranslate();
  return (key: string, options?: Record<string, unknown>) =>
    translate(`crm.today.band.${key}`, options);
};

export const DecisionBand = ({ variant }: { variant: Variant }) => {
  const { state, retry } = useDecisionBand();
  return <DecisionBandView state={state} variant={variant} onRetry={retry} />;
};

export const DecisionBandView = ({
  state,
  variant,
  onRetry,
}: {
  state: DecisionBandState;
  variant: Variant;
  onRetry?: () => void;
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const retryKeepingFocus = () => {
    containerRef.current?.focus();
    onRetry?.();
  };
  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      className="flex flex-col gap-4 outline-none"
    >
      {state.status === "loading" && <LoadingBand variant={variant} />}
      {state.status === "error" && (
        <>
          <LoadFailure onRetry={retryKeepingFocus} />
          {state.lastLoaded && state.lastLoaded.drafts.length > 0 && (
            <PendingBand {...state.lastLoaded} variant={variant} />
          )}
        </>
      )}
      {state.status === "ready" &&
        (state.drafts.length === 0 ? (
          <NothingPending />
        ) : (
          <PendingBand {...state} variant={variant} />
        ))}
    </div>
  );
};

const PendingBand = ({
  variant,
  ...props
}: LoadedDrafts & { variant: Variant }) =>
  variant === "phone" ? <PhoneBand {...props} /> : <DesktopBand {...props} />;

const DesktopBand = ({ drafts, total, canApprove }: LoadedDrafts) => {
  const translate = useTranslateBand();
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      data-region="decision-band"
      className={DESKTOP_BAND}
    >
      <div className="flex max-w-[300px] flex-[1_1_230px] flex-col gap-2.5">
        <h2
          id={headingId}
          className="text-[32px] leading-[1.12] font-semibold tracking-[-0.02em] text-balance"
        >
          {translate(canApprove ? "decide" : "waiting", { smart_count: total })}
        </h2>
        <p className="text-[15px] text-band-muted">{translate("note")}</p>
        <div className="pt-1">
          <BandLink to={APPROVALS_PATH} isOutlined>
            {translate("all_approvals")}
          </BandLink>
        </div>
      </div>
      <ul className="min-w-0 flex-[2_1_440px]">
        {drafts.slice(0, SHOWN_DRAFTS).map((draft) => (
          <DraftRow key={draft.draftId} draft={draft} canApprove={canApprove} />
        ))}
      </ul>
    </section>
  );
};

const DraftRow = ({
  draft,
  canApprove,
}: {
  draft: ApprovalQueueItem;
  canApprove: boolean;
}) => {
  const translate = useTranslateBand();
  const dateLabel = useDateLabel();
  const subjectId = useId();
  const { recipientCount, addressPreview, preparer, preparedAt } = draft;
  return (
    <li className="flex flex-wrap items-center gap-3.5 border-b border-band-divider py-3.5 last:border-b-0">
      <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-[3px] wrap-anywhere">
        <span id={subjectId} className="text-[15.5px] font-medium">
          {draft.subject || translate("no_subject")}
        </span>
        <span className="text-[13.5px] text-band-muted">
          {translate("recipients", {
            smart_count: recipientCount,
            address: addressPreview[0],
          })}
          {recipientCount > 1 &&
            ` ${translate("more_recipients", { smart_count: recipientCount - 1 })}`}
        </span>
      </div>
      <span className="text-[13.5px] whitespace-nowrap text-band-muted">
        {translate("prepared", {
          name: preparer,
          date: dateLabel(preparedAt, { inline: true }),
        })}
      </span>
      <BandLink
        to={`${APPROVALS_PATH}/${draft.draftId}`}
        aria-describedby={subjectId}
      >
        {translate(canApprove ? "review" : "open")}
      </BandLink>
    </li>
  );
};

const PhoneBand = ({ drafts, total, canApprove }: LoadedDrafts) => {
  const translate = useTranslateBand();
  const headingId = useId();
  const [newest] = drafts;
  return (
    <section
      aria-labelledby={headingId}
      data-region="decision-band"
      className={PHONE_BAND}
    >
      <h2
        id={headingId}
        className="text-[25px] leading-[1.15] font-semibold tracking-[-0.02em]"
      >
        {translate(canApprove ? "decide" : "waiting", { smart_count: total })}
      </h2>
      <div className="text-[15px] wrap-anywhere">
        <span className="font-medium">
          {newest.subject || translate("no_subject")}
        </span>
        <p className="mt-[3px] text-[14px] text-band-muted">
          <PreparedLine draft={newest} />
        </p>
      </div>
      <BandLink to={APPROVALS_PATH} className="h-[46px] w-full">
        {translate(canApprove ? "review_drafts" : "open_drafts")}
      </BandLink>
    </section>
  );
};

const getPreparedKey = (preparedAt: string) => {
  const daysAgo = differenceInCalendarDays(new Date(), new Date(preparedAt));
  if (daysAgo === 0) return "prepared_today";
  return daysAgo === 1 ? "prepared_yesterday" : "prepared_earlier";
};

const PreparedLine = ({
  draft: { recipientCount, preparer, preparedAt },
}: {
  draft: ApprovalQueueItem;
}) => {
  const translate = useTranslateBand();
  const dateLabel = useDateLabel();
  return translate(getPreparedKey(preparedAt), {
    smart_count: recipientCount,
    name: preparer,
    date: dateLabel(preparedAt, { inline: true }),
  });
};

const BandLink = ({
  to,
  isOutlined = false,
  className,
  children,
  ...props
}: {
  to: string;
  isOutlined?: boolean;
  className?: string;
  children: ReactNode;
  "aria-describedby"?: string;
}) => (
  <Link
    to={to}
    className={cn(
      buttonVariants({ variant: "ghost" }),
      isOutlined
        ? "border-band-outline text-white hover:bg-band-divider hover:text-white"
        : "border-band-action-bg bg-band-action-bg text-band-action-fg hover:bg-band-action-bg/90 hover:text-band-action-fg",
      className,
    )}
    {...props}
  >
    {children}
  </Link>
);

const NothingPending = () => {
  const translate = useTranslateBand();
  return (
    <div
      data-region="decision-band-when-nothing-is-pending"
      className="flex flex-wrap items-center gap-3 rounded-xl border bg-card px-5 py-4 text-[15px] leading-[1.45] text-card-foreground"
    >
      <CircleCheck
        aria-hidden
        size={20}
        strokeWidth={1.75}
        className="shrink-0 text-chip-green-fg"
      />
      <span className="flex-[1_1_240px] font-semibold">
        {translate("empty")}
      </span>
      <Link
        to={APPROVALS_PATH}
        className="text-[14px] font-medium text-link hover:underline"
      >
        {translate("see_decided")}
      </Link>
    </div>
  );
};

const LoadFailure = ({ onRetry }: { onRetry: () => void }) => {
  const translate = useTranslate();
  return (
    <AlertBanner
      tone="error"
      action={
        <Button type="button" variant="secondary" onClick={onRetry}>
          <RefreshCw aria-hidden />
          {translate("crm.common.retry")}
        </Button>
      }
    >
      {translate("crm.today.band.load_error")}
    </AlertBanner>
  );
};

const Bar = ({ className }: { className: string }) => (
  <Skeleton className={cn("animate-none bg-band-skeleton", className)} />
);

const LoadingBand = ({ variant }: { variant: Variant }) => {
  const label = useTranslateBand()("loading");
  if (variant === "phone") {
    return (
      <div
        role="status"
        aria-busy
        aria-label={label}
        data-region="decision-band"
        className={cn(PHONE_BAND, "min-h-[188px]")}
      >
        <Bar className="h-7 w-4/5" />
        <Bar className="h-4 w-3/5" />
        <Bar className="h-4 w-full" />
        <Bar className="mt-auto h-[46px] w-full" />
      </div>
    );
  }
  return (
    <div
      role="status"
      aria-busy
      aria-label={label}
      data-region="decision-band"
      className={cn(DESKTOP_BAND, "min-h-[269px]")}
    >
      <div className="flex max-w-[300px] flex-[1_1_230px] flex-col gap-2.5">
        <Bar className="h-8 w-full" />
        <Bar className="h-8 w-3/5" />
        <Bar className="h-4 w-full" />
        <Bar className="h-4 w-4/5" />
      </div>
      <div className="flex min-w-0 flex-[2_1_440px] flex-col gap-10 pt-3.5">
        {Array.from({ length: SHOWN_DRAFTS }, (_, index) => (
          <Bar key={index} className="h-9 w-full" />
        ))}
      </div>
    </div>
  );
};
