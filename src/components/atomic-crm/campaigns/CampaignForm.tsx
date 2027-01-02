import { useMutation } from "@tanstack/react-query";
import { useNotify, useTranslate, type Identifier } from "ra-core";
import {
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type Ref,
} from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import { useRejectExpiredSession } from "../companies/useAccountLinks";
import { TopbarBreadcrumb } from "../layout/Topbar";
import { AlertBanner } from "../misc/redesign";
import { PageTitle } from "../misc/redesign/PageTitle";
import { SectionCard } from "../misc/redesign/SectionCard";
import {
  CAMPAIGN_MAX_PEOPLE,
  getCampaignErrorKey,
} from "../providers/supabase/campaigns";
import type { CampaignDraft } from "./campaignDraft";
import { useTranslateCampaigns } from "./useTranslateCampaigns";

const MAX_NAME_LENGTH = 120;

const getNameProblem = (name: string) => {
  const trimmed = name.trim();
  if (!trimmed) return "name_required";
  // Counts characters as PostgreSQL does: an emoji is one.
  return [...trimmed].length > MAX_NAME_LENGTH ? "name_too_long" : null;
};

type CampaignFormProps = {
  title: string;
  savedName?: string;
  headingRef?: Ref<HTMLHeadingElement>;
  placeholder?: ReactNode;
  draft?: CampaignDraft;
  isReadOnly?: boolean;
  canChangePeople?: boolean;
  /** The user changed the people of a campaign that no longer accepts it. */
  isAudienceLeftOut?: boolean;
  conflict?: "errors.stale" | "conflict.created";
  onKeepChanges?: () => void;
  onDropChanges?: () => void;
  onChange?: (draft: CampaignDraft) => void;
  /** Resolves without an id when the changes still need the user's decision. */
  onSave?: (name: string) => Promise<Identifier | undefined>;
  onSaved?: (campaignId: Identifier) => void;
};

export const CampaignForm = ({
  title,
  savedName,
  headingRef,
  placeholder,
  ...props
}: CampaignFormProps) => {
  const translate = useTranslateCampaigns();
  const formId = useId();
  const { draft, isReadOnly, onSave, onSaved } = props;
  const notify = useNotify();
  const rejectExpiredSession = useRejectExpiredSession();
  const { mutate, isPending, error, reset } = useMutation({
    mutationFn: async (name: string) =>
      onSave?.(name).catch(rejectExpiredSession),
  });
  const isOverLimit =
    (draft?.audience.selectedContactIds?.length ?? 0) > CAMPAIGN_MAX_PEOPLE;

  return (
    <div className="flex flex-col gap-6">
      <TopbarBreadcrumb
        links={[{ to: "/campaigns", label: translate("title") }]}
        current={savedName ?? title}
      />
      <PageTitle
        title={title}
        subtitle={
          savedName && <span className="wrap-anywhere">{savedName}</span>
        }
        headingRef={headingRef}
        actions={
          draft &&
          !isReadOnly && (
            <Button
              type="submit"
              form={formId}
              variant="outline"
              disabled={isPending || isOverLimit}
              focusableWhenDisabled
            >
              {translate(isPending ? "saving" : "save")}
            </Button>
          )
        }
      />
      {draft ? (
        <CampaignFields
          {...props}
          draft={draft}
          formId={formId}
          isPending={isPending}
          isOverLimit={isOverLimit}
          error={error}
          onResetError={reset}
          onSubmit={(name) =>
            mutate(name, {
              onSuccess: (campaignId) => {
                if (campaignId === undefined) return;
                notify("crm.campaigns.saved");
                onSaved?.(campaignId);
              },
            })
          }
        />
      ) : (
        placeholder
      )}
    </div>
  );
};

type CampaignFieldsProps = Omit<
  CampaignFormProps,
  "title" | "savedName" | "headingRef" | "placeholder" | "onSave" | "onSaved"
> & {
  draft: CampaignDraft;
  formId: string;
  isPending: boolean;
  isOverLimit: boolean;
  error: Error | null;
  onResetError: () => void;
  onSubmit: (name: string) => void;
};

