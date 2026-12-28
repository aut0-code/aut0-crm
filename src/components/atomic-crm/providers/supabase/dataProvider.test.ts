import { beforeEach, describe, expect, it, vi } from "vitest";

import { getDataProvider } from "./dataProvider";

const rpc = vi.fn();
const upload = vi.fn();

vi.mock("./supabase", () => ({
  getSupabaseClient: () => ({
    rpc,
    auth: { getSession: async () => ({ data: { session: null } }) },
    storage: {
      from: () => ({
        upload,
        getPublicUrl: (path: string) => ({
          data: { publicUrl: `http://localhost:54321/storage/${path}` },
        }),
      }),
    },
  }),
}));

// Hoisted: config is read once, when the imports above load.
vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://localhost:54321",
    supabasePublishableKey: "test-key",
  };
});

describe("globalSearch", () => {
  it("rejects with the HTTP status so an expired session logs out", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "PGRST303", message: "JWT expired" },
      status: 401,
    });

    await expect(
      getDataProvider().globalSearch("acme", ["companies"], 10),
    ).rejects.toMatchObject({ status: 401 });
  });
});

describe("contact avatar", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    upload.mockReset().mockResolvedValue({ error: null });
    fetchMock.mockReset().mockImplementation(
      async () =>
        new Response(JSON.stringify([{ id: 1 }]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return () => vi.unstubAllGlobals();
  });

  // Body of the request that saves the contact through the REST API
  const savedContact = () => {
    const call = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/rest/v1/contacts"),
    );
    return JSON.parse(call![1].body);
  };

  const pickedPicture = () => ({
    src: "data:image/png;base64,iVBORw0KGgo=",
    title: "ada.png",
    rawFile: new File(["picture"], "ada.png", { type: "image/png" }),
  });

  it("stores a picture picked on creation and saves its public URL", async () => {
    await getDataProvider().create("contacts", {
      data: { first_name: "Ada", avatar: pickedPicture() },
    });

    expect(upload).toHaveBeenCalledTimes(1);
    const [path] = upload.mock.calls[0];
    expect(savedContact().avatar).toMatchObject({
      src: `http://localhost:54321/storage/${path}`,
      path,
      title: "ada.png",
    });
  });

  it("stores a picture picked on update and saves its public URL", async () => {
    await getDataProvider().update("contacts", {
      id: 1,
      data: { id: 1, avatar: pickedPicture() },
      previousData: { id: 1 },
    });

    expect(upload).toHaveBeenCalledTimes(1);
    const [path] = upload.mock.calls[0];
    expect(savedContact().avatar.src).toBe(
      `http://localhost:54321/storage/${path}`,
    );
  });

  it("keeps an automatically found avatar URL as is", async () => {
    const avatar = { src: "https://www.gravatar.com/avatar/abc?d=404" };

    await getDataProvider().update("contacts", {
      id: 1,
      data: { id: 1, avatar },
      previousData: { id: 1 },
    });

    expect(upload).not.toHaveBeenCalled();
    expect(savedContact().avatar).toEqual(avatar);
  });
});

describe("provider edit", () => {
  const fetchMock = vi.fn();
  const meta = { providerEdit: true };

  beforeEach(() => {
    rpc.mockReset().mockResolvedValue({
      data: [{ id: 1, revision: "revision-2" }],
      error: null,
      status: 200,
    });
    upload.mockReset().mockResolvedValue({ error: null });
    fetchMock.mockReset().mockImplementation(
      async () =>
        new Response(JSON.stringify([{ id: 1 }]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return () => vi.unstubAllGlobals();
  });

  it("creates a provider through the server rules and stores its picture", async () => {
    const { data } = await getDataProvider().create("contacts", {
      data: {
        first_name: "Test",
        avatar: {
          src: "data:image/png;base64,iVBORw0KGgo=",
          title: "test.png",
          rawFile: new File(["picture"], "test.png", { type: "image/png" }),
        },
      },
      meta,
    });

    const [path] = upload.mock.calls[0];
    expect(rpc).toHaveBeenCalledWith("save_provider_edit", {
      p_payload: {
        first_name: "Test",
        avatar: expect.objectContaining({ path }),
        channels_to_add: [],
      },
    });
    expect(data).toMatchObject({ id: 1, provider_revision: "revision-2" });
  });

  it("updates a provider through the server rules with the revision it read", async () => {
    await getDataProvider().update("contacts", {
      id: 1,
      data: { id: 1, title: "Surgeon", provider_revision: "revision-1" },
      previousData: { id: 1 },
      meta,
    });

    expect(rpc).toHaveBeenCalledWith("save_provider_edit", {
      p_payload: {
        id: 1,
        expected_revision: "revision-1",
        title: "Surgeon",
        channels_to_add: [],
      },
    });
  });

  it("rejects a save with the HTTP status so an expired session logs out", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "PGRST303", message: "JWT expired" },
      status: 401,
    });

    await expect(
      getDataProvider().create("contacts", {
        data: { first_name: "Test" },
        meta,
      }),
    ).rejects.toMatchObject({ status: 401 });
  });

  it("keeps an update without the flag, such as a new status, on the contact table", async () => {
    await getDataProvider().update("contacts", {
      id: 1,
      data: { status: "warm" },
      previousData: { id: 1 },
    });

    expect(rpc).not.toHaveBeenCalled();
    expect(String(fetchMock.mock.calls[0][0])).toContain("/rest/v1/contacts");
  });
});
