import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Folder } from "lucide-react";
import { useLocaleState, useNotify, useTranslate } from "ra-core";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { attachDriveFile, fetchPickerToken } from "../providers/supabase/files";
import type { Company } from "../types";
import { DriveError } from "./DriveNotice";
import {
  loadGooglePicker,
  openGooglePicker,
  type PickedFile,
  type PickerConfig,
} from "./googlePicker";
import { useRejectExpiredSession } from "./useAccountLinks";
import { useCompanyDeals } from "./useCompanyDeals";
import { getCompanyFilesKey } from "./useCompanyFiles";

const NO_DEAL = "none";

export const AttachFromDrive = ({
  company,
  accountEmail,
  pickerConfig,
}: {
  company: Company;
  accountEmail: string;
  pickerConfig: PickerConfig;
}) => {
  const translate = useTranslate();
  const [locale = "en"] = useLocaleState();
  const rejectExpiredSession = useRejectExpiredSession();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const openPickerRef = useRef<AbortController>(null);
  const [file, setFile] = useState<PickedFile | null>(null);

  // Google draws the picker outside this component, so it would stay open.
  useEffect(() => () => openPickerRef.current?.abort(), []);

  const pick = useMutation({
    networkMode: "always",
    // The token stays inside this function: a mutation's result is cached.
    mutationFn: async () => {
      const [picker, accessToken] = await Promise.all([
        loadGooglePicker(),
        fetchPickerToken(accountEmail).catch(rejectExpiredSession),
      ]);
      const hasLeftPage = !buttonRef.current;
      if (hasLeftPage) return null;
      openPickerRef.current = new AbortController();
      return openGooglePicker(picker, {
        ...pickerConfig,
        accessToken,
        locale,
        signal: openPickerRef.current.signal,
      });
    },
    onSuccess: (picked) => {
      if (picked) setFile(picked);
      else buttonRef.current?.focus();
    },
  });

  return (
    <div className="flex flex-col items-end gap-3">
      <Button
        ref={buttonRef}
        type="button"
        variant="secondary"
        size="lg"
        disabled={pick.isPending}
        focusableWhenDisabled
        onClick={() => pick.mutate()}
      >
        <Folder aria-hidden />
        {translate("crm.companies.files.drive.attach")}
      </Button>
      {pick.error && <DriveError error={pick.error} fallbackKey="picker" />}
      {file && (
        <AttachDialog
          key={file.id}
          company={company}
          accountEmail={accountEmail}
          file={file}
          buttonRef={buttonRef}
          onClose={() => setFile(null)}
        />
      )}
    </div>
  );
};

const AttachDialog = ({
  company,
  accountEmail,
  file,
  buttonRef,
  onClose,
}: {
  company: Company;
  accountEmail: string;
  file: PickedFile;
  buttonRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) => {
  const translate = useTranslate();
  const notify = useNotify();
  const queryClient = useQueryClient();
  const rejectExpiredSession = useRejectExpiredSession();
  const [isOpen, setIsOpen] = useState(true);
  const [dealId, setDealId] = useState(NO_DEAL);
  const attach = useMutation({
    networkMode: "always",
    mutationFn: () =>
      attachDriveFile({
        accountEmail,
        fileId: file.id,
        companyId: company.id,
        dealId: dealId === NO_DEAL ? undefined : dealId,
      }).catch(rejectExpiredSession),
    onSuccess: () => {
      setIsOpen(false);
      notify("crm.companies.files.drive.attached", { type: "info" });
      return queryClient.invalidateQueries({
        queryKey: getCompanyFilesKey(company.id),
      });
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!attach.isPending) attach.mutate();
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => !attach.isPending && setIsOpen(open)}
      onOpenChangeComplete={(open) => !open && onClose()}
    >
      <DialogContent showCloseButton={false} finalFocus={buttonRef}>
        <form className="flex min-w-0 flex-col gap-4" onSubmit={handleSubmit}>
          <DialogTitle>
            {translate("crm.companies.files.drive.dialog.title")}
          </DialogTitle>
          <p className="text-[15px] font-medium wrap-anywhere">{file.name}</p>
          <DialogDescription>
            {translate("crm.companies.files.drive.dialog.description")}
          </DialogDescription>
          <DealSelect
            company={company}
            value={dealId}
            isReadOnly={attach.isPending}
            onChange={setDealId}
          />
          {attach.error && (
            <DriveError error={attach.error} fallbackKey="attach" />
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              size="lg"
              disabled={attach.isPending}
              focusableWhenDisabled
              onClick={() => setIsOpen(false)}
            >
              {translate("ra.action.cancel")}
            </Button>
            <Button
              type="submit"
              size="lg"
              disabled={attach.isPending}
              focusableWhenDisabled
            >
              {translate("crm.companies.files.drive.dialog.submit")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};

const DealSelect = ({
  company,
  value,
  isReadOnly,
  onChange,
}: {
  company: Company;
  value: string;
  isReadOnly: boolean;
  onChange: (dealId: string) => void;
}) => {
  const translate = useTranslate();
  const id = useId();
  const { data: deals = [] } = useCompanyDeals(company.id);
  if (deals.length === 0) return null;
  const items = [
    {
      value: NO_DEAL,
      label: translate("crm.companies.files.drive.dialog.no_deal"),
    },
    ...deals.map((deal) => ({ value: String(deal.id), label: deal.name })),
  ];

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id}>
        {translate("crm.companies.files.drive.dialog.deal")}
      </Label>
      <Select
        items={items}
        value={value}
        readOnly={isReadOnly}
        onValueChange={(deal) => onChange(deal ?? NO_DEAL)}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
};
