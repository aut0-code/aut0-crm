import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CalendarDays,
  Folder,
  Mail,
  RotateCcw,
  Unlink,
  type LucideIcon,
} from "lucide-react";
import { HttpError, useNotify, useTranslate } from "ra-core";
import { useId, useRef, useState, type ReactNode, type RefObject } from "react";

import { Confirm } from "@/components/admin/confirm";
import { Button } from "@/components/ui/button";

import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import { MobileContent } from "../layout/MobileContent";
import MobileHeader from "../layout/MobileHeader";
import { TopbarBreadcrumb } from "../layout/Topbar";
import { rememberGoogleConsent } from "../login/googleConsentReturn";
import { MobileBackButton } from "../misc/MobileBackButton";
import { MobileTitle } from "../misc/MobileTitle";
import { AlertBanner } from "../misc/redesign/AlertBanner";
import { ListSkeleton } from "../misc/redesign/ListSkeleton";
import { PageTitle } from "../misc/redesign/PageTitle";
import { StatusChip } from "../misc/redesign/StatusChip";
import {
  disconnectGoogleConnection,
  fetchOwnGoogleAddress,
  fetchOwnGoogleConnections,
  formatGoogleConnectError,
  GOOGLE_CAPABILITY_SCOPES,
  startGoogleConnection,
  type GoogleCapability,
  type GoogleConnection,
} from "../providers/supabase/workspace-access";
import {
  ChangeError,
  CONNECTIONS_QUERY_KEY,
  PRIVATE_QUERY_OPTIONS,
  STATUS_MEANINGS,
  useConsentReturn,
  useTranslateGoogle,
} from "./GoogleConnections";

const PAGE_PATH = "/settings/google";
const TITLE = "crm.settings.sections.google_connections";

type GoogleService = {
  name: "gmail" | "calendar" | "drive";
  Icon: LucideIcon;
  capabilities: readonly GoogleCapability[];
};

const SERVICES: readonly GoogleService[] = [
  { name: "gmail", Icon: Mail, capabilities: ["read_mail", "send_mail"] },
  {
    name: "calendar",
    Icon: CalendarDays,
    capabilities: ["read_calendar", "write_calendar"],
  },
  { name: "drive", Icon: Folder, capabilities: ["files"] },
];

type ServiceStatus = "connected" | "reconnect_needed" | "not_connected";

// The server lists no scopes once an account needs reconnecting, so every
// service then offers it.
const getServiceStatus = (
  connection: GoogleConnection | undefined,
  { capabilities }: GoogleService,
): ServiceStatus => {
  if (connection?.status === "reconnect_needed") return "reconnect_needed";
  const isGranted = capabilities.every((capability) =>
    connection?.scopes.includes(GOOGLE_CAPABILITY_SCOPES[capability]),
  );
  return connection?.status === "connected" && isGranted
    ? "connected"
    : "not_connected";
};

/** An approver also owns the shared accounts they connected. Those are not personal. */
const findPersonalConnection = (
  connections: GoogleConnection[],
  address: string,
) =>
  connections.find(({ accountEmail }) => accountEmail === address) ??
  connections.find(({ isDesignated }) => !isDesignated);

const usePersonalConnection = (enabled: boolean) => {
  const rejectExpiredSession = useRejectExpiredSession();
  return useQuery({
    ...PRIVATE_QUERY_OPTIONS,
    queryKey: [...CONNECTIONS_QUERY_KEY, "own"],
    queryFn: async () => {
      const [connections, address] = await Promise.all([
        fetchOwnGoogleConnections().catch(rejectExpiredSession),
        fetchOwnGoogleAddress(),
      ]);
      const connection = findPersonalConnection(connections, address);
      return { connection, accountEmail: connection?.accountEmail ?? address };
    },
    enabled,
  });
};

export const GoogleConnectionsPage = () => {
  const translate = useTranslate();
  const headingRef = useRef<HTMLHeadingElement>(null);

  return (
    <div className="flex flex-col gap-6">
      <TopbarBreadcrumb
        links={[{ to: "/settings", label: translate("crm.settings.title") }]}
        current={translate(TITLE)}
      />
      <PageTitle
        title={translate(TITLE)}
        subtitle={translate("crm.google_connections.subtitle")}
        headingRef={headingRef}
      />
      <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
        <Services headingRef={headingRef} />
      </div>
    </div>
  );
};

