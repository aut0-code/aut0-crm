import type { Meta } from "@storybook/react-vite";
import { subDays } from "date-fns";
import {
  memoryStore,
  ResourceContextProvider,
  type GetListParams,
  type RaRecord,
} from "ra-core";
import type { ComponentProps, ReactNode } from "react";
import { useLocation } from "react-router";

import { SideSectionSlot } from "../layout/side-section";
import { CONFIGURATION_STORE_KEY } from "../root/ConfigurationContext";
import {
  defaultConfiguration,
  defaultNoteStatuses,
} from "../root/defaultConfiguration";
import { ContactList, ContactListMobile } from "./ContactList";

import {
  StoryWrapper,
  buildCompany,
  buildContact,
  buildSale,
} from "@/test/StoryWrapper";

const meta = {
  title: "Atomic CRM/Contacts/Contact List",
  parameters: {
    layout: "fullscreen",
  },
} satisfies Meta;

export default meta;

const SideMenuLayout = ({ children }: { children: ReactNode }) => (
  <div className="flex">
    <aside className="flex h-screen w-58 flex-none flex-col bg-sidebar-gradient px-3.5 text-white">
      <SideSectionSlot />
    </aside>
    <main className="min-w-0 flex-1 px-8">
      {children}
      <output aria-label="Address filter">
        {new URLSearchParams(useLocation().search).get("filter")}
      </output>
      <output aria-label="Address search">{useLocation().search}</output>
      <output aria-label="Address path">{useLocation().pathname}</output>
    </main>
  </div>
);

const DesktopStory = (
  props: Omit<ComponentProps<typeof StoryWrapper>, "children" | "layout">,
) => (
  <StoryWrapper {...props} layout={SideMenuLayout}>
    <ResourceContextProvider value="contacts">
      <ContactList />
    </ResourceContextProvider>
  </StoryWrapper>
);

const successContacts = [
  buildContact({
    first_name: "Ada",
    id: 1,
    last_name: "Lovelace",
    last_seen: "2025-01-05T10:00:00.000Z",
    title: "CTO",
  }),
  buildContact({
    first_name: "Grace",
    id: 2,
    last_name: "Hopper",
    last_seen: "2025-01-06T11:00:00.000Z",
    title: "Rear Admiral",
  }),
];

export const DesktopEmpty = () => <DesktopStory />;

export const DesktopSuccess = () => (
  <DesktopStory data={{ contacts: successContacts }} />
);

export const DesktopLoading = () => (
  <DesktopStory
    dataProvider={{
      getList: async (resource) => {
        if (resource === "contacts") {
          await new Promise(() => {});
        }
        return { data: [], total: 0 };
      },
    }}
  />
);

export const DesktopLoadingFiltered = () => (
  <DesktopStory
    dataProvider={{
      getList: async (resource: string, { filter }: GetListParams) => {
        if (resource !== "contacts") return { data: [], total: 0 };
        if (Object.keys(filter ?? {}).length) await new Promise(() => {});
        return { data: successContacts as RaRecord[], total: 2 };
      },
    }}
  />
);

export const DesktopError = ({ isDown = () => true }) => (
  <DesktopStory
    dataProvider={{
      getList: async (resource: string) => {
        if (resource !== "contacts") return { data: [], total: 0 };
        if (isDown()) throw new Error("Error loading contacts");
        return { data: successContacts as RaRecord[], total: 2 };
      },
    }}
  />
);

// FakeRest compares filters with record fields, so the records carry the filter keys.
const prospects = [
  {
    ...buildContact({ first_name: "Avery", id: 1, last_name: "Test" }),
    company_id: 1,
    title: "Dermatology",
    prospect: {
      channel_status: "direct" as const,
      outreach_channel: {
        kind: "email" as const,
        value: "avery@example.invalid",
      },
    },
    prospect_cohort: "priority",
    prospect_contactable: true,
  },
  {
    ...buildContact({ first_name: "Blake", id: 2, last_name: "Test" }),
    company_id: 1,
    title: "Cardiology",
    prospect: {
      channel_status: "shared" as const,
      outreach_channel: { kind: "phone" as const, value: "+1 555 010 0100" },
    },
    prospect_cohort: "priority",
    prospect_contactable: true,
  },
  {
    ...buildContact({ first_name: "Casey", id: 3, last_name: "Test" }),
    title: "Dermatology",
    prospect: { channel_status: "blocked" as const, outreach_channel: null },
    prospect_contactable: false,
  },
];

