import { Form, maxLength, required, useTranslate } from "ra-core";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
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
  SendingInboxValue,
  type DraftAddress as Address,
  type OutreachStatus,
  type SendingInbox,
} from "./OutreachDraftPreview";
import {
  useSaveDraft,
  useSendingInbox,
  type DraftContent,
} from "./useOutreachDrafts";
import { useSteadyDialogHeight } from "./useSteadyDialogHeight";

const MAX_SUBJECT_LENGTH = 200;
const MAX_BODY_LENGTH = { email: 4000, text: 1000 };

// Stays in place over the dialog's bottom padding when the fields scroll.
const STICKY_FOOTER_CLASS = "sticky -bottom-6 -mt-2 -mb-6 bg-card pt-2 pb-6";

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

const findAddress = (addresses: Address[], key: string) =>
  addresses.find((address) => getAddressKey(address) === key);

const getDefaultAddress = (channels: OutreachChannel[]) =>
  toAddress(
    channels.find(({ restrictions }) => restrictions.length === 0) ??
      channels[0],
  );

export const OutreachDraftEditor = ({
  dialogRef,
  contact,
  status,
  draft,
  saved,
  onSaved,
}: {
  dialogRef: RefObject<HTMLElement | null>;
  contact: Contact;
  status: OutreachStatus;
  draft: OutreachDraft | null;
  saved: DraftContent | null;
  onSaved: () => void;
}) => {
  const channels = status.outreach?.channels ?? [];
  const addresses = getAddresses(channels, saved);
  const sendingInbox: SendingInbox = {
    ...useSendingInbox(),
    hasDraftInbox: draft?.sender_account_id != null,
  };
  const [isReviewing, setIsReviewing] = useState(false);
  const [content, setContent] = useState<DraftContent>(
    () => saved ?? { ...getDefaultAddress(channels), subject: "", body: "" },
  );

  useSteadyDialogHeight(dialogRef, status, isReviewing);

  return isReviewing ? (
    <ReviewStep
      contact={contact}
      status={status}
      draft={draft}
      content={content}
      sendingInbox={sendingInbox}
      isAddressMissing={!findAddress(addresses, getAddressKey(content))}
      onBack={() => setIsReviewing(false)}
      onSaved={onSaved}
    />
  ) : (
    <EditStep
      status={status}
      draft={draft}
      addresses={addresses}
      content={content}
      sendingInbox={sendingInbox}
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
  sendingInbox,
  onReview,
}: {
  status: OutreachStatus;
  draft: OutreachDraft | null;
  addresses: Address[];
  content: DraftContent;
  sendingInbox: SendingInbox;
  onReview: (content: DraftContent) => void;
}) => {
  const translate = useTranslate();
  const translateDraft = (key: string, options?: Record<string, unknown>) =>
    translate(`resources.contacts.outreach.drafts.${key}`, options);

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
        const address = findAddress(addresses, key);
        if (!address) return;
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
      <DraftFields
        status={status}
        addresses={addresses}
        content={content}
        sendingInbox={sendingInbox}
      />
    </Form>
  );
};

const MissingAddressAlert = ({ status }: { status: OutreachStatus }) => {
  const translate = useTranslate();
  // Without an answer, the restrictions already say that nothing is confirmed.
  return status.outreach ? (
    <p role="alert" className="text-destructive">
      {translate("resources.contacts.outreach.drafts.address_missing")}
    </p>
  ) : null;
};

const DraftFields = ({
  status,
  addresses,
  content,
  sendingInbox,
}: {
  status: OutreachStatus;
  addresses: Address[];
  content: DraftContent;
  sendingInbox: SendingInbox;
}) => {
  const translate = useTranslate();
  const key: string = useWatch({ name: "address" });
  const selected = findAddress(addresses, key);
  // Outlives the selection, so that the text stays when the address disappears.
  const [lastAddress, setLastAddress] = useState<Address>(content);
  if (selected && getAddressKey(selected) !== getAddressKey(lastAddress)) {
    setLastAddress(selected);
  }
  const { channel } = lastAddress;
  const isMissing = Boolean(key) && !selected;
  const toChoice = (address: Address) => ({
    id: getAddressKey(address),
    name: `${address.recipient_address} (${translate(`resources.contacts.outreach.drafts.scope.${address.channel_scope}`)})`,
  });

  return (
    <>
      {channel === "email" && (
        <dl className="grid gap-1.5">
          <dt className="text-sm leading-[1.45] font-medium">
            {translate("resources.contacts.outreach.drafts.from")}
          </dt>
          <dd className="wrap-anywhere">
            <SendingInboxValue sendingInbox={sendingInbox} status={status} />
          </dd>
        </dl>
      )}
      <SelectInput
        source="address"
        label="resources.contacts.outreach.drafts.to"
        choices={[
          ...(isMissing ? [{ ...toChoice(lastAddress), disabled: true }] : []),
          ...addresses.map(toChoice),
        ]}
        translateChoice={false}
        validate={required()}
        helperText={false}
      />
      {isMissing && <MissingAddressAlert status={status} />}
      {key && <DraftRestrictions address={lastAddress} status={status} />}
      {channel === "email" && (
        <TextInput
          source="subject"
          label="resources.contacts.outreach.drafts.subject"
          validate={validateSubject}
          helperText={false}
        />
      )}
      <TextInput
        key={channel}
        source="body"
        label="resources.contacts.outreach.drafts.body"
        multiline
        rows={6}
        inputClassName="min-h-32"
        validate={validateBody[channel]}
        helperText={false}
      />
      <DialogFooter className={STICKY_FOOTER_CLASS}>
        <Button type="submit" disabled={isMissing} focusableWhenDisabled>
          {translate("resources.contacts.outreach.drafts.review")}
        </Button>
      </DialogFooter>
    </>
  );
};

const ReviewStep = ({
  contact,
  status,
  draft,
  content,
  sendingInbox,
  isAddressMissing,
  onBack,
  onSaved,
}: {
  contact: Contact;
  status: OutreachStatus;
  draft: OutreachDraft | null;
  content: DraftContent;
  sendingInbox: SendingInbox;
  isAddressMissing: boolean;
  onBack: () => void;
  onSaved: () => void;
}) => {
  const translate = useTranslate();
  const translateDraft = (key: string, options?: Record<string, unknown>) =>
    translate(`resources.contacts.outreach.drafts.${key}`, options);
  const isEmail = content.channel === "email";
  const { error, isPending, mutate } = useSaveDraft(
    contact.id,
    draft,
    (isEmail && sendingInbox.inbox?.accountId) || null,
  );
  const isApproved = draft?.approval.state === "approved";

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <StepHeader title={translateDraft("review_title")}>
        {translateDraft("review_help")}
      </StepHeader>
      <OutreachDraftPreview
        isInDialog
        content={content}
        status={status}
        sendingInbox={sendingInbox}
        approval={{
          state: "pending",
          invalidatedRevisionNumber: isApproved
            ? draft.current_revision_number
            : (draft?.approval.invalidatedRevisionNumber ?? null),
        }}
      />
      {isAddressMissing && <MissingAddressAlert status={status} />}
      {error && (
        <p role="alert" className="text-destructive">
          {translate(getDraftErrorKey(error))}
        </p>
      )}
      <DialogFooter className={STICKY_FOOTER_CLASS}>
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
          disabled={
            isPending || isAddressMissing || (isEmail && sendingInbox.isPending)
          }
          focusableWhenDisabled
          // Skipped once this step is closed, so it cannot close a newer editor.
          onClick={() => mutate(content, { onSuccess: onSaved })}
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
