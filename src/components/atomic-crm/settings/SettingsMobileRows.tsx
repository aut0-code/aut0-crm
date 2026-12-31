import { Check, Copy } from "lucide-react";
import { useTranslate } from "ra-core";
import { useCallback, useEffect, useRef, useState } from "react";

import { Input } from "@/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { SettingsFieldRow } from "./SettingsCard";

export const ROW_CONTENT =
  "flex min-h-16 w-full items-center justify-between gap-x-4 gap-y-2 px-3.5 py-2 text-left";

export const InlineEditRow = ({
  label,
  value,
  onSave,
  type = "text",
}: {
  label: string;
  value: string;
  onSave: (value: string) => void;
  type?: string;
}) => {
  const [isEditing, setIsEditing] = useState(false);
  const [editValue, setEditValue] = useState(value);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setEditValue(value);
  }, [value]);

  useEffect(() => {
    if (isEditing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [isEditing]);

  const handleSave = useCallback(() => {
    setIsEditing(false);
    const trimmed = editValue.trim();
    if (trimmed !== value) {
      onSave(trimmed);
    }
  }, [editValue, value, onSave]);

  const handleCancel = useCallback(() => {
    setEditValue(value);
    setIsEditing(false);
  }, [value]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        inputRef.current?.blur();
      } else if (e.key === "Escape") {
        e.preventDefault();
        handleCancel();
      }
    },
    [handleCancel],
  );

  if (isEditing) {
    return (
      <SettingsFieldRow className="px-0">
        <label className={cn(ROW_CONTENT, "flex-wrap")}>
          <span className="text-muted-foreground">{label}</span>
          <Input
            ref={inputRef}
            type={type}
            value={editValue}
            onChange={(e) => setEditValue(e.target.value)}
            onBlur={handleSave}
            onKeyDown={handleKeyDown}
            className="w-auto flex-[1_1_180px]"
          />
        </label>
      </SettingsFieldRow>
    );
  }

  return (
    <SettingsFieldRow className="px-0">
      <button
        type="button"
        className={ROW_CONTENT}
        onClick={() => setIsEditing(true)}
      >
        <span className="shrink-0 text-muted-foreground">{label}</span>
        <span className="min-w-0 text-right wrap-anywhere">{value}</span>
      </button>
    </SettingsFieldRow>
  );
};

const COPIED_MS = 1500;

export const CopyPasteRow = ({ value }: { value: string }) => {
  const translate = useTranslate();
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    setCopied(true);
    navigator.clipboard.writeText(value);
    setTimeout(() => {
      setCopied(false);
    }, COPIED_MS);
  };
  const Icon = copied ? Check : Copy;

  return (
    <SettingsFieldRow className="px-0">
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className={ROW_CONTENT}
                onClick={handleCopy}
              />
            }
          >
            <span className="min-w-0 truncate">{value}</span>
            <Icon className="size-4 shrink-0 stroke-[1.75] text-muted-foreground" />
          </TooltipTrigger>
          <TooltipContent>
            <p>
              {copied
                ? translate("crm.common.copied")
                : translate("crm.common.copy")}
            </p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </SettingsFieldRow>
  );
};
