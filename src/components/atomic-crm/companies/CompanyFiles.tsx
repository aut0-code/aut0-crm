import {
  FileText,
  Folder,
  FolderOpen,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { useGetMany, useTranslate, type Identifier } from "ra-core";
import { useRef, useState } from "react";
import { Link } from "react-router";

import { Confirm } from "@/components/admin/confirm";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { CHIP_TONES, type ChipTone } from "../misc/redesign/chipTones";
import { EmptyState } from "../misc/redesign/EmptyState";
import { ListSkeleton } from "../misc/redesign/ListSkeleton";
import { StatusChip, type ChipMeaning } from "../misc/redesign/StatusChip";
import { TableShell } from "../misc/redesign/TableShell";
import { useDateLabel } from "../misc/redesign/useDateLabel";
import type { Company, CrmFile, CrmFileAgreementState, Deal } from "../types";
import { AttachFromDrive } from "./AttachFromDrive";
import { RetryBanner } from "./CompanyRoster";
import { DriveFolderCard } from "./DriveFolderCard";
import { isGoogleFileLink } from "./googleFileLink";
import { getPickerConfig } from "./googlePicker";
import { useCompanyFiles, useRemoveCompanyFile } from "./useCompanyFiles";
import { useOwnDrive } from "./useOwnDrive";

type FileType = { label: string; tone: ChipTone; icon: LucideIcon };

const FILE_TYPES: Record<string, FileType | undefined> = {
  "application/vnd.google-apps.document": {
    label: "document",
    tone: "blue",
    icon: FileText,
  },
  "application/vnd.google-apps.spreadsheet": {
    label: "spreadsheet",
    tone: "green",
    icon: FileText,
  },
  "application/vnd.google-apps.presentation": {
    label: "presentation",
    tone: "orange",
    icon: FileText,
  },
  "application/vnd.google-apps.folder": {
    label: "folder",
    tone: "blue",
    icon: Folder,
  },
  "application/pdf": { label: "pdf", tone: "red", icon: FileText },
};
const OTHER_FILE_TYPE: FileType = {
  label: "other",
  tone: "grey",
  icon: FileText,
};

const AGREEMENT_MEANINGS: Record<
  Exclude<CrmFileAgreementState, "none">,
  ChipMeaning
> = {
  draft: "draft",
  waiting: "waiting-signature",
  signed: "approved",
};

const COLUMNS = [
  { id: "file" },
  { id: "status", width: "25%" },
  { id: "deal", width: "21%" },
  { id: "attached", width: "14%" },
  { id: "actions", width: "48px" },
];

const NARROW_COLUMNS = cn(
  "@max-xl:[&_:is(th,td):is(:nth-child(3),:nth-child(4))]:hidden",
  "@max-xl:[&_thead_th:nth-child(2)]:w-[38%]!",
);

export const CompanyFiles = ({ company }: { company: Company }) => {
  const drive = useOwnDrive();
  const pickerConfig = getPickerConfig();

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {pickerConfig && drive.status === "connected" && (
        <AttachFromDrive
          key={company.id}
          company={company}
          accountEmail={drive.accountEmail}
          pickerConfig={pickerConfig}
        />
      )}
      <div className="flex flex-wrap items-start gap-6">
        <FileList company={company} />
        <div className="min-w-0 flex-[1_1_300px]">
          <DriveFolderCard key={company.id} company={company} drive={drive} />
        </div>
      </div>
    </div>
  );
};

const FileList = ({ company }: { company: Company }) => {
  const translate = useTranslate();
  const containerRef = useRef<HTMLDivElement>(null);
  const {
    data: files,
    isError,
    isPending,
    refetch,
  } = useCompanyFiles(company.id);

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      className="@container flex min-w-0 flex-[3_1_520px] flex-col gap-3"
    >
      {isError && (
        <RetryBanner
          message={translate("crm.companies.files.load_error")}
          onRetry={() => {
            containerRef.current?.focus();
            refetch();
          }}
        />
      )}
      {isPending && (
        <ListSkeleton aria-label={translate("crm.common.loading")} />
      )}
      {files?.length === 0 && !isError && (
        <EmptyState
          icon={FolderOpen}
          title={translate("crm.companies.files.empty.title")}
          description={translate("crm.companies.files.empty.description")}
        />
      )}
      {files && files.length > 0 && (
        <FilesTable
          companyName={company.name}
          files={files}
          onRemoved={() => containerRef.current?.focus()}
        />
      )}
    </div>
  );
};

