# aut0 CRM | Factory discovery brief

## Vision

- intent: Give aut0 a shared sales record that agents maintain and people supervise. Sell first to private practitioners and provider groups. Support RCM firms representing multiple providers from day one.
- intent: Start a private aut0-code/aut0-crm repository from marmelab/atomic-crm v2.2.0 at 7ebab3fdc99f. Retain LICENSE.md and record the upstream remote and baseline. Review upstream changes before adopting them.
- behavior: The pinned release includes a React dashboard, contact and deal management, Playwright fixtures and Supabase. Its supabase/functions/mcp/index.ts exposes SQL query and mutation tools.
- intent: Use a separate aut0-crm Vercel project at crm.aut0.io and a separate aut0-crm Supabase project in the aut0 organization, US East (N. Virginia), with its own auth. Reserve the hosted main database for production. Support local reconstruction from migrations and synthetic seeds.
- intent: Treat every prospect as a lead. Mark it contactable once a usable direct or practice channel exists. Retain a single identity and distinguish shared from direct channels. Do-not-contact overrides reachability. Never infer a specific doctor from a shared address alone.
- intent: Open one opportunity per prospective agreement on demonstrated interest, including a meeting acceptance. Link multiple contacts to a group agreement or split independent deals. Move from Initial to In discussion when agreement discussions start, then Won on signature or Lost. Track onboarding and first use separately.
- behavior: The source workbook inspection found 1,021 distinct prospect IDs including 270 in the working cohort, 1,012 distinct populated NPIs and five do-not-contact flags. The summary tab is stale. These are baseline counts to reconcile against a fresh snapshot at cutover.
- intent: Import once after independent testing. Preserve provider research, scores, sales profiles, firm links, working priority, known relationships, outreach history and suppression flags. Allow aggregated business research only. Keep missing flags unknown. Use source IDs, quarantine conflicting matches, reconcile exceptions and make retries safe. After cutover the CRM owns updates.

## Users

- intent: Invited aut0 teammates share one pipeline. Only designated human approvers can authorize an exact recipient list and personalized content, individually or in a batch. A change or follow-up requires fresh approval. Recheck restrictions at execution. Record who did what, when, and why.
- intent: Give Grok Bot scoped MCP tools first, usable by Claude clients later. Support search, contact and account updates, deal transitions, inbound and outbound activities, follow-ups and drafts. Provide stable IDs, retry-safe writes and understandable errors. Enforce the same rules on every interface. Exclude generic SQL tools from agent access.
- intent: Show decisions first on desktop and mobile. Prioritize approval requests, interested replies and overdue follow-ups above a compact pipeline summary. Make the priority cohort, record timeline and deals easy to reach. Use aut0’s paper surfaces, midnight navy text, cobalt accents, Newsreader headings and Inter controls. Preserve useful loading, error, empty and keyboard states.
- intent: Capture sales emails and meetings from selected Google accounts. Save only a minimal sales summary, participants, direction, time and access-controlled source link. Humans and agents can log calls, texts and other touches. Route ambiguous matches for review.

## Exclusions

- intent: No real prospect outreach, external invitations, campaign automation, agent self-approval or automatic expansion of permissions during acceptance. Grok may choose read-only capture, replay or an exchange between the two designated Google accounts. Any live test send requires exact human approval and a server-enforced two-account allowlist. Block other recipients, CC, BCC and calendar invites. Autonomous outreach is a future decision.
- intent: No patient information, individual dispute details, email bodies, attachments or unrelated mailbox material in the CRM, logs, tickets or test evidence. No real contact data in Git or fixtures. No edits to the source sheet or the existing aut0 database.
- intent: No two-way sheet synchronization, ongoing research refresh pipeline, or unapproved changes to the main aut0 application. No unrestricted production testing after import.

## Proof journeys

- intent: P1 — Factory installs from the lockfile, builds, runs checks and reports the exact commit and results. On a fresh isolated database, reset, launch, add a follow-up, then independently read it after restart. Demonstrate that disabling persistence fails the same check. Maintain the replay in the CRM repo.
- intent: P2 — Import a synthetic workbook twice. Verify stable counts, relationships, unknown flags, missing NPIs, duplicates, suppression and working-list membership. Reconcile the rejected rows and restore a clean starting state.
- intent: P3 — Start with two doctors sharing an office and one RCM firm serving two practices. Find an existing contact through MCP, log interest twice with the same event ID, and observe one activity and one initial group deal. Verify independent agreements can remain separate. Read each stage after reload, including both close outcomes.
- intent: P4 — Verify inbound mail, outbound mail and calendar activity capture without duplication. Check manual calls and texts. Confirm unrelated content and sensitive details are absent and a shared address does not silently assign a reply to the wrong person.
- intent: P5 — Check the dashboard against the same records. A non-approver, an agent and an unauthenticated visitor cannot authorize sends. Show stale approval rejection, do-not-contact enforcement and zero unintended deliveries, including retries.
- intent: P6 — After Factory supplies build, persistence and workflow evidence, Grok independently exercises the deployed production revision via dashboard and MCP against marked synthetic users, accounts, deals and activities. Record results before fixes. Seed a solo practice, a surgical group sharing an inbox, an RCM firm, an unreachable lead and a suppressed doctor. Keep test activity out of sales metrics.
- intent: P7 — Deduplicate Grok reports by failing behavior and revision. Automatically queue reproducible bugs within scope through trusted Factory intake with sanitized reproduction steps, expected and actual results, build and evidence. Hold ambiguous findings, new features, and changes to privacy, permissions or sending for a human. Retest the fixed revision and the original journey.
- intent: P8 — After Grok passes, clear only the marked fixtures and verify cleanup. Preview the real import, reconcile changed counts, take a restore point, apply once, then compare the priority view, profiles and suppression list read-only. Roll back the import batch on mismatch. Leave delivery off.
- intent: Freeze P1–P8 as the original outcomes before work. Track first-pass Factory results separately from independent Grok acceptance, retries, escaped defects, active and queue time, billed usage, human interventions and implementation outside Factory. Keep blocked outcomes and unknown costs visible. Record setup and real cutover separately from the product build.

## Open decisions

- intent: Owner sign-off releases private repo setup, the approved $10/month Supabase project, Vercel setup, validated Factory intake and the benchmark. Use GitHub Issues with factory:ready on main unless directed otherwise. Factory owns product code and tests. Only pick up code after the upstream snapshot, project configuration, and setup have been recorded. Record setup work outside Factory separately. Use a local Supabase environment for repeatable checks and the real deployment with only synthetic CRM records for acceptance.
- intent: Keep the two authorized test identities in private runtime configuration. Owner authorizes account connections. Production prospect delivery needs a separate go-live decision.
- intent: Require a demonstrated verification path and evidence of host registration before declaring the Factory live. Assign named team members and approvers by invitation before sales use.
