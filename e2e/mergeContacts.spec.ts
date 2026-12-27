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
});
