import { Form, maxLength, required, useTranslate } from "ra-core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useWatch, type FieldValues } from "react-hook-form";

import { SelectInput } from "@/components/admin/select-input";
import { TextInput } from "@/components/admin/text-input";
import { Button } from "@/components/ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

import {
  getDraftErrorKey,
  isSameChannel,
  type OutreachChannel,
  type OutreachDraft,
} from "../providers/supabase/compose-draft";
import type { Contact } from "../types";
import {
  DraftRestrictions,
  OutreachDraftPreview,
  type OutreachStatus,
} from "./OutreachDraftPreview";
import { useSaveDraft, type DraftContent } from "./useOutreachDrafts";

const MAX_SUBJECT_LENGTH = 200;
const MAX_BODY_LENGTH = { email: 4000, text: 1000 };

type Address = Pick<
  DraftContent,
  "channel" | "channel_scope" | "company_id" | "recipient_address"
>;
type DraftFormValues = { address: string; subject?: string; body?: string };

const validateNotBlank = (value?: string) =>
  value?.trim() ? undefined : "ra.validation.required";
const validateSubject = [
  required(),
  validateNotBlank,
  maxLength(MAX_SUBJECT_LENGTH),
];
const validateBody = {
  email: [required(), validateNotBlank, maxLength(MAX_BODY_LENGTH.email)],
  text: [required(), validateNotBlank, maxLength(MAX_BODY_LENGTH.text)],
};

const toAddress = (channel: OutreachChannel): Address => ({
  channel: channel.kind === "email" ? "email" : "text",
  channel_scope: channel.scope,
  company_id: channel.company_id,
  recipient_address: channel.value,
});

const getAddressKey = (address: Address) =>
  [address.channel_scope, address.company_id, address.recipient_address].join(
    ":",
  );

const isSameAddress = (a: Address, b: Address) =>
  a.channel_scope === b.channel_scope &&
  String(a.company_id) === String(b.company_id) &&
  isSameChannel(
    {
      kind: a.channel === "email" ? "email" : "phone",
      value: a.recipient_address,
    },
    {
      kind: b.channel === "email" ? "email" : "phone",
      value: b.recipient_address,
    },
  );

const getAddresses = (
  channels: OutreachChannel[],
  saved: DraftContent | null,
): Address[] => {
  const addresses = channels.map(toAddress);
  if (!saved) return addresses;
  return [
    saved,
    ...addresses.filter(
      (address) =>
        address.channel === saved.channel && !isSameAddress(address, saved),
    ),
  ];
};

const getDefaultAddress = (channels: OutreachChannel[]) =>
  toAddress(
    channels.find(({ restrictions }) => restrictions.length === 0) ??
      channels[0],
  );

export const OutreachDraftEditor = ({
  contact,
  status,
  draft,
  saved,
  onSaved,
}: {
  contact: Contact;
  status: OutreachStatus;
  draft: OutreachDraft | null;
  saved: DraftContent | null;
  onSaved: () => void;
}) => {
  const channels = status.outreach?.channels ?? [];
  const [isReviewing, setIsReviewing] = useState(false);
  const [content, setContent] = useState<DraftContent>(
    () => saved ?? { ...getDefaultAddress(channels), subject: "", body: "" },
  );

  return isReviewing ? (
    <ReviewStep
      contact={contact}
      status={status}
      draft={draft}
      content={content}
      onBack={() => setIsReviewing(false)}
      onSaved={onSaved}
    />
  ) : (
    <EditStep
      status={status}
      draft={draft}
      addresses={getAddresses(channels, saved)}
      content={content}
      onReview={(next) => {
        setContent(next);
        setIsReviewing(true);
      }}
    />
  );
};

