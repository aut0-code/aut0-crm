// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { Principal } from "../_shared/principal.ts";
import {
  loadWorkspaceRoster,
  type RosterAuthUser,
  type VisibleSale,
} from "./roster.ts";

const HUMAN: Principal = {
  kind: "human",
  userId: "user-1",
  client: "web",
  saleId: 1,
  administrator: false,
  role: "teammate",
  permissions: { read: true, edit: true, approve: false },
};

const AGENT: Principal = {
  kind: "agent",
  userId: "user-2",
  client: "web",
  agentId: "synthetic-agent",
  role: "agent",
  scopes: ["crm:read", "crm:edit"],
  permissions: { read: true, edit: true, approve: false },
};

const buildSale = (overrides: Partial<VisibleSale> = {}): VisibleSale => ({
  id: 1,
  user_id: "user-1",
  first_name: "Iris",
  last_name: "Member",
  email: "iris@example.invalid",
  administrator: false,
  disabled: false,
  ...overrides,
});

const SIGNED_IN: RosterAuthUser = {
  app_metadata: {},
  last_sign_in_at: "2026-12-01T00:00:00Z",
};

const loadOne = (
  authUser: RosterAuthUser | null,
  sale: Partial<VisibleSale> = {},
) =>
  loadWorkspaceRoster(HUMAN, {
    listSalesReadableByCaller: async () => [buildSale(sale)],
    loadAuthUser: async () => authUser,
  });

describe("workspace roster", () => {
  it("refuses an agent before reading any record", async () => {
    const deps = { listSalesReadableByCaller: vi.fn(), loadAuthUser: vi.fn() };

    await expect(loadWorkspaceRoster(AGENT, deps)).rejects.toMatchObject({
      status: 403,
      code: "human_required",
    });

    expect(deps.listSalesReadableByCaller).not.toHaveBeenCalled();
    expect(deps.loadAuthUser).not.toHaveBeenCalled();
  });

  it("returns only the documented member fields", async () => {
    const sale = { ...buildSale(), fixture_run_id: "run-alpha" };

    const members = await loadWorkspaceRoster(HUMAN, {
      listSalesReadableByCaller: async () => [sale],
      loadAuthUser: async () => ({
        ...SIGNED_IN,
        app_metadata: { crm_role: "approver", internal: "hidden" },
      }),
    });

    expect(members).toEqual([
      {
        saleId: 1,
        firstName: "Iris",
        lastName: "Member",
        email: "iris@example.invalid",
        administrator: false,
        isApprover: true,
        status: "active",
      },
    ]);
  });

  it.each<[string, string, RosterAuthUser | null, Partial<VisibleSale>]>([
    ["active", "has signed in", SIGNED_IN, {}],
    [
      "active",
      "has a ban that ended",
      { ...SIGNED_IN, banned_until: "2000-01-01T00:00:00Z" },
      {},
    ],
    ["invited", "never signed in", { app_metadata: {} }, {}],
    ["revoked", "is disabled", SIGNED_IN, { disabled: true }],
    [
      "revoked",
      "is disabled before signing in",
      { app_metadata: {} },
      { disabled: true },
    ],
    ["revoked", "has no account", null, {}],
    [
      "revoked",
      "is banned",
      { ...SIGNED_IN, banned_until: "2099-01-01T00:00:00Z" },
      {},
    ],
    [
      "revoked",
      "has an unreadable ban",
      { ...SIGNED_IN, banned_until: "soon" },
      {},
    ],
    [
      "revoked",
      "has a deleted account",
      { ...SIGNED_IN, deleted_at: "2026-12-01T00:00:00Z" },
      {},
    ],
  ])("reports %s for a person who %s", async (status, _case, user, sale) => {
    expect(await loadOne(user, sale)).toMatchObject([{ status }]);
  });

  it.each([{ crm_role: "agent" }, { actor_type: "agent" }])(
    "leaves out an account marked %j",
    async (app_metadata) => {
      expect(await loadOne({ ...SIGNED_IN, app_metadata })).toEqual([]);
    },
  );

  it("lists everyone when one account has null app_metadata", async () => {
    const members = await loadWorkspaceRoster(HUMAN, {
      listSalesReadableByCaller: async () => [
        buildSale(),
        buildSale({ id: 2, user_id: "user-without-metadata" }),
      ],
      loadAuthUser: async (userId) =>
        userId === "user-without-metadata"
          ? { ...SIGNED_IN, app_metadata: null }
          : SIGNED_IN,
    });

    expect(members).toMatchObject([
      { saleId: 1, isApprover: false, status: "active" },
      { saleId: 2, isApprover: false, status: "active" },
    ]);
  });

  it("fails instead of guessing a status when an account cannot be read", async () => {
    const roster = loadWorkspaceRoster(HUMAN, {
      listSalesReadableByCaller: async () => [buildSale()],
      loadAuthUser: async () => {
        throw new Error("unavailable");
      },
    });

    await expect(roster).rejects.toThrow("unavailable");
  });
});
