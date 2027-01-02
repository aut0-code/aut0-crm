/* eslint-disable react-refresh/only-export-components */
import {
  memoryStore,
  type AuthProvider,
  type I18nProvider,
  type Store,
} from "ra-core";
import {
  Fragment,
  useEffect,
  useMemo,
  type ComponentType,
  type ReactNode,
  useState,
} from "react";
import { MemoryRouter } from "react-router";
import cloneDeep from "lodash/cloneDeep";
import { toast } from "sonner";
import { Notification } from "@/components/admin/notification";
import { createDataProvider } from "@/components/atomic-crm/providers/fakerest";
import { DEFAULT_USER } from "@/components/atomic-crm/providers/fakerest/authProvider";
import type { Db } from "@/components/atomic-crm/providers/fakerest/dataGenerator/types";
import type {
  Company,
  Contact,
  CrmFile,
  Deal,
  Sale,
} from "@/components/atomic-crm/types";
import { DataImportProvider } from "@/components/atomic-crm/dataImport/DataImportProvider";
import { CRM } from "@/components/atomic-crm/root/CRM";
import { testI18nProvider } from "@/components/atomic-crm/providers/commons/i18nProvider";

export const createTestAuthProvider = (): AuthProvider => ({
  canAccess: async () => true,
  checkAuth: async () => undefined,
  checkError: async () => undefined,
  getIdentity: async () => ({
    avatar: DEFAULT_USER.avatar.src,
    fullName: `${DEFAULT_USER.first_name} ${DEFAULT_USER.last_name}`,
    id: DEFAULT_USER.id,
  }),
  login: async () => undefined,
  logout: async () => undefined,
});

const baseSale: Sale = {
  administrator: true,
  avatar: DEFAULT_USER.avatar as Sale["avatar"],
  disabled: false,
  email: DEFAULT_USER.email,
  first_name: DEFAULT_USER.first_name,
  id: DEFAULT_USER.id,
  last_name: DEFAULT_USER.last_name,
  password: DEFAULT_USER.password,
  user_id: DEFAULT_USER.id.toString(),
};

// Provide a minimal FakeRest database shape so tests can override only the records
// that matter for each scenario.
export const createCrmDb = (overrides: Partial<Db> = {}): Db =>
  ({
    companies: [],
    configuration: [{ config: {}, id: 1 }],
    contact_notes: [],
    contacts: [],
    crm_activity_events: [],
    crm_company_drive_folders: [],
    crm_files: [],
    deal_notes: [],
    deals: [],
    sales: [baseSale],
    tags: [],
    tasks: [],
    ...overrides,
  }) as Db;

export const buildSale = (overrides: Partial<Sale> = {}): Sale => ({
  ...baseSale,
  ...overrides,
});

export const buildCompany = (overrides: Partial<Company> = {}): Company => ({
  address: "1 Infinite Loop",
  city: "Cupertino",
  company_type: "provider",
  country: "USA",
  created_at: "2025-01-01T09:00:00.000Z",
  description: "",
  id: 1,
  linkedin_url: "",
  logo: { src: "", title: "logo" } as Company["logo"],
  name: "Acme",
  phone_number: "",
  revenue: "",
  sales_id: 0,
  sector: "Tech",
  size: 10,
  state_abbr: "CA",
  tax_identifier: "",
  website: "",
  zipcode: "95014",
  ...overrides,
});

// Build a valid contact record with sensible defaults to keep tests and stories terse.
export const buildContact = (overrides: Partial<Contact> = {}): Contact => ({
  background: "",
  company_id: null,
  company_name: undefined,
  email_jsonb: [{ email: "ada@example.com", type: "Work" }],
  first_name: "Ada",
  first_seen: "2025-01-01T09:00:00.000Z",
  gender: "female",
  has_newsletter: false,
  id: 1,
  last_name: "Lovelace",
  last_seen: "2025-01-02T10:00:00.000Z",
  linkedin_url: null,
  nb_tasks: 0,
  phone_jsonb: [],
  sales_id: 0,
  status: "warm",
  tags: [],
  title: "CTO",
  ...overrides,
});

