import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createProvider,
  getProvider,
  updateProvider,
  type ProviderChannelDraft,
} from "./provider-edit";

// Hoisted: config is read once, when the imports above load.
vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://localhost:54321",
    supabasePublishableKey: "test-key",
  };
});

const CONTACT_ID = 7;
const PRACTICE_ID = 3;
const REVISION = "a".repeat(32);
const NEXT_REVISION = "b".repeat(32);

const contact = {
  id: CONTACT_ID,
  first_name: "Test",
  last_name: "Provider",
  company_id: PRACTICE_ID,
  email_jsonb: [{ email: "legacy@example.invalid", type: "Work" }],
  tags: [1],
  nb_tasks: 2,
};

const officeChannel: ProviderChannelDraft = {
  scope: "shared",
  kind: "email",
  value: "office@example.invalid",
};

type Reply = { status: number; body: unknown };

const fetchMock = vi.fn<typeof fetch>();
let replies: Record<string, Reply> = {};

const pathOf = (input: unknown) =>
  new URL(String(input)).pathname.replace("/rest/v1/", "");

const refuse = (path: string, status: number, code: string, hint?: string) => {
  replies = {
    ...replies,
    [path]: { status, body: { code, hint, message: `raw message ${code}` } },
  };
};

const requestedPaths = () => fetchMock.mock.calls.map(([url]) => pathOf(url));

const savedPayload = () => {
  const call = fetchMock.mock.calls.find(
    ([url]) => pathOf(url) === "rpc/save_provider_edit",
  );
  return JSON.parse(String(call![1]!.body)).p_payload;
};

