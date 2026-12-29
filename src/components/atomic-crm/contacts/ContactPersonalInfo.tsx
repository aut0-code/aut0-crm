import { useState } from "react";
import {
  RecordContextProvider,
  useRecordContext,
  useTranslate,
  WithRecord,
} from "ra-core";
import { ArrayField } from "@/components/admin/array-field";
import { SingleFieldList } from "@/components/admin/single-field-list";
import { EmailField } from "@/components/admin/email-field";
import { TextField } from "@/components/admin/text-field";
import { Mail, Phone, Linkedin, Check } from "lucide-react";
import type { ReactNode } from "react";
import {
  contactGender,
  toTelHref,
  translateContactGenderLabel,
  translatePersonalInfoTypeLabel,
} from "./contactModel";
import {
  getChannelRestrictions,
  isSameChannel,
  type ChannelKind,
  type ChannelScope,
  type ContactOutreach,
  type OutreachChannel,
} from "../providers/supabase/compose-draft";
import type { Contact } from "../types";
import { ChannelScopeBadge } from "./ChannelScopeBadge";
import {
  ChannelRestrictions,
  ContactRestrictionStatus,
} from "./ContactRestrictions";
import { useContactOutreach } from "./useContactOutreach";

const getUnlistedChannels = (
  { channels }: ContactOutreach,
  { email_jsonb, phone_jsonb }: Contact,
): OutreachChannel[] => {
  const listed = [
    ...(email_jsonb ?? []).map(({ email }) => ({
      kind: "email" as const,
      value: email ?? "",
    })),
    ...(phone_jsonb ?? []).map(({ number }) => ({
      kind: "phone" as const,
      value: number ?? "",
    })),
  ];
  return channels.filter(
    (channel, index) =>
      channels.findIndex((other) => isSameChannel(other, channel)) === index &&
      !listed.some((other) => isSameChannel(other, channel)),
  );
};

/** An address on the record that is not a usable channel is still the provider's own. */
const getChannelScopes = (
  { channels }: ContactOutreach,
  channel: Pick<OutreachChannel, "kind" | "value">,
): ChannelScope[] => {
  const scopes = channels
    .filter((candidate) => isSameChannel(candidate, channel))
    .map(({ scope }) => scope);
  return scopes.length > 0 ? [...new Set(scopes)] : ["direct"];
};

export const ContactPersonalInfo = () => {
  const record = useRecordContext<Contact>();
  const translate = useTranslate();
  const status = useContactOutreach(record);

  if (!record) return null;

  const { outreach, isAllowed } = status;
  const unlistedChannels = outreach
    ? getUnlistedChannels(outreach, record)
    : [];
  const directChannels = unlistedChannels.filter(
    ({ scope }) => scope === "direct",
  );
  const practiceChannels = unlistedChannels.filter(
    ({ scope }) => scope === "shared",
  );

  return (
    <div>
      <ContactRestrictionStatus record={record} status={status} />
      <ArrayField source="email_jsonb">
        <SingleFieldList className="flex-col gap-y-0">
          <ChannelRow kind="email" outreach={outreach} isAllowed={isAllowed} />
        </SingleFieldList>
      </ArrayField>

      {record.has_newsletter && (
        <p className="pl-6 py-1 text-sm text-muted-foreground">
          {translate("resources.contacts.fields.has_newsletter")}
        </p>
      )}

      {record.linkedin_url && (
        <PersonalInfoRow
          icon={<Linkedin className="w-4 h-4 text-muted-foreground" />}
          primary={
            <a
              className="underline hover:no-underline text-sm text-muted-foreground"
              href={record.linkedin_url}
              target="_blank"
              rel="noopener noreferrer"
              title={record.linkedin_url}
            >
              LinkedIn
            </a>
          }
        />
      )}
      <ArrayField source="phone_jsonb">
        <SingleFieldList className="flex-col gap-y-0">
          <ChannelRow kind="phone" outreach={outreach} isAllowed={isAllowed} />
        </SingleFieldList>
      </ArrayField>
      <UnlistedChannels
        channels={directChannels}
        outreach={outreach}
        isAllowed={isAllowed}
      />
      {practiceChannels.length > 0 && (
        <div className="py-1">
          <p className="text-xs text-muted-foreground">
            {translate("resources.contacts.outreach.practice_channels")}
          </p>
          <UnlistedChannels
            channels={practiceChannels}
            outreach={outreach}
            isAllowed={isAllowed}
          />
        </div>
      )}
      {contactGender
        .map((genderOption) => {
          if (record.gender === genderOption.value) {
            return (
              <PersonalInfoRow
                key={genderOption.value}
                icon={
                  <genderOption.icon className="w-4 h-4 text-muted-foreground" />
                }
                primary={
                  <div>
                    {translateContactGenderLabel(genderOption, translate)}
                  </div>
                }
              />
            );
          }
          return null;
        })
        .filter(Boolean)}
    </div>
  );
};