const StepHeader = ({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) => {
  const titleRef = useRef<HTMLHeadingElement>(null);
  // The button that changed the step is gone, which would lose the keyboard focus.
  useEffect(() => titleRef.current?.focus(), []);
  return (
    <DialogHeader>
      <DialogTitle
        ref={titleRef}
        tabIndex={-1}
        className="text-lg outline-none"
      >
        {title}
      </DialogTitle>
      <DialogDescription>{children}</DialogDescription>
    </DialogHeader>
  );
};

const EditStep = ({
  status,
  draft,
  addresses,
  content,
  onReview,
}: {
  status: OutreachStatus;
  draft: OutreachDraft | null;
  addresses: Address[];
  content: DraftContent;
  onReview: (content: DraftContent) => void;
}) => {
  const translate = useTranslate();
  const translateDraft = (key: string, options?: Record<string, unknown>) =>
    translate(`resources.contacts.outreach.drafts.${key}`, options);
  const findAddress = (key: string) =>
    addresses.find((address) => getAddressKey(address) === key)!;

  return (
    <Form
      record={{
        address: getAddressKey(content),
        subject: content.subject,
        body: content.body,
      }}
      onSubmit={(values: FieldValues) => {
        const {
          address: key,
          subject = "",
          body = "",
        } = values as DraftFormValues;
        const address = findAddress(key);
        onReview({
          ...address,
          subject: address.channel === "email" ? subject : null,
          body,
        });
      }}
      noValidate
      disableInvalidFormNotification
      className="flex min-w-0 flex-col gap-4"
    >
      <StepHeader title={translateDraft(draft ? "edit" : "compose")}>
        {draft?.approval.state === "approved"
          ? translateDraft("approved_help", {
              version: draft.current_revision_number,
            })
          : translateDraft("compose_help")}
      </StepHeader>
      <SelectInput
        source="address"
        label="resources.contacts.outreach.drafts.to"
        choices={addresses.map((address) => ({
          id: getAddressKey(address),
          name: `${address.recipient_address} (${translateDraft(`scope.${address.channel_scope}`)})`,
        }))}
        translateChoice={false}
        validate={required()}
        helperText={false}
      />
      <AddressFields status={status} findAddress={findAddress} />
      <DialogFooter>
        <Button type="submit">{translateDraft("review")}</Button>
      </DialogFooter>
    </Form>
  );
};

const AddressFields = ({
  status,
  findAddress,
}: {
  status: OutreachStatus;
  findAddress: (key: string) => Address | undefined;
}) => {
  const address = findAddress(useWatch({ name: "address" }));
  if (!address) return null;
  return (
    <>
      <DraftRestrictions address={address} status={status} />
      {address.channel === "email" && (
        <TextInput
          source="subject"
          label="resources.contacts.outreach.drafts.subject"
          validate={validateSubject}
          helperText={false}
        />
      )}
      <TextInput
        key={address.channel}
        source="body"
        label="resources.contacts.outreach.drafts.body"
        multiline
        rows={6}
        inputClassName="min-h-32"
        validate={validateBody[address.channel]}
        helperText={false}
      />
    </>
  );
};

const ReviewStep = ({
  contact,
  status,
  draft,
  content,
  onBack,
  onSaved,
}: {
  contact: Contact;
  status: OutreachStatus;
  draft: OutreachDraft | null;
  content: DraftContent;
  onBack: () => void;
  onSaved: () => void;
}) => {
  const translate = useTranslate();
  const translateDraft = (key: string, options?: Record<string, unknown>) =>
    translate(`resources.contacts.outreach.drafts.${key}`, options);
  const { error, isPending, mutate } = useSaveDraft(contact.id, draft, onSaved);
  const isApproved = draft?.approval.state === "approved";

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <StepHeader title={translateDraft("review_title")}>
        {translateDraft("review_help")}
      </StepHeader>
      <OutreachDraftPreview
        content={content}
        status={status}
        approval={{
          state: "pending",
          invalidatedRevisionNumber: isApproved
            ? draft.current_revision_number
            : (draft?.approval.invalidatedRevisionNumber ?? null),
        }}
      />
      {error && (
        <p role="alert" className="text-destructive">
          {translate(getDraftErrorKey(error))}
        </p>
      )}
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={isPending}
          focusableWhenDisabled
          onClick={onBack}
        >
          {translateDraft("back")}
        </Button>
        <Button
          type="button"
          disabled={isPending}
          focusableWhenDisabled
          onClick={() => mutate(content)}
        >
          {draft
            ? translateDraft("save_version", {
                version: draft.current_revision_number + 1,
              })
            : translateDraft("save")}
        </Button>
      </DialogFooter>
    </div>
  );
};
