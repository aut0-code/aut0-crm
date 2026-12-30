import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

export type Values = Record<string, unknown>;
type Keyed = Values & { key: string; sales: string };
type Channel = { kind: string; value: string; scope: string; type: string };
type ParityVendor = {
  name: string;
  type: string;
  handles?: string;
  what_we_know?: string;
  learned_how?: string;
  learned_on?: string;
  learned_by?: string;
  vendor_company?: string;
};
type ParityContact = Keyed & {
  company: string;
  channels: Channel[];
  tags?: string[];
  restricted?: boolean;
};
type ParityDeal = Keyed & {
  company: string;
  created_at: string;
  stage: string;
  estimate?: Values;
  contacts?: string[];
  notes?: (Values & { sales: string })[];
};
type Person = { first_name: string; last_name: string; email: string };

export type ParityData = {
  now: string;
  viewer: string;
  configuration: {
    companySectors: string[];
    dealCategories: string[];
    noteStatusLabels: Record<string, string>;
  };
  sales: (Person & {
    key: string;
    administrator?: boolean;
    crm_role?: string;
  })[];
  companies: (Keyed & {
    contact_total: number;
    size?: string;
    current_vendor?: ParityVendor;
  })[];
  contacts: ParityContact[];
  tasks: (Values & { contact: string; sales: string })[];
  deals: ParityDeal[];
  contact_notes: (Values & { contact: string; sales: string })[];
  activity_events: (Values & {
    contact: string;
    actor?: string;
    occurred_at: string;
  })[];
  drafts: unknown[];
  invitation: Person;
  filler: {
    companies: { name_pattern: string; company_type: string; count: number }[];
    contacts_in_listed_companies: Record<string, number>;
    contacts_in_filler_companies: number;
  };
  expected_totals: Values;
};

export type Account = Person & {
  key: string;
  id: string;
  administrator: boolean;
  app_metadata: Values;
  password: string | null;
};

/** One insert. A ref is "<table>/<key>" of an earlier row and becomes its id. */
export type Row = {
  table: string;
  key?: string;
  values: Values;
  refs?: Record<string, string | string[]>;
};

export type Columns = Record<string, string[]>;

export const RUN_ID = "design-parity";
/** Public on purpose: it only opens fictional accounts on a loopback stack. */
export const DESIGN_PARITY_PASSWORD = "design-parity";

const DATA_FILE = path.resolve(
  import.meta.dirname,
  "../../docs/design/crm-redesign/parity-data.json",
);

// For companies and contacts without a date in the file. The filler rule asks for
// a date before 2026-11-15, which also keeps them out of the activity images.
const UNDATED = "2026-11-01T09:00:00-05:00";
const NEWEST_FILLER_ACTIVITY = Date.parse("2026-11-14T09:00:00-05:00");
const HOUR = 3_600_000;

// Ids from src/components/atomic-crm/companies/sizes.ts.
const COMPANY_SIZES: Record<string, number> = {
  "10 to 49 employees": 50,
  "50 to 249 employees": 250,
};
const VENDOR_TYPES: Record<string, string> = {
  "Law firm": "law_firm",
  "RCM company": "rcm_company",
  "Billing company": "billing_company",
};
// A saved noteStatuses list replaces defaultNoteStatuses, so the colors are repeated here.
const NOTE_STATUS_COLORS: Record<string, string> = {
  cold: "#7dbde8",
  warm: "#e8cb7d",
  hot: "#e88b7d",
  "in-contract": "#a4e87d",
};
const TAG_COLOR = "#eddcd2";
// A won deal needs evidence, and the file has none.
const SIGNATURE_EVIDENCE = "Fictional signed agreement";
// Any image value stops the database from looking one up on the internet.
const NO_IMAGE = {};

export const readParityData = (): ParityData =>
  JSON.parse(readFileSync(DATA_FILE, "utf8"));

export const accountsOf = (data: ParityData): Account[] => [
  ...data.sales.map(({ administrator = false, crm_role, ...person }) => ({
    ...person,
    id: randomUUID(),
    administrator,
    app_metadata: {
      ...(crm_role && { crm_role }),
      ...(crm_role === "agent" && {
        actor_type: "agent",
        crm_agent_id: person.key,
        crm_scopes: ["crm:read", "crm:edit"],
      }),
    },
    password: DESIGN_PARITY_PASSWORD,
  })),
  {
    ...data.invitation,
    key: "invitation",
    id: randomUUID(),
    administrator: false,
    app_metadata: {},
    password: null,
  },
];

