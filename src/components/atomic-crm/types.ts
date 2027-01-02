import type { Identifier, RaRecord } from "ra-core";
import type { ComponentType } from "react";

import type {
  COMPANY_CREATED,
  CONTACT_CREATED,
  CONTACT_NOTE_CREATED,
  DEAL_CREATED,
  DEAL_NOTE_CREATED,
} from "./consts";

export type SignUpData = {
  email: string;
  password: string;
  first_name: string;
  last_name: string;
};

export type SalesFormData = {
  avatar?: string;
  email: string;
  secondary_emails?: string[];
  password?: string;
  first_name: string;
  last_name: string;
  administrator: boolean;
  disabled: boolean;
};

export type Sale = {
  first_name: string;
  last_name: string;
  administrator: boolean;
  avatar?: RAFile;
  disabled?: boolean;
  user_id: string;

  /**
   * This is a copy of the user's email, to make it easier to handle by react admin
   * DO NOT UPDATE this field directly, it should be updated by the backend
   */
  email: string;

  secondary_emails?: string[];

  /**
   * This is used by the fake rest provider to store the password
   * DO NOT USE this field in your code besides the fake rest provider
   * @deprecated
   */
  password?: string;
} & Pick<RaRecord, "id">;

export type CompanyType = "provider" | "rcm";

export type VendorArrangement = "not_known" | "in_house" | "outside_vendor";

export type VendorType =
  "law_firm" | "rcm_company" | "billing_company" | "other";

export type Company = {
  name: string;
  logo: RAFile;
  sector: string;
  size: 1 | 10 | 50 | 250 | 500;
  linkedin_url: string;
  website: string;
  phone_number: string;
  address: string;
  zipcode: string;
  city: string;
  state_abbr: string;
  sales_id?: Identifier;
  created_at: string;
  description: string;
  revenue: string;
  tax_identifier: string;
  country: string;
  context_links?: string[];
  nb_contacts?: number;
  nb_deals?: number;
  company_type?: CompanyType;
  vendor_arrangement?: VendorArrangement | null;
  vendor_name?: string | null;
  vendor_type?: VendorType | null;
  vendor_company_id?: Identifier | null;
  vendor_handles?: string | null;
  vendor_known?: string | null;
  vendor_source?: string | null;
  /** Set by the database when the vendor facts change, like `vendor_recorded_by`. */
  vendor_learned_on?: string | null;
  vendor_recorded_by?: Identifier | null;
} & Pick<RaRecord, "id">;

export type EmailAndType = {
  email: string;
  type: "Work" | "Home" | "Other";
};

export type PhoneNumberAndType = {
  number: string;
  type: "Work" | "Home" | "Other";
};

export type Contact = {
  first_name: string;
  last_name: string;
  title: string;
  company_id?: Identifier | null;
  email_jsonb: EmailAndType[];
  avatar?: Partial<RAFile>;
  linkedin_url?: string | null;
  first_seen: string;
  last_seen: string;
  has_newsletter: boolean;
  tags: number[];
  gender: string;
  sales_id?: Identifier | null;
  status: string;
  background: string;
  phone_jsonb: PhoneNumberAndType[];
  nb_tasks?: number;
  company_name?: string;
  /** Only on reads requested with `meta: { prospect: true }`. */
  prospect?: {
    channel_status: ProspectChannelStatus;
    outreach_channel: ProspectOutreachChannel | null;
  };
} & Pick<RaRecord, "id">;

export type ProspectChannelStatus = "blocked" | "direct" | "shared" | "none";

export type ProspectOutreachChannel = {
  kind: "email" | "phone";
  value: string;
};

export type ContactNote = {
  contact_id: Identifier;
  text: string;
  date: string;
  sales_id: Identifier;
  status: string;
  attachments?: AttachmentNote[];
} & Pick<RaRecord, "id">;

export type Deal = {
  name: string;
  company_id: Identifier;
  contact_ids: Identifier[];
  categories: string[];
  stage: string;
  description: string;
  amount: number | null;
  created_at: string;
  updated_at: string;
  archived_at?: string;
  expected_closing_date: string | null;
  sales_id: Identifier;
  index: number;
  signed_on?: string | null;
  signature_evidence?: string | null;
  lost_reason?: string | null;
  onboarded_on?: string | null;
  first_used_on?: string | null;
  fee_percent?: number | null;
  term_months?: number | null;
  cases_per_month?: number | null;
  win_rate_percent?: number | null;
  average_award?: number | null;
} & Pick<RaRecord, "id">;

export type DealNote = {
  deal_id: Identifier;
  text: string;
  date: string;
  sales_id: Identifier;
  attachments?: AttachmentNote[];

  // This is defined for compatibility with `ContactNote`
  status?: undefined;
} & Pick<RaRecord, "id">;

export type Tag = {
  id: number;
  name: string;
  color: string;
};

export type Task = {
  contact_id: Identifier;
  type: string;
  text: string;
  due_date?: string | null;
  done_date?: string | null;
  sales_id?: Identifier;
  created_at?: string;
} & Pick<RaRecord, "id">;

export type ActivityCompanyCreated = {
  type: typeof COMPANY_CREATED;
  company_id: Identifier;
  company: Company;
  sales_id: Identifier;
  date: string;
} & Pick<RaRecord, "id">;

export type ActivityContactCreated = {
  type: typeof CONTACT_CREATED;
  company_id: Identifier;
  sales_id?: Identifier | null;
  contact: Contact;
  date: string;
} & Pick<RaRecord, "id">;