GoogleConnectionsPage.path = PAGE_PATH;

export const GoogleConnectionsPageMobile = () => {
  const translate = useTranslate();
  const headingRef = useRef<HTMLHeadingElement>(null);

  return (
    <>
      <MobileHeader>
        <MobileBackButton to="/more" />
        <div className="flex min-w-0 flex-1">
          <MobileTitle headingRef={headingRef}>{translate(TITLE)}</MobileTitle>
        </div>
      </MobileHeader>
      <MobileContent>
        <div className="flex flex-col gap-4">
          <p className="text-[15px] leading-[1.45] text-foreground-soft">
            {translate("crm.google_connections.subtitle")}
          </p>
          <Services headingRef={headingRef} />
        </div>
      </MobileContent>
    </>
  );
};

GoogleConnectionsPageMobile.path = PAGE_PATH;

type ServicesProps = { headingRef: RefObject<HTMLHeadingElement | null> };

const Services = (props: ServicesProps) =>
  isSupabaseBackend() ? <PersonalServices {...props} /> : <TurnedOff />;

const TurnedOff = () => {
  const translate = useTranslate();
  return (
    <p className="text-[15px] leading-[1.45] text-muted-foreground">
      {translate("crm.google_connections.off")}
    </p>
  );
};

const isTurnedOff = (error: unknown) =>
  error instanceof HttpError && error.body?.code === "config_invalid";

const PersonalServices = ({ headingRef }: ServicesProps) => {
  const translate = useTranslateGoogle();
  const { isCompleting, error: consentError } = useConsentReturn(headingRef);
  const { data, error, isPending, refetch } =
    usePersonalConnection(!isCompleting);

  if (isTurnedOff(error)) return <TurnedOff />;

  return (
    <div className="flex min-w-0 flex-col gap-4 md:gap-6">
      {consentError != null && (
        <ChangeError error={consentError} fallbackKey="complete" />
      )}
      {isPending && (
        <ListSkeleton
          aria-label={translate(isCompleting ? "completing" : "loading")}
        />
      )}
      {error && (
        <LoadFailure
          error={error}
          onRetry={() => {
            headingRef.current?.focus();
            refetch();
          }}
        />
      )}
      {!error && data && <ServiceCards {...data} />}
    </div>
  );
};

const LoadFailure = ({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}) => {
  const translate = useTranslate();
  return (
    <AlertBanner
      tone="error"
      action={
        <Button type="button" variant="secondary" onClick={onRetry}>
          <RotateCcw />
          {translate("crm.common.retry")}
        </Button>
      }
    >
      {translate(
        formatGoogleConnectError(error, "crm.settings.google.errors.load"),
      )}
    </AlertBanner>
  );
};

const useStartConsent = (accountEmail: string) => {
  const rejectExpiredSession = useRejectExpiredSession();
  const start = useMutation({
    mutationFn: ({ capabilities }: GoogleService) =>
      // Google refuses a redirect address with a fragment.
      startGoogleConnection(
        accountEmail,
        `${window.location.origin}/`,
        capabilities,
      ).catch(rejectExpiredSession),
  });
  const openConsent = (service: GoogleService) => {
    const pageUrl = window.location.href;
    // Unlike the options of useMutation, this callback is skipped after unmount.
    start.mutate(service, {
      onSuccess: ({ authorizationUrl, state }) => {
        const hasLeftPage = window.location.href !== pageUrl;
        if (hasLeftPage) return;
        rememberGoogleConsent(state, `#${PAGE_PATH}`);
        window.location.assign(authorizationUrl);
      },
    });
  };
  return { start, openConsent };
};

const useDisconnect = (accountEmail: string) => {
  const notify = useNotify();
  const queryClient = useQueryClient();
  const rejectExpiredSession = useRejectExpiredSession();
  return useMutation({
    mutationFn: (_service: GoogleService) =>
      disconnectGoogleConnection(accountEmail).catch(rejectExpiredSession),
    onSuccess: ({ isRevocationUnconfirmed }) =>
      notify(
        isRevocationUnconfirmed
          ? "crm.settings.google.disconnect_unconfirmed"
          : "crm.settings.google.disconnect_success",
        {
          type: isRevocationUnconfirmed ? "warning" : "info",
          messageArgs: { account: accountEmail },
        },
      ),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: CONNECTIONS_QUERY_KEY }),
  });
};

