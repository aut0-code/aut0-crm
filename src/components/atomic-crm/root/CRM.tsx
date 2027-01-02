import type {
  CoreAdminProps,
  AuthProvider,
  DashboardComponent,
  LayoutComponent,
} from "ra-core";
import { CustomRoutes, localStorageStore, Resource } from "ra-core";
import { useEffect, useMemo, useState } from "react";
import { Route } from "react-router";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { Admin } from "@/components/admin/admin";
import { ForgotPasswordPage } from "@/components/supabase/forgot-password-page";
import { SetPasswordPage } from "@/components/supabase/set-password-page";
import { OAuthConsentPage } from "@/components/supabase/oauth-consent-page";

import {
  CampaignBuilder,
  CampaignBuilderMobile,
} from "../campaigns/CampaignBuilder";
import { CampaignList, CampaignListMobile } from "../campaigns/CampaignList";
import companies from "../companies";
import contacts from "../contacts";
import { ApprovalDetail } from "../dashboard/ApprovalDetail";
import { ApprovalDetailMobile } from "../dashboard/ApprovalDetailMobile";
import { ApprovalQueue } from "../dashboard/ApprovalQueue";
import {
  ApprovalsSplit,
  FirstPendingRedirect,
} from "../dashboard/ApprovalsSplit";
import { Dashboard } from "../dashboard/Dashboard";
import { MobileDashboard } from "../dashboard/MobileDashboard";
import { ReplyReview } from "../dashboard/ReplyReview";
import deals, { DealListMobile } from "../deals";
import { Layout } from "../layout/Layout";
import { MobileLayout } from "../layout/MobileLayout";
import { MorePage } from "../layout/MorePage";
import { catchGoogleConsentReturn } from "../login/googleConsentReturn";
import { catchGoogleReturn } from "../login/googleInvitation";
import { abandonGoogleSignIn, finishGoogleSignIn } from "../login/googleSignIn";
import { SignupPage } from "../login/SignupPage";
import { ConfirmationRequired } from "../login/ConfirmationRequired";
import { ImportPage } from "../misc/ImportPage";
import { ChangelogPage } from "../misc/ChangelogPage";
import {
  getAuthProvider as defaultAuthProviderBuilder,
  getDataProvider as defaultDataProviderBuilder,
} from "../providers/supabase";
import sales from "../sales";
import {
  GoogleConnectionsPage,
  GoogleConnectionsPageMobile,
} from "../settings/GoogleConnectionsPage";
import { SettingsPageMobile } from "../settings/SettingsPageMobile";
import { ProfilePage } from "../settings/ProfilePage";
import { SettingsPage } from "../settings/SettingsPage";
import {
  CONFIGURATION_STORE_KEY,
  type ConfigurationContextValue,
} from "./ConfigurationContext";
import { createOfflineCache, type OfflineCache } from "./offlineCache";
import { routerProvider } from "./routerProvider";
import { resolveConfiguration } from "./useConfigurationLoader";
import type { CrmDataProvider } from "../providers/types";
import {
  defaultCompanySectors,
  defaultCurrency,
  defaultDarkModeLogo,
  defaultDealCategories,
  defaultDealPipelineStatuses,
  defaultDealStages,
  defaultLightModeLogo,
  defaultNoteStatuses,
  defaultTaskTypes,
  defaultTitle,
} from "./defaultConfiguration";
import { i18nProvider as defaulti18nProvider } from "../providers/commons/i18nProvider";
import { StartPage } from "../login/StartPage.tsx";
import { useIsMobile } from "@/hooks/use-mobile.ts";
import { MobileTasksList } from "../tasks/MobileTasksList.tsx";
import { ContactListMobile } from "../contacts/ContactList.tsx";
import { ContactShow } from "../contacts/ContactShow.tsx";
import { CompanyListMobile } from "../companies/CompanyListMobile.tsx";
import { CompanyShow } from "../companies/CompanyShow.tsx";
import { NoteShowPage } from "../notes/NoteShowPage.tsx";

