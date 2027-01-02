import { useMutation } from "@tanstack/react-query";
import {
  useDataProvider,
  useNotify,
  useRefresh,
  useTranslate,
  type Identifier,
} from "ra-core";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type AriaAttributes,
  type FormEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

import { MAX_VENDOR_TEXT_LENGTH } from "../companies/vendorFacts";
import { AlertBanner } from "../misc/redesign/AlertBanner";
import {
  ACTIVITY_OUTCOMES,
  ContactActivityError,
  MAX_ACTIVITY_MS_AHEAD,
} from "../providers/commons/contactActivity";
import type { CrmDataProvider } from "../providers/types";
import type {
  CrmActivityEvent,
  LogContactActivityParams,
  LogContactActivityResult,
} from "../types";
import {
  createRequest,
  EMPTY_DRAFT,
  FIELD_OF_PROBLEM,
  findProblem,
  toDateTimeLocal,
  toProblem,
  type LogActivityDraft,
  type LogActivityProblem,
} from "./logActivityModel";

const COPY = "crm.activity.composer";
const DIRECTIONS = ["outbound", "inbound"] as const;
const TICK_MS = 5_000;

export const LogActivityForm = ({ contactId }: { contactId: Identifier }) => {
  const translate = useTranslate();
  const notify = useNotify();
  const refresh = useRefresh();
  const dataProvider = useDataProvider<CrmDataProvider>();
  const formRef = useRef<HTMLFormElement>(null);
  const now = useTickingNow();
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [request, setRequest] = useState(createRequest);
  const [problem, setProblem] = useState<LogActivityProblem | null>(null);

  const showProblem = (found: LogActivityProblem) => {
    flushSync(() => setProblem(found));
    formRef.current
      ?.querySelector<HTMLElement>('[aria-invalid="true"]')
      ?.focus();
  };

  const { mutate, isPending } = useMutation({
    mutationFn: async (params: LogContactActivityParams) => {
      const { event_id, replayed }: Partial<LogContactActivityResult> =
        await dataProvider.logContactActivity(params);
      // A refusal that ends the session arrives here as an empty answer, not as an error.
      if (event_id == null || typeof replayed !== "boolean") {
        throw new Error("The answer does not confirm the call");
      }
      if (!replayed) return;
      // The server answers a retry with the first call, even when the text has changed since.
      const { data: saved } = await dataProvider.getOne<CrmActivityEvent>(
        "crm_activity_events",
        { id: event_id },
      );
      if (saved.summary.trim() !== params.activity.summary.trim()) {
        throw new ContactActivityError(
          "conflict",
          "the call was saved with another text",
          409,
        );
      }
    },
    // Offline, a save must fail now: a paused one would keep the form locked.
    networkMode: "always",
    onSuccess: () => {
      notify(`${COPY}.saved_call`, { type: "info" });
      setDraft(EMPTY_DRAFT);
      setRequest(createRequest());
      refresh();
    },
    onError: (error) => {
      const found = toProblem(error);
      const isFormVisible = formRef.current?.checkVisibility() ?? false;
      if (!isFormVisible) {
        notify(`${COPY}.problems.${found}`, { type: "error" });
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
    const found = findProblem(draft, Date.now());
    if (found) {
      showProblem(found);
      return;
    }
    const { chosenTime, ...activity } = draft;
    const sentAt = request.sentAt ?? new Date().toISOString();
    setRequest({ ...request, sentAt });
    setProblem(null);
    mutate({
      requestKey: request.key,
      activity: {
        ...activity,
        contact_id: contactId,
        channel: "call",
        occurred_at:
          chosenTime === null ? sentAt : new Date(chosenTime).toISOString(),
      },
    });
  };

  const handleChange = (changes: Partial<LogActivityDraft>) => {
    setDraft({ ...draft, ...changes });
    setProblem(null);
  };

  const field = problem && FIELD_OF_PROBLEM[problem];
  const message = problem && translate(`${COPY}.problems.${problem}`);
  const directionItems = DIRECTIONS.map((value) => ({
    value,
    label: translate(`${COPY}.directions.${value}`),
  }));
  const outcomeItems = [
    { value: null, label: translate(`${COPY}.no_outcome`) },
    ...ACTIVITY_OUTCOMES.call.map((value) => ({
      value,
      label: translate(`crm.activity.outcomes.${value}`),
    })),
  ];

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={handleSubmit}
      className="flex flex-col gap-3.5"
    >
      <div className="flex flex-wrap gap-3.5">
        <ChoiceField
          label={translate(`${COPY}.direction`)}
          className="flex-[1_1_130px]"
          items={directionItems}
          value={draft.direction}
          isReadOnly={isPending}
          onChange={(direction) => direction && handleChange({ direction })}
        />
        <ChoiceField
          label={translate(`${COPY}.outcome`)}
          className="flex-[1_1_160px]"
          items={outcomeItems}
          value={draft.outcome}
          isReadOnly={isPending}
          onChange={(outcome) => handleChange({ outcome })}
        />
        <Field
          label={translate(`${COPY}.when`)}
          className="min-w-[210px] flex-[1_1_150px]"
          error={field === "time" && message}
        >
          {(control) => (
            <Input
              {...control}
              type="datetime-local"
              value={draft.chosenTime ?? toDateTimeLocal(request.sentAt ?? now)}
              max={toDateTimeLocal(
                new Date(now.getTime() + MAX_ACTIVITY_MS_AHEAD),
              )}
              readOnly={isPending}
              onChange={({ target }) =>
                handleChange({ chosenTime: target.value })
              }
            />
          )}
        </Field>
      </div>
      <Field
        label={translate(`${COPY}.what_happened`)}
        error={field === "summary" && message}
      >
        {(control) => (
          <Textarea
            {...control}
            className="field-sizing-fixed h-16 min-h-16 resize-y"
            maxLength={MAX_VENDOR_TEXT_LENGTH}
            value={draft.summary}
            readOnly={isPending}
            onChange={({ target }) => handleChange({ summary: target.value })}
          />
        )}
      </Field>
      {message && !field && <AlertBanner tone="error">{message}</AlertBanner>}
      <Button
        type="submit"
        className="self-end"
        disabled={isPending}
        focusableWhenDisabled
      >
        {translate(`${COPY}.save_call`)}
      </Button>
    </form>
  );
};

const useTickingNow = () => {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
};

const ChoiceField = <T extends string | null>({
  label,
  className,
  items,
  value,
  isReadOnly,
  onChange,
}: {
  label: string;
  className: string;
  items: { value: T; label: string }[];
  value: T;
  isReadOnly: boolean;
  onChange: (value: T | null) => void;
}) => (
  <Field label={label} className={className}>
    {({ id }) => (
      <Select
        items={items}
        value={value}
        readOnly={isReadOnly}
        onValueChange={onChange}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )}
  </Field>
);

const Field = ({
  label,
  className,
  error,
  children,
}: {
  label: string;
  className?: string;
  error?: string | false | null;
  children: (control: { id: string } & AriaAttributes) => ReactNode;
}) => {
  const id = useId();
  const errorId = useId();
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children({
        id,
        ...(error && { "aria-invalid": true, "aria-describedby": errorId }),
      })}
      {error && (
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
};
