import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link2, RefreshCw, Unlink } from "lucide-react";
import { HttpError, useNotify, useTranslate } from "ra-core";
import { useEffect, useId, useRef, useState, type RefObject } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

import { LoadError } from "../companies/AccountLinks";
import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import { RelativeDate } from "../misc/RelativeDate";
import {
  completeGoogleConnection,
  disconnectGoogleConnection,
  fetchGoogleConnections,
  fetchIsApprover,
  formatGoogleConnectError,
  parseGoogleConsentReturn,
  startGoogleConnection,
  stripGoogleConsentParams,
  type GoogleConnection,
  type GoogleConsentReturn,
  type GoogleSyncState,
} from "../providers/supabase/workspace-access";

const CONNECTIONS_QUERY_KEY = ["google-connections"];

const PRIVATE_QUERY_OPTIONS = {
  staleTime: 0,
  refetchOnMount: "always" as const,
  retry: false,
  meta: { persist: false },
};

const STATUS_VARIANTS = {
  not_connected: "outline",
  connected: "secondary",
  reconnect_needed: "destructive",
  disconnected: "outline",
} as const;

const SCOPE_LABELS = new Map([
  ["https://www.googleapis.com/auth/gmail.readonly", "gmail"],
  ["https://www.googleapis.com/auth/calendar.readonly", "calendar"],
]);

const useTranslateGoogle = () => {
  const translate = useTranslate();
  return (key: string, options?: Record<string, unknown>) =>
    translate(`crm.settings.google.${key}`, options);
};

const settlingReturns = new Map<string, Promise<string>>();

/**
 * A consent code works once, but StrictMode runs effects twice: both runs share
 * one request.
 */
const settleConsentReturn = (
  consentReturn: GoogleConsentReturn,
): Promise<string> => {
  const { state } = consentReturn;
  const settling = settlingReturns.get(state);
  if (settling) return settling;

  const settled = (
    consentReturn.kind === "code"
      ? completeGoogleConnection(consentReturn)
      : Promise.reject(
          new HttpError("Google refused consent", 400, {
            code: consentReturn.error,
          }),
        )
  ).finally(() => {
    window.history.replaceState(
      window.history.state,
      "",
      stripGoogleConsentParams(window.location),
    );
    settlingReturns.delete(state);
  });
  settlingReturns.set(state, settled);
  return settled;
};

const useConsentReturn = (headingRef: RefObject<HTMLHeadingElement | null>) => {
  const notify = useNotify();
  const [consentReturn, setConsentReturn] = useState(() =>
    parseGoogleConsentReturn(window.location.search),
  );
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!consentReturn) return;
    let isCurrent = true;
    settleConsentReturn(consentReturn)
      .then(
        (account) => {
          if (!isCurrent) return;
          notify("crm.settings.google.connect_success", {
            messageArgs: { account },
          });
        },
        (reason: unknown) => {
          if (isCurrent) setError(reason);
        },
      )
      .finally(() => {
        if (!isCurrent) return;
        setConsentReturn(null);
        headingRef.current?.focus();
      });
    return () => {
      isCurrent = false;
    };
  }, [consentReturn, headingRef, notify]);

  return { isCompleting: consentReturn !== null, error };
};

const useGoogleConnections = (enabled: boolean) => {
  const rejectExpiredSession = useRejectExpiredSession();
  return useQuery({
    ...PRIVATE_QUERY_OPTIONS,
    queryKey: CONNECTIONS_QUERY_KEY,
    queryFn: () => fetchGoogleConnections().catch(rejectExpiredSession),
    enabled,
  });
};

export const GoogleConnections = () =>
  isSupabaseBackend() ? <GoogleConnectionsCard /> : null;