export const buildDeal = (overrides: Partial<Deal> = {}): Deal => ({
  amount: 1000,
  archived_at: undefined,
  categories: ["other"],
  company_id: 1,
  contact_ids: [],
  created_at: "2025-01-01T09:00:00.000Z",
  description: "",
  expected_closing_date: "2025-02-01",
  id: 1,
  index: 0,
  name: "Acme deal",
  sales_id: 0,
  stage: "initial",
  updated_at: "2025-01-01T09:00:00.000Z",
  ...overrides,
});

export const buildFile = (overrides: Partial<CrmFile> = {}): CrmFile => ({
  agreement_set_at: null,
  agreement_set_by_sales_id: null,
  agreement_state: "none",
  attached_at: "2025-01-01T09:00:00.000Z",
  attached_by_sales_id: 0,
  company_id: 1,
  contact_id: null,
  deal_id: null,
  google_file_id: "synthetic-file-1",
  id: 1,
  mime_type: "application/vnd.google-apps.document",
  name: "Acme agreement",
  owner_account_id: "synthetic-account",
  web_view_link: "https://docs.google.com/document/d/synthetic-file-1/edit",
  ...overrides,
});

/**
 * A deal whose nullable columns are all empty, as a deal inserted with plain SQL
 * (e.g. by the MCP server) can be, although the Deal type says most are set.
 */
export const buildDealWithRequiredFieldsOnly = (
  overrides: Partial<Deal> = {},
): Deal =>
  ({
    ...buildDeal(),
    amount: null,
    categories: null,
    company_id: null,
    contact_ids: null,
    description: null,
    expected_closing_date: null,
    index: null,
    sales_id: null,
    ...overrides,
  }) as unknown as Deal;

export const StoryWrapper = ({
  authProvider: authProviderOverrides,
  children,
  data,
  dataProvider: dataProviderOverrides,
  i18nProvider = testI18nProvider,
  initialEntries,
  layout: Layout = Fragment,
  routing = "memory",
  silent = import.meta.env.MODE === "test",
  store: storeOverride,
}: {
  authProvider?: Partial<AuthProvider>;
  children: ReactNode;
  data?: Partial<Db>;
  dataProvider?: Partial<ReturnType<typeof createDataProvider>>;
  i18nProvider?: I18nProvider;
  initialEntries?: string[];
  layout?: ComponentType<{ children: ReactNode }>;
  /** "hash" uses the address bar and browser history, as the deployed app does. */
  routing?: "memory" | "hash";
  silent?: boolean;
  store?: Store;
}) => {
  const authProvider = useMemo(
    () => ({ ...createTestAuthProvider(), ...authProviderOverrides }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const dataProvider = useMemo(
    () => ({
      ...createDataProvider({ db: createCrmDb(cloneDeep(data)), silent }),
      ...dataProviderOverrides,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const store = useMemo(
    () => storeOverride ?? memoryStore(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Clear localStorage before the CRM reads it, to prevent data pollution from previous story / test, since we persist react-query cache in localStorage.
  useState(() => localStorage.clear());

  useEffect(() => {
    // Sonner replays still-active toasts to every new <Toaster>, so dismiss ours on
    // unmount or they reappear in the next story / test.
    return () => {
      toast.dismiss();
    };
  }, []);

  const crm = (
    <CRM
      authProvider={authProvider}
      dataProvider={dataProvider}
      i18nProvider={i18nProvider}
      dashboard={() => <>{children}</>}
      store={store}
      disableTelemetry
      layout={({ children }) => (
        <DataImportProvider>
          <Layout>{children}</Layout>
          <Notification />
        </DataImportProvider>
      )}
    />
  );
  return routing === "hash" ? (
    crm
  ) : (
    <MemoryRouter initialEntries={initialEntries}>{crm}</MemoryRouter>
  );
};
