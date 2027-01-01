# Google capture

How to run, connect, disable and revoke the capture of sales emails and meetings from the designated Google accounts.

**Capture is off by default, and no live capture exists yet.** The deployed functions have no Google provider, so they read nothing from Google. Today you can only run a replay. The sections marked *Later* describe steps that need a live provider and the owner's approval first.

Replace every `<placeholder>`. Never commit a real account, client ID, secret or token, or put one in a ticket or log.

## Who can run it

`POST /functions/v1/google-sync` with no body, `{}` or `{"action":"run"}`. The server chooses the accounts, labels, calendar and limits. A caller who sends any of them is refused.

The function checks the mode first, then the caller, then the body:

| Situation                                                              | Answer                                                     |
| ---------------------------------------------------------------------- | ---------------------------------------------------------- |
| `GOOGLE_SYNC_MODE` is unset or blank                                   | 404 `sync_disabled`, before any sign-in or database work   |
| `GOOGLE_SYNC_MODE` is anything but `replay`, including `live`          | 503 `config_invalid`                                       |
| The caller is not signed in                                            | 401                                                        |
| An agent, or a teammate or administrator who is not an approver        | 403 `approval_forbidden`                                   |
| The body holds anything else                                           | 400 `invalid_input`                                        |
| The accounts, labels or calendar are missing or invalid                | 503 `config_invalid`                                       |

Supabase's own token check can refuse a call without a valid token with a 401 before the function runs, also while sync is disabled.

An approver is a person whose account has `"crm_role": "approver"` in `app_metadata`. An administrator is not an approver automatically.

A scheduler cannot call the function, because it is not a signed-in approver. Scheduled capture needs its own restricted caller, reviewed as a separate change and also off by default.

## Settings

These are server settings of the Edge Functions. Keep real values in private runtime configuration only.

| Setting                        | Used by       | Value                                                                       |
| ------------------------------ | ------------- | --------------------------------------------------------------------------- |
| `GOOGLE_SYNC_MODE`             | sync          | Unset (disabled) or `replay`                                                |
| `GOOGLE_DESIGNATED_ACCOUNTS`   | sync, consent | `<designated-account>`, comma-separated. One invalid entry refuses them all |
| `GOOGLE_ALLOWED_DOMAINS`       | consent       | `<domain>`, comma-separated. People may connect their own address there     |
| `GOOGLE_SYNC_GMAIL_LABEL_IDS`  | sync          | `<gmail-label-id>`, comma-separated, at least one                           |
| `GOOGLE_SYNC_GMAIL_QUERY`      | sync          | Optional `<gmail-search>` that narrows the labels                           |
| `GOOGLE_SYNC_CALENDAR_ID`      | sync          | `<calendar-id>`                                                             |
| `GOOGLE_CONNECT_MODE`          | consent       | Unset, or `test` for simulated consent with synthetic accounts on loopback  |
| `GOOGLE_ALLOWED_REDIRECT_URIS` | consent       | `<redirect-uri>`, comma-separated, matched exactly                          |
| `GOOGLE_OAUTH_CLIENT_ID`       | consent       | `<google-oauth-client-id>`                                                  |
| `GOOGLE_OAUTH_AUTH_URL`        | consent       | `<google-authorization-url>`                                                |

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
| `paused`     | The run reached its limit of 10 pages. A later run resumes there, once the 5-minute lease has ended |
| `skipped`    | Another run holds the lease, or the wait after a failure is not over                                |
| `failed`     | `errorCode` says why. The next attempt waits between 1 second and 1 hour                            |
| `lease_lost` | Another run took over. This one stopped writing                                                     |

- An ambiguous email goes to match review, and the run continues.
- An ambiguous meeting also goes to match review. It waits there as one item, which a later move updates and a cancellation removes. The rest of its page is captured, and the calendar reports `completed` and moves to its next checkpoint.

### A replay is not a live pass

In replay mode every JSON answer, and every log line of a run, carries `"mode": "replay"` and `"isLive": false`. `completed` in a replay means that synthetic pages were captured. It says nothing about Google.

- Record it as a replay, with the revision and the command. Never call it a live pass, a live sync or proof that Google access works.
- Calling the deployed function in `replay` mode is not live either. It has no provider, so a connected account reports `failed` with `provider_unavailable`. The call still updates the sync status of each account.
- A live pass needs a live provider, an approved connection and a separate check of the captured records. None of these exist yet.

## Later: before the first live connection

Do not start until all of these are done:

