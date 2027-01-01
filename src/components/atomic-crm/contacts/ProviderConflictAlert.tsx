import { useMutation } from "@tanstack/react-query";
import difference from "lodash/difference";
import intersection from "lodash/intersection";
import isEqual from "lodash/isEqual";
import union from "lodash/union";
import { RotateCcw } from "lucide-react";
import {
  RecordContextProvider,
  useDataProvider,
  useRecordContext,
  useTranslate,
  useTranslateLabel,
  type Identifier,
} from "ra-core";
import { useEffect, useRef, useState } from "react";
import { useFormContext, useFormState } from "react-hook-form";
import { toast } from "sonner";
import { ReferenceField } from "@/components/admin/reference-field";
import { Button } from "@/components/ui/button";

import { AlertBanner } from "../misc/redesign/AlertBanner";
import {
  EDITABLE_FIELDS,
  type EditableField,
  type ProviderRecord,
} from "../providers/supabase/provider-edit";
import { useTags } from "../tags/useTags";
import { Avatar } from "./Avatar";
import { contactGender, translateContactGenderLabel } from "./contactModel";
import { PROVIDER_META } from "./useProviderForm";

type Values = Partial<ProviderRecord>;

interface Merge {
  latest: ProviderRecord;
  editedFields: EditableField[];
  conflictingFields: EditableField[];
  tags: Identifier[];
  tagsAddedElsewhere: Identifier[];
  tagsRemovedElsewhere: Identifier[];
}

const blankToNull = (value: unknown) => (value === "" ? null : (value ?? null));

const isSame = (left: Values, right: Values, field: EditableField) =>
  isEqual(blankToNull(left[field]), blankToNull(right[field]));

const mergeTags = (
  opened: Values,
  latest: ProviderRecord,
  values: Values,
  previous?: Merge,
) => {
  const openedTags = opened.tags ?? [];
  const latestTags = latest.tags ?? [];
  const formTags = values.tags ?? [];
  const baseTags = (previous?.latest ?? opened).tags ?? [];
  const tags = union(
    difference(latestTags, difference(baseTags, formTags)),
    difference(formTags, baseTags),
  );
  return {
    tags,
    tagsAddedElsewhere: intersection(difference(latestTags, openedTags), tags),
    tagsRemovedElsewhere: difference(openedTags, latestTags, tags),
  };
};

const mergeLatest = (
  opened: Values,
  latest: ProviderRecord,
  values: Values,
  previous?: Merge,
): Merge => {
  const editedFields = EDITABLE_FIELDS.filter(
    (field) =>
      previous?.editedFields.includes(field) ||
      !isSame(values, previous?.latest ?? opened, field),
  );
  return {
    latest,
    ...mergeTags(opened, latest, values, previous),
    editedFields,
    conflictingFields: editedFields.filter(
      (field) =>
        !isSame(latest, opened, field) && !isSame(latest, values, field),
    ),
  };
};

