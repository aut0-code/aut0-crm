---
name: verify-aut0-crm
description: Independently exercise the aut0 CRM through a disposable local Supabase and browser lane.
---

# Verify aut0 CRM

Use the trusted base feature map against the assigned PR build. Record each revision and the actual runner identity. No remote DB, shared Docker daemon, customer records, network delivery, SaaS login or production environment variables in this lane.

## Launch

On a fresh Linux lane with Node 24, Playwright OS dependencies and a dedicated Docker daemon, run `sh scripts/factory-setup.sh` once. Start `sh scripts/factory-boot.sh` in a separate process and wait for the two factory.md doctor URLs. The web app runs on 127.0.0.1 port 5175 and the disposable Supabase API uses port 54341. If unavailable report BLOCKED with the missing capability. Discard the lane after the run.

## Evidence

Follow the named journey with a fresh synthetic identity. Use a separate read after saving. Keep only sanitized screenshot excerpts, the fixture marker, the actual result for each criterion, and the tested commit. A screenshot of a form or a green unit suite alone cannot prove a saved change. Never run the Playwright reset fixture in a shared environment. A negative control is run only in a disposable copy.
