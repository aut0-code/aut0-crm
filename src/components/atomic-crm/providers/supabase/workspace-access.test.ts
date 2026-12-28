import { HttpError } from "ra-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  fetchWorkspaceRoster,
  formatWorkspaceAccessError,
} from "./workspace-access";

vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://localhost:54321",
    supabasePublishableKey: "test-key",
  };
});

const admin = {
  saleId: 1,
  firstName: "Ada",
  lastName: "Admin",
  email: "admin@example.invalid",
  administrator: true,
  isApprover: false,
  status: "active",
};
const approver = {
  ...admin,
  saleId: 2,
  firstName: "Avery",
  lastName: "Approver",
  email: "approver@example.invalid",
  administrator: false,
  isApprover: true,
  status: "invited",
};
const former = { ...approver, saleId: 3, isApprover: false, status: "revoked" };

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const stubUsersFunction = (respond: () => Response) =>
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) =>
      new URL(String(input)).pathname === "/functions/v1/users" &&
      init?.method === "GET"
        ? respond()
        : reply(404, {}),
  );

beforeEach(() => () => vi.unstubAllGlobals());

describe("fetchWorkspaceRoster", () => {
  it("lists every member with their status, admin and approver flags", async () => {
    stubUsersFunction(() =>
      reply(200, { data: { members: [admin, approver, former] } }),
    );

    expect(await fetchWorkspaceRoster()).toEqual([admin, approver, former]);
  });

  it("returns an empty list for an empty roster", async () => {
    stubUsersFunction(() => reply(200, { data: { members: [] } }));

    expect(await fetchWorkspaceRoster()).toEqual([]);
  });

  it.each([
    { status: 403, code: "human_required" },
    { status: 401, code: undefined },
    { status: 500, code: undefined },
  ])("rejects a $status refusal with its status and code", async (refusal) => {
    stubUsersFunction(() =>
      reply(refusal.status, { ...refusal, message: "raw server text" }),
    );

    const error = await fetchWorkspaceRoster().catch((e) => e);

    expect(error).toBeInstanceOf(HttpError);
    expect(error.status).toBe(refusal.status);
    expect(error.body?.code).toBe(refusal.code);
  });

  it("rejects without a status when the server cannot be reached", async () => {
    stubUsersFunction(() => {
      throw new TypeError("Failed to fetch");
    });

    const error = await fetchWorkspaceRoster().catch((e) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(HttpError);
  });

  it.each([
    { name: "no member list", body: { data: {} } },
    { name: "a null body", body: null },
    {
      name: "an unknown status",
      body: { data: { members: [{ ...admin, status: "paused" }] } },
    },
    {
      name: "a missing approver flag",
      body: { data: { members: [{ ...admin, isApprover: undefined }] } },
    },
  ])("rejects a reply with $name", async ({ body }) => {
    stubUsersFunction(() => reply(200, body));

    await expect(fetchWorkspaceRoster()).rejects.toThrow(
      "The workspace roster could not be read",
    );
  });
});

describe("formatWorkspaceAccessError", () => {
  it.each([
    {
      error: new HttpError("raw", 403, { code: "human_required" }),
      message: "crm.settings.access.errors.human_required",
    },
    {
      error: Object.assign(new Error("raw"), {
        code: "invite_domain_not_allowed",
      }),
      message: "crm.settings.access.errors.invite_domain_not_allowed",
    },
    {
      error: Object.assign(new Error("raw"), {
        code: "email_taken",
        email: "taken@example.invalid",
      }),
      message: "crm.profile.email_taken",
    },
    { error: new Error("raw server text"), message: "fallback" },
    {
      error: Object.assign(new Error("raw"), { code: "unexpected" }),
      message: "fallback",
    },
  ])("maps $error.code to $message", ({ error, message }) => {
    expect(formatWorkspaceAccessError(error, "fallback").message).toBe(message);
  });

  it("names the address that is already used", () => {
    const error = Object.assign(new Error("raw"), {
      code: "email_taken",
      email: "taken@example.invalid",
    });

    expect(formatWorkspaceAccessError(error, "fallback").args).toEqual({
      email: "taken@example.invalid",
    });
  });
});
