import { useMutation } from "@tanstack/react-query";
import {
  useDataProvider,
  useNotify,
  useRefresh,
  useTranslate,
  type Identifier,
} from "ra-core";
import { useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";

import { ContactActivityError } from "../providers/commons/contactActivity";
import type { CrmDataProvider } from "../providers/types";
import type {
  CrmActivityEvent,
  LogContactActivityParams,
  LogContactActivityResult,
  ManualActivityChannel,
} from "../types";
import {
  createRequest,
  FIELD_OF_PROBLEM,
  findProblem,
  getProblemKey,
  toLogParams,
  toProblem,
  type LogActivityDraft,
  type LogActivityProblem,
} from "./logActivityModel";

const COPY = "crm.activity.composer";

export const LOG_ACTIVITY_MUTATION_KEY = ["log_contact_activity"];

export const useLogActivity = ({
  channel,
  contact,
  initialDraft,
  onSaved,
}: {
  channel: ManualActivityChannel;
  contact: { id: Identifier; name: string } | null;
  initialDraft: LogActivityDraft;
  onSaved?: () => void;
}) => {
  const translate = useTranslate();
  const notify = useNotify();
  const refresh = useRefresh();
  const dataProvider = useDataProvider<CrmDataProvider>();
  const formRef = useRef<HTMLFormElement>(null);
  const [draft, setDraft] = useState(initialDraft);
  const [request, setRequest] = useState(createRequest);
  const [problem, setProblem] = useState<LogActivityProblem | null>(null);

  const followUpText =
    draft.editedFollowUpText ??
    (contact
      ? translate(`${COPY}.follow_up.suggestion`, { name: contact.name })
      : "");
  const translateProblem = (found: LogActivityProblem) =>
    translate(`${COPY}.problems.${getProblemKey(found, channel)}`);

  const showProblem = (found: LogActivityProblem) => {
    flushSync(() => setProblem(found));
    formRef.current
      ?.querySelector<HTMLElement>('[aria-invalid="true"]')
      ?.focus();
  };

  const { mutate, isPending } = useMutation({
    mutationKey: LOG_ACTIVITY_MUTATION_KEY,
    mutationFn: async (params: LogContactActivityParams) => {
      const { event_id, task_id, replayed }: Partial<LogContactActivityResult> =
        await dataProvider.logContactActivity(params);
      // A refusal that ends the session arrives here as an empty answer, not as an error.
      if (
        event_id == null ||
        typeof replayed !== "boolean" ||
        (params.followUp && task_id == null)
      ) {
        throw new Error("The answer does not confirm the save");
      }
      if (!replayed) return;
      // The server answers a retry with the first save, even when the text has changed since.
      const { data: saved } = await dataProvider.getOne<CrmActivityEvent>(
        "crm_activity_events",
        { id: event_id },
      );
      if (saved.summary.trim() !== params.activity.summary.trim()) {
        throw new ContactActivityError(
          "conflict",
          "the activity was saved with another text",
          409,
        );
      }
    },
    // Offline, a save must fail now: a paused one would keep the form locked.
    networkMode: "always",
    onSuccess: () => {
      notify(`${COPY}.saved.${channel}`, { type: "info" });
      setDraft(initialDraft);
      setRequest(createRequest());
      refresh();
      onSaved?.();
    },
    onError: (error) => {
      const found = toProblem(error);
      const isFormVisible = formRef.current?.checkVisibility() ?? false;
      if (!isFormVisible) {
        notify(translateProblem(found), { type: "error" });
      }
      if (found === "conflict") {
        setRequest(createRequest());
        refresh();
      }
      showProblem(found);
    },
  });

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isPending) return;
    if (!contact) {
      showProblem("no_contact");
      return;
    }
    const found = findProblem(draft, followUpText, Date.now());
    if (found) {
      showProblem(found);
      return;
    }
    const sentAt = request.sentAt ?? new Date().toISOString();
    setRequest({ ...request, sentAt });
    setProblem(null);
    mutate(
      toLogParams({
        contact_id: contact.id,
        channel,
        draft,
        followUpText,
        requestKey: request.key,
        sentAt,
      }),
    );
  };

  const handleChange = (changes: Partial<LogActivityDraft>) => {
    setDraft({ ...draft, ...changes });
    setProblem(null);
  };

  return {
    formRef,
    draft,
    followUpText,
    sentAt: request.sentAt,
    isPending,
    field: problem && FIELD_OF_PROBLEM[problem],
    message: problem && translateProblem(problem),
    handleChange,
    handleSubmit,
  };
};