beforeEach(() => {
  replies = {
    "rpc/get_provider_revision": { status: 200, body: REVISION },
    "rpc/save_provider_edit": {
      status: 200,
      body: [{ id: CONTACT_ID, revision: NEXT_REVISION }],
    },
    contact_outreach_eligibility: { status: 200, body: [] },
    contacts: { status: 200, body: null },
  };
  fetchMock.mockReset().mockImplementation(async (input) => {
    const { status, body } = replies[pathOf(input)];
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return () => vi.unstubAllGlobals();
});

describe("getProvider", () => {
  const readContact = async () => ({ data: contact });

  it("adds the revision and an empty channel list to a provider without a channel", async () => {
    const { data } = await getProvider(readContact, { id: CONTACT_ID });

    expect(data).toEqual({
      ...contact,
      provider_revision: REVISION,
      provider_channels: [],
    });
  });

  it("tells direct channels from shared ones", async () => {
    const channels = [
      {
        scope: "direct",
        company_id: null,
        kind: "phone",
        value: "202-555-0101",
        is_eligible: true,
      },
      { ...officeChannel, company_id: PRACTICE_ID, is_eligible: false },
    ];
    replies.contact_outreach_eligibility.body = channels;

    const { data } = await getProvider(readContact, { id: CONTACT_ID });

    expect(data.provider_channels).toEqual(channels);
  });

  it("reads the revision first, so a change during the read is a conflict later", async () => {
    await getProvider(
      async () => {
        expect(requestedPaths()).toEqual(["rpc/get_provider_revision"]);
        return { data: contact };
      },
      { id: CONTACT_ID },
    );

    expect.assertions(1);
  });

  it.each(["rpc/get_provider_revision", "contact_outreach_eligibility"])(
    "rejects with the HTTP status when %s refuses an expired session",
    async (path) => {
      refuse(path, 401, "PGRST303");

      await expect(
        getProvider(readContact, { id: CONTACT_ID }),
      ).rejects.toMatchObject({ status: 401 });
    },
  );
});

describe("createProvider", () => {
  it("saves a provider without a channel and returns its id and revision", async () => {
    const { data } = await createProvider({
      data: {
        first_name: "Test",
        last_name: "Provider",
        email_jsonb: [],
        tags: [],
      },
    });

    expect(savedPayload()).toEqual({
      first_name: "Test",
      last_name: "Provider",
      channels_to_add: [],
    });
    expect(data).toMatchObject({
      id: CONTACT_ID,
      first_name: "Test",
      provider_revision: NEXT_REVISION,
    });
  });

  it("refuses a phone number padded to 41 characters without a request", async () => {
    const value = "202-555-0101".padEnd(41, " ");

    await expect(
      createProvider({
        data: {
          first_name: "Test",
          channels_to_add: [{ scope: "direct", kind: "phone", value }],
        },
      }),
    ).rejects.toMatchObject({
      status: 400,
      body: { hint: "crm_channel_invalid" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("updateProvider", () => {
  const update = (changes: Record<string, unknown> = {}) =>
    updateProvider({
      id: CONTACT_ID,
      data: { ...contact, provider_revision: REVISION, ...changes },
      previousData: { ...contact, provider_revision: NEXT_REVISION },
    });

  it("sends the revision of the edited record with the fields and the new channels", async () => {
    const { data } = await update({ channels_to_add: [officeChannel] });

    expect(savedPayload()).toEqual({
      id: CONTACT_ID,
      expected_revision: REVISION,
      first_name: "Test",
      last_name: "Provider",
      company_id: PRACTICE_ID,
      channels_to_add: [officeChannel],
    });
    expect(data.provider_revision).toBe(NEXT_REVISION);
    expect(data).not.toHaveProperty("channels_to_add");
  });

  it.each([
    ["an email without a domain", "email", "office"],
    ["an email with a space", "email", "of fice@example.invalid"],
    ["an email with two addresses", "email", "a@b@example.invalid"],
    ["a blank email", "email", "  "],
    [
      "an email of 255 characters",
      "email",
      `${"a".repeat(239)}@example.invalid`,
    ],
    ["a phone number of 6 digits", "phone", "555-010"],
    ["a phone number of 21 digits", "phone", "202555010120255501012"],
    ["a phone number with letters", "phone", "202-555-0101 ext"],
    ["a phone number of 41 characters", "phone", `2025550${"-".repeat(33)}1`],
    [
      "a phone number padded to 41 characters",
      "phone",
      "202-555-0101".padEnd(41, " "),
    ],
  ] as const)("refuses %s without a request", async (_, kind, value) => {
    const invalid = { scope: "direct", kind, value };

    await expect(
      update({ channels_to_add: [officeChannel, invalid] }),
    ).rejects.toMatchObject({
      status: 400,
      body: { hint: "crm_channel_invalid" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["email", `${"a".repeat(238)}@example.invalid`],
    ["phone", "555-0101"],
    ["phone", "+1 (202) 555.0101"],
    ["phone", "202-555-0101".padEnd(40, " ")],
  ] as const)("accepts the %s %s", async (kind, value) => {
    await update({ channels_to_add: [{ scope: "direct", kind, value }] });

    expect(savedPayload().channels_to_add).toEqual([
      { scope: "direct", kind, value },
    ]);
  });

  it.each([
    [
      500,
      "40001",
      "crm_provider_conflict",
      "This provider changed after you opened it, so nothing was saved. Check the latest values, then save again.",
    ],
    [
      400,
      "22023",
      "crm_channel_invalid",
      "Enter a valid email address or a phone number of 7 to 20 digits.",
    ],
    [
      400,
      "22023",
      "crm_channel_company_required",
      "Link the provider to the practice before you add its shared channel.",
    ],
    [
      400,
      "22023",
      "crm_provider_not_found",
      "This provider was not found, or you cannot access it.",
    ],
    [
      403,
      "42501",
      undefined,
      "You do not have permission to save this provider.",
    ],
    [500, "XX000", undefined, "The provider could not be saved. Try again."],
  ])(
    "explains a refused save (%i, %s, %s) and keeps its code",
    async (status, code, hint, message) => {
      refuse("rpc/save_provider_edit", status, code, hint);

      await expect(update()).rejects.toMatchObject({
        status,
        message,
        body: { code },
      });
    },
  );

  it("reports only a conflict as a form error, so the form can resolve it", async () => {
    refuse("rpc/save_provider_edit", 500, "40001", "crm_provider_conflict");
    await expect(update()).rejects.toMatchObject({
      body: {
        hint: "crm_provider_conflict",
        errors: {
          root: { serverError: expect.stringContaining("nothing was saved") },
        },
      },
    });

    refuse("rpc/save_provider_edit", 400, "22023", "crm_provider_not_found");
    await expect(update()).rejects.not.toHaveProperty("body.errors");
  });

  it("writes changed tags before the other fields", async () => {
    await update({ tags: [1, 2] });

    expect(requestedPaths()).toEqual([
      "rpc/get_provider_revision",
      "contacts",
      "rpc/save_provider_edit",
    ]);
    const [url, init] = fetchMock.mock.calls[1];
    expect(new URL(String(url)).searchParams.get("id")).toBe(
      `eq.${CONTACT_ID}`,
    );
    expect(init!.method).toBe("PATCH");
    expect(JSON.parse(String(init!.body))).toEqual({ tags: [1, 2] });
  });

  it("leaves unchanged tags alone", async () => {
    await update({ title: "Surgeon" });

    expect(requestedPaths()).toEqual(["rpc/save_provider_edit"]);
  });

  it("saves nothing when the tags are refused", async () => {
    refuse("contacts", 403, "42501");

    await expect(update({ tags: [] })).rejects.toMatchObject({
      status: 403,
      message: "You do not have permission to save this provider.",
    });
    expect(requestedPaths()).not.toContain("rpc/save_provider_edit");
  });

  it("does not write the tags of an edit that a conflict refuses", async () => {
    replies["rpc/get_provider_revision"].body = NEXT_REVISION;
    refuse("rpc/save_provider_edit", 500, "40001", "crm_provider_conflict");

    await expect(update({ tags: [] })).rejects.toMatchObject({
      body: { hint: "crm_provider_conflict" },
    });
    expect(requestedPaths()).not.toContain("contacts");
  });

  it("rejects with the HTTP status so an expired session logs out", async () => {
    refuse("rpc/save_provider_edit", 401, "PGRST303");

    await expect(update()).rejects.toMatchObject({ status: 401 });
  });
});
