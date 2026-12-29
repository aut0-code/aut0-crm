# Google sign-in

Members can sign in to the dashboard with their aut0.io Google account. It is off until an operator completes the steps below.

## Who can sign in

The database checks every Google sign-in, in the same transaction that Supabase Auth uses to write it. It refuses the sign-in, and nothing is saved, unless all of these are true:

- Google verified the email, the address ends in `@aut0.io`, and the `hd` claim is `aut0.io`. A personal Google account that uses an aut0.io address has no `hd` claim, so it is refused.
- The address is the current CRM email of the active member it signs in. If that email changes, the old Google address stops working. Invite people first: Google sign-in never creates a member, not even the first administrator.
- The member is a person. Agent accounts cannot use Google.

Google is only another way into the existing account. The member keeps the same record, name, administrator setting and approver role, and any MCP access is set as before. Disabling a member blocks their next Google sign-in.

If an invited member's email was never confirmed, their first Google sign-in confirms it and removes the password from the invitation. They can set a new one with **Forgot password?**.

## Set it up

1. In the Google Cloud project of the aut0.io organization, open **Google Auth Platform** and set the audience to **Internal**.
2. Create an OAuth client of type **Web application**. Add this authorized redirect URI: `https://<project-ref>.supabase.co/auth/v1/callback`.
3. In the Supabase project, open **Authentication > Sign In / Providers > Google**. Enter the client ID and secret, leave **Skip nonce checks** off, and enable the provider. Leave **Allow manual linking** off.
4. In **Authentication > URL Configuration**, check that the site URL is `https://crm.aut0.io`, or add `https://crm.aut0.io/` to the redirect URLs.
5. Apply the database migrations before you show the button. `20261229100000_google_sign_in_gate.sql` holds the checks above.
6. Set `VITE_GOOGLE_SIGN_IN_DOMAIN=aut0.io` for the deployment and deploy again. This shows the button and tells Google which accounts to offer. It is public and is not a security check.

Then sign in once with an invited account, and once with an aut0.io account that has no invitation. The second must return to the login page with a refusal, and the member list must not change.

To turn Google sign-in off, disable the provider in Supabase and remove `VITE_GOOGLE_SIGN_IN_DOMAIN`.

## Try it locally

Use a separate OAuth client with the redirect URI `http://127.0.0.1:54321/auth/v1/callback`. Export `SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID` and `SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET` in your shell, set `enabled = true` under `[auth.external.google]` in `supabase/config.toml`, and start the stack with `VITE_GOOGLE_SIGN_IN_DOMAIN=aut0.io`. Never commit the credentials or the `enabled` change.