const GoogleConnectionsCard = () => {
  const translate = useTranslateGoogle();
  const translateMessage = useTranslate();
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { isCompleting, error: consentError } = useConsentReturn(headingRef);
  const {
    data: connections,
    error,
    isPending,
    refetch,
  } = useGoogleConnections(!isCompleting);
  const { data: isApprover = false } = useQuery({
    ...PRIVATE_QUERY_OPTIONS,
    queryKey: ["workspace-approver"],
    queryFn: fetchIsApprover,
  });
  const focusHeading = () => headingRef.current?.focus();

  return (
    <section id="google-connections" aria-labelledby={headingId}>
      <Card>
        <CardContent className="space-y-4">
          <div>
            <h2
              id={headingId}
              ref={headingRef}
              tabIndex={-1}
              className="text-xl font-semibold text-muted-foreground"
            >
              {translateMessage("crm.settings.sections.google_connections")}
            </h2>
            <p className="text-muted-foreground">{translate("description")}</p>
          </div>
          {consentError != null && (
            <ChangeError error={consentError} fallbackKey="complete" />
          )}
          {error && (
            <LoadError
              message={translateMessage(
                formatGoogleConnectError(
                  error,
                  "crm.settings.google.errors.load",
                ),
              )}
              onRetry={() => {
                focusHeading();
                refetch();
              }}
            />
          )}
          {isPending && (
            <div
              role="status"
              aria-label={translate(isCompleting ? "completing" : "loading")}
              className="space-y-2"
            >
              <Skeleton className="h-20" />
              <Skeleton className="h-20" />
            </div>
          )}
          {connections?.length === 0 && (
            <p className="text-muted-foreground">{translate("empty")}</p>
          )}
          {connections && connections.length > 0 && (
            <ul className="divide-y">
              {connections.map((connection) => (
                <ConnectionItem
                  key={connection.accountId}
                  connection={connection}
                  isApprover={isApprover}
                  onDisconnected={focusHeading}
                />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </section>
  );
};

const ConnectionItem = ({
  connection,
  isApprover,
  onDisconnected,
}: {
  connection: GoogleConnection;
  isApprover: boolean;
  onDisconnected: () => void;
}) => {
  const translate = useTranslateGoogle();
  const { accountEmail, status, scopes, reconnectReason, sync } = connection;

  return (
    <li className="space-y-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 font-medium text-foreground wrap-anywhere">
          {accountEmail}
        </p>
        <Badge variant={STATUS_VARIANTS[status]}>
          {translate(`status.${status}`)}
        </Badge>
      </div>
      {reconnectReason && (
        <p className="text-muted-foreground">
          {translate(`reconnect_reasons.${reconnectReason}`)}
        </p>
      )}
      {scopes.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {scopes.map((scope) => (
            <Badge key={scope} variant="outline">
              {translate(`scopes.${SCOPE_LABELS.get(scope) ?? "other"}`)}
            </Badge>
          ))}
        </div>
      )}
      <dl className="grid gap-x-4 gap-y-2 text-sm md:grid-cols-2">
        {sync.map((state) => (
          <SyncState key={state.source} state={state} />
        ))}
      </dl>
      {isApprover && (
        <ConnectionActions
          connection={connection}
          onDisconnected={onDisconnected}
        />
      )}
    </li>
  );
};

const SyncState = ({
  state: { source, status, lastSyncedAt, lastErrorCode },
}: {
  state: GoogleSyncState;
}) => {
  const translate = useTranslateGoogle();
  return (
    <div>
      <dt className="text-muted-foreground">
        {translate(`sources.${source}`)}
      </dt>
      <dd className="text-foreground">
        {translate(`sync.${status}`)}
        {lastErrorCode && `, ${translate(`sync_errors.${lastErrorCode}`)}`}
      </dd>
      {lastSyncedAt && (
        <dd className="text-muted-foreground">
          {translate("sync.last_synced")} <RelativeDate date={lastSyncedAt} />
        </dd>
      )}
    </div>
  );
};

const ConnectionActions = ({
  connection: { accountEmail, status },
  onDisconnected,
}: {
  connection: GoogleConnection;
  onDisconnected: () => void;
}) => {
  const translate = useTranslateGoogle();
  const notify = useNotify();
  const queryClient = useQueryClient();
  const rejectExpiredSession = useRejectExpiredSession();
  const refreshConnections = () =>
    queryClient.invalidateQueries({ queryKey: CONNECTIONS_QUERY_KEY });

  const start = useMutation({
    mutationFn: () =>
      startGoogleConnection(
        accountEmail,
        `${window.location.origin}/#/settings`,
      ).catch(rejectExpiredSession),
    onSuccess: (authorizationUrl) => window.location.assign(authorizationUrl),
  });
  const disconnect = useMutation({
    mutationFn: () =>
      disconnectGoogleConnection(accountEmail).catch(rejectExpiredSession),
    onSuccess: ({ isRevocationUnconfirmed }) => {
      onDisconnected();
      notify(
        isRevocationUnconfirmed
          ? "crm.settings.google.disconnect_unconfirmed"
          : "crm.settings.google.disconnect_success",
        {
          type: isRevocationUnconfirmed ? "warning" : "info",
          messageArgs: { account: accountEmail },
        },
      );
    },
    onSettled: refreshConnections,
  });

  const isChanging = start.isPending || disconnect.isPending;
  const connectKey = status === "not_connected" ? "connect" : "reconnect";
  const hasGrant = status === "connected" || status === "reconnect_needed";

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant={status === "connected" ? "outline" : "default"}
        size="sm"
        aria-label={translate(`${connectKey}_account`, {
          account: accountEmail,
        })}
        disabled={isChanging}
        focusableWhenDisabled
        onClick={() => {
          disconnect.reset();
          start.mutate();
        }}
      >
        {connectKey === "connect" ? <Link2 /> : <RefreshCw />}
        {translate(connectKey)}
      </Button>
      {hasGrant && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={translate("disconnect_account", {
            account: accountEmail,
          })}
          disabled={isChanging}
          focusableWhenDisabled
          onClick={() => {
            start.reset();
            disconnect.mutate();
          }}
        >
          <Unlink />
          {translate("disconnect")}
        </Button>
      )}
      {start.error && <ChangeError error={start.error} fallbackKey="start" />}
      {disconnect.error && (
        <ChangeError error={disconnect.error} fallbackKey="disconnect" />
      )}
    </div>
  );
};

const ChangeError = ({
  error,
  fallbackKey,
}: {
  error: unknown;
  fallbackKey: "complete" | "start" | "disconnect";
}) => {
  const translate = useTranslate();
  return (
    <p role="alert" className="w-full text-destructive">
      {translate(
        formatGoogleConnectError(
          error,
          `crm.settings.google.errors.${fallbackKey}`,
        ),
      )}
    </p>
  );
};
