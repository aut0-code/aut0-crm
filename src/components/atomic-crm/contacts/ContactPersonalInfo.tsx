import { useState } from "react";
import {
  RecordContextProvider,
  useRecordContext,
  useReference,
  useTranslate,
  WithRecord,
} from "ra-core";
import { ArrayField } from "@/components/admin/array-field";
import { SingleFieldList } from "@/components/admin/single-field-list";
import { EmailField } from "@/components/admin/email-field";
import { TextField } from "@/components/admin/text-field";
import { cn } from "@/lib/utils";
import { Mail, Phone, Linkedin, Check } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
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
  type ChannelRestriction,
  type ChannelScope,
  type ContactOutreach,
  type OutreachChannel,
} from "../providers/supabase/compose-draft";
import { SectionCard } from "../misc/redesign/SectionCard";
import { StatusChip } from "../misc/redesign/StatusChip";
import type { Company, Contact } from "../types";
import { ChannelScopeBadge } from "./ChannelScopeBadge";
import {
  ChannelRestrictions,
  ContactRestrictionStatus,
} from "./ContactRestrictions";
import { useOutreachDraftContext } from "./outreachDraftContext";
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

      <NewsletterNote record={record} />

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
      <GenderRow record={record} />
    </div>
  );
};

export const NewsletterNote = ({ record }: { record: Contact }) => {
  const translate = useTranslate();
  if (!record.has_newsletter) return null;
  return (
    <p className="pl-6 py-1 text-sm text-muted-foreground">
      {translate("resources.contacts.fields.has_newsletter")}
    </p>
  );
};

export const GenderRow = ({ record }: { record: Contact }) => {
  const translate = useTranslate();
  const gender = contactGender.find(({ value }) => value === record.gender);
  if (!gender) return null;
  return (
    <PersonalInfoRow
      icon={<gender.icon className="w-4 h-4 text-muted-foreground" />}
      primary={<div>{translateContactGenderLabel(gender, translate)}</div>}
    />
  );
};

const REACH_ICON = "size-[17px] stroke-[1.75]";
const ICON_BUTTON =
  "block text-muted-foreground hover:text-foreground transition-colors cursor-pointer";

type ReachChannel = {
  kind: ChannelKind;
  value: string;
  type?: string;
  scopes: ChannelScope[];
  restrictions: ChannelRestriction[];
};

const getReachChannels = (
  record: Contact,
  outreach: ContactOutreach | undefined,
): ReachChannel[] => {
  const unlisted = outreach ? getUnlistedChannels(outreach, record) : [];
  const channels: Pick<ReachChannel, "kind" | "value" | "type">[] = [
    ...(record.email_jsonb ?? []).map(({ email, type }) => ({
      kind: "email" as const,
      value: email,
      type,
    })),
    ...(record.phone_jsonb ?? []).map(({ number, type }) => ({
      kind: "phone" as const,
      value: number,
      type,
    })),
    ...unlisted.filter(({ scope }) => scope === "direct"),
    ...unlisted.filter(({ scope }) => scope === "shared"),
  ];
  return channels
    .filter(({ value }) => value)
    .map(({ kind, value, type }) => ({
      kind,
      value,
      type,
      scopes: outreach ? getChannelScopes(outreach, { kind, value }) : [],
      restrictions: outreach
        ? getChannelRestrictions(outreach, { kind, value })
        : [],
    }));
};

const isOwnUsable = (
  { kind, scopes, restrictions }: ReachChannel,
  wanted: ChannelKind,
): boolean =>
  kind === wanted && scopes.includes("direct") && restrictions.length === 0;

/** The main line reaches no one in particular, so it waits behind the contact's own number. */
const isSpareMainLine = (
  { kind, value, scopes, restrictions }: ReachChannel,
  mainLine: string | undefined,
): boolean =>
  mainLine !== undefined &&
  !scopes.includes("direct") &&
  restrictions.length === 0 &&
  isSameChannel({ kind, value }, { kind: "phone", value: mainLine });

/** "Read by several people" is enough only beside an email that a reply can be matched to. */
const getNamedRestrictions = (
  { scopes, restrictions }: ReachChannel,
  hasOwnEmail: boolean,
): ChannelRestriction[] =>
  hasOwnEmail &&
  !scopes.includes("direct") &&
  restrictions.every((code) => code === "unresolved_shared_address")
    ? []
    : restrictions;