const dataForProspects = {
  companies: [buildCompany({ id: 1, name: "Harbor" })],
  contacts: prospects,
  sales: [
    buildSale({ first_name: "Jane", id: 0 }),
    buildSale({ first_name: "Marie", id: 1, last_name: "Curie", user_id: "1" }),
  ],
  tags: [{ color: "#A5B4FC", id: 1, name: "VIP" }],
};

export const Prospects = ({
  filter = {},
}: {
  filter?: Record<string, unknown>;
}) => (
  <DesktopStory
    data={dataForProspects}
    initialEntries={[
      `/?${new URLSearchParams({ filter: JSON.stringify(filter) })}`,
    ]}
  />
);

const API_MAX_ROWS = 1000;
const contactsOverTwoPages = [
  ...Array.from({ length: API_MAX_ROWS }, (_, index) =>
    buildContact({ id: index + 1, title: "Dermatology" }),
  ),
  buildContact({ id: API_MAX_ROWS + 1, title: "Urology" }),
];

export const ProspectsOverTwoPages = () => (
  <DesktopStory data={{ contacts: contactsOverTwoPages }} />
);

const TWIN_PRACTICE = "Twin Practice";
const practicesOverTwoPages = [
  ...Array.from({ length: API_MAX_ROWS - 1 }, (_, index) =>
    buildCompany({ id: index + 1, name: "Practice" }),
  ),
  buildCompany({ id: API_MAX_ROWS, name: TWIN_PRACTICE }),
  buildCompany({ id: API_MAX_ROWS + 1, name: TWIN_PRACTICE }),
];

// Postgres may order rows with equal sort values differently for each page.
const getPageWithUnstableTies = <Row extends RaRecord>(
  rows: Row[],
  { pagination, sort }: GetListParams,
) => {
  const { page = 1, perPage = API_MAX_ROWS } = pagination ?? {};
  const field = sort?.field ?? "id";
  const tieDirection = page % 2 === 0 ? -1 : 1;
  const sorted = [...rows].sort((a, b) => {
    if (a[field] === b[field]) return tieDirection * (+a.id - +b.id);
    return a[field] < b[field] ? -1 : 1;
  });
  return {
    data: sorted.slice((page - 1) * perPage, page * perPage),
    total: rows.length,
  };
};

export const ProspectsWithTwinPractices = () => (
  <DesktopStory
    dataProvider={{
      getList: async (resource: string, params: GetListParams) => {
        const rows: Record<string, RaRecord[]> = {
          companies: practicesOverTwoPages,
          contacts: successContacts,
        };
        return getPageWithUnstableTies(rows[resource] ?? [], params);
      },
    }}
  />
);

export const ProspectsMobile = () => (
  <StoryWrapper data={dataForProspects}>
    <ResourceContextProvider value="contacts">
      <ContactListMobile />
    </ResourceContextProvider>
  </StoryWrapper>
);

const dataForBulkAddTag = {
  contacts: [
    buildContact({
      first_name: "Ada",
      id: 1,
      last_name: "Lovelace",
      tags: [1],
    }),
    buildContact({
      first_name: "Grace",
      id: 2,
      last_name: "Hopper",
      tags: [],
    }),
  ],
  tags: [{ color: "#A5B4FC", id: 1, name: "VIP" }],
};

export const BulkTagButton = () => <DesktopStory data={dataForBulkAddTag} />;

export const LONG_NAME =
  "Maximiliana-Alexandrina Featherstonehaugh-Cholmondeley";