export type ActivityContactNoteCreated = {
  type: typeof CONTACT_NOTE_CREATED;
  sales_id?: Identifier;
  contactNote: ContactNote;
  date: string;
} & Pick<RaRecord, "id">;

export type ActivityDealCreated = {
  type: typeof DEAL_CREATED;
  company_id: Identifier;
  sales_id?: Identifier;
  deal: Deal;
  date: string;
};

export type ActivityDealNoteCreated = {
  type: typeof DEAL_NOTE_CREATED;
  sales_id?: Identifier;
  dealNote: DealNote;
  date: string;
};

export type Activity = RaRecord &
  (
    | ActivityCompanyCreated
    | ActivityContactCreated
    | ActivityContactNoteCreated
    | ActivityDealCreated
    | ActivityDealNoteCreated
  );

export type ManualActivityChannel = "call" | "text" | "meeting";
export type CallActivityOutcome =
  "spoke" | "left_message" | "no_answer" | "wrong_number";
export type MeetingActivityOutcome =
  "went_well" | "no_decision" | "did_not_show";
export type ActivityOutcome = CallActivityOutcome | MeetingActivityOutcome;

export interface LogContactActivityInput {
  contact_id: Identifier;
  deal_id?: Identifier | null;
  channel: ManualActivityChannel;
  direction: "inbound" | "outbound";
  occurred_at: string;
  summary: string;
  outcome?: ActivityOutcome | null;
}

export interface LogContactActivityFollowUp {
  text: string;
  due_date: string;
  type?: string | null;
  /** Defaults to the person who logs the activity. */
  sales_id?: Identifier | null;
}

export interface LogContactActivityParams {
  /** One per form opening: a retry with the same key saves nothing twice. */
  requestKey: string;
  activity: LogContactActivityInput;
  followUp?: LogContactActivityFollowUp;
}

export interface LogContactActivityResult {
  event_id: Identifier;
  task_id: Identifier | null;
  replayed: boolean;
}

export interface CrmActivityEvent extends Required<LogContactActivityInput> {
  id: Identifier;
  actor_sales_id: Identifier | null;
}

export type CrmFileAgreementState = "none" | "draft" | "waiting" | "signed";

export interface CrmFile {
  id: Identifier;
  google_file_id: string;
  name: string;
  mime_type: string;
  web_view_link: string;
  owner_account_id: string;
  company_id: Identifier;
  deal_id: Identifier | null;
  contact_id: Identifier | null;
  agreement_state: CrmFileAgreementState;
  agreement_set_by_sales_id: Identifier | null;
  agreement_set_at: string | null;
  attached_by_sales_id: Identifier;
  attached_at: string;
}

export interface CrmCompanyDriveFolder {
  id: Identifier;
  company_id: Identifier;
  google_file_id: string;
  owner_account_id: string;
  status: "pending" | "created";
  web_view_link: string | null;
  created_by_sales_id: Identifier;
  created_at: string;
}

export type ContactTimelineGroup = "note" | "outreach" | "record";

export interface ContactTimelineFilter {
  contact_id: Identifier;
  entry_group?: ContactTimelineGroup;
  "entry_kind@neq"?: ContactTimelineEntry["entry_kind"];
}

export interface ContactTimelineEntry {
  id: string;
  contact_id: Identifier;
  occurred_at: string;
  entry_kind:
    | "note"
    | "email"
    | "call"
    | "text"
    | "meeting"
    | "draft"
    | "deal_added"
    | "contact_added";
  entry_group: ContactTimelineGroup;
  actor_kind: "person" | "agent" | null;
  actor_sales_id: Identifier | null;
  direction: "inbound" | "outbound" | null;
  summary: string | null;
  interest: "expressed" | "meeting_accepted" | null;
  outcome: ActivityOutcome | null;
  source_url: string | null;
  note_id: Identifier | null;
  draft_id: Identifier | null;
  deal_id: Identifier | null;
  event_id: Identifier | null;
  subject: string | null;
}

export interface CompanyTimelineFilter {
  company_id: Identifier;
  entry_group?: ContactTimelineGroup;
  "entry_kind@neq"?: CompanyTimelineEntry["entry_kind"];
  "entry_kind@not.in"?: string;
}

export interface CompanyTimelineEntry extends Omit<
  ContactTimelineEntry,
  "contact_id" | "entry_kind"
> {
  company_id: Identifier;
  contact_id: Identifier | null;
  entry_kind:
    | Exclude<ContactTimelineEntry["entry_kind"], "contact_added">
    | "deal_note"
    | "company_added";
  inbox_address: string | null;
}

export type TimelineEntryRecord = ContactTimelineEntry | CompanyTimelineEntry;

export interface RAFile {
  src: string;
  title: string;
  path?: string;
  rawFile: File;
  type?: string;
}

export type AttachmentNote = RAFile;

export interface LabeledValue {
  value: string;
  label: string;
}

export type DealStage = LabeledValue;

export interface NoteStatus extends LabeledValue {
  color: string;
}

export interface ContactGender {
  value: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
}

export type SearchResourceName =
  "companies" | "contacts" | "deals" | "tasks" | "contact_notes" | "deal_notes";

export type SearchResult = {
  resource: SearchResourceName;
  record_id: Identifier;
  title: string | null;
  subtitle: string | null;
  contact_id: Identifier | null;
  deal_id: Identifier | null;
  date: string | null;
  /** The searched fields, to show and highlight where the query matched. */
  content: string | null;
};
