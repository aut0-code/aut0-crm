# Brand shell

## Source paths

- `src/App.tsx`
- `src/components/atomic-crm/root/defaultConfiguration.ts`
- `src/components/atomic-crm/root/logos/**`
- `src/components/atomic-crm/layout/Header.tsx`
- `src/components/atomic-crm/layout/Layout.tsx`
- `src/components/atomic-crm/layout/MobileHeader.tsx`
- `src/components/atomic-crm/layout/MobileNavigation.tsx`
- `src/components/atomic-crm/layout/MorePage.tsx`
- `src/components/atomic-crm/layout/PersonCard.tsx`
- `src/components/atomic-crm/layout/Sidebar.tsx`
- `src/components/atomic-crm/layout/Topbar.tsx`
- `src/components/admin/user-menu.tsx`
- `src/components/atomic-crm/dashboard/MobileDashboard.tsx`
- `src/components/atomic-crm/companies/CompanyListMobile.tsx`, `CompanyShow.tsx`
- `src/components/atomic-crm/login/**`
- `index.html`, `public/manifest.json`
- `e2e/brand-shell.spec.ts`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section, serving the production build. The telemetry beacon only exists in a production build, so a dev server cannot prove step 5.

1. Start recording browser requests, then open `http://127.0.0.1:5175/`. The sign-up screen and the browser tab read `aut0 CRM`. Sign up a synthetic operator with a unique address at example.invalid. The setup steps show `Install aut0 CRM`.
2. Create the company Brand Shell Practice with no website and the contact Avery Test with no email address, then add one note to Avery. An email address or a website makes the avatars look up a remote image, which is outside this journey.
3. The app uses hash routes. Open `http://127.0.0.1:5175/#/` and `http://127.0.0.1:5175/#/contacts/<id>/show` at 1280×800 and 390×844. On desktop the navy sidebar shows the white aut0 logo with `CRM`, in light and dark themes. On mobile the navy app bar on `/#/` shows only the white aut0 logo and the search button, in light and dark themes. On the contact page it has no logo: it shows the back arrow (`Back to contacts`), the title `Contact` and **More contact actions**. The browser tab reads `aut0 CRM`. No `Atomic CRM` text is visible on any screen.
4. Tab through the header and the navigation at both sizes. Focus stays visible, and Today, Contacts and search still open. On desktop the person card also opens the user menu. On mobile there is no user menu. The tab bar has Today, Approvals with the count of waiting drafts when there are any, a create button, Contacts and More. They open `/#/`, `/#/approvals`, `/#/contacts` and `/#/more`, and the open tab is blue and bolder. More lists Follow-ups, Companies, Deals, Profile, Settings, Sign out and Google connections. Companies reads `1 provider, 0 RCM companies`. The first five open `/#/tasks`, `/#/companies`, `/#/deals`, `/#/profile` and `/#/settings`, Google connections opens `/#/settings/google`, and the More tab stays current on each. The company list shows Brand Shell Practice with its type `Provider`. Open it, then press the back arrow: the list is back. With the sample data of the design parity journey, the list loads more companies as it scrolls, the filter button opens a sheet with the search, the type switch changes the rows, and the back arrow returns to the same place with the same type. The create button offers Contact, Note and Task, and each opens its form.
5. List the origins of the recorded requests. The only host is 127.0.0.1.
6. Log out from the user menu on desktop, and with **Sign out** on the More page on mobile. The login screen shows the aut0 logo, with the accessible name `aut0 CRM`, at both sizes, with no `Atomic CRM` text.
7. At 1280×800, sign in again as the operator, who is an administrator. Open Approvals, Contacts, Companies, Deals and Today from the sidebar. The address is `/#/approvals`, `/#/contacts`, `/#/companies`, `/#/deals` and `/#/`, and the open section has the highlighted row. Open Avery Test: Contacts stays highlighted. Scroll the page: the sidebar stays in place.
8. The person card at the bottom of the sidebar shows the operator's full name and `Administrator`. Click it: the menu opens above the card with Profile, Users, Settings, Google connections, Import data, Changelog and Log out, in that order. Open each of the first six, then log out.
9. Add an ordinary member straight in the lane database, because the app's invitation screen sends mail. On a shifted lane slot, export `VITE_SUPABASE_URL` with that lane's API first.

   ```sh
   node --env-file=.env.e2e --input-type=module <<'MEMBER'
   import { createClient } from "@supabase/supabase-js";
   const { VITE_SUPABASE_URL: url, SERVICE_ROLE_KEY: key } = process.env;
   if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
   const db = createClient(url, key, { auth: { persistSession: false } });
   const id = crypto.randomUUID();
   const email = `member-${id.slice(0, 8)}@example.invalid`;
   const password = "synthetic-password";
   const invitation = await db.from("user_invitations").insert({ user_id: id });
   if (invitation.error) throw invitation.error;
   const user = await db.auth.admin.createUser({ id, email, password, email_confirm: true, user_metadata: { first_name: "Morgan", last_name: "Member" } });
   if (user.error) throw user.error;
   const sale = await db.from("sales").select("email, administrator").eq("user_id", id).single();
   if (sale.error) throw sale.error;
   console.log({ ...sale.data, password });
   MEMBER
   ```

   The command prints `administrator: false`. Sign in as that member at 1280×800. The person card shows `Morgan Member` and `Member`. Its menu has Profile, Google connections, Import data, Changelog and Log out, with no Users and no Settings.

## Teardown and evidence

Keep sanitized desktop and mobile screenshots of each screen, the origin list and the tested commit. Discard the lane. The Playwright fixtures reset data, so run `e2e/brand-shell.spec.ts` in a separate test instance from the observation session.
