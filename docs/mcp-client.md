# MCP clients

Grok and Claude clients use the same CRM endpoint, tools and rules. The server follows standard MCP over Streamable HTTP, so neither family needs its own tools. This page covers how to connect each one, how to bound what it may do, and how to run the synthetic acceptance workflow.

Replace every `<placeholder>`. Never commit a real URL, token or account. An access token expires, so an API client must renew it.

## Bound the account first

What a client may do comes from the CRM account it signs in with, not from the client or its settings. Give each client its own agent account, so that the history shows which one acted. An operator sets these values in the account's `app_metadata`, which the account cannot change itself:

```json
{
    "crm_role": "agent",
    "crm_agent_id": "<agent-name>",
    "crm_scopes": ["crm:read"]
}
```

| `crm_scopes`                | Tools                                                                                                                                                     |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `["crm:read"]`              | `find_prospects`, `read_timeline`, `list_tasks`, `display_task_list`, `read_outreach_draft`, `preview_campaign_audience`, `read_campaign`                 |
| `["crm:read", "crm:edit"]`  | The same, and `save_prospect`, `log_activity`, `manage_opportunity`, `prepare_outreach`, `prepare_campaign`, `complete_task`                              |

- Start with `crm:read`. Add `crm:edit` only to a client that must write.
- `crm:edit` alone cannot connect.
- No scope approves or sends outreach. There is no tool for it, and the database refuses an agent account. A designated human approver decides in the CRM.
- No scope approves, starts, resumes or sends a campaign, or changes its inboxes or sending settings. There is no tool for it, and the database refuses an agent account. A person does it in the CRM.
- Do not connect an agent with a teammate's account: it would get that person's rights.

IDs belong to the CRM, not to the client. A provider, deal, activity, task, draft or campaign has the same ID for every client that may read it.

## Connect Grok

In the Grok app, open [Connectors](https://docs.grok.com/grok/connectors), choose **New Connector**, then **Custom**. Enter `https://<project-ref>.supabase.co/functions/v1/mcp` and sign in with the agent account.

With the [xAI API](https://docs.grok.com/docs/guides/tools/remote-mcp-tools), pass the server as a tool. `authorization` takes the access token of the agent account:

```json
{
    "type": "mcp",
    "server_label": "aut0-crm",
    "server_url": "https://<project-ref>.supabase.co/functions/v1/mcp",
    "authorization": "<agent-access-token>",
    "allowed_tools": ["find_prospects", "read_timeline", "read_outreach_draft"]
}
```

`allowed_tools` only narrows what the model sees. The account scopes are the real limit.

## Connect Claude

[Claude Code](https://code.claude.com/docs/en/mcp) signs in through the browser. Run `/mcp` after adding the server:

```sh
claude mcp add --transport http aut0-crm "https://<project-ref>.supabase.co/functions/v1/mcp"
```

With the [Claude API connector](https://platform.claude.com/docs/en/agents-and-tools/mcp-connector), which is in beta, send the beta header that page names and these fields:

```json
{
    "mcp_servers": [
        {
            "type": "url",
            "name": "aut0-crm",
            "url": "https://<project-ref>.supabase.co/functions/v1/mcp",
            "authorization_token": "<agent-access-token>"
        }
    ],
    "tools": [{ "type": "mcp_toolset", "mcp_server_name": "aut0-crm" }]
}
```

The [user guide](../doc/src/content/docs/users/mcp-server.mdx) covers Claude.ai and Claude Desktop.

## Working rules for both

- Choose a `request_key` for each write. After a timeout, send the same key and input again: `replayed: true` means the first call had saved it.
- To change a campaign, pass the `version` you last read as `expected_version`. If someone changed the campaign since, the call is refused and names the current version: read the campaign again, then use a new `request_key`.
- When `find_prospects` returns `ambiguous: true`, ask the user. A shared office address never tells which doctor it reached.
- One deal is one possible agreement. To put a second doctor on it, log their interest, then use `link_participant` with their own deal as `from_deal_id`.

## Run the acceptance workflow

Use Node 24 and the committed lockfile. It needs no Docker, network or credentials:

```sh
npm ci
node scripts/mcp/acceptance.ts
```

It loads the committed MCP function on a throwaway in-process Postgres with the real migrations, and connects two simulated clients with the standard MCP SDK:

1. The Grok-family client (`crm:read`, `crm:edit`) lists the tools, finds two doctors who share an office, logs the same interest twice, puts both doctors on one agreement, logs a call with a follow-up, and prepares a draft.
2. The Claude-family client (`crm:read`) reads the same IDs and gets no edit tool.
3. Both try to approve the draft, through MCP and directly in the database. Both are refused. Neither gets a tool that approves, starts or sends a campaign, or changes its inboxes or sending settings.
4. The run copies the database and reads the records and counts there with plain SQL, without MCP.
5. A synthetic human approver approves the same revision, which shows that step 3 was refused because of who asked. No delivery is recorded.

| Exit code | Meaning                                                             |
| --------- | ------------------------------------------------------------------- |
| 0         | Every check passed                                                  |
| 1         | A check failed or a call was refused. `failed_checks` says which    |
| 2         | Bad usage                                                           |
| 3         | The run could not start or broke off                                |

The JSON on stdout is the evidence. `revision` is the tested commit, and ends in `-dirty` when the checkout had other changes: do not use such a run as proof. It holds synthetic IDs, counts and states, without names, addresses or message text. Two runs of one revision print the same output.

### Negative controls

Each control removes one rule in memory, without touching a file. The run must then exit 1:

```sh
node scripts/mcp/acceptance.ts --without retry-key
node scripts/mcp/acceptance.ts --without read-scope
node scripts/mcp/acceptance.ts --without approver-check
```

| Control          | Rule removed                                       | A check that must fail                                  |
| ---------------- | -------------------------------------------------- | ------------------------------------------------------- |
| `retry-key`      | A repeated `request_key` writes nothing            | `the saved counts are exact`: 4 activities instead of 3 |
| `read-scope`     | An account only gets the tools of its scopes       | `claude: crm:read offers the read tools only`           |
| `approver-check` | Only a designated human approver decides on drafts | `grok: the database refuses its approval`               |

An exit code of 3 means the control could not be applied, so it proves nothing. The test suite runs the workflow and all three controls:

```sh
npx vitest run --config vitest.config.ts --project scripts scripts/mcp/acceptance.test.ts --maxWorkers=2
```

## What this does not prove

This is a client simulation. It is not a Grok or Claude sign-off:

- No model takes part. The script picks the tools and their input.
- Token checks, OAuth sign-in, CORS and the network are replaced by local stand-ins, and so is the server package: the run uses `@modelcontextprotocol/sdk`, the deployed function `@modelcontextprotocol/server`.
- Grok accepts the deployed revision separately, on marked synthetic records. Record that as `grok` evidence in the [acceptance scorecard](factory/acceptance.md), never this run.
