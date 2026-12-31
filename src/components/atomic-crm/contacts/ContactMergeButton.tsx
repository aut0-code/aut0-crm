import { useState } from "react";
import { Merge, CircleX, AlertTriangle, ArrowDown } from "lucide-react";
import {
  useDataProvider,
  useRecordContext,
  useGetList,
  useGetManyReference,
  required,
  Form,
  useChoicesContext,
  useNotify,
  useRedirect,
  useTranslate,
} from "ra-core";
import type { Identifier } from "ra-core";
import { useMutation } from "@tanstack/react-query";
import { useWatch } from "react-hook-form";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ReferenceInput } from "@/components/admin/reference-input";
import { AutocompleteInput } from "@/components/admin/autocomplete-input";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { Contact } from "../types";
import { contactOptionText } from "../misc/ContactOption";

export const ContactMergeButton = () => {
  const translate = useTranslate();
  const [mergeDialogOpen, setMergeDialogOpen] = useState(false);
  return (
    <>
      <Button
        variant="outline"
        className="h-6 cursor-pointer"
        size="sm"
        onClick={() => setMergeDialogOpen(true)}
      >
        <Merge className="w-4 h-4" />
        {translate("resources.contacts.merge.action", {
          _: "Merge with another contact",
        })}
      </Button>
      <ContactMergeDialog
        open={mergeDialogOpen}
        onClose={() => setMergeDialogOpen(false)}
      />
    </>
  );
};

interface ContactMergeDialogProps {
  open: boolean;
  onClose: () => void;
}

export const ContactMergeDialog = ({
  open,
  onClose,
}: ContactMergeDialogProps) => {
  const loserContact = useRecordContext<Contact>();
  const notify = useNotify();
  const redirect = useRedirect();
  const translate = useTranslate();
  const dataProvider = useDataProvider();
  const { mutateAsync, isPending: isMerging } = useMutation({
    mutationKey: ["contacts", "merge", { loserId: loserContact?.id }],
    mutationFn: async (winnerId: Identifier) => {
      return dataProvider.mergeContacts(loserContact?.id, winnerId);
    },
  });

  const handleMerge = async (winnerId: Identifier) => {
    try {
      await mutateAsync(winnerId);
      notify("resources.contacts.merge.success", {
        type: "success",
        messageArgs: {
          _: "Contacts merged successfully",
        },
      });
      redirect(`/contacts/${winnerId}/show`);
      onClose();
    } catch (error) {
      notify("resources.contacts.merge.error", {
        type: "error",
        messageArgs: {
          _: "Failed to merge contacts",
        },
      });
      console.error("Merge failed:", error);
    }
  };

  if (!loserContact) return null;

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="md:min-w-lg max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {translate("resources.contacts.merge.title", {
              _: "Merge Contact",
            })}
          </DialogTitle>
          <DialogDescription>
            {translate("resources.contacts.merge.description", {
              _: "Merge this contact with another one.",
            })}
          </DialogDescription>
        </DialogHeader>

        <ContactMergeForm
          loserContact={loserContact}
          isMerging={isMerging}
          onMerge={handleMerge}
          onCancel={onClose}
        />
      </DialogContent>
    </Dialog>
  );
};

type ContactMergeFormProps = {
  loserContact: Contact;
  isMerging: boolean;
  onMerge: (winnerId: Identifier) => void;
  onCancel: () => void;
};

/** Closing the dialog unmounts this form, and the chosen target with it. */
const ContactMergeForm = (props: ContactMergeFormProps) => {
  const { loserContact } = props;
  // Find potential contacts with matching first and last name
  const { data: matchingContacts } = useGetList("contacts", {
    filter: {
      first_name: loserContact.first_name,
      last_name: loserContact.last_name,
      "id@neq": `${loserContact.id}`, // Exclude current contact
    },
    pagination: { page: 1, perPage: 10 },
  });

  const suggestedWinnerId = matchingContacts?.[0]?.id;
  // Only the input takes a match found later: new form defaults would replace a choice.
  const [defaultValues] = useState({ winner_id: suggestedWinnerId });

  return (
    <Form className="grid gap-4" defaultValues={defaultValues}>
      <ReferenceInput
        source="winner_id"
        reference="contacts"
        filter={{ "id@neq": loserContact.id }}
      >
        <ContactMergeFields {...props} suggestedWinnerId={suggestedWinnerId} />
      </ReferenceInput>
    </Form>
  );
};