const [LONG_FIRST_NAME, LONG_LAST_NAME] = LONG_NAME.split(" ");

export const TABLE_ROWS_NOW = new Date(2026, 11, 30, 12);
const contactsForTable = [
  buildContact({
    id: 1,
    last_seen: TABLE_ROWS_NOW.toISOString(),
    nb_tasks: 2,
    status: "hot",
  }),
  buildContact({
    first_name: "Grace",
    id: 2,
    last_name: "Hopper",
    last_seen: subDays(TABLE_ROWS_NOW, 1).toISOString(),
    status: "in-contract",
  }),
  {
    ...buildContact({
      company_id: 1,
      first_name: LONG_FIRST_NAME,
      id: 3,
      last_name: LONG_LAST_NAME,
      last_seen: subDays(TABLE_ROWS_NOW, 29).toISOString(),
      title: "Director of revenue cycle operations and dispute resolution",
    }),
    prospect: {
      channel_status: "shared" as const,
      outreach_channel: { kind: "phone" as const, value: "+1 555 010 0100" },
    },
  },
];

export const TableRows = () => (
  <DesktopStory
    data={{
      companies: [
        buildCompany({
          id: 1,
          name: "Northeastern Regional Orthopedic Surgery Associates",
        }),
      ],
      contacts: contactsForTable,
    }}
  />
);

export const LONG_STATUS = "Waiting for response";

export const LongStatus = () => (
  <DesktopStory
    store={memoryStore({
      [CONFIGURATION_STORE_KEY]: {
        ...defaultConfiguration,
        noteStatuses: defaultNoteStatuses.map((status) =>
          status.value === "warm" ? { ...status, label: LONG_STATUS } : status,
        ),
      },
    })}
    data={{
      contacts: [
        buildContact({ nb_tasks: 3, status: "warm" }),
        buildContact({
          first_name: "Grace",
          id: 2,
          last_name: "Hopper",
          nb_tasks: 1,
          status: "in-contract",
        }),
      ],
    }}
  />
);

const buildSelectableContacts = (titles: (string | undefined)[]) =>
  titles.map((title, index) =>
    buildContact({
      first_name: "Contact",
      id: index + 1,
      last_name: String(index + 1),
      last_seen: new Date(2025, 0, 10 - index).toISOString(),
      title,
    }),
  );

export const SelectableContacts = ({
  search = "",
  titles = Array(5).fill(undefined),
}: {
  search?: string;
  titles?: (string | undefined)[];
}) => (
  <DesktopStory
    initialEntries={[`/?${search}`]}
    data={{
      contacts: buildSelectableContacts(titles),
      tags: [{ color: "#A5B4FC", id: 1, name: "VIP" }],
    }}
  />
);

const dataForAccountManagerFilter = {
  contacts: [
    buildContact({
      first_name: "Ada",
      id: 1,
      last_name: "Lovelace",
      sales_id: 0,
    }),
    buildContact({
      first_name: "Grace",
      id: 2,
      last_name: "Hopper",
      sales_id: 1,
    }),
    buildContact({
      first_name: "Una",
      id: 3,
      last_name: "Owned",
      sales_id: null,
    }),
  ],
  sales: [
    buildSale({ administrator: true, first_name: "Jane", id: 0 }),
    buildSale({
      administrator: false,
      email: "mariecurie@atomic.dev",
      first_name: "Marie",
      id: 1,
      last_name: "Curie",
      user_id: "1",
    }),
  ],
};

export const AdminAccountManagerFilter = () => (
  <DesktopStory data={dataForAccountManagerFilter} />
);

export const AdminAccountManagerFilterMobile = () => (
  <StoryWrapper data={dataForAccountManagerFilter}>
    <ResourceContextProvider value="contacts">
      <ContactListMobile />
    </ResourceContextProvider>
  </StoryWrapper>
);

export const NonAdminAccountManagerFilter = () => (
  <DesktopStory
    authProvider={{
      canAccess: async ({ resource }) => resource !== "sales",
    }}
    data={dataForAccountManagerFilter}
  />
);
