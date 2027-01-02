import { useQuery } from "@tanstack/react-query";
import { CircleHelp, RotateCcw } from "lucide-react";
import { useGetIdentity, useTranslate, type Identifier } from "ra-core";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";

import { Button, buttonVariants } from "@/components/ui/button";

import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import { MobileContent } from "../layout/MobileContent";
import MobileHeader from "../layout/MobileHeader";
import { MobileBackButton } from "../misc/MobileBackButton";
import { MobileTitle } from "../misc/MobileTitle";
import { AlertBanner, EmptyState, ListSkeleton } from "../misc/redesign";
import {
  fetchCampaign,
  readAudienceFilter,
  readContactIds,
  saveCampaign,
  writeAudienceFilter,
  type CampaignDetail,
  type CampaignStatus,
} from "../providers/supabase/campaigns";
import { PRIVATE_QUERY_OPTIONS } from "../settings/GoogleConnections";
import {
  clearDraft,
  getDraftId,
  getDraftKey,
  getDraftScope,
  readDraft,
  writeDraft,
  type CampaignDraft,
} from "./campaignDraft";
import { CampaignForm } from "./CampaignForm";
import { useDraftKey } from "./useDraftKey";
import { useTranslateCampaigns } from "./useTranslateCampaigns";

const LIST_PATH = "/campaigns";
const CREATE_PATH = `${LIST_PATH}/create`;

/** Changing the people of a submitted campaign would send it back to draft. */
const PEOPLE_EDITABLE_STATUSES: CampaignStatus[] = ["draft", "rejected"];

export const CampaignBuilder = () => {
  const translate = useTranslateCampaigns();
  const { id } = useParams();
  const { identity, isPending } = useGetIdentity();

  if (!isSupabaseBackend()) {
    return (
      <CampaignForm
        title={translate(id ? "edit" : "new")}
        placeholder={
          <p className="text-[15px] leading-[1.45] text-muted-foreground">
            {translate("off")}
          </p>
        }
      />
    );
  }
  if (isPending) return <LoadingCampaign campaignId={id} />;
  const scope = getDraftScope(identity?.id, id);
  return (
    <CampaignEditor
      key={scope}
      scope={scope}
      ownerId={identity?.id}
      campaignId={id}
    />
  );
};

const LoadingCampaign = ({ campaignId }: { campaignId?: string }) => {
  const translate = useTranslateCampaigns();
  return (
    <CampaignForm
      title={translate(campaignId ? "edit" : "new")}
      placeholder={<ListSkeleton aria-label={translate("loading_one")} />}
    />
  );
};

const CampaignEditor = ({
  scope,
  ownerId,
  campaignId,
}: {
  scope: string;
  ownerId?: Identifier;
  campaignId?: string;
}) => {
  const location = useLocation();
  const [contactIds] = useState(() =>
    campaignId ? [] : readIncomingContactIds(location),
  );
  const draftKey = useDraftKey(
    scope,
    ({ audience }) =>
      contactIds.length === 0 ||
      String(audience.selectedContactIds) === String(contactIds),
  );
  if (!draftKey) return <LoadingCampaign campaignId={campaignId} />;
  return campaignId ? (
    <SavedCampaign campaignId={campaignId} draftKey={draftKey} />
  ) : (
    <NewCampaign
      ownerId={ownerId}
      draftKey={draftKey}
      contactIds={contactIds}
    />
  );
};

const readIncomingContactIds = ({
  search,
  state,
}: {
  search: string;
  state: unknown;
}): number[] => {
  const fromState = (state as { selectedContactIds?: unknown } | null)
    ?.selectedContactIds;
  return readContactIds(
    Array.isArray(fromState)
      ? fromState
      : (new URLSearchParams(search).get("contacts") ?? "").split(","),
  );
};

const createDraft = (contactIds: number[]): CampaignDraft => ({
  name: "",
  audience: {
    contacts: {},
    selectedContactIds: contactIds.length ? contactIds : null,
    extra: {},
  },
  mustBuildPeople: true,
});