const ContactMergeFields = ({
  loserContact,
  isMerging,
  onMerge,
  onCancel,
  suggestedWinnerId,
}: ContactMergeFormProps & { suggestedWinnerId?: Identifier }) => {
  const translate = useTranslate();
  const winnerId = useWatch({ name: "winner_id" });
  const { allChoices } = useChoicesContext<Contact>();
  // The selector only shows a target it finds among its choices.
  const winner = allChoices?.find(({ id }) => id === winnerId);

  // Get counts of items to be merged
  const canFetchCounts = winner != null;
  const { total: tasksCount } = useGetManyReference(
    "tasks",
    {
      target: "contact_id",
      id: loserContact.id,
      pagination: { page: 1, perPage: 1 },
    },
    { enabled: canFetchCounts },
  );

  const { total: notesCount } = useGetManyReference(
    "contact_notes",
    {
      target: "contact_id",
      id: loserContact.id,
      pagination: { page: 1, perPage: 1 },
    },
    { enabled: canFetchCounts },
  );

  const { total: dealsCount } = useGetList(
    "deals",
    {
      filter: { "contact_ids@cs": `{${loserContact.id}}` },
      pagination: { page: 1, perPage: 1 },
    },
    { enabled: canFetchCounts },
  );

  return (
    <>
      <div className="space-y-4">
        <div className="p-4 bg-primary/5 rounded-lg border border-primary/20">
          <p className="font-medium text-sm">
            {translate("resources.contacts.merge.current_contact", {
              _: "Current Contact (will be deleted)",
            })}
          </p>
          <div className="font-medium text-sm mt-4">{contactOptionText}</div>

          <div className="flex justify-center my-4">
            <ArrowDown className="h-5 w-5 text-muted-foreground" />
          </div>

          <p className="font-medium text-sm mb-2">
            {translate("resources.contacts.merge.target_contact", {
              _: "Target Contact (will be kept)",
            })}
          </p>
          <AutocompleteInput
            label=""
            optionText={contactOptionText}
            validate={required()}
            defaultValue={suggestedWinnerId}
            helperText={false}
          />
        </div>

        {winner && (
          <>
            <div className="space-y-2">
              <p className="font-medium text-sm">
                {translate("resources.contacts.merge.what_will_be_merged", {
                  _: "What will be merged:",
                })}
              </p>
              <ul className="text-sm text-muted-foreground space-y-1 ml-4">
                {notesCount != null && notesCount > 0 && (
                  <li>
                    • {notesCount} note
                    {notesCount !== 1 ? "s" : ""} will be reassigned
                  </li>
                )}
                {tasksCount != null && tasksCount > 0 && (
                  <li>
                    • {tasksCount} task
                    {tasksCount !== 1 ? "s" : ""} will be reassigned
                  </li>
                )}
                {dealsCount != null && dealsCount > 0 && (
                  <li>
                    • {dealsCount} deal
                    {dealsCount !== 1 ? "s" : ""} will be updated
                  </li>
                )}
                {loserContact.email_jsonb?.length > 0 && (
                  <li>
                    • {loserContact.email_jsonb.length} email address
                    {loserContact.email_jsonb.length !== 1 ? "es" : ""} will be
                    added
                  </li>
                )}
                {loserContact.phone_jsonb?.length > 0 && (
                  <li>
                    • {loserContact.phone_jsonb.length} phone number
                    {loserContact.phone_jsonb.length !== 1 ? "s" : ""} will be
                    added
                  </li>
                )}
                {!notesCount &&
                  !tasksCount &&
                  !dealsCount &&
                  !loserContact.email_jsonb?.length &&
                  !loserContact.phone_jsonb?.length && (
                    <li className="text-muted-foreground/60">
                      {translate(
                        "resources.contacts.merge.no_additional_data",
                        {
                          _: "No additional data to merge",
                        },
                      )}
                    </li>
                  )}
              </ul>
            </div>
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>
                {translate("resources.contacts.merge.warning_title", {
                  _: "Warning: Destructive Operation",
                })}
              </AlertTitle>
              <AlertDescription>
                {translate("resources.contacts.merge.warning_description", {
                  _: "All data will be transferred to the second contact. This action cannot be undone.",
                })}
              </AlertDescription>
            </Alert>
          </>
        )}
      </div>

      <DialogFooter>
        <Button variant="ghost" onClick={onCancel} disabled={isMerging}>
          <CircleX />
          {translate("ra.action.cancel")}
        </Button>
        <Button
          onClick={() => winner && onMerge(winner.id)}
          disabled={!winner || isMerging}
        >
          <Merge />
          {isMerging
            ? translate("resources.contacts.merge.merging", {
                _: "Merging...",
              })
            : translate("resources.contacts.merge.confirm", {
                _: "Merge Contacts",
              })}
        </Button>
      </DialogFooter>
    </>
  );
};