/** A save sends every field, so the ones the user left alone must take the latest values first. */
export const ProviderConflictAlert = () => {
  const translate = useTranslate();
  const dataProvider = useDataProvider();
  const opened = useRecordContext<ProviderRecord>();
  const alertRef = useRef<HTMLDivElement>(null);
  const [merge, setMerge] = useState<Merge>();
  const { getValues, setValue } = useFormContext();
  const conflict = useFormState().errors.root?.serverError;

  const {
    mutate: readLatest,
    isPending,
    isError,
    isIdle,
  } = useMutation({
    mutationFn: async (id: ProviderRecord["id"]) => {
      const { data } = await dataProvider.getOne<ProviderRecord>("contacts", {
        id,
        meta: PROVIDER_META,
      });
      return data;
    },
    onSuccess: (latest) => {
      const next = mergeLatest(opened!, latest, getValues(), merge);
      EDITABLE_FIELDS.filter(
        (field) => !next.editedFields.includes(field),
      ).forEach((field) => setValue(field, latest[field]));
      setValue("tags", next.tags);
      setValue("provider_channels", latest.provider_channels);
      setValue("provider_revision", latest.provider_revision);
      setMerge(next);
      // On mobile, the toast that repeats this alert covers the save button.
      toast.dismiss();
    },
  });

  const openedId = opened?.id;
  useEffect(() => {
    if (!conflict || openedId == null) return;
    alertRef.current?.focus();
    readLatest(openedId);
  }, [conflict, openedId, readLatest]);

  if (openedId == null || (isIdle && !conflict)) return null;

  const retry = () => {
    // Retry disappears once used, which would lose the keyboard focus.
    alertRef.current?.focus();
    readLatest(openedId);
  };

  return (
    <AlertBanner
      ref={alertRef}
      tabIndex={-1}
      tone="warning"
      className="outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      action={
        <div className="flex min-w-0 flex-col items-start gap-2">
          {isPending && (
            <p>{translate("resources.contacts.conflict.loading")}</p>
          )}
          {isError && (
            <>
              <p>{translate("resources.contacts.conflict.load_error")}</p>
              <Button type="button" variant="secondary" onClick={retry}>
                <RotateCcw />
                {translate("crm.common.retry")}
              </Button>
            </>
          )}
          {!isPending && !isError && merge && <MergeSummary merge={merge} />}
        </div>
      }
    >
      {translate("resources.contacts.conflict.title")}
    </AlertBanner>
  );
};

const MergeSummary = ({ merge }: { merge: Merge }) => {
  const translate = useTranslate();
  const translateLabel = useTranslateLabel();
  return (
    <>
      <p>{translate("resources.contacts.conflict.merged")}</p>
      <ChangedTags
        message="resources.contacts.conflict.tags_added"
        ids={merge.tagsAddedElsewhere}
      />
      <ChangedTags
        message="resources.contacts.conflict.tags_removed"
        ids={merge.tagsRemovedElsewhere}
      />
      {merge.conflictingFields.length > 0 && (
        <RecordContextProvider value={merge.latest}>
          <p>{translate("resources.contacts.conflict.both_changed")}</p>
          <ul className="flex flex-col gap-1">
            {merge.conflictingFields.map((field) => (
              <li key={field} className="wrap-anywhere">
                <span className="font-medium">
                  {translateLabel({ source: field, resource: "contacts" })}:
                </span>{" "}
                <SavedValue field={field} />
              </li>
            ))}
          </ul>
        </RecordContextProvider>
      )}
    </>
  );
};

const ChangedTags = ({
  message,
  ids,
}: {
  message: string;
  ids: Identifier[];
}) => {
  const translate = useTranslate();
  const { data: tags, isPending } = useTags();
  if (ids.length === 0 || isPending) return null;
  const names = ids.map(
    (id) => tags?.find((tag) => tag.id === id)?.name ?? `#${id}`,
  );
  return (
    <p className="wrap-anywhere">
      {translate(message, { tags: names.join(", ") })}
    </p>
  );
};

const SavedValue = ({ field }: { field: EditableField }) => {
  const translate = useTranslate();
  const record = useRecordContext<ProviderRecord>()!;
  const value = record[field];

  if (field === "has_newsletter") {
    return translate(value ? "ra.boolean.true" : "ra.boolean.false");
  }
  if (!value) return translate("resources.contacts.conflict.blank");
  if (field === "avatar") return <Avatar width={25} />;
  if (field === "company_id") {
    return <ReferenceField source={field} reference="companies" />;
  }
  if (field === "sales_id") {
    return <ReferenceField source={field} reference="sales" />;
  }
  if (field === "gender") {
    const gender = contactGender.find(
      (choice) => choice.value === record.gender,
    );
    return gender
      ? translateContactGenderLabel(gender, translate)
      : record.gender;
  }
  return <span className="whitespace-pre-line">{String(value)}</span>;
};
