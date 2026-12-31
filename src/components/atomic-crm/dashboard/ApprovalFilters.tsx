import { useQuery } from "@tanstack/react-query";
import { CircleCheck, Mail, Users } from "lucide-react";
import {
  ListContextProvider,
  useGetIdentity,
  useTranslate,
  type ListControllerResult,
} from "ra-core";

import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import {
  SideFilterGroup,
  SideFilterOption,
  SideSection,
} from "../layout/side-section";
import { fetchApprovalPreparers } from "../providers/supabase/approval-filters";
import { useApprovalFilters } from "./useApprovalFilters";
import { usePendingApprovalCount } from "./useApprovalQueue";

const useOtherPreparers = () => {
  const { identity } = useGetIdentity();
  const rejectExpiredSession = useRejectExpiredSession();
  const { data = [] } = useQuery({
    queryKey: ["approval-preparers"],
    queryFn: () => fetchApprovalPreparers().catch(rejectExpiredSession),
    enabled: isSupabaseBackend(),
    retry: false,
    meta: { persist: false },
  });
  return identity ? data.filter(({ id }) => id !== identity.id) : [];
};

export const ApprovalFilters = () => {
  const translate = useTranslate();
  const { identity } = useGetIdentity();
  const { filters, setFilters } = useApprovalFilters();
  const { data: pendingCount } = usePendingApprovalCount();
  const otherPreparers = useOtherPreparers();
  // The side section parts only read the filters of a list.
  const listContext = {
    filterValues: filters,
    setFilters,
  } as unknown as ListControllerResult;

  return (
    <ListContextProvider value={listContext}>
      <SideSection
        title={translate("crm.approvals.filters.title")}
        label={translate("crm.approvals.filters.label")}
      >
        <SideFilterGroup
          icon={CircleCheck}
          label={translate("crm.approvals.filters.decision")}
        >
          <SideFilterOption
            label={translate("crm.approvals.pending")}
            value={{ decision: "pending" }}
            count={pendingCount}
          />
          <SideFilterOption
            label={translate("crm.approvals.approved")}
            value={{ decision: "approved" }}
          />
          <SideFilterOption
            label={translate("crm.approvals.rejected")}
            value={{ decision: "rejected" }}
          />
        </SideFilterGroup>

        <SideFilterGroup
          icon={Users}
          label={translate("crm.approvals.filters.prepared_by")}
        >
          <SideFilterOption
            label={translate("crm.common.me")}
            value={{ prepared_by: identity?.id }}
          />
          {otherPreparers.map(({ id, name }) => (
            <SideFilterOption
              key={id}
              label={name}
              value={{ prepared_by: id }}
            />
          ))}
        </SideFilterGroup>

        <SideFilterGroup
          icon={Mail}
          label={translate("crm.approvals.filters.recipients")}
        >
          <SideFilterOption
            label={translate("crm.approvals.filters.shared")}
            value={{ shared: true }}
          />
          <SideFilterOption
            label={translate("crm.approvals.filters.multiple")}
            value={{ multiple: true }}
          />
        </SideFilterGroup>
      </SideSection>
    </ListContextProvider>
  );
};
