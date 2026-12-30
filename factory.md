---
base_branch: main
tickets: github
builder:
  harness: claude
reviewer:
  harness: codex
review:
  rounds: {low: 1, high: 3}
  verify: none
  block_on: user-impact
plan:
  max_lines: 900
  max_criteria: 8
  padding_factor: 1.2
ship: merge
finish_line: merge
skills: []
ci:
  branches: [main]
hold:
  approver: maxharris1
  paths:
    - factory.md
    - .github/**
    - .claude/**
    - AGENTS.md
    - CLAUDE.md
    - skills/verify-aut0-crm/SKILL.md
    - scripts/factory-*
    - supabase/**
    - docs/product.md
    - docs/factory/**
    - vercel.json
routing:
  slots:
    build:
      - {harness: claude, model: claude-opus-5-6, effort: high}
      - {harness: codex, model: gpt-6.3-astra, effort: high}
qa:
  enabled: true
  gate: report
  runners: [claude-cloud]
  claude_cloud:
    environment: aut0-crm-qa
  profile: full-stack
  verify: verify-aut0-crm
  paths:
    - src/**
    - e2e/**
  lanes: 3
  timeout_minutes: 45
  setup: sh scripts/factory-setup.sh
  lane:
    boot: sh scripts/factory-boot.sh
    base_url: http://127.0.0.1:5175/
    doctor:
      - curl -fsS -o /dev/null http://127.0.0.1:54341/auth/v1/health
      - curl -fsS -o /dev/null http://127.0.0.1:5175/
    prerequisites:
      executables: [node, npm, docker, make, curl]
      boot_files: [scripts/factory-boot.sh, supabase/config.e2e.toml]
---

## Context

This is the aut0 CRM benchmark. See docs/product.md and docs/factory/benchmark.md.
The pilot uses a fresh lane with a dedicated Docker daemon and the upstream local e2e stack.
Calibrate in report mode, one ticket at a time. Lane selection requires a confirmed host binding.

## Review

Validate actual builder and reviewer independence and retain the first disposition.
Use the PR revision, live browser evidence and an independent read for persistence.
Setup failures are blocked checks. No production keys, live sends or real contacts.

## Ship

Auto-merge to main once review approves, CI is green, and any hold-path ok is posted (Max Dec 27, 2026). Record the deployed revision separately. Blocking QA requires explicit approval.
