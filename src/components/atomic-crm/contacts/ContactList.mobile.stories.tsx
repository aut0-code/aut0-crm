import type { Meta } from "@storybook/react-vite";
import { ResourceContextProvider } from "ra-core";

import { MobileNavigation } from "../layout/MobileNavigation";
import { ContactListMobile } from "./ContactList";

import { buildCompany, buildContact, StoryWrapper } from "@/test/StoryWrapper";

const meta = {
  title: "Atomic CRM/Contacts/Contact List",
  parameters: {
    layout: "fullscreen",
  },
  globals: {
    viewport: { value: "mobile1", isRotated: false },
  },
} satisfies Meta;

export default meta;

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

export const MobileEmpty = () => (
  <StoryWrapper>
    <ResourceContextProvider value="contacts">
      <ContactListMobile />
    </ResourceContextProvider>
  </StoryWrapper>
);

export const MobileSuccess = () => (
  <StoryWrapper data={{ contacts: successContacts }}>
    <ResourceContextProvider value="contacts">
      <ContactListMobile />
    </ResourceContextProvider>
  </StoryWrapper>
);

export const BOARD_NOW = new Date(2026, 11, 30, 12);

const BOARD_ROWS = [
  ["Lena Ortiz", "Summit Ortho", 30, "direct", "hot"],
  ["Priya Nair", "Clearpath RCM", 29, "direct", "hot"],
  ["Marcus Webb", "Harborview Anesthesia", 28, "direct", "hot"],
  ["Dana Ruiz", "Harborview Anesthesia", 22, "direct", "warm"],
  ["Owen Blake", "Lakeside Emergency Group", 21, "shared", "warm"],
  ["Aisha Coleman", "Northgate Imaging", 18, "blocked", "cold"],
] as const;

const boardCompanies = BOARD_ROWS.map(([, name], index) =>
  buildCompany({ id: index + 1, name }),
);

const boardContacts = BOARD_ROWS.map(
  ([name, , day, channel_status, status], index) => {
    const [first_name, last_name] = name.split(" ");
    return {
      ...buildContact({
        id: index + 1,
        first_name,
        last_name,
        company_id: index + 1,
        last_seen: new Date(2026, 11, day, 9).toISOString(),
        status,
      }),
      prospect: {
        channel_status,
        outreach_channel:
          channel_status === "blocked"
            ? null
            : { kind: "phone" as const, value: "+1 555 010 0100" },
      },
    };
  },
);

export const MobileProspects = () => (
  <StoryWrapper data={{ companies: boardCompanies, contacts: boardContacts }}>
    <ResourceContextProvider value="contacts">
      <ContactListMobile />
    </ResourceContextProvider>
  </StoryWrapper>
);

export const SIX_ROW_PAGE = 6;

const olderContacts = Array.from({ length: SIX_ROW_PAGE }, (_, index) => ({
  ...boardContacts[0],
  id: boardContacts.length + index + 1,
  first_name: "Older",
  last_name: `Contact ${index + 1}`,
  last_seen: new Date(2026, 10, 14 - index).toISOString(),
}));

export const MobileSixRowPage = () => (
  <StoryWrapper
    data={{
      companies: boardCompanies,
      contacts: [...boardContacts, ...olderContacts],
    }}
    initialEntries={[`/?perPage=${SIX_ROW_PAGE}`]}
  >
    <ResourceContextProvider value="contacts">
      <ContactListMobile />
      <MobileNavigation />
    </ResourceContextProvider>
  </StoryWrapper>
);

const sparseContact = (id: number, fields: object) => ({
  ...boardContacts[5],
  id,
  company_id: null,
  ...fields,
});

export const MobileSparseContacts = () => (
  <StoryWrapper
    data={{
      contacts: [
        sparseContact(1, { first_name: null, last_name: null, status: null }),
        sparseContact(2, { first_name: " ", last_name: "", status: "" }),
        sparseContact(3, { first_name: "Avery", status: "retired" }),
        sparseContact(4, { first_name: "Blake", status: "hot" }),
      ],
    }}
  >
    <ResourceContextProvider value="contacts">
      <ContactListMobile />
    </ResourceContextProvider>
  </StoryWrapper>
);

export const LONG_TEXT =
  "Wolfeschlegelsteinhausenbergerdorff-Featherstonehaugh Family Practice";

export const MobileLongText = () => (
  <StoryWrapper
    data={{
      companies: [buildCompany({ id: 1, name: LONG_TEXT })],
      contacts: [
        {
          ...boardContacts[4],
          company_id: 1,
          last_name: LONG_TEXT,
          status: "in-contract",
        },
      ],
    }}
    initialEntries={[
      `/?filter=${encodeURIComponent(JSON.stringify({ company_id: 1 }))}`,
    ]}
  >
    <ResourceContextProvider value="contacts">
      <ContactListMobile />
    </ResourceContextProvider>
  </StoryWrapper>
);

export const MobileNoMatch = () => (
  <StoryWrapper
    data={{ contacts: successContacts }}
    initialEntries={[
      `/?filter=${encodeURIComponent(JSON.stringify({ status: "hot" }))}`,
    ]}
  >
    <ResourceContextProvider value="contacts">
      <ContactListMobile />
    </ResourceContextProvider>
  </StoryWrapper>
);

export const MobileWithNameSearch = () => (
  <StoryWrapper
    data={{ contacts: successContacts }}
    initialEntries={[
      `/?filter=${encodeURIComponent(JSON.stringify({ q: "Lovelace" }))}`,
    ]}
  >
    <ResourceContextProvider value="contacts">
      <ContactListMobile />
    </ResourceContextProvider>
  </StoryWrapper>
);

export const MobileLoading = () => (
  <StoryWrapper
    dataProvider={{
      getList: async (resource) => {
        if (resource === "contacts") {
          await new Promise(() => {});
        }
        return { data: [], total: 0 };
      },
    }}
  >
    <ResourceContextProvider value="contacts">
      <ContactListMobile />
    </ResourceContextProvider>
  </StoryWrapper>
);

export const MobileError = () => (
  <StoryWrapper
    dataProvider={{
      getList: async (resource) => {
        if (resource === "contacts") {
          throw new Error("Error loading contacts");
        }
        return { data: [], total: 0 };
      },
    }}
  >
    <ResourceContextProvider value="contacts">
      <ContactListMobile />
    </ResourceContextProvider>
  </StoryWrapper>
);
