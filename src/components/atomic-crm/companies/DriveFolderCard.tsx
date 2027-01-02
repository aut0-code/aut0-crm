import { FolderOpen, FolderPlus } from "lucide-react";
import { useNotify, useTranslate } from "ra-core";
import { useRef } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { CardLoadFailure, CardSkeleton } from "../misc/redesign/CardLoadStates";
import { CHIP_TONES } from "../misc/redesign/chipTones";
import { SectionCard } from "../misc/redesign/SectionCard";
import type { Company } from "../types";
import { DriveError, GoogleSettingsLink } from "./DriveNotice";
import { isGoogleFileLink } from "./googleFileLink";
import {
  useCompanyDriveFolder,
  useCreateCompanyFolder,
} from "./useCompanyDriveFolder";
import type { OwnDrive } from "./useOwnDrive";

export const DriveFolderCard = ({
  company,
  drive,
}: {
  company: Company;
  drive: OwnDrive;
}) => {
  const translate = useTranslate();
  const contentRef = useRef<HTMLDivElement>(null);
  const focusContent = () => contentRef.current?.focus();
  const {
    data: folder,
    isError,
    isPending,
    refetch,
  } = useCompanyDriveFolder(company.id);
  const hasFailed = isError || drive.status === "error";
  const isCreated = !isError && folder?.status === "created";
  const isLoading =
    !hasFailed && !isCreated && (isPending || drive.status === "loading");
  const isMissing = !hasFailed && !isCreated && !isLoading;
  const link = isCreated && folder.web_view_link;

  return (
    <SectionCard
      title={translate("crm.companies.files.drive.folder.title")}
      data-region="drive-folder"
      action={
        link &&
        isGoogleFileLink(link) && (
          <a
            href={link}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:underline"
          >
            {translate("crm.companies.files.drive.folder.open")}
          </a>
        )
      }
    >
      <div
        ref={contentRef}
        tabIndex={-1}
        className="mt-3 flex flex-col items-start gap-3 outline-none"
      >
        {isLoading && <CardSkeleton label={translate("crm.common.loading")} />}
        {isError && (
          <CardLoadFailure
            message={translate("crm.companies.files.drive.folder.load_error")}
            onRetry={() => {
              focusContent();
              refetch();
            }}
          />
        )}
        {isCreated && <CreatedFolder name={company.name} />}
        {isMissing && (
          <p className="text-foreground-soft">
            {translate("crm.companies.files.drive.folder.none")}
          </p>
        )}
        {isMissing && drive.status === "connected" && (
          <CreateFolder
            company={company}
            accountEmail={drive.accountEmail}
            onCreated={focusContent}
          />
        )}
        {(isCreated || isMissing) && drive.status === "not_connected" && (
          <p>
            <span>{translate("crm.companies.files.drive.not_connected")}</span>{" "}
            <GoogleSettingsLink />
          </p>
        )}
        {drive.status === "error" && (
          <CardLoadFailure
            message={translate("crm.companies.files.drive.status_error")}
            onRetry={() => {
              focusContent();
              drive.refetch();
            }}
          />
        )}
      </div>
    </SectionCard>
  );
};

const CreatedFolder = ({ name }: { name: string }) => {
  const translate = useTranslate();
  return (
    <>
      <div className="flex items-center gap-[11px]">
        <span
          aria-hidden
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-lg border",
            CHIP_TONES.blue,
          )}
        >
          <FolderOpen size={17} strokeWidth={1.75} />
        </span>
        <span className="min-w-0 font-medium wrap-anywhere">{name}</span>
      </div>
      <p className="text-foreground-soft">
        {translate("crm.companies.files.drive.folder.description")}
      </p>
    </>
  );
};

const CreateFolder = ({
  company,
  accountEmail,
  onCreated,
}: {
  company: Company;
  accountEmail: string;
  onCreated: () => void;
}) => {
  const translate = useTranslate();
  const notify = useNotify();
  const { mutate, error, isPending } = useCreateCompanyFolder(
    company.id,
    () => {
      notify("crm.companies.files.drive.folder.created", { type: "info" });
      onCreated();
    },
  );

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        disabled={isPending}
        focusableWhenDisabled
        onClick={() => mutate(accountEmail)}
      >
        <FolderPlus aria-hidden />
        {translate("crm.companies.files.drive.folder.create")}
      </Button>
      {error && <DriveError error={error} fallbackKey="create_folder" />}
    </>
  );
};