type OutreachCheck = {
  outreach: ContactOutreach | undefined;
  isAllowed: boolean;
};

const UnlistedChannels = ({
  channels,
  ...check
}: OutreachCheck & { channels: OutreachChannel[] }) =>
  channels.map(({ kind, value }) => (
    <RecordContextProvider
      key={`${kind}:${value}`}
      value={
        kind === "email" ? { email: value } : { number: value, type: "Other" }
      }
    >
      <ChannelRow kind={kind} {...check} />
    </RecordContextProvider>
  ));

const ChannelRow = ({
  kind,
  outreach,
  isAllowed,
}: OutreachCheck & { kind: ChannelKind }) => {
  const row = useRecordContext<{ email?: string; number?: string }>();
  const source = kind === "email" ? "email" : "number";
  const value = row?.[source];
  if (!value) return null;

  const restrictions = outreach
    ? getChannelRestrictions(outreach, { kind, value })
    : [];
  const scopes = outreach ? getChannelScopes(outreach, { kind, value }) : [];
  const LinkRow = kind === "email" ? EmailRow : PhoneRow;
  return (
    <div role="group" aria-label={value}>
      <div className="flex flex-wrap items-center gap-x-2">
        {isAllowed && restrictions.length === 0 ? (
          <LinkRow />
        ) : (
          <PlainRow source={source} />
        )}
        {scopes.map((scope) => (
          <ChannelScopeBadge key={scope} scope={scope} />
        ))}
      </div>
      <ChannelRestrictions restrictions={restrictions} />
    </div>
  );
};

const EmailRow = () => {
  const record = useRecordContext<{ email: string }>();
  const translate = useTranslate();
  const [copied, setCopied] = useState(false);

  if (!record) return null;

  const handleCopy = () => {
    navigator.clipboard.writeText(record.email).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <PersonalInfoRow
      icon={
        <button
          type="button"
          onClick={handleCopy}
          title={translate("crm.common.copy")}
          className="text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
        >
          {copied ? (
            <Check className="w-4 h-4 text-green-500" />
          ) : (
            <Mail className="w-4 h-4" />
          )}
        </button>
      }
      primary={<EmailField source="email" />}
    />
  );
};

const PhoneRow = () => {
  const record = useRecordContext<{ number: string }>();

  if (!record) return null;

  return (
    <PersonalInfoRow
      icon={<Phone className="w-4 h-4 text-muted-foreground" />}
      primary={
        <a
          className="underline hover:no-underline"
          href={toTelHref(record.number)}
        >
          {record.number}
        </a>
      }
      showType
    />
  );
};

const PlainRow = ({ source }: { source: "email" | "number" }) => {
  const Icon = source === "email" ? Mail : Phone;
  return (
    <PersonalInfoRow
      icon={<Icon className="w-4 h-4 text-muted-foreground" />}
      primary={<TextField source={source} />}
      showType={source === "number"}
    />
  );
};

const PersonalInfoRow = ({
  icon,
  primary,
  showType,
}: {
  icon: ReactNode;
  primary: ReactNode;
  showType?: boolean;
}) => {
  const translate = useTranslate();

  return (
    <div className="flex flex-row items-center gap-x-2 py-1 min-h-6">
      {icon}
      <div className="flex min-w-0 flex-wrap gap-x-2 gap-y-0 text-sm wrap-anywhere">
        {primary}
        {showType ? (
          <WithRecord
            render={(row) =>
              row.type !== "Other" && (
                <span className="text-muted-foreground">
                  {translatePersonalInfoTypeLabel(row.type, translate)}
                </span>
              )
            }
          />
        ) : null}
      </div>
    </div>
  );
};