const NewCampaign = ({
  ownerId,
  draftKey,
  contactIds,
}: {
  ownerId?: Identifier;
  draftKey: string;
  contactIds: number[];
}) => {
  const translate = useTranslateCampaigns();
  const navigate = useNavigate();
  const [draft, setDraft] = useState(
    () => readDraft(draftKey) ?? createDraft(contactIds),
  );

  const changeDraft = (next: CampaignDraft) => {
    setDraft(next);
    writeDraft(draftKey, next);
  };

  const openSaved = (campaignId: Identifier) =>
    navigate(`${LIST_PATH}/${campaignId}`, {
      replace: true,
      state: { isFromCreate: true },
    });

  const save = async (name: string) => {
    const draftId = getDraftId(draftKey);
    const { campaignId, isConflict } = await saveCampaign({
      requestKey: draftId,
      name,
      audienceFilter: writeAudienceFilter(draft.audience),
      contactIds: draft.audience.selectedContactIds ?? [],
    });
    if (isConflict) {
      // The page of that campaign shows both versions and lets the user choose.
      const scope = getDraftScope(ownerId, campaignId);
      writeDraft(getDraftKey(scope, draftId), draft);
    }
    clearDraft(draftKey);
    if (!isConflict) return campaignId;
    openSaved(campaignId);
  };

  return (
    <CampaignForm
      title={translate("new")}
      draft={draft}
      onChange={(next) => {
        changeDraft(next);
        const isSelectionCleared =
          draft.audience.selectedContactIds &&
          !next.audience.selectedContactIds;
        // A reload would select the contacts in the address again.
        if (isSelectionCleared) {
          navigate(CREATE_PATH, { replace: true });
        }
      }}
      onSave={save}
      onSaved={openSaved}
    />
  );
};

const toDraft = (campaign: CampaignDetail): CampaignDraft => ({
  name: campaign.name,
  audience: readAudienceFilter(campaign.audienceFilter),
  mustBuildPeople: false,
  baseVersion: campaign.version,
});

const useCampaign = (campaignId: string) => {
  const rejectExpiredSession = useRejectExpiredSession();
  return useQuery({
    ...PRIVATE_QUERY_OPTIONS,
    queryKey: ["campaigns", "detail", campaignId],
    queryFn: () => fetchCampaign(campaignId).catch(rejectExpiredSession),
    enabled: isCampaignId(campaignId),
  });
};

const isCampaignId = (id: string) => /^\d{1,18}$/.test(id);

