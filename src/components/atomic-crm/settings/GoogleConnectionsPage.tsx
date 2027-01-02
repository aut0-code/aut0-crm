/* eslint-disable react-refresh/only-export-components */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleUserRound, RotateCcw, Unlink } from "lucide-react";
import { HttpError, useNotify, useTranslate } from "ra-core";
import { useRef, useState, type RefObject } from "react";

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
import {
  disconnectGoogleConnection,
  fetchOwnGoogleAddress,
  fetchOwnGoogleConnections,
  formatGoogleConnectError,
  startGoogleConnection,
  type GoogleConnection,
} from "../providers/supabase/workspace-access";
import {
  GoogleConnectionCard,
  type GoogleCardAction,
} from "./GoogleConnectionCard";
import {
  ChangeError,
  CONNECTIONS_QUERY_KEY,
  PRIVATE_QUERY_OPTIONS,
  useConsentReturn,
  useTranslateGoogle,
} from "./GoogleConnections";
import {
  getGrantedCapabilities,
  getServiceStatus,
  isOtherAccount,
  SERVICES,
  type GoogleService,
  type OtherAccount,
  type ServiceStatus,
} from "./googleServices";
import { SendingSettings } from "./SendingSettings";

export const GOOGLE_SETTINGS_PATH = "/settings/google";
const TITLE = "crm.settings.sections.google_connections";

export const usePersonalConnections = (enabled: boolean) => {
  const rejectExpiredSession = useRejectExpiredSession();
  return useQuery({
    ...PRIVATE_QUERY_OPTIONS,
    queryKey: [...CONNECTIONS_QUERY_KEY, "own"],
    queryFn: async () => {
      const [connections, accountEmail] = await Promise.all([
        fetchOwnGoogleConnections().catch(rejectExpiredSession),
        fetchOwnGoogleAddress(),
      ]);
      return {
        accountEmail,
        connection: connections.find(
          (connection) => connection.accountEmail === accountEmail,
        ),
        // The server may refuse a new grant for a former address, so these can
        // only be disconnected.
        otherAccounts: connections.filter((connection) =>
          isOtherAccount(connection, accountEmail),
        ),
      };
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
      <div className="grid items-start gap-6 lg:grid-cols-[3fr_2fr]">
        <Services headingRef={headingRef} />
        <SendingSettings />
      </div>
    </div>
  );
};

GoogleConnectionsPage.path = GOOGLE_SETTINGS_PATH;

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
          <SendingSettings />
        </div>
      </MobileContent>
    </>
  );
};

GoogleConnectionsPageMobile.path = GOOGLE_SETTINGS_PATH;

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
    usePersonalConnections(!isCompleting);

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
      {!error && data && (
        <>
          <ServiceCards
            connection={data.connection}
            accountEmail={data.accountEmail}
            headingRef={headingRef}
          />
          {data.otherAccounts.map((account) => (
            <OtherAccountCard
              key={account.accountId}
              account={account}
              headingRef={headingRef}
            />
          ))}
        </>
      )}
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
        rememberGoogleConsent(state, `#${GOOGLE_SETTINGS_PATH}`);
        window.location.assign(authorizationUrl);
      },
    });
  };
  return { start, openConsent };
};

const useDisconnect = (
  accountEmail: string,
  headingRef: ServicesProps["headingRef"],
) => {
  const notify = useNotify();
  const queryClient = useQueryClient();
  const rejectExpiredSession = useRejectExpiredSession();
  return useMutation({
    mutationFn: (_service?: GoogleService) =>
      disconnectGoogleConnection(accountEmail).catch(rejectExpiredSession),
    onSuccess: ({ isRevocationUnconfirmed }) => {
      // The pressed button is about to go away.
      headingRef.current?.focus();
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
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: CONNECTIONS_QUERY_KEY }),
  });
};

const ACTIONS: Record<ServiceStatus, GoogleCardAction["name"][]> = {
  connected: ["disconnect"],
  partly_connected: ["connect", "disconnect"],
  reconnect_needed: ["reconnect"],
  not_connected: ["connect"],
};

