# Assistant

The `assistant` edge function writes short sales text from CRM facts with the Claude Messages API. It is off until an operator adds a key. It never sends, approves or changes a CRM record: a person reads the text and decides what to do with it.

Only signed-in people can call it. Agent accounts get `assistant_forbidden`.

## Tasks

`GET` returns `{ "data": { "enabled": true, "tasks": [...] } }`. The app hides every AI action when `enabled` is `false`.

`POST` takes a task and IDs, never CRM text. `deal_id` is optional.

| `task`             | Other fields                                             | Output                                        |
| ------------------ | -------------------------------------------------------- | --------------------------------------------- |
| `email_draft`      | `kind` (`first` or `follow_up`), `contact_id`, `deal_id` | `subject`, `body`                             |
| `meeting_brief`    | `contact_id`, `meeting_id`, `deal_id`                    | `summary`, `talking_points`, `open_questions` |
| `reply_suggestion` | `contact_id`, `activity_id`, `deal_id`                   | `body`                                        |

There is no free chat and no tool use.

## What is sent

- The contact's role, and the practice's name, state, size and current vendor.
- The deal stage, when the request names a deal that is not archived and lists the contact.
- The newest sales profile from the contact's research.
- The contact's 3 newest activities that are not notes: channel, direction, time and summary.
- For a meeting brief, the meeting's title and start time. For a reply suggestion, the summary of the inbound reply.

## What is never sent

- Email addresses, phone numbers and contact restrictions. An address or phone number inside a summary is removed first.
- Notes on contacts or deals, and full messages.
- The name fields of the contact and the salesperson, and the records of other contacts.

A name that someone typed into a summary, a profile or a meeting title is sent with that text.

## Checks

CRM text goes inside one escaped `<crm_data>` block, and the model is told to ignore instructions in it. The answer must match a fixed shape and pass the same text checks as a person's draft. Otherwise the function returns an error without the text.

`needs_check` is `true` when the answer names something that is not in the facts, such as a number or a company. `unverified` lists those parts.

## Limits and storage

- Each person has a daily limit, 50 by default, which resets at midnight UTC. A failed answer counts.
- Each attempt stops after 30 seconds. A timeout, a rate limit or a server error is tried once more.
- `crm_private.assistant_requests` stores who asked, the task, the times, the outcome, the token counts and the number of attempts. The prompt and the answer are not stored or logged.

## Turn it on or off

Set the key to turn the assistant on, and unset it to turn the assistant off:

```bash
supabase secrets set ASSISTANT_API_KEY=<key>
supabase secrets unset ASSISTANT_API_KEY
```

Then call `GET` to check. While it is off, `POST` returns `assistant_off` and nothing is sent. Never commit a key.

| Optional secret         | Default             |
| ----------------------- | ------------------- |
| `ASSISTANT_MODEL`       | `claude-sonnet-5-6` |
| `ASSISTANT_DAILY_LIMIT` | `50`                |