const ServiceCards = ({
  connection,
  accountEmail,
}: {
  connection: GoogleConnection | undefined;
  accountEmail: string;
}) => {
  const translate = useTranslateGoogle();
  const { start, openConsent } = useStartConsent(accountEmail);
  const disconnect = useDisconnect(accountEmail);
  const [serviceToDisconnect, setServiceToDisconnect] =
    useState<GoogleService | null>(null);
  const isChanging = start.isPending || disconnect.isPending;

  return (
    <>
      {SERVICES.map((service) => {
        const status = getServiceStatus(connection, service);
        return (
          <ServiceCard
            key={service.name}
            service={service}
            status={status}
            detail={
              status === "connected"
                ? accountEmail
                : status === "reconnect_needed" &&
                  connection?.reconnectReason &&
                  translate(`reconnect_reasons.${connection.reconnectReason}`)
            }
            isChanging={isChanging}
            onPress={() => {
              start.reset();
              disconnect.reset();
              if (status === "connected") setServiceToDisconnect(service);
              else openConsent(service);
            }}
          >
            {start.error && start.variables === service && (
              <ChangeError error={start.error} fallbackKey="start" />
            )}
            {disconnect.error && disconnect.variables === service && (
              <ChangeError error={disconnect.error} fallbackKey="disconnect" />
            )}
          </ServiceCard>
        );
      })}
      <Confirm
        isOpen={serviceToDisconnect !== null}
        title="crm.google_connections.disconnect_title"
        content="crm.google_connections.disconnect_content"
        confirm="crm.settings.google.disconnect"
        confirmColor="warning"
        ConfirmIcon={Unlink}
        translateOptions={{ account: accountEmail }}
        onClose={() => setServiceToDisconnect(null)}
        onConfirm={() => {
          if (serviceToDisconnect) disconnect.mutate(serviceToDisconnect);
          setServiceToDisconnect(null);
        }}
      />
    </>
  );
};

const ACTIONS = {
  connected: "disconnect",
  reconnect_needed: "reconnect",
  not_connected: "connect",
} as const;

const ServiceCard = ({
  service: { name, Icon },
  status,
  detail,
  isChanging,
  onPress,
  children,
}: {
  service: GoogleService;
  status: ServiceStatus;
  detail: ReactNode;
  isChanging: boolean;
  onPress: () => void;
  children: ReactNode;
}) => {
  const translate = useTranslate();
  const translateGoogle = useTranslateGoogle();
  const headingId = useId();
  const title = translate(`crm.google_connections.${name}.title`);
  const action = ACTIONS[status];

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-wrap items-start gap-4 rounded-xl border bg-card p-5 text-[14.5px] leading-[1.45] text-card-foreground"
    >
      <span
        aria-hidden
        className="flex size-11 shrink-0 items-center justify-center rounded-lg border border-chip-blue-border bg-chip-blue-bg text-chip-blue-fg"
      >
        <Icon className="size-[21px] stroke-[1.75]" />
      </span>
      <div className="flex min-w-0 flex-[1_1_200px] flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <h2 id={headingId} className="text-[18px] font-semibold">
            {title}
          </h2>
          <StatusChip
            meaning={STATUS_MEANINGS[status]}
            label={translateGoogle(`status.${status}`)}
          />
        </div>
        <p className="text-foreground-soft">
          {translate(`crm.google_connections.${name}.description`)}
        </p>
        {detail && (
          <p className="text-[13px] wrap-anywhere text-muted-foreground">
            {detail}
          </p>
        )}
      </div>
      <Button
        type="button"
        variant={status === "connected" ? "secondary" : "default"}
        aria-label={translateGoogle(`${action}_account`, {
          account: title,
        })}
        disabled={isChanging}
        focusableWhenDisabled
        onClick={onPress}
      >
        {translateGoogle(action)}
      </Button>
      {children}
    </section>
  );
};