const toOptions = (labels: string[]) =>
  labels.map((label) => ({ value: label, label }));

export const configurationOf = ({ configuration }: ParityData) => ({
  companySectors: toOptions(configuration.companySectors),
  dealCategories: toOptions(configuration.dealCategories),
  noteStatuses: Object.entries(configuration.noteStatusLabels).map(
    ([value, label]) => ({ value, label, color: NOTE_STATUS_COLORS[value] }),
  ),
});

const vendorValues = (vendor: ParityVendor): Values =>
  vendor.type === "In house"
    ? { vendor_arrangement: "in_house" }
    : {
        vendor_arrangement: "outside_vendor",
        vendor_name: vendor.name,
        vendor_type: VENDOR_TYPES[vendor.type],
        vendor_handles: vendor.handles,
        vendor_known: vendor.what_we_know,
        vendor_source: vendor.learned_how,
        vendor_learned_on: vendor.learned_on,
      };

const vendorCompaniesFirst = (companies: ParityData["companies"]) => [
  ...companies.filter(({ current_vendor }) => !current_vendor),
  ...companies.filter(({ current_vendor }) => current_vendor),
];

const companyRows = ({ companies }: ParityData): Row[] =>
  vendorCompaniesFirst(companies).map(
    ({ key, sales, contact_total: _, size, current_vendor, ...values }) => ({
      table: "companies",
      key,
      values: {
        created_at: UNDATED,
        logo: NO_IMAGE,
        ...values,
        ...(size && { size: COMPANY_SIZES[size] }),
        ...(current_vendor && vendorValues(current_vendor)),
      },
      refs: {
        sales_id: `sales/${sales}`,
        ...(current_vendor?.vendor_company && {
          vendor_company_id: `companies/${current_vendor.vendor_company}`,
        }),
        ...(current_vendor?.learned_by && {
          vendor_recorded_by: `sales/${current_vendor.learned_by}`,
        }),
      },
    }),
  );

const directChannels = (channels: Channel[], kind: string, field: string) =>
  channels
    .filter((channel) => channel.scope === "direct" && channel.kind === kind)
    .map(({ value, type }) => ({ [field]: value, type }));

const contactRows = ({ contacts }: ParityData): Row[] =>
  contacts.map(
    ({
      key,
      company,
      sales,
      channels,
      tags = [],
      restricted: _,
      ...values
    }) => ({
      table: "contacts",
      key,
      values: {
        first_seen: UNDATED,
        avatar: NO_IMAGE,
        ...values,
        email_jsonb: directChannels(channels, "email", "email"),
        phone_jsonb: directChannels(channels, "phone", "number"),
      },
      refs: {
        company_id: `companies/${company}`,
        sales_id: `sales/${sales}`,
        tags: tags.map((tag) => `tags/${tag}`),
      },
    }),
  );

const tagRows = ({ contacts }: ParityData): Row[] =>
  [...new Set(contacts.flatMap(({ tags = [] }) => tags))].map((name) => ({
    table: "tags",
    key: name,
    values: { name, color: TAG_COLOR },
  }));

// Several contacts list the same office address, but the office owns it once.
const sharedChannelRows = ({ contacts }: ParityData): Row[] => {
  const shared = contacts.flatMap(({ company, channels }) =>
    channels
      .filter(({ scope }) => scope === "shared")
      .map(({ kind, value, type }): [string, Row] => [
        `${company}/${kind}/${value}`,
        {
          table: "contact_channels",
          values: { kind, value, type },
          refs: { company_id: `companies/${company}` },
        },
      ]),
  );
  return [...new Map(shared).values()];
};

const restrictionRows = ({ contacts }: ParityData): Row[] =>
  contacts
    .filter(({ restricted }) => restricted)
    .map(({ key, last_seen }) => ({
      table: "contact_restrictions",
      values: {
        source: "manual",
        reason_code: "requested",
        restricted_at: last_seen,
      },
      refs: { contact_id: `contacts/${key}` },
    }));

