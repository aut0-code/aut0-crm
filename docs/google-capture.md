# Google capture

How to run, connect, disable and revoke the capture of sales emails and meetings from the designated Google accounts.

**Connections, capture and the schedule are all off by default.** Each has its own switch, and the owner approves each one before it goes live:

- `GOOGLE_CONNECT_MODE=live` lets people connect, check and disconnect real Google accounts.
- `GOOGLE_SYNC_MODE=live` lets `google-sync` read the connected accounts when it is called.
- The [schedule](#run-capture-on-a-schedule) calls `google-sync` every five minutes.

Replace every `<placeholder>`. Never commit a real account, client ID, secret or token, or put one in a ticket or log.

## Who can run it

`POST /functions/v1/google-sync` with no body, `{}` or `{"action":"run"}`. The server chooses the accounts, labels, calendar and limits. A caller who sends any of them is refused.

The function checks the mode first, then the caller, then the body:

| Situation                                                              | Answer                                                     |
| ---------------------------------------------------------------------- | ---------------------------------------------------------- |
| `GOOGLE_SYNC_MODE` is unset or blank                                   | 404 `sync_disabled`, before any sign-in or database work   |
| `GOOGLE_SYNC_MODE` is anything but `replay` or `live`                  | 503 `config_invalid`                                       |
| The caller is not signed in and sends no schedule secret               | 401                                                        |
| The schedule secret is wrong, or the function has none of at least 32 bytes | 401 `schedule_refused`                                |
| The schedule secret is right, but the mode is `replay`                 | 403 `schedule_live_only`                                   |
| `replay`: an agent, or a teammate or administrator who is not an approver | 403 `approval_forbidden`                                |
| `live`: an agent                                                       | 403 `human_required`                                       |
| The body holds anything else                                           | 400 `invalid_input`                                        |
| The accounts, labels, calendar or OAuth client are missing or invalid  | 503 `config_invalid`                                       |

Supabase's own token check can refuse a call without a valid token with a 401 before the function runs, also while sync is disabled.

An approver is a person whose account has `"crm_role": "approver"` in `app_metadata`. An administrator is not an approver automatically.

In `live` mode, a signed-in person's call captures only the connected accounts that they own. The [schedule](#run-capture-on-a-schedule) is not a person: it sends the schedule secret in the header `x-google-sync-secret`, and captures every connected account.

## Settings

These are server settings of the Edge Functions. Keep real values in private runtime configuration only.

| Setting                        | Used by       | Value                                                                       |
| ------------------------------ | ------------- | --------------------------------------------------------------------------- |
| `GOOGLE_SYNC_MODE`             | sync          | Unset (disabled), `replay` or `live`                                        |
| `GOOGLE_SYNC_SCHEDULE_SECRET`  | sync          | `<schedule-secret>`, at least 32 bytes. Only the schedule uses it           |
| `GOOGLE_DESIGNATED_ACCOUNTS`   | sync, consent | `<designated-account>`, comma-separated. One invalid entry refuses them all |
| `GOOGLE_ALLOWED_DOMAINS`       | sync, consent | `<domain>`, comma-separated. People may connect their own address there     |
| `GOOGLE_SYNC_GMAIL_LABEL_IDS`  | sync          | `<gmail-label-id>`, comma-separated, at least one                           |
| `GOOGLE_SYNC_GMAIL_QUERY`      | sync          | Optional `<gmail-search>` that narrows the labels. Must be unset in `live` mode |
| `GOOGLE_SYNC_CALENDAR_ID`      | sync          | `<calendar-id>`. Must be `primary` in `live` mode                           |
| `GOOGLE_CONNECT_MODE`          | consent       | Unset (the function sends Google no request, but a browser [can still open the consent page](#turn-live-connections-off)), `live`, or `test` for simulated consent with synthetic accounts on loopback |
| `GOOGLE_ALLOWED_REDIRECT_URIS` | consent       | The app root, `<origin>/`, comma-separated, matched exactly. In `live` mode each must use HTTPS, must not be a loopback address and must not contain `#` |
| `GOOGLE_OAUTH_CLIENT_ID`       | sync, consent | `<google-oauth-client-id>`                                                  |
| `GOOGLE_OAUTH_CLIENT_SECRET`   | sync, consent | `<client-secret>`. Required in either `live` mode, unused otherwise |
| `GOOGLE_OAUTH_AUTH_URL`        | consent       | `<google-authorization-url>`. In `live` mode Google's own, `https://accounts.google.com/o/oauth2/v2/auth` |

## Run a replay

A replay feeds synthetic pages through the real invocation, cursors and capture code. The test suite does this on a throwaway in-process Postgres. It needs no Docker, network or credentials. Use Node 24 and the committed lockfile:

```sh
npm ci
git rev-parse HEAD
npx vitest run --config vitest.config.ts --project functions --maxWorkers=2 supabase/functions/google-sync/index.test.ts
```

Each account has one report for Gmail and one for the calendar:

| `outcome`    | Meaning                                                                                             |
| ------------ | --------------------------------------------------------------------------------------------------- |
| `completed`  | Everything up to the new checkpoint is captured                                                     |
| `paused`     | The run reached its limit of 10 pages or 90 seconds. The next run continues from there              |
| `skipped`    | Another run holds the lease, or the wait after a failure is not over                                |
| `failed`     | `errorCode` says why. The next attempt waits between 1 second and 1 hour                            |
| `lease_lost` | Another run took over. This one stopped writing                                                     |

- An ambiguous email goes to match review, and the run continues.
- An ambiguous meeting also goes to match review. It waits there as one item, which a later move updates and a cancellation removes. The rest of its page is captured, and the calendar reports `completed` and moves to its next checkpoint.

### A replay is not a live pass

In replay mode every JSON answer, and every log line of a run, carries `"mode": "replay"` and `"isLive": false`. `completed` in a replay means that synthetic pages were captured. It says nothing about Google.

- Record it as a replay, with the revision and the command. Never call it a live pass, a live sync or proof that Google access works.
- Calling the deployed function in `replay` mode is not live either. It has no provider, so a connected account reports `failed` with `provider_unavailable`. The call still updates the sync status of each account.
- A live pass needs `GOOGLE_SYNC_MODE=live`, an approved connection and a separate check of the captured records.

## Set up live connections

The owner approves each `<designated-account>` and each `<domain>` first. Then an operator does this once:

1. In `<google-cloud-project>`, which must belong to the single Google Workspace organization, set the audience of the OAuth app to **Internal**. Only people in that organization can then give consent, and Google asks for no public verification, also for restricted scopes such as reading Gmail.
2. Enable the Gmail API, and the Google Calendar API and Google Drive API if their capabilities are used. Add the scopes from the table below that you will use, and no others.
3. Create an OAuth client of type *Web application* with `<origin>/` as its only redirect URI. It must use HTTPS, must not be a loopback address and must not contain `#`. The app root finishes every connection that was started in Settings.
4. Set the client secret, then the other consent settings. Never put the secret in a file, ticket or log:

    ```sh
    npx supabase secrets set GOOGLE_OAUTH_CLIENT_SECRET=<client-secret> --project-ref <project-ref>
    npx supabase secrets set \
      GOOGLE_OAUTH_CLIENT_ID=<google-oauth-client-id> \
      GOOGLE_OAUTH_AUTH_URL=<google-authorization-url> \
      GOOGLE_ALLOWED_REDIRECT_URIS=<origin>/ \
      GOOGLE_DESIGNATED_ACCOUNTS=<designated-account> \
      --project-ref <project-ref>
    ```

5. Turn live connections on:

    ```sh
    npx supabase secrets set GOOGLE_CONNECT_MODE=live --project-ref <project-ref>
    ```

6. List the connections. The answer must be 200. A 503 `config_invalid` means that the client secret is missing, or that a redirect URI, the authorization URL or another setting breaks a rule in [Settings](#settings).

Send every request below as `POST https://<project-ref>.supabase.co/functions/v1/google-connect` with the header `Authorization: Bearer <access-token>`. A `GET` lists the connections. While any consent setting is invalid, every request except disconnect is refused with 503 `config_invalid`, also the `GET`.

An approver connects a `<designated-account>`. Everybody can connect their own address in an allowed `<domain>`. Agents can do neither, and cannot list connections (403 `human_required`).

### Capabilities and scopes

Each capability is one Google scope. Ask only for what the account needs now, and add more later.

| Capability | Scope | Requested by default |
| --- | --- | --- |
| `read_mail` | `https://www.googleapis.com/auth/gmail.readonly` | Yes |
| `read_calendar` | `https://www.googleapis.com/auth/calendar.readonly` | Yes |
| `send_mail` | `https://www.googleapis.com/auth/gmail.send` | No |
| `write_calendar` | `https://www.googleapis.com/auth/calendar.events` | No |
| `files` | `https://www.googleapis.com/auth/drive.file` | No |

Granting a capability does not turn on a feature that uses it. Capture reads an account only while `GOOGLE_SYNC_MODE` is `live`.

## Connect an account

An approver connects a designated account with **Connect** under *Google connections* in Settings. That asks for the two default capabilities and finishes by itself: continue at step 4.

**Not available yet:** Settings cannot ask for other capabilities or connect an account that is not designated. Send the requests yourself for those:

1. Start the connection. Leave `capabilities` out for the two defaults:

    ```json
    { "action": "start", "accountEmail": "<account>", "redirectUri": "<origin>/", "capabilities": ["read_mail", "read_calendar"] }
    ```

2. Open the returned `authorizationUrl` within 10 minutes, sign in as `<account>` and check that Google asks only for the requested access. Otherwise, cancel.
3. Google returns the browser to `<origin>/?code=<code>&state=<state>`. No page finishes a connection that you started yourself, and the app removes both values from the address. Before step 2, open the network panel of the browser in that tab and keep its log, then copy the values from the request to `<origin>/`. Send them once, as the same person, and never store or share them:

    ```json
    { "action": "callback", "state": "<state>", "code": "<code>" }
    ```

4. List the connections. The account must show `connected` with the requested scopes.
5. Check that the access works. This needs `read_mail`. It reads only the mailbox profile and returns no mail:

    ```json
    { "action": "verify_read", "accountEmail": "<account>" }
    ```

To add access later, repeat these steps and name only the new capability, such as `"capabilities": ["send_mail"]`. Google keeps the earlier access and adds the new one. If the person declines, the earlier access stays as it was.

The CRM stores the account that Google says signed in, and only if it is the one you asked for. It renews access by itself when fewer than five minutes remain.

### When a connection is refused

A refused callback connects nothing new. If Google had already issued a grant, the CRM asks Google to revoke it but does not report the result, so check the account's third-party connections. Google then ends all access that this person gave the app, so these cases differ:

- **Somebody signed in with the requested account, and their Google identity already has a working connection that they own in the CRM.** The CRM does not ask for the revocation, and the connection stays as it was. It also does not ask when it cannot tell who owns the connection: the lookup failed, or an older connection has no recorded owner.
- **Somebody signed in with the requested account, but another person owns the working connection of that Google identity.** The CRM asks for the revocation, and that can end the other person's access at Google too. For example, two people connect a shared address at the same time: the first to finish is connected, and the other gets 409 `account_owned_elsewhere`. The list can still show the first connection as `connected`, so check it as described below.
- **Somebody signed in with another account.** The CRM always asks for the revocation. If that other account was connected, it changes to `reconnect_needed` once Google confirms and the CRM has saved the change. Connect it again. If it still shows `connected`, check it as described below.

**After a revocation, the CRM can still show `connected`.** That lasts until it next uses the access and Google refuses. The person who owns the connection checks it:

1. Send `verify_read`, as in step 5 of [Connect an account](#connect-an-account). 200 means that the access still works.
2. After 409 `reconnect_required`, connect the account again.
3. After 403 `capability_missing`, the connection has no `read_mail` and cannot be checked this way. Disconnect it, then connect it again with the capabilities it needs.

**After `provider_error`, a grant can remain at Google.** If Google issues the tokens but the CRM then cannot read who signed in, it drops them and does not ask for a revocation. The CRM never learned which account signed in, so check it yourself:

1. Sign in to Google as the account that gave consent and open [third-party connections](https://myaccount.google.com/connections).
2. If `<google-oauth-app-name>` is listed and the CRM does not show that account as `connected`, remove it. If the account is `connected`, leave it: removing it ends that access too.

Fix the cause and start again from step 1 of [Connect an account](#connect-an-account):

| Code | Cause and recovery |
| --- | --- |
| `redirect_uri_not_allowed` | `redirectUri` does not exactly match an entry in `GOOGLE_ALLOWED_REDIRECT_URIS` |
| `state_expired`, `state_replayed`, `invalid_state` | The request is too old, already used, unknown, or cancelled by a disconnect |
| `state_actor_mismatch` | Another person started it |
| `approval_forbidden` | The account is designated, and the caller is neither an approver nor the owner of that address in an allowed domain. Agents are always refused |
| `account_mismatch`, `account_not_designated` | Somebody signed in with another account, or the account is not designated and is not the caller's own address in an allowed domain |
| `unverified_identity` | Google has not verified the address of the account |
| `account_owned_elsewhere` | Another person connected this account. They, an approver or an administrator must disconnect it first. If you had already given consent at Google, that person must also check their connection as described above |
| `scope_excessive`, `scope_insufficient` | Google granted access that the CRM does not know, or no capability, or left out access that the account already had |
| `offline_access_missing` | Google sent no refresh token and the CRM has none, so access would end within an hour. Remove `<google-oauth-app-name>` under [third-party connections](https://myaccount.google.com/connections), then start again |
| `account_binding_conflict`, `subject_already_bound` | The account or Google identity is already bound. Disconnect the old connection first |
| `provider_error` | Google could not complete the exchange, for example because the client secret is wrong, or `GOOGLE_CONNECT_MODE` is unset. Check for a remaining grant as described above |

### When a connected account stops working

| Sign | Meaning | Recovery |
| --- | --- | --- |
| Status `reconnect_needed`, code `reconnect_required` | Google no longer accepts the stored access, for example because the person removed the app (`provider_revoked`), or the stored access is missing or no longer valid (`credential_missing`, `scopes_changed`). The CRM deleted what it had stored | Connect the account again. If the list already shows `connected`, somebody just did: repeat the request |
| 503 `provider_unavailable` | Google could not be reached or failed while the CRM renewed the access. The account stays `connected` and nothing is lost | Try again later. If it goes on, check `GOOGLE_CONNECT_MODE`, the client ID and the client secret |
| 502 `provider_error` | Access is valid, but Google could not complete the check | Try again. If it goes on, check that the Gmail API is enabled |
| 403 `capability_missing` | The account never allowed this capability | Add the capability as described above |
| 409 `connection_disconnected`, 404 `connection_missing` | The account was disconnected, or never connected | Connect it |
| 500 `storage_error` | The CRM could not read or save the connection | List the connections to see the current status, then try again. If it goes on, check the database |

## Run capture on a schedule

Every five minutes, the `pg_cron` job `crm-google-sync` runs in the database. While the schedule is on, it calls `google-sync` once. While it is off, as it is after the migration, the job calls nothing.

Run the SQL in this section in the SQL editor of the Supabase project, as its owner. Do not save a query that contains a secret.

### Set the secret

The function and the database must hold the same secret.

1. Create `<schedule-secret>`:

    ```sh
    openssl rand -hex 32
    ```

2. Give it to the function:

    ```sh
    npx supabase secrets set GOOGLE_SYNC_SCHEDULE_SECRET=<schedule-secret> --project-ref <project-ref>
    ```

3. Store it in Vault, with the address of the function:

    ```sql
    select vault.create_secret('<schedule-secret>', 'google_sync_schedule_secret');
    select vault.create_secret('https://<project-ref>.supabase.co/functions/v1/google-sync', 'google_sync_function_url');
    ```

To replace the secret, switch the schedule off, repeat steps 1 and 2, and update Vault. Then switch the schedule on again:

```sql
select vault.update_secret(id, '<new-schedule-secret>')
from vault.secrets
where name = 'google_sync_schedule_secret';
```

### Switch the schedule on or off

1. Check that the job exists. The answer must be one row with `*/5 * * * *` and `true`. Without a row, `pg_cron` was not available when the migration ran:

    ```sql
    select jobname, schedule, active from cron.job where jobname = 'crm-google-sync';
    ```

2. Before you switch it on, set up the [live connections](#set-up-live-connections) and the sync [settings](#settings), then turn live capture on:

    ```sh
    npx supabase secrets set \
      GOOGLE_SYNC_GMAIL_LABEL_IDS=<gmail-label-id> \
      GOOGLE_SYNC_CALENDAR_ID=primary \
      GOOGLE_SYNC_MODE=live \
      --project-ref <project-ref>
    ```

3. As an administrator who is signed in to the CRM, send `true` to switch the schedule on or `false` to switch it off. The answer repeats the value. Any other signed-in caller, agents included, gets 403:

    ```sh
    curl -X POST 'https://<project-ref>.supabase.co/rest/v1/rpc/set_google_sync_schedule' \
      -H 'apikey: <publishable-key>' \
      -H 'Authorization: Bearer <access-token>' \
      -H 'Content-Type: application/json' \
      -d '{"p_enabled": true}'
    ```

    If no administrator can sign in, the project owner can switch it in the SQL editor. This records no person:

    ```sql
    update public.crm_google_sync_schedule
    set enabled = false, updated_at = now(), updated_by_sales_id = null
    where fixture_run_id is null;
    ```

4. Check the switch, and who used it last:

    ```sql
    select schedule.enabled, schedule.updated_at, member.email as updated_by
    from public.crm_google_sync_schedule as schedule
    left join public.sales as member on member.id = schedule.updated_by_sales_id
    where schedule.fixture_run_id is null;
    ```

Switching the schedule off stops the next call. A run that had already started can still finish.

### Read the last result of each account

```sql
select
  account.account_email,
  account.status as connection,
  source.name as source,
  sync.status,
  sync.page_token is not null as has_pending_pages,
  sync.last_synced_at,
  sync.last_error_code,
  sync.failure_count,
  sync.next_attempt_at
from public.crm_google_accounts as account
cross join (values ('gmail'), ('calendar')) as source (name)
left join public.crm_google_sync_cursors as sync
  on sync.account_id = account.account_id and sync.source = source.name
where account.fixture_run_id is null
order by account.account_email, source.name;
```

Each account has one row for Gmail and one for the calendar, also before its first run.

`has_pending_pages` is `true` when a run stored a page to continue from, so the capture is not complete yet. `last_synced_at` is when everything up to the checkpoint was last captured. A pause does not change it, and it is empty until the first complete capture.

| `status` | Meaning |
| --- | --- |
| Empty | No run has reached this source yet |
| `idle` | The last run ended without an error. If `has_pending_pages` is `true`, it paused at its limit of 10 pages or 90 seconds, and the next run continues from there |
| `running` | A run is busy, or one stopped and its 5-minute lease has not been taken over yet |
| `backoff` | The last run failed with `last_error_code`. The next attempt waits until `next_attempt_at` |
| `resync_required` | Google no longer accepts the checkpoint. The next run starts again without it |
| `reconnect_required` | Google refused the access. [Connect the account](#connect-an-account) again |

### When the accounts are not updated

Read the latest runs of the job, then the latest answers:

```sql
select start_time, status, return_message
from cron.job_run_details
where jobid = (select jobid from cron.job where jobname = 'crm-google-sync')
order by start_time desc
limit 5;

select created, status_code, timed_out, error_msg, left(content, 200) as answer
from net._http_response
order by created desc
limit 5;
```

The job reports `succeeded` also when it called nothing. `net._http_response` holds the answers to every call that the database makes, not only to this job, and keeps them for a few hours.

| Sign | Recovery |
| --- | --- |
| The job succeeds, but there is no answer | The schedule is off, or a Vault secret is missing. The Postgres log then has the warning `Google capture was not called`, with the name of the secret |
| 401 `schedule_refused` | The secrets in Vault and in the function differ, or the secret is shorter than 32 bytes. [Set the secret](#set-the-secret) again |
| 404 `sync_disabled`, 403 `schedule_live_only` | `GOOGLE_SYNC_MODE` is not `live` |
| 503 `config_invalid` | A setting for the sync is missing or invalid. See [Settings](#settings) |

## Disable capture

To stop only the five-minute calls, [switch the schedule off](#switch-the-schedule-on-or-off). This stops capture for every account and every caller, and keeps the connections:

```sh
npx supabase secrets unset GOOGLE_SYNC_MODE --project-ref <project-ref>
```

Then call `google-sync`. It must answer 404 `sync_disabled`, and the schedule gets the same answer while it is on. A run that had already started can still finish its pages. To stop that too, disconnect the account: the run checks the connection before each page.

## Revoke access

For one account, in this order:

1. Disconnect it in the CRM. This works even when the other consent settings are broken or the account is no longer designated:

    ```json
    { "action": "disconnect", "accountEmail": "<account>" }
    ```

    The CRM deletes its stored Google credential, cancels pending consent requests for the account, and then asks Google to revoke the grant. Google revokes everything that the account allowed this app, not one capability.

2. Check the answer to that request. It must be 200 with `data.connection.status` set to `disconnected`, which confirms the CRM side even while the consent settings are broken. After any other answer, fix the cause and repeat step 1. Then read `data.providerRevocation`:

    | Value         | Next step                                                                             |
    | ------------- | ------------------------------------------------------------------------------------- |
    | `confirmed`   | None. Google revoked the grant                                                        |
    | `unconfirmed` | The CRM no longer has the credential, but Google could not be reached or refused, or the consent settings are broken or off. The grant may still exist at Google. Do step 3 |
    | `no_grant`    | The CRM held no credential, so it revoked nothing at Google. Do step 3 unless an earlier answer was `confirmed` |

3. As `<account>`, remove `<google-oauth-app-name>` under [third-party connections](https://myaccount.google.com/connections) in the Google Account.
4. List the connections once every consent setting is valid. The account must show `disconnected`. A 503 `config_invalid` says nothing about the disconnect: rely on step 2, fix the settings and list again.
5. If it must not be connected again, [block it](#keep-an-account-from-being-connected-again).

### Keep an account from being connected again

An account can be connected in two ways, so close both:

- **As a designated account, by an approver.** Remove it from `GOOGLE_DESIGNATED_ACCOUNTS`.
- **As somebody's own address.** While its domain is in `GOOGLE_ALLOWED_DOMAINS`, every active member who has the address in their CRM profile can connect it, also after you removed it from the designated accounts. Remove the domain too. Nobody can then connect or use their own address there, and only designated accounts in that domain keep working. Removing the address from the profile is not enough, because members can add it back. If the member has left, revoke their access in Settings instead.

Then list the connections. If somebody connected the account again in the meantime, repeat [Revoke access](#revoke-access) from step 1.

If it was the only designated account, disable capture too: in `replay` mode, and in `live` mode without an allowed domain, `google-sync` refuses an empty list as `config_invalid`. Without a designated account or an allowed domain, `google-connect` can only list connections and disconnect, and a disconnect then answers `unconfirmed` or `no_grant`.

### Turn live connections off

Disconnect each account first. Then run:

```sh
npx supabase secrets unset GOOGLE_CONNECT_MODE --project-ref <project-ref>
```

After that the function sends no request to Google, so a later disconnect can only answer `unconfirmed` or `no_grant`.

**Browsers can still reach Google.** **Connect** in Settings and the `start` request still return Google's consent page, and the browser opens it. Tell people not to continue there: the callback always fails with 502 `provider_error` and nothing is connected, but Google may already list the app for that account. If somebody did give consent, remove `<google-oauth-app-name>` under [third-party connections](https://myaccount.google.com/connections).

### What stays in the CRM

Revoking does not delete activities, match reviews or the sync status that the CRM already stored. After a new consent, the first run can report `skipped` for up to an hour, until the wait after the last failure ends.
