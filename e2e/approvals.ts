import type { Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { adminSupabase, expect } from "./fixtures";

export const PASSWORD = "synthetic-password";

export interface Member {
  id: number;
  email: string;
  client: SupabaseClient;
}

export const unwrap = <T>({ data, error }: { data: T; error: unknown }) => {
  if (error) throw error;
  return data as NonNullable<T>;
};

export const createMember = async (
  runId: string,
  email: string,
  name: string,
  app_metadata?: { crm_role?: string; actor_type?: string },
): Promise<Member> => {
  const [first_name, last_name] = name.split(" ");
  const id = crypto.randomUUID();
  unwrap(await adminSupabase.from("user_invitations").insert({ user_id: id }));
  const { error } = await adminSupabase.auth.admin.createUser({
    id,
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { first_name, last_name },
    app_metadata,
  });
  if (error) throw error;
  const sale = unwrap(
    await adminSupabase
      .from("sales")
      .update({ fixture_run_id: runId })
      .eq("user_id", id)
      .select("id")
      .single(),
  );
  const client = createClient(
    process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54341",
    process.env.VITE_SB_PUBLISHABLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  const signIn = await client.auth.signInWithPassword({
    email,
    password: PASSWORD,
  });
  if (signIn.error) throw signIn.error;
  return { id: sale.id, email, client };
};

export const openQueue = async (page: Page, member: Member) => {
  await page.goto("/#/approvals");
  await page.getByLabel("Email").fill(member.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Approvals" })).toBeVisible();
};

/** The side menu has a group named Recipients too, outside the main area. */
export const section = (page: Page, name: string) =>
  page.getByRole("main").getByRole("region", { name, exact: true });