const defaultStore = localStorageStore(undefined, "CRM");

export type CRMProps = {
  dataProvider?: CrmDataProvider;
  authProvider?: AuthProvider;
  i18nProvider?: CoreAdminProps["i18nProvider"];
  disableTelemetry?: boolean;
  store?: CoreAdminProps["store"];
  dashboard?: DashboardComponent;
  layout?: LayoutComponent;
} & Partial<ConfigurationContextValue>;

/**
 * CRM Component
 *
 * This component sets up and renders the main CRM application using `ra-core`. It provides
 * default configurations and themes but allows for customization through props. The component
 * seeds the store with any custom prop values for backwards compatibility.
 *
 * @param {LabeledValue[]} companySectors - The list of company sectors used in the application.
 * @param {string} currency - The ISO 4217 currency code used to format monetary values (e.g. "USD", "EUR", "GBP").
 * @param {RaThemeOptions} darkTheme - The theme to use when the application is in dark mode.
 * @param {LabeledValue[]} dealCategories - The categories of deals used in the application.
 * @param {string[]} dealPipelineStatuses - The statuses of deals in the pipeline used in the application.
 * @param {DealStage[]} dealStages - The stages of deals used in the application.
 * @param {RaThemeOptions} lightTheme - The theme to use when the application is in light mode.
 * @param {string} darkModeLogo - Logo shown in dark mode and on the auth pages. Must be an imported asset, an absolute URL, or a data URI — never a route-relative path like "./logos/x.svg", which breaks on nested routes such as /oauth/consent (issue #291).
 * @param {string} lightModeLogo - Logo shown in light mode. Same rule as darkModeLogo: imported asset, absolute URL, or data URI only.
 * @param {NoteStatus[]} noteStatuses - The statuses of notes used in the application.
 * @param {LabeledValue[]} taskTypes - The types of tasks used in the application.
 * @param {string} title - The title of the CRM application.
 *
 * @returns {JSX.Element} The rendered CRM application.
 *
 * @example
 * // Basic usage of the CRM component
 * import { CRM } from '@/components/atomic-crm/dashboard/CRM';
 *
 * const App = () => (
 *     <CRM
 *         darkModeLogo="https://example.com/logo-dark.svg"
 *         lightModeLogo="https://example.com/logo-light.svg"
 *         title="My Custom CRM"
 *         lightTheme={{
 *             ...defaultTheme,
 *             palette: {
 *                 primary: { main: '#0000ff' },
 *             },
 *         }}
 *     />
 * );
 *
 * export default App;
 */
