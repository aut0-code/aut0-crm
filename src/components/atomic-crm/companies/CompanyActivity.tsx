import { RecordTimeline } from "../activity/RecordTimeline";
import type { Company } from "../types";

export const CompanyActivity = ({ company }: { company: Company }) => (
  <RecordTimeline subject={{ kind: "company", record: company }} />
);