export const ContactReach = () => {
  const record = useRecordContext<Contact>();
  const translate = useTranslate();
  const { status } = useOutreachDraftContext();
  const { referenceRecord: company } = useReference<Company>({
    reference: "companies",
    id: record?.company_id as Company["id"],
    options: { enabled: record?.company_id != null },
  });
  if (!record) return null;

  const channels = getReachChannels(record, status.outreach);
  const hasOwnEmail = channels.some((channel) => isOwnUsable(channel, "email"));
  const ownPhone = channels.find((channel) => isOwnUsable(channel, "phone"));
  const mainLines = ownPhone
    ? channels.filter((channel) =>
        isSpareMainLine(channel, company?.phone_number),
      )
    : [];
  return (
    <SectionCard
      data-region="reach"
      title={translate("resources.contacts.outreach.reach")}
    >
      <ContactRestrictionStatus record={record} status={status} isInReach />
      <div>
        {channels
          .filter((channel) => !mainLines.includes(channel))
          .map((channel, index) => {
            const key = `${index}:${channel.kind}:${channel.value}`;
            return channel === ownPhone && mainLines.length > 0 ? (
              <ReachPhoneWithMainLine
                key={key}
                channel={channel}
                mainLines={mainLines}
                isAllowed={status.isAllowed}
              />
            ) : (
              <ReachChannelRow
                key={key}
                channel={channel}
                namedRestrictions={getNamedRestrictions(channel, hasOwnEmail)}
                isAllowed={status.isAllowed}
              />
            );
          })}
        {record.linkedin_url && (
          <ReachRow icon={<Linkedin aria-hidden className={REACH_ICON} />}>
            <a
              className="self-start text-link no-underline hover:underline"
              href={record.linkedin_url}
              target="_blank"
              rel="noopener noreferrer"
              title={record.linkedin_url}
            >
              LinkedIn
            </a>
          </ReachRow>
        )}
      </div>
    </SectionCard>
  );
};

const ReachPhoneWithMainLine = ({
  channel,
  mainLines,
  isAllowed,
}: {
  channel: ReachChannel;
  mainLines: ReachChannel[];
  isAllowed: boolean;
}) => {
  const translate = useTranslate();
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <ReachChannelRow
        channel={channel}
        isAllowed={isAllowed}
        icon={
          <button
            type="button"
            aria-expanded={isOpen}
            onClick={() => setIsOpen(!isOpen)}
            title={translate("resources.contacts.outreach.main_line")}
            className={ICON_BUTTON}
          >
            <Phone aria-hidden className={REACH_ICON} />
          </button>
        }
      />
      {mainLines.map((mainLine) => (
        <ReachChannelRow
          key={mainLine.value}
          channel={mainLine}
          isAllowed={isAllowed}
          hidden={!isOpen}
        />
      ))}
    </>
  );
};

const ReachChannelRow = ({
  channel,
  isAllowed,
  namedRestrictions = channel.restrictions,
  icon,
  hidden,
}: {
  channel: ReachChannel;
  isAllowed: boolean;
  namedRestrictions?: ChannelRestriction[];
  icon?: ReactNode;
  hidden?: boolean;
}) => {
  const translate = useTranslate();
  const { kind, value, type, scopes, restrictions } = channel;
  const isLinked = isAllowed && restrictions.length === 0;
  const Icon = kind === "email" ? Mail : Phone;
  const details = [
    ...(type && type !== "Other"
      ? [translatePersonalInfoTypeLabel(type, translate)]
      : []),
    ...(scopes.includes("shared")
      ? [translate("resources.contacts.outreach.read_by_several")]
      : []),
  ];
  return (
    <ReachRow
      role="group"
      aria-label={value}
      hidden={hidden}
      icon={
        icon ??
        (isLinked && kind === "email" ? (
          <CopyEmailButton email={value} iconClassName={REACH_ICON} />
        ) : (
          <Icon aria-hidden className={REACH_ICON} />
        ))
      }
    >
      {isLinked ? (
        <a
          className="self-start text-inherit no-underline wrap-anywhere hover:underline"
          href={kind === "email" ? `mailto:${value}` : toTelHref(value)}
        >
          {value}
        </a>
      ) : (
        <span className="wrap-anywhere">{value}</span>
      )}
      {(scopes.length > 0 || details.length > 0) && (
        <div className="flex flex-wrap items-center gap-2">
          {scopes.map((scope) => (
            <StatusChip
              key={scope}
              meaning={scope}
              label={translate(`resources.contacts.channels.scope.${scope}`)}
            />
          ))}
          {details.map((detail) => (
            <span key={detail} className="text-[13.5px] text-muted-foreground">
              {detail}
            </span>
          ))}
        </div>
      )}
      <ChannelRestrictions
        restrictions={namedRestrictions}
        className="pb-0 pl-0"
      />
    </ReachRow>
  );
};

const ReachRow = ({
  icon,
  children,
  ...props
}: ComponentProps<"div"> & { icon: ReactNode }) => (
  <div
    className="flex items-start gap-3 border-t py-3 first:border-t-0"
    {...props}
  >
    <span className="shrink-0 pt-0.5 text-muted-foreground">{icon}</span>
    <div className="flex min-w-0 flex-1 flex-col gap-[5px]">{children}</div>
  </div>
);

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

  if (!record) return null;

  return (
    <PersonalInfoRow
      icon={<CopyEmailButton email={record.email} />}
      primary={<EmailField source="email" />}
    />
  );
};

const CopyEmailButton = ({
  email,
  iconClassName = "size-4",
}: {
  email: string;
  iconClassName?: string;
}) => {
  const translate = useTranslate();
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(email).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      title={translate("crm.common.copy")}
      className={ICON_BUTTON}
    >
      {copied ? (
        <Check className={cn("text-green-500", iconClassName)} />
      ) : (
        <Mail className={iconClassName} />
      )}
    </button>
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
