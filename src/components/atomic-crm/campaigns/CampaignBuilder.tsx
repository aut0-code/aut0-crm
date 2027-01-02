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
  assertCampaignVersion,
  buildCampaignPeople,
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
  getDraftKey,
  readDraft,
  writeDraft,
  type CampaignDraft,
} from "./campaignDraft";
import { CampaignForm } from "./CampaignForm";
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
  if (isPending) {
    return (
      <CampaignForm
        title={translate(id ? "edit" : "new")}
        placeholder={<ListSkeleton aria-label={translate("loading_one")} />}
      />
    );
  }
  const draftKey = getDraftKey(identity?.id, id);
  return id ? (
    <SavedCampaign key={draftKey} campaignId={id} draftKey={draftKey} />
  ) : (
    <NewCampaign key={draftKey} draftKey={draftKey} />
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

const startDraft = (
  draftKey: string,
  incomingContactIds: number[],
): CampaignDraft => {
  const stored = readDraft(draftKey);
  const isSameSelection =
    String(stored?.audience.selectedContactIds) === String(incomingContactIds);
  if (stored && (incomingContactIds.length === 0 || isSameSelection)) {
    return stored;
  }
  return {
    name: "",
    audience: {
      contacts: {},
      selectedContactIds: incomingContactIds.length ? incomingContactIds : null,
      extra: {},
    },
    mustBuildPeople: true,
  };
};

const NewCampaign = ({ draftKey }: { draftKey: string }) => {
  const translate = useTranslateCampaigns();
  const location = useLocation();
  const navigate = useNavigate();
  const [draft, setDraft] = useState(() =>
    startDraft(draftKey, readIncomingContactIds(location)),
  );

  const changeDraft = (next: CampaignDraft) => {
    setDraft(next);
    writeDraft(draftKey, next);
  };

  const save = async (name: string) => {
    const id = await saveCampaign({
      id: draft.pendingId,
      name,
      audienceFilter: writeAudienceFilter(draft.audience),
    });
    // A retry after a failure below must not create a second campaign.
    changeDraft({ ...draft, pendingId: id });
    await buildCampaignPeople(id, draft.audience.selectedContactIds ?? []);
    clearDraft(draftKey);
    return id;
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
      onSaved={(id) =>
        navigate(`${LIST_PATH}/${id}`, {
          replace: true,
          state: { isJustSaved: true },
        })
      }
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
  const isJustSaved = useLocation().state?.isJustSaved === true;
  const { data, error, isFetching, refetch } = useCampaign(campaignId);
  const [edits, setEdits] = useState(() => readDraft(draftKey));

  useEffect(() => {
    // The Save draft button of the previous page had the focus.
    if (isJustSaved) headingRef.current?.focus();
  }, [isJustSaved]);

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
  const draft = (!isFinished && edits) || saved;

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
    if (!edits) return campaignId;
    try {
      await assertCampaignVersion(campaignId, draft.baseVersion ?? "");
    } catch (failure) {
      await refetch();
      throw failure;
    }
    if (draft.mustBuildPeople) {
      await saveCampaign({
        id: campaignId,
        name,
        audienceFilter: writeAudienceFilter({
          ...draft.audience,
          extra: saved.audience.extra,
        }),
      });
      // A retry after a failure below must not take this save for a teammate's.
      const { data: reread } = await refetch();
      changeEdits({
        ...draft,
        baseVersion: reread?.version ?? draft.baseVersion,
      });
      await buildCampaignPeople(
        campaignId,
        draft.audience.selectedContactIds ?? [],
      );
    } else {
      await saveCampaign({ id: campaignId, name });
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
      canChangePeople={PEOPLE_EDITABLE_STATUSES.includes(data.status)}
      hasConflict={draft.baseVersion !== saved.baseVersion}
      onKeepChanges={() =>
        changeEdits({ ...draft, baseVersion: saved.baseVersion })
      }
      onDropChanges={dropEdits}
      onChange={changeEdits}
      onSave={save}
    />
  );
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