export const CRM = ({
  companySectors = defaultCompanySectors,
  currency = defaultCurrency,
  dealCategories = defaultDealCategories,
  dealPipelineStatuses = defaultDealPipelineStatuses,
  dealStages = defaultDealStages,
  darkModeLogo = defaultDarkModeLogo,
  lightModeLogo = defaultLightModeLogo,
  noteStatuses = defaultNoteStatuses,
  taskTypes = defaultTaskTypes,
  title = defaultTitle,
  dataProvider: customDataProvider,
  authProvider: customAuthProvider,
  i18nProvider = defaulti18nProvider,
  store = defaultStore,
  disableTelemetry,
  ...rest
}: CRMProps) => {
  useState(catchGoogleReturn);
  useState(catchGoogleConsentReturn);
  const dataProvider = useMemo(
    () => customDataProvider ?? defaultDataProviderBuilder(),
    [customDataProvider],
  );
  const authProvider = useMemo(
    () => customAuthProvider ?? defaultAuthProviderBuilder(),
    [customAuthProvider],
  );

  useEffect(() => {
    if (
      disableTelemetry ||
      process.env.NODE_ENV !== "production" ||
      typeof window === "undefined" ||
      typeof window.location === "undefined" ||
      typeof Image === "undefined"
    ) {
      return;
    }
    const img = new Image();
    img.src = `https://atomic-crm-telemetry.marmelab.com/atomic-crm-telemetry?domain=${window.location.hostname}`;
  }, [disableTelemetry]);

  // Seed the store with CRM prop values if not already stored
  // (backwards compatibility for prop-based config)
  useEffect(() => {
    if (!store.getItem(CONFIGURATION_STORE_KEY)) {
      store.setItem(CONFIGURATION_STORE_KEY, {
        companySectors,
        currency,
        dealCategories,
        dealPipelineStatuses,
        dealStages,
        noteStatuses,
        taskTypes,
        title,
        darkModeLogo,
        lightModeLogo,
      } satisfies ConfigurationContextValue);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);

  const isMobile = useIsMobile();
  const [offlineCache] = useState(createOfflineCache);

  // on login, pre-fetch the configuration to avoid a flickering
  // when accessing the app for the first time
  const wrappedAuthProvider = useMemo<AuthProvider>(() => {
    const syncConfiguration = async () => {
      try {
        const config = await dataProvider.getConfiguration();
        const nextConfig = resolveConfiguration(
          store.getItem<Partial<ConfigurationContextValue>>(
            CONFIGURATION_STORE_KEY,
          ),
          config,
        );
        if (nextConfig) {
          store.setItem(CONFIGURATION_STORE_KEY, nextConfig);
        }
      } catch {
        // Non-critical: config will load via useConfigurationLoader
      }
    };

    const login = async (params: any) => {
      const result = await authProvider.login(params);
      offlineCache.startSession();
      await syncConfiguration();
      return result;
    };

    return {
      ...authProvider,
      login,
      checkAuth: async (params: any) => {
        await finishGoogleSignIn((session) => login({ session }));
        const result = await authProvider.checkAuth(params);
        abandonGoogleSignIn();
        return result;
      },
      handleCallback: async (params: any) => {
        if (!authProvider.handleCallback) {
          throw new Error(
            "handleCallback is not implemented in the authProvider",
          );
        }
        const result = await authProvider.handleCallback(params);
        offlineCache.startSession();
        await syncConfiguration();
        return result;
      },
      // An invitation link signs in without going through login
      ...(authProvider.setPassword && {
        setPassword: async (params: any) => {
          const result = await authProvider.setPassword(params);
          offlineCache.startSession();
          return result;
        },
      }),
      logout: async (params: any) => {
        try {
          store.removeItem(CONFIGURATION_STORE_KEY);
        } catch {
          // Ignore
        }
        offlineCache.endSession();
        return authProvider.logout(params);
      },
    };
  }, [authProvider, dataProvider, offlineCache, store]);

  const adminProps = {
    dataProvider,
    authProvider: wrappedAuthProvider,
    i18nProvider,
    routerProvider,
    store,
    loginPage: StartPage,
    requireAuth: true,
    disableTelemetry: true,
    ...rest,
  };

  return isMobile ? (
    <MobileAdmin offlineCache={offlineCache} {...adminProps} />
  ) : (
    <DesktopAdmin {...adminProps} />
  );
};

const DesktopAdmin = (
  props: CoreAdminProps & {
    dashboard?: DashboardComponent;
    layout?: LayoutComponent;
  },
) => {
  return (
    <Admin
      layout={props.layout ?? Layout}
      dashboard={props.dashboard ?? Dashboard}
      {...props}
    >
      <CustomRoutes noLayout>
        <Route path={SignupPage.path} element={<SignupPage />} />
        <Route
          path={ConfirmationRequired.path}
          element={<ConfirmationRequired />}
        />
        <Route path={SetPasswordPage.path} element={<SetPasswordPage />} />
        <Route
          path={ForgotPasswordPage.path}
          element={<ForgotPasswordPage />}
        />
        <Route path={OAuthConsentPage.path} element={<OAuthConsentPage />} />
      </CustomRoutes>

      <CustomRoutes>
        <Route path={ProfilePage.path} element={<ProfilePage />} />
        <Route path={SettingsPage.path} element={<SettingsPage />} />
        <Route
          path={GoogleConnectionsPage.path}
          element={<GoogleConnectionsPage />}
        />
        <Route path={ImportPage.path} element={<ImportPage />} />
        <Route path={ChangelogPage.path} element={<ChangelogPage />} />
        <Route path={ApprovalQueue.path} element={<ApprovalsSplit />}>
          <Route index element={<FirstPendingRedirect />} />
          <Route path={ApprovalDetail.path} element={<ApprovalDetail />} />
        </Route>
        <Route path={ReplyReview.path} element={<ReplyReview />} />
        <Route path={CampaignList.path} element={<CampaignList />} />
        <Route
          path={CampaignBuilder.createPath}
          element={<CampaignBuilder />}
        />
        <Route path={CampaignBuilder.path} element={<CampaignBuilder />} />
      </CustomRoutes>
      <Resource name="deals" {...deals} />
      <Resource name="contacts" {...contacts} />
      <Resource name="companies" {...companies} />
      <Resource name="contact_notes" />
      <Resource name="deal_notes" />
      <Resource name="tasks" />
      <Resource name="sales" {...sales} />
      <Resource name="tags" />
    </Admin>
  );
};

const MobileAdmin = ({
  offlineCache: { queryClient, persistOptions },
  ...props
}: CoreAdminProps & {
  dashboard?: DashboardComponent;
  layout?: LayoutComponent;
  offlineCache: OfflineCache;
}) => {
  return (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={persistOptions}
    >
      <Admin
        queryClient={queryClient}
        layout={props.layout ?? MobileLayout}
        dashboard={props.dashboard ?? MobileDashboard}
        {...props}
      >
        <CustomRoutes noLayout>
          <Route path={SignupPage.path} element={<SignupPage />} />
          <Route
            path={ConfirmationRequired.path}
            element={<ConfirmationRequired />}
          />
          <Route path={SetPasswordPage.path} element={<SetPasswordPage />} />
          <Route
            path={ForgotPasswordPage.path}
            element={<ForgotPasswordPage />}
          />
          <Route path={OAuthConsentPage.path} element={<OAuthConsentPage />} />
        </CustomRoutes>
        <CustomRoutes>
          <Route path={MorePage.path} element={<MorePage />} />
          <Route path={ProfilePage.path} element={<ProfilePage />} />
          <Route
            path={SettingsPageMobile.path}
            element={<SettingsPageMobile />}
          />
          <Route
            path={GoogleConnectionsPageMobile.path}
            element={<GoogleConnectionsPageMobile />}
          />
          <Route path={ChangelogPage.path} element={<ChangelogPage />} />
          <Route path={ApprovalQueue.path} element={<ApprovalQueue />} />
          <Route
            path={ApprovalDetail.path}
            element={<ApprovalDetailMobile />}
          />
          <Route path={ReplyReview.path} element={<ReplyReview />} />
          <Route
            path={CampaignListMobile.path}
            element={<CampaignListMobile />}
          />
          <Route
            path={CampaignBuilder.createPath}
            element={<CampaignBuilderMobile />}
          />
        </CustomRoutes>
        <Resource
          name="contacts"
          list={ContactListMobile}
          show={ContactShow}
          recordRepresentation={contacts.recordRepresentation}
        >
          <Route path=":id/notes/:noteId" element={<NoteShowPage />} />
        </Resource>
        <Resource
          name="companies"
          list={CompanyListMobile}
          show={CompanyShow}
          edit={companies.edit}
        />
        <Resource name="deals" list={DealListMobile} />
        <Resource name="tasks" list={MobileTasksList} />
      </Admin>
    </PersistQueryClientProvider>
  );
};