const FilesTable = ({
  companyName,
  files,
  onRemoved,
}: {
  companyName: string;
  files: CrmFile[];
  onRemoved: () => void;
}) => {
  const translate = useTranslate();
  const dealIds = [
    ...new Set(
      files
        .map(({ deal_id }) => deal_id)
        .filter((id): id is Identifier => id != null),
    ),
  ];
  const { data: deals = [] } = useGetMany<Deal>(
    "deals",
    { ids: dealIds },
    { enabled: dealIds.length > 0 },
  );

  return (
    <TableShell
      label={translate("crm.companies.files.table_label", {
        name: companyName,
      })}
      columns={COLUMNS.map((column) => ({
        ...column,
        header: (
          <span className={cn(column.id === "actions" && "sr-only")}>
            {translate(`crm.companies.files.columns.${column.id}`)}
          </span>
        ),
      }))}
      className={NARROW_COLUMNS}
    >
      {files.map((file) => (
        <FileRow
          key={file.id}
          file={file}
          deal={deals.find((deal) => deal?.id === file.deal_id)}
          onRemoved={onRemoved}
        />
      ))}
    </TableShell>
  );
};

const FileRow = ({
  file,
  deal,
  onRemoved,
}: {
  file: CrmFile;
  deal?: Deal;
  onRemoved: () => void;
}) => {
  const translate = useTranslate();
  const formatDate = useDateLabel();
  const {
    label,
    tone,
    icon: Icon,
  } = FILE_TYPES[file.mime_type] ?? OTHER_FILE_TYPE;
  const attachedDate = formatDate(file.attached_at, { kind: "relative-day" });

  return (
    <tr>
      <th scope="row">
        <div className="flex items-center gap-[11px]">
          <span
            aria-hidden
            className={cn(
              "flex size-9 shrink-0 items-center justify-center rounded-lg border",
              CHIP_TONES[tone],
            )}
          >
            <Icon size={17} strokeWidth={1.75} />
          </span>
          <div className="flex min-w-0 flex-col items-start gap-px wrap-anywhere">
            <FileName file={file} />
            <span className="text-[13.5px] text-muted-foreground">
              {translate(`crm.companies.files.types.${label}`)}
            </span>
            <div className="hidden flex-col items-start text-[13.5px] text-foreground-soft @max-xl:flex">
              {deal && <DealLink deal={deal} />}
              <span>{attachedDate}</span>
            </div>
          </div>
        </div>
      </th>
      <td>
        {file.agreement_state !== "none" && (
          <StatusChip
            meaning={AGREEMENT_MEANINGS[file.agreement_state]}
            label={translate(
              `crm.companies.files.agreement.${file.agreement_state}`,
            )}
            className="h-auto min-h-6 whitespace-normal"
          />
        )}
      </td>
      <td className="wrap-anywhere">
        {file.deal_id == null ? "—" : deal && <DealLink deal={deal} />}
      </td>
      <td className="text-foreground-soft">{attachedDate}</td>
      <td className="px-1.5!">
        <RemoveFile file={file} onRemoved={onRemoved} />
      </td>
    </tr>
  );
};

const RemoveFile = ({
  file,
  onRemoved,
}: {
  file: CrmFile;
  onRemoved: () => void;
}) => {
  const translate = useTranslate();
  const [isConfirming, setIsConfirming] = useState(false);
  const remove = useRemoveCompanyFile(file.company_id, onRemoved);

  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        aria-label={translate("crm.companies.files.remove.action", {
          name: file.name,
        })}
        onClick={() => setIsConfirming(true)}
      >
        <Trash2 />
      </Button>
      <Confirm
        isOpen={isConfirming}
        title="crm.companies.files.remove.title"
        confirm="crm.companies.files.remove.confirm"
        confirmColor="warning"
        ConfirmIcon={Trash2}
        loading={remove.isPending}
        onClose={() => setIsConfirming(false)}
        onConfirm={() => {
          remove.mutate(file.id);
          setIsConfirming(false);
        }}
      />
    </>
  );
};

const FileName = ({ file }: { file: CrmFile }) =>
  isGoogleFileLink(file.web_view_link) ? (
    <a
      href={file.web_view_link}
      target="_blank"
      rel="noopener noreferrer"
      className="font-medium hover:underline"
    >
      {file.name}
    </a>
  ) : (
    <span className="font-medium">{file.name}</span>
  );

const DealLink = ({ deal }: { deal: Deal }) => (
  <Link to={`/deals/${deal.id}/show`} className="hover:underline">
    {deal.name}
  </Link>
);