const dealRows = ({ deals }: ParityData): Row[] =>
  deals.flatMap(
    ({
      key,
      company,
      sales,
      estimate,
      contacts = [],
      notes = [],
      ...values
    }) => [
      {
        table: "deals",
        key,
        values: {
          updated_at: values.created_at,
          ...(values.stage === "won" && {
            signature_evidence: SIGNATURE_EVIDENCE,
          }),
          ...values,
          ...estimate,
        },
        refs: {
          company_id: `companies/${company}`,
          sales_id: `sales/${sales}`,
          contact_ids: contacts.map((contact) => `contacts/${contact}`),
        },
      },
      ...notes.map(({ sales: author, ...note }) => ({
        table: "deal_notes",
        values: note,
        refs: { deal_id: `deals/${key}`, sales_id: `sales/${author}` },
      })),
    ],
  );

const contactChildRows = (
  table: string,
  items: (Values & { contact: string; sales: string })[],
): Row[] =>
  items.map(({ contact, sales, ...values }) => ({
    table,
    values,
    refs: { contact_id: `contacts/${contact}`, sales_id: `sales/${sales}` },
  }));

const activityRows = (
  { activity_events }: ParityData,
  accounts: Account[],
): Row[] =>
  activity_events.map(({ contact, actor, ...values }, index) => ({
    table: "crm_activity_events",
    values: {
      source: "design_parity",
      source_event_id: `activity-${index + 1}`,
      recorded_at: values.occurred_at,
      actor_type: actor ? "human" : "system",
      actor_id: accounts.find(({ key }) => key === actor)?.id ?? "system",
      ...values,
    },
    refs: {
      contact_id: `contacts/${contact}`,
      ...(actor && { actor_sales_id: `sales/${actor}` }),
    },
  }));

const fillerRows = ({ filler }: ParityData): Row[] => {
  const companies = filler.companies.flatMap(
    ({ name_pattern, count, company_type }) =>
      Array.from({ length: count }, (_, index) => {
        const name = name_pattern.replace(
          /\{.*\}/,
          String(index + 1).padStart(2, "0"),
        );
        return {
          table: "companies",
          key: name,
          values: { name, company_type, created_at: UNDATED, logo: NO_IMAGE },
        };
      }),
  );
  const employers = [
    ...Object.entries(filler.contacts_in_listed_companies).flatMap(
      ([company, count]) => Array<string>(count).fill(company),
    ),
    ...Array.from(
      { length: filler.contacts_in_filler_companies },
      (_, index) => companies[index % companies.length].key,
    ),
  ];
  const contacts = employers.map((company, index) => ({
    table: "contacts",
    values: {
      first_name: "Test",
      last_name: `Contact ${String(index + 1).padStart(3, "0")}`,
      status: "cold",
      first_seen: UNDATED,
      last_seen: new Date(NEWEST_FILLER_ACTIVITY - index * HOUR).toISOString(),
    },
    refs: { company_id: `companies/${company}`, tags: [] },
  }));
  return [...companies, ...contacts];
};

export const rowsOf = (data: ParityData, accounts: Account[]): Row[] => [
  ...tagRows(data),
  ...companyRows(data),
  ...contactRows(data),
  ...fillerRows(data),
  ...sharedChannelRows(data),
  ...restrictionRows(data),
  ...dealRows(data),
  ...contactChildRows("contact_notes", data.contact_notes),
  ...contactChildRows("tasks", data.tasks),
  ...activityRows(data, accounts),
];

export const splitByColumn = (rows: Row[], columns: Columns) => {
  const hasColumn = (table: string, name: string) =>
    columns[table].includes(name);
  const skipped = rows.flatMap(({ table, values }) =>
    Object.keys(values)
      .filter((name) => !hasColumn(table, name))
      .map((name) => `${table}.${name}`),
  );
  const loaded = rows.map(({ table, values, ...row }) => ({
    ...row,
    table,
    values: {
      ...Object.fromEntries(
        Object.entries(values).filter(([name]) => hasColumn(table, name)),
      ),
      ...(hasColumn(table, "fixture_run_id") && { fixture_run_id: RUN_ID }),
    },
  }));
  return { loaded, skipped: [...new Set(skipped)].sort() };
};
