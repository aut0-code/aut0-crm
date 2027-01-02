import isEqual from "lodash/isEqual";
import { Ban } from "lucide-react";
import { useTranslate } from "ra-core";
import { useState } from "react";

import { cn } from "@/lib/utils";

import {
  getRecipientRestrictions,
  type DraftApproval,
} from "../providers/supabase/compose-draft";
import type { useContactOutreach } from "./useContactOutreach";
import type { DraftContent } from "./useOutreachDrafts";

export type OutreachStatus = ReturnType<typeof useContactOutreach>;

export type DraftAddress = Pick<
  DraftContent,
  "channel" | "channel_scope" | "company_id" | "recipient_address"
>;

type BlockListProps = { messages: string[]; className?: string };

const useRestrictionMessages = (
  { outreach, isTrusted }: OutreachStatus,
  { channel, channel_scope, company_id, recipient_address }: DraftAddress,
) => {
  const translate = useTranslate();
  const translateOutreach = (key: string) =>
    translate(`resources.contacts.outreach.${key}`);
  const restrictions = outreach
    ? getRecipientRestrictions(outreach, {
        scope: channel_scope,
        company_id,
        kind: channel === "email" ? "email" : "phone",
        value: recipient_address,
      })
    : [];
  return [
    ...(isTrusted ? [] : [translateOutreach("drafts.blocks.unchecked")]),
    ...(outreach?.restrictionCodes ?? []).map((code) =>
      translateOutreach(`reasons.${code}`),
    ),
    ...restrictions
      .filter((restriction) => restriction !== "contact_restricted")
      .map((restriction) => translateOutreach(`channel.${restriction}`)),
  ];
};

export const DraftRestrictions = ({
  address,
  status,
  className,
}: {
  address: DraftAddress;
  status: OutreachStatus;
  className?: string;
}) => {
  const messages = useRestrictionMessages(status, address);
  const [reservedMessages, setReservedMessages] = useState<string[]>([]);
  if (!status.isTrusted && !isEqual(messages, reservedMessages)) {
    setReservedMessages(messages);
  }
  if (messages.length === 0 && reservedMessages.length === 0) return null;
  return (
    <div className={cn("grid *:col-start-1 *:row-start-1", className)}>
      <BlockList messages={messages} className="text-destructive" />
      {status.isTrusted && (
        <div aria-hidden className="invisible">
          <BlockList messages={reservedMessages} />
        </div>
      )}
    </div>
  );
};

const BlockList = ({ messages, className }: BlockListProps) =>
  messages.length > 0 && (
    <ul className={cn("flex flex-col gap-1", className)}>
      {messages.map((message) => (
        <li key={message} className="flex gap-2">
          <Ban aria-hidden className="mt-0.5 size-4 shrink-0" />
          {message}
        </li>
      ))}
    </ul>
  );

export const OutreachDraftPreview = ({
  content,
  approval,
  status,
  isInDialog = false,
}: {
  content: DraftContent;
  approval: DraftApproval;
  status: OutreachStatus;
  isInDialog?: boolean;
}) => {
  const translate = useTranslate();
  const translateDraft = (key: string, options?: Record<string, unknown>) =>
    translate(`resources.contacts.outreach.drafts.${key}`, options);
  const restrictionMessages = useRestrictionMessages(status, content);
  const { state, invalidatedRevisionNumber } = approval;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <dl className="flex flex-col gap-2 [&_dd]:wrap-anywhere [&_dt]:text-xs [&_dt]:text-muted-foreground">
        <div>
          <dt>{translateDraft("to")}</dt>
          <dd>{content.recipient_address}</dd>
          <dd className="text-xs text-muted-foreground">
            {translateDraft(`scope.${content.channel_scope}`)}
          </dd>
        </div>
        {content.subject !== null && (
          <div>
            <dt>{translateDraft("subject")}</dt>
            <dd className="font-medium whitespace-pre-wrap">
              {content.subject}
            </dd>
          </div>
        )}
        <div>
          <dt>{translateDraft("body")}</dt>
          <dd className="whitespace-pre-wrap">{content.body}</dd>
        </div>
      </dl>
      <div className="border-t pt-3">
        <h4 className="pb-1 font-medium">{translateDraft("blocked_title")}</h4>
        {isInDialog ? (
          <DraftRestrictions
            address={content}
            status={status}
            className="pb-1"
          />
        ) : (
          <BlockList
            messages={restrictionMessages}
            className="pb-1 text-destructive"
          />
        )}
        <BlockList
          messages={[
            ...(state === "approved"
              ? []
              : [translateDraft(`blocks.${state}`)]),
            ...(invalidatedRevisionNumber === null
              ? []
              : [
                  translateDraft("blocks.invalidated", {
                    version: invalidatedRevisionNumber,
                  }),
                ]),
            translateDraft("blocks.delivery_off"),
          ]}
        />
      </div>
    </div>
  );
};
