-- TRUNCATE bypasses RLS and the row-level crm_audit_* triggers, so no API role
-- may use it on an audited table.
revoke truncate on table
    public.companies,
    public.contacts,
    public.contact_notes,
    public.deals,
    public.deal_notes,
    public.tasks,
    public.tags,
    public.sales,
    public.configuration
from authenticated, service_role;