const DisconnectConfirm = ({
  accountEmail,
  isOpen,
  onClose,
  onConfirm,
}: {
  accountEmail: string;
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) => (
  <Confirm
    isOpen={isOpen}
    title="crm.google_connections.disconnect_title"
    content="crm.google_connections.disconnect_content"
    confirm="crm.settings.google.disconnect"
    confirmColor="warning"
    ConfirmIcon={Unlink}
    translateOptions={{ account: accountEmail }}
    onClose={onClose}
    onConfirm={() => {
      onConfirm();
      onClose();
    }}
  />
);

const ServiceCards = ({
  connection,
  accountEmail,
  headingRef,
}: ServicesProps & {
  connection: GoogleConnection | undefined;
  accountEmail: string;
}) => {
  const translate = useTranslate();
  const { start, openConsent } = useStartConsent(accountEmail);
  const disconnect = useDisconnect(accountEmail, headingRef);
  const [serviceToDisconnect, setServiceToDisconnect] =
    useState<GoogleService | null>(null);

  return (
    <>
      {SERVICES.map((service) => {
        const { name, Icon } = service;
        const status = getServiceStatus(connection, service);
        const press = (action: GoogleCardAction["name"]) => {
          start.reset();
          disconnect.reset();
          if (action === "disconnect") setServiceToDisconnect(service);
          else openConsent(service);
        };
        return (
          <GoogleConnectionCard
            key={name}
            Icon={Icon}
            title={translate(`crm.google_connections.${name}.title`)}
            status={status}
            description={translate(
              `crm.google_connections.${name}.description`,
            )}
            detail={
              <ServiceDetail
                connection={connection}
                service={service}
                status={status}
              />
            }
            actions={ACTIONS[status].map((action) => ({
              name: action,
              onPress: () => press(action),
            }))}
            isChanging={start.isPending || disconnect.isPending}
          >
            {start.error && start.variables === service && (
              <ChangeError error={start.error} fallbackKey="start" />
            )}
            {disconnect.error && disconnect.variables === service && (
              <ChangeError error={disconnect.error} fallbackKey="disconnect" />
            )}
          </GoogleConnectionCard>
        );
      })}
      <DisconnectConfirm
        accountEmail={accountEmail}
        isOpen={serviceToDisconnect !== null}
        onClose={() => setServiceToDisconnect(null)}
        onConfirm={() => {
          if (serviceToDisconnect) disconnect.mutate(serviceToDisconnect);
        }}
      />
    </>
  );
};

const ServiceDetail = ({
  connection,
  service,
  status,
}: {
  connection: GoogleConnection | undefined;
  service: GoogleService;
  status: ServiceStatus;
}) => {
  const translate = useTranslate();
  if (!connection || status === "not_connected") return null;
  const { accountEmail, reconnectReason } = connection;
  if (status === "reconnect_needed") {
    return (
      reconnectReason &&
      translate(`crm.settings.google.reconnect_reasons.${reconnectReason}`)
    );
  }
  return (
    <>
      <p>{accountEmail}</p>
      {status === "partly_connected" &&
        getGrantedCapabilities(connection, service).map((capability) => (
          <p key={capability}>
            {translate(`crm.google_connections.only.${capability}`)}
          </p>
        ))}
    </>
  );
};

const OtherAccountCard = ({
  account,
  headingRef,
}: ServicesProps & { account: OtherAccount }) => {
  const translate = useTranslate();
  const { accountEmail, status, reconnectReason } = account;
  const disconnect = useDisconnect(accountEmail, headingRef);
  const [isConfirming, setIsConfirming] = useState(false);
  const services = SERVICES.filter(
    (service) => getGrantedCapabilities(account, service).length > 0,
  ).map(({ name }) => translate(`crm.google_connections.${name}.title`));

  return (
    <GoogleConnectionCard
      Icon={CircleUserRound}
      title={accountEmail}
      status={status}
      description={translate("crm.google_connections.other_account")}
      detail={
        reconnectReason
          ? translate(
              `crm.settings.google.reconnect_reasons.${reconnectReason}`,
            )
          : services.join(", ")
      }
      actions={[
        {
          name: "disconnect",
          onPress: () => {
            disconnect.reset();
            setIsConfirming(true);
          },
        },
      ]}
      isChanging={disconnect.isPending}
    >
      {disconnect.error && (
        <ChangeError error={disconnect.error} fallbackKey="disconnect" />
      )}
      <DisconnectConfirm
        accountEmail={accountEmail}
        isOpen={isConfirming}
        onClose={() => setIsConfirming(false)}
        onConfirm={() => disconnect.mutate(undefined)}
      />
    </GoogleConnectionCard>
  );
};