const CampaignFields = ({
  draft,
  formId,
  isPending,
  isOverLimit,
  error,
  isReadOnly,
  canChangePeople = true,
  isAudienceLeftOut,
  conflict,
  onKeepChanges,
  onDropChanges,
  onChange,
  onResetError,
  onSubmit,
}: CampaignFieldsProps) => {
  const translate = useTranslateCampaigns();
  const translateMessage = useTranslate();
  const nameRef = useRef<HTMLInputElement>(null);
  const nameId = useId();
  const nameErrorId = useId();
  const [isNameChecked, setIsNameChecked] = useState(false);
  const nameProblem = isNameChecked ? getNameProblem(draft.name) : null;
  const isConflictShown = conflict && !isPending;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (isPending) return;
    setIsNameChecked(true);
    if (getNameProblem(draft.name)) {
      nameRef.current?.focus();
      return;
    }
    onSubmit(draft.name.trim());
  };

  const resolveConflict = (resolve?: () => void) => () => {
    resolve?.();
    onResetError();
    nameRef.current?.focus();
  };

  return (
    <form
      id={formId}
      noValidate
      onSubmit={submit}
      className="flex max-w-[760px] flex-col gap-6"
    >
      {isReadOnly && (
        <p className="text-[15px] leading-[1.45] text-foreground-soft">
          {translate("errors.status")}
        </p>
      )}
      {isConflictShown && (
        <AlertBanner
          tone="warning"
          action={
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="secondary"
                onClick={resolveConflict(onKeepChanges)}
              >
                {translate("conflict.keep")}
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={resolveConflict(onDropChanges)}
              >
                {translate("conflict.drop")}
              </Button>
            </div>
          }
        >
          {translate(conflict)}
        </AlertBanner>
      )}
      {isAudienceLeftOut && (
        <AlertBanner tone="warning">
          {translate("audience.left_out")}
        </AlertBanner>
      )}
      {error && !isPending && !isConflictShown && (
        <AlertBanner tone="error">
          {translateMessage(getCampaignErrorKey(error))}
        </AlertBanner>
      )}
      <div className="flex flex-col gap-1.5 rounded-xl border bg-card p-5">
        <Label htmlFor={nameId}>{translate("name")}</Label>
        <Input
          ref={nameRef}
          id={nameId}
          value={draft.name}
          autoComplete="off"
          readOnly={isReadOnly || isPending}
          aria-invalid={nameProblem ? true : undefined}
          aria-describedby={nameProblem ? nameErrorId : undefined}
          onChange={(event) =>
            onChange?.({ ...draft, name: event.target.value })
          }
        />
        {nameProblem && (
          <p
            id={nameErrorId}
            role="alert"
            className="text-sm leading-[1.45] text-destructive"
          >
            {translate(nameProblem, { max: MAX_NAME_LENGTH })}
          </p>
        )}
      </div>
      {draft.audience.selectedContactIds && (
        <SelectedContacts
          count={draft.audience.selectedContactIds.length}
          isOverLimit={isOverLimit}
          onClear={
            isReadOnly || !canChangePeople
              ? undefined
              : () => {
                  if (isPending) return;
                  onChange?.({
                    ...draft,
                    audience: { ...draft.audience, selectedContactIds: null },
                    mustBuildPeople: true,
                  });
                  nameRef.current?.focus();
                }
          }
        />
      )}
    </form>
  );
};

const SelectedContacts = ({
  count,
  isOverLimit,
  onClear,
}: {
  count: number;
  isOverLimit: boolean;
  onClear?: () => void;
}) => {
  const translate = useTranslateCampaigns();
  return (
    <SectionCard title={translate("audience.title")}>
      <div className="flex flex-col gap-3 pt-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p>{translate("audience.selected", { smart_count: count })}</p>
          {onClear && (
            <Button type="button" variant="outline" onClick={onClear}>
              {translate("audience.clear")}
            </Button>
          )}
        </div>
        {isOverLimit && (
          <AlertBanner tone="warning">
            {translate("audience.over_limit", { max: CAMPAIGN_MAX_PEOPLE })}
          </AlertBanner>
        )}
      </div>
    </SectionCard>
  );
};
