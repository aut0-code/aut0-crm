import { useMutation } from "@tanstack/react-query";
import { Form, required, type Identifier } from "ra-core";
import { useState } from "react";

import { AutocompleteInput } from "@/components/admin/autocomplete-input";
import { ReferenceInput } from "@/components/admin/reference-input";
import { TextInput } from "@/components/admin/text-input";
import { Button } from "@/components/ui/button";

import { useRejectExpiredSession } from "../companies/useAccountLinks";
import { contactOptionText } from "../misc/ContactOption";
import { AlertBanner } from "../misc/redesign";
import { SegmentedControl } from "../misc/redesign/SegmentedControl";
import {
  getReplyReviewErrorKey,
  resolveHeldReply,
  type Reply,
  type ReplySubject,
} from "../providers/supabase/reply-review";
import { useTranslateReplies } from "./useTranslateReplies";

const REASON_MAX_LENGTH = 500;

type MatchValues = {
  company_id?: Identifier;
  contact_id?: Identifier;
  reason: string;
};

export const ReplyMatchForm = ({
  itemId,
  isMeeting,
  onReload,
  onCancel,
}: {
  itemId: Reply["id"];
  isMeeting: boolean;
  onReload: () => Promise<void>;
  onCancel: () => void;
}) => {
  const translate = useTranslateReplies();
  const rejectExpiredSession = useRejectExpiredSession();
  const [kind, setKind] = useState<ReplySubject["kind"]>(
    isMeeting ? "contact" : "company",
  );
  const match = useMutation({
    mutationFn: (values: MatchValues) =>
      resolveHeldReply({
        itemId,
        subject: { kind, id: values[`${kind}_id`]! },
        reason: values.reason,
      }).catch(rejectExpiredSession),
    // A match made offline must fail now, not be sent once back online.
    networkMode: "always",
    onSuccess: onReload,
  });
  const problem = match.isError ? getReplyReviewErrorKey(match.error) : null;
  const isGone = problem === "not_found" || problem === "conflict";

  return (
    <Form
      className="flex max-w-xl flex-col gap-4"
      onSubmit={(values: unknown) => match.mutate(values as MatchValues)}
    >
      {problem && (
        <AlertBanner
          tone="error"
          action={
            isGone && (
              <Button type="button" variant="secondary" onClick={onReload}>
                {translate("reload")}
              </Button>
            )
          }
        >
          {translate(`problems.${problem}`)}
        </AlertBanner>
      )}
      {!isMeeting && (
        <SegmentedControl
          aria-label={translate("match_to")}
          className="self-start"
          value={kind}
          onChange={setKind}
          options={[
            { value: "company", label: translate("practice") },
            { value: "contact", label: translate("person") },
          ]}
        />
      )}
      {kind === "company" ? (
        <ReferenceInput source="company_id" reference="companies">
          <AutocompleteInput
            label="crm.today.replies.practice"
            optionText="name"
            helperText={false}
            validate={required()}
          />
        </ReferenceInput>
      ) : (
        <ReferenceInput source="contact_id" reference="contacts_summary">
          <AutocompleteInput
            label="crm.today.replies.person"
            optionText={contactOptionText}
            helperText={false}
            validate={required()}
          />
        </ReferenceInput>
      )}
      <TextInput
        source="reason"
        label="crm.today.replies.reason"
        placeholder={translate("reason_placeholder")}
        multiline
        maxLength={REASON_MAX_LENGTH}
        helperText={false}
        validate={required()}
      />
      <div className="flex flex-wrap gap-2.5">
        <Button type="submit" disabled={match.isPending}>
          {translate("save")}
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={match.isPending}
          onClick={onCancel}
        >
          {translate("cancel")}
        </Button>
      </div>
    </Form>
  );
};