const SavedCampaign = ({
  campaignId,
  draftKey,
}: {
  campaignId: string;
  draftKey: string;
}) => {
  const translate = useTranslateCampaigns();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const isFromCreate = useLocation().state?.isFromCreate === true;
  const { data, error, isFetching, refetch } = useCampaign(campaignId);
  const [edits, setEdits] = useState(() => readDraft(draftKey));

  useEffect(() => {
    // The Save draft button of the previous page had the focus.
    if (isFromCreate) headingRef.current?.focus();
  }, [isFromCreate]);

  if (data === null || !isCampaignId(campaignId)) {
    return (
      <CampaignForm
        title={translate("edit")}
        placeholder={<CampaignNotFound />}
      />
    );
  }
  if (!data || (error && !edits)) {
    return (
      <CampaignForm
        title={translate("edit")}
        headingRef={headingRef}
        placeholder={
          error && !isFetching ? (
            <LoadError
              onRetry={() => {
                headingRef.current?.focus();
                refetch();
              }}
            />
          ) : (
            <ListSkeleton aria-label={translate("loading_one")} />
          )
        }
      />
    );
  }

  const saved = toDraft(data);
  const isFinished = data.status === "finished";
  const canChangePeople = PEOPLE_EDITABLE_STATUSES.includes(data.status);
  const isAudienceEdited =
    edits?.mustBuildPeople === true &&
    String(edits.audience.selectedContactIds) !==
      String(saved.audience.selectedContactIds);
  const mustBuildPeople = canChangePeople && isAudienceEdited;
  // A save whose answer was lost leaves edits that match the saved campaign.
  const hasEdits = edits?.name !== saved.name || isAudienceEdited;
  const draft =
    edits && hasEdits && !isFinished
      ? {
          ...edits,
          mustBuildPeople,
          audience: mustBuildPeople ? edits.audience : saved.audience,
        }
      : saved;

  const dropEdits = () => {
    clearDraft(draftKey);
    setEdits(null);
  };
  const changeEdits = (next: CampaignDraft) => {
    if (next.name === saved.name && !next.mustBuildPeople) return dropEdits();
    setEdits(next);
    writeDraft(draftKey, next);
  };

  const save = async (name: string): Promise<Identifier> => {
    if (draft === saved) {
      dropEdits();
      return campaignId;
    }
    try {
      await saveCampaign({
        id: campaignId,
        version: draft.baseVersion ?? "",
        name,
        ...(mustBuildPeople && {
          audienceFilter: writeAudienceFilter({
            ...draft.audience,
            extra: saved.audience.extra,
          }),
          contactIds: draft.audience.selectedContactIds ?? [],
        }),
      });
    } catch (failure) {
      await refetch();
      throw failure;
    }
    clearDraft(draftKey);
    await refetch();
    setEdits(null);
    return campaignId;
  };

  return (
    <CampaignForm
      title={translate(isFinished ? "columns.campaign" : "edit")}
      savedName={data.name}
      headingRef={headingRef}
      draft={draft}
      isReadOnly={isFinished}
      canChangePeople={canChangePeople}
      isAudienceLeftOut={isAudienceEdited && !canChangePeople && !isFinished}
      conflict={getConflict(draft, saved)}
      onKeepChanges={() =>
        changeEdits({
          ...(canChangePeople ? draft : (edits ?? saved)),
          baseVersion: saved.baseVersion,
        })
      }
      onDropChanges={dropEdits}
      onChange={(next) =>
        changeEdits(
          canChangePeople ? next : { ...(edits ?? saved), name: next.name },
        )
      }
      onSave={save}
    />
  );
};

const getConflict = (draft: CampaignDraft, saved: CampaignDraft) => {
  if (draft.baseVersion === saved.baseVersion) return undefined;
  return draft.baseVersion ? "errors.stale" : "conflict.created";
};

const LoadError = ({ onRetry }: { onRetry: () => void }) => {
  const translate = useTranslateCampaigns();
  const translateMessage = useTranslate();
  return (
    <AlertBanner
      tone="error"
      action={
        <Button type="button" variant="secondary" onClick={onRetry}>
          <RotateCcw />
          {translateMessage("crm.common.retry")}
        </Button>
      }
    >
      {translate("load_one_error")}
    </AlertBanner>
  );
};

const CampaignNotFound = () => {
  const translate = useTranslateCampaigns();
  return (
    <EmptyState
      icon={CircleHelp}
      title={translate("not_found.title")}
      description={translate("not_found.description")}
      actions={<AllCampaignsLink />}
    />
  );
};

const AllCampaignsLink = () => {
  const translate = useTranslateCampaigns();
  return (
    <Link to={LIST_PATH} className={buttonVariants({ variant: "outline" })}>
      {translate("show_list")}
    </Link>
  );
};

export const CampaignBuilderMobile = () => {
  const translate = useTranslateCampaigns();
  return (
    <>
      <MobileHeader>
        <div className="flex min-w-0 flex-1 items-center">
          <MobileBackButton to={LIST_PATH} />
          <MobileTitle>{translate("new")}</MobileTitle>
        </div>
      </MobileHeader>
      <MobileContent>
        <div className="flex flex-col items-start gap-4">
          <p className="text-[15px] leading-[1.45] text-foreground-soft">
            {translate(isSupabaseBackend() ? "wide_screen" : "off")}
          </p>
          <AllCampaignsLink />
        </div>
      </MobileContent>
    </>
  );
};

CampaignBuilder.path = `${LIST_PATH}/:id`;
CampaignBuilder.createPath = CREATE_PATH;
