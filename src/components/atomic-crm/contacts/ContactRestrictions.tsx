import { Ban, Bot, CircleAlert, CircleCheck, CircleOff } from "lucide-react";
import { useTranslate } from "ra-core";
import { useRef } from "react";

import { cn } from "@/lib/utils";

import { LoadError } from "../companies/AccountLinks";
import { AlertBanner } from "../misc/redesign";
import type {
  ChannelRestriction,
  ContactRestrictionCode,
} from "../providers/supabase/compose-draft";
import type { Contact } from "../types";
import type { useContactOutreach } from "./useContactOutreach";

export const ContactRestrictionStatus = ({
  record,
  status: { prospect, outreach, isChecking, isError, retry },
  isInReach = false,
}: {
  record: Contact;
  status: ReturnType<typeof useContactOutreach>;
  /** The channels that Reach lists already say that a contact is contactable. */
  isInReach?: boolean;
}) => {
  const translate = useTranslate();
  const containerRef = useRef<HTMLDivElement>(null);
  const hasChannel =
    Boolean(record.email_jsonb?.length || record.phone_jsonb?.length) ||
    Boolean(outreach?.channels.length);
  const isContactable =
    prospect?.channel_status === "direct" ||
    prospect?.channel_status === "shared";
  const showsContactable = !isInReach || (!isContactable && hasChannel);
  const ContactableIcon = isContactable ? CircleCheck : CircleOff;

  return (
    <div ref={containerRef} tabIndex={-1} className="text-sm outline-none">
      {isError && (
        <div className="pb-2">
          <LoadError
            message={translate("resources.contacts.outreach.load_error")}
            onRetry={() => {
              // Retry disappears once used, which would lose the keyboard focus.
              containerRef.current?.focus();
              retry();
            }}
          />
        </div>
      )}
      {isChecking && !isError && (
        <p role="status" className="py-1 text-muted-foreground">
          {translate("resources.contacts.outreach.checking")}
        </p>
      )}
      {prospect && showsContactable && !isChecking && !isError && (
        <p className="flex gap-x-2 py-1">
          <ContactableIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          {translate(
            `resources.contacts.filters.${isContactable ? "contactable" : "not_contactable"}`,
          )}
        </p>
      )}
      {outreach?.restrictionCodes.map((code) => (
        <p key={code} className="flex gap-x-2 py-1 text-destructive">
          <Ban aria-hidden className="mt-0.5 size-4 shrink-0" />
          {translate(`resources.contacts.outreach.reasons.${code}`)}
        </p>
      ))}
      {outreach?.actor === "agent" && (
        <p className="flex gap-x-2 py-1 text-muted-foreground">
          <Bot aria-hidden className="mt-0.5 size-4 shrink-0" />
          {translate("resources.contacts.outreach.agent_session")}
        </p>
      )}
      {outreach && !hasChannel && (
        <p className="py-1 text-muted-foreground">
          {translate("resources.contacts.outreach.empty")}
        </p>
      )}
    </div>
  );
};

export const ContactRestrictionAlert = ({
  restrictionCodes,
}: {
  restrictionCodes: ContactRestrictionCode[];
}) => {
  const translate = useTranslate();
  if (restrictionCodes.length === 0) return null;
  return (
    <AlertBanner tone="error">
      {restrictionCodes.map((code) => (
        <span key={code} className="block">
          {translate(`resources.contacts.outreach.reasons.${code}`)}
        </span>
      ))}
    </AlertBanner>
  );
};

/** The contact's own restriction is left out: the status above already names it. */
export const ChannelRestrictions = ({
  restrictions,
  className,
}: {
  restrictions: ChannelRestriction[];
  className?: string;
}) => {
  const translate = useTranslate();
  return restrictions
    .filter((restriction) => restriction !== "contact_restricted")
    .map((restriction) => (
      <p
        key={restriction}
        className={cn(
          "flex gap-x-1 pb-1 pl-6 text-xs text-muted-foreground",
          className,
        )}
      >
        <CircleAlert aria-hidden className="mt-0.5 size-3 shrink-0" />
        {translate(`resources.contacts.outreach.channel.${restriction}`)}
      </p>
    ));
};