1. A reviewed change adds a live provider and a live mode to `google-connect` and `google-sync`. Today `live` is refused as `config_invalid`. With `GOOGLE_CONNECT_MODE` unset, `start` can still return a consent URL, but the callback always ends in 502 `provider_error`.
2. A reviewed change adds the callback page at `<redirect-uri>`. The CRM has no such page yet.
3. The owner approves each `<designated-account>` and the exact labels and calendar.
4. The owner creates the OAuth client in `<google-cloud-project>` with `<redirect-uri>` as its only redirect URI (HTTPS, without a `#` fragment) and these two scopes only:
    - `https://www.googleapis.com/auth/gmail.readonly`
    - `https://www.googleapis.com/auth/calendar.readonly`

Send every request below as `POST https://<project-ref>.supabase.co/functions/v1/google-connect` with the header `Authorization: Bearer <approver-access-token>`. A `GET` lists the connections. While any consent setting is invalid, every request except disconnect is refused with 503 `config_invalid`, also the `GET`.

## Later: consent and OAuth callback

1. An approver starts the connection:

    ```json
    { "action": "start", "accountEmail": "<designated-account>", "redirectUri": "<redirect-uri>" }
    ```

2. The approver opens the returned `authorizationUrl` within 10 minutes, signs in as `<designated-account>` and checks that Google asks for the two read scopes only. Otherwise, cancel.
3. Google returns the browser to `<redirect-uri>?code=<code>&state=<state>`. The callback page sends both values once, as the same approver, and never logs them:

    ```json
    { "action": "callback", "state": "<state>", "code": "<code>" }
    ```

4. List the connections. The account must show `connected` with the two scopes.

A refused callback connects nothing new. If Google had already issued a grant, the CRM asks Google to revoke it but does not report the result, so check the account's third-party connections. Then fix the cause and start again from step 1:

| Code                                                   | Cause                                                                                 |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `state_expired`, `state_replayed`, `invalid_state`     | The request is too old, already used, unknown, or cancelled by a disconnect           |
| `state_actor_mismatch`                                 | Another approver started it                                                           |
| `account_mismatch`, `account_not_designated`           | Somebody signed in with another account, or the account is no longer designated       |
| `scope_excessive`, `scope_insufficient`                | Google granted more or less than the two read scopes                                  |
| `account_binding_conflict`, `subject_already_bound`    | The account or Google identity is already bound. Disconnect the old connection first  |
| `provider_error`                                       | Google could not complete the exchange, or no provider is deployed                    |

## Disable capture

This stops capture for every account and keeps the connections:

```sh
npx supabase secrets unset GOOGLE_SYNC_MODE --project-ref <project-ref>
```

Then call `google-sync` as an approver. It must answer 404 `sync_disabled`. A run that had already started can still finish its pages. To stop that too, disconnect the account: the run checks the connection before each page.

## Later: revoke access

For one account, in this order:

1. Disconnect it in the CRM. This works even when the other consent settings are broken or the account is no longer designated:

    ```json
    { "action": "disconnect", "accountEmail": "<designated-account>" }
    ```

    The CRM deletes its stored Google credential, cancels pending consent requests for the account, and then asks Google to revoke the grant.

2. Check the answer to that request. It must be 200 with `data.connection.status` set to `disconnected`, which confirms the CRM side even while the consent settings are broken. After any other answer, fix the cause and repeat step 1. Then read `data.providerRevocation`:

    | Value         | Next step                                                                             |
    | ------------- | ------------------------------------------------------------------------------------- |
    | `confirmed`   | None. Google revoked the grant                                                        |
    | `unconfirmed` | The CRM no longer has the credential, but the grant may still exist at Google. Do step 3 |
    | `no_grant`    | The CRM held no credential, so it revoked nothing at Google. Do step 3 unless an earlier answer was `confirmed` |

3. As `<designated-account>`, remove `<google-oauth-app-name>` under [third-party connections](https://myaccount.google.com/connections) in the Google Account.
4. List the connections once every consent setting is valid. The account must show `disconnected`. A 503 `config_invalid` says nothing about the disconnect: rely on step 2, fix the settings and list again.
5. If it must not be connected again, remove it from `GOOGLE_DESIGNATED_ACCOUNTS`. If it was the only account, finish step 4 first and disable capture too: an empty list is refused as `config_invalid`, also when you list the connections.

Revoking does not delete activities, match reviews or the sync status that the CRM already stored. After a new consent, the first run can report `skipped` for up to an hour, until the wait after the last failure ends.
