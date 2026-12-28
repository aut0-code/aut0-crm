import { createClient } from "@supabase/supabase-js";
import { expect, test } from "./fixtures";

const SUPABASE_URL = process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54341";

test.describe("merge_contacts function", () => {
  test.skip(({ isMobile }) => isMobile, "no UI involved");

  test("keeps the company memberships of the deleted contact", async ({
    createSales,
    createCompany,
    createContact,
  }) => {
    const sales = await createSales({
      first_name: "John",
      last_name: "Doe",
      email: "john@example.com",
      password: "password",
    });
    const shared = await createCompany({ name: "Shared", salesId: sales.id });
    const loserOnly = await createCompany({ name: "Other", salesId: sales.id });
    const winner = await createContact({
      first_name: "Ada",
      last_name: "Winner",
      sales_id: sales.id,
    });
    const loser = await createContact({
      first_name: "Ada",
      last_name: "Loser",
      sales_id: sales.id,
      notes: [{ text: "Met at the clinic" }],
    });
    const supabase = createClient(
      SUPABASE_URL,
      process.env.VITE_SB_PUBLISHABLE_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } },
    );
    const signIn = await supabase.auth.signInWithPassword({
      email: "john@example.com",
      password: "password",
    });
    expect(signIn.error).toBeNull();
    const seed = await supabase.from("contact_company_memberships").insert([
      { contact_id: winner.id, company_id: shared.id, role: "doctor" },
      { contact_id: loser.id, company_id: shared.id, role: "partner" },
      { contact_id: loser.id, company_id: loserOnly.id, role: "partner" },
    ]);
    expect(seed.error).toBeNull();

    const merge = await supabase.functions.invoke("merge_contacts", {
      method: "POST",
      body: { loserId: loser.id, winnerId: winner.id },
    });

    expect(merge.error).toBeNull();
    const memberships = await supabase
      .from("contact_company_memberships")
      .select("contact_id, company_id, role")
      .order("role");
    expect(memberships.data).toEqual([
      { contact_id: winner.id, company_id: shared.id, role: "doctor" },
      { contact_id: winner.id, company_id: loserOnly.id, role: "partner" },
    ]);
    const notes = await supabase.from("contact_notes").select("contact_id");
    expect(notes.data).toEqual([{ contact_id: winner.id }]);
    const contacts = await supabase.from("contacts").select("id");
    expect(contacts.data).toEqual([{ id: winner.id }]);
  });

  for (const { actorType, appMetadata } of [
    { actorType: "agent", appMetadata: { actor_type: "agent" } },
    { actorType: "human", appMetadata: {} },
  ]) {
    test(`attributes every merge write to the ${actorType} caller`, async ({
      createSales,
      createContact,
    }) => {
      const sales = await createSales({
        first_name: "Merge",
        last_name: "Caller",
        email: "merge-caller@example.com",
        password: "password",
      });
      const admin = createClient(SUPABASE_URL, process.env.SERVICE_ROLE_KEY!, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
      const stamp = await admin.auth.admin.updateUserById(sales.user_id, {
        app_metadata: appMetadata,
      });
      expect(stamp.error).toBeNull();
      const winner = await createContact({
        first_name: "Ada",
        last_name: "Winner",
        sales_id: sales.id,
      });
      const loser = await createContact({
        first_name: "Ada",
        last_name: "Loser",
        sales_id: sales.id,
        notes: [{ text: "Met at the clinic" }],
      });
      const supabase = createClient(
        SUPABASE_URL,
        process.env.VITE_SB_PUBLISHABLE_KEY!,
        { auth: { autoRefreshToken: false, persistSession: false } },
      );
      const signIn = await supabase.auth.signInWithPassword({
        email: "merge-caller@example.com",
        password: "password",
      });
      expect(signIn.error).toBeNull();

      const merge = await supabase.functions.invoke("merge_contacts", {
        method: "POST",
        body: { loserId: loser.id, winnerId: winner.id },
      });

      expect(merge.error).toBeNull();
      const deletion = await supabase
        .from("crm_audit_events")
        .select("correlation_id")
        .eq("entity_type", "contacts")
        .eq("entity_id", loser.id)
        .eq("operation", "delete")
        .single();
      expect(deletion.error).toBeNull();
      const events = await supabase
        .from("crm_audit_events")
        .select("entity_type, operation, actor_type, actor_user_id")
        .eq("correlation_id", deletion.data!.correlation_id)
        .order("id");
      const actor = { actor_type: actorType, actor_user_id: sales.user_id };
      expect(events.data).toEqual([
        { entity_type: "contact_notes", operation: "update", ...actor },
        { entity_type: "contacts", operation: "update", ...actor },
        { entity_type: "contacts", operation: "delete", ...actor },
      ]);
    });
  }
});
