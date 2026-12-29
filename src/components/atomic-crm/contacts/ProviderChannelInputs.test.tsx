import { render } from "vitest-browser-react";
import { page as browserPage } from "vitest/browser";

import { createDataProvider } from "@/components/atomic-crm/providers/fakerest";
import {
  buildCompany,
  buildContact,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { getProspectOne } from "../providers/supabase/prospect-list";
import {
  createProvider,
  getProvider,
  updateProvider,
  type ProviderChannelDraft,
} from "../providers/supabase/provider-edit";

const { mockIsMobile, answer } = vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
  return {
    mockIsMobile: vi.fn(),
    answer: vi.fn<(path: string, body: any) => Response>(),
  };
});
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: mockIsMobile }));
vi.mock("../providers/supabase/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input, init) =>
        answer(
          new URL(String(input)).pathname.split("/").pop()!,
          init?.body ? JSON.parse(String(init.body)) : null,
        ),
    },
  });
  return { getSupabaseClient: () => client };
});

const HARBOR = 10;
const OFFICE_EMAIL = "office@example.invalid";
const DIRECT_PHONE = "202-555-0101";
const NO_CHANNEL = "No email or phone number yet. You can save without one.";

const VIEWPORTS = [
  { surface: "desktop page", width: 1280, height: 800 },
  { surface: "mobile sheet", width: 390, height: 844 },
];

const failure = (hint?: string) =>
  Response.json({ message: "synthetic failure", hint }, { status: 400 });

const startServer = () => {
  let channels: ProviderChannelDraft[] = [];
  const saves: Record<string, any>[] = [];
  const revision = () => `revision-${saves.length}`;
  answer.mockImplementation((path, body) => {
    if (path === "get_provider_revision") return Response.json(revision());
    if (path === "contact_outreach_eligibility") {
      return Response.json(
        channels.map((channel) => ({
          contact_id: 1,
          company_id: channel.scope === "shared" ? HARBOR : null,
          is_eligible: true,
          denial: null,
          ...channel,
        })),
      );
    }
    if (path !== "save_provider_edit") return Response.json([]);
    const { p_payload: payload } = body;
    if (payload.id && payload.expected_revision !== revision()) {
      return failure("crm_provider_conflict");
    }
    channels = [...channels, ...payload.channels_to_add];
    saves.push(payload);
    return Response.json([{ id: 1, revision: revision() }]);
  });
  return { saves };
};

const renderCrm = async (
  { width, height }: { width: number; height: number },
  path: string,
) => {
  await browserPage.viewport(width, height);
  mockIsMobile.mockReturnValue(width < 768);
  const crm = createDataProvider({
    db: createCrmDb({
      contacts: [
        buildContact({
          id: 1,
          first_name: "Avery",
          last_name: "Test",
          company_id: HARBOR,
          email_jsonb: [],
        }),
      ],
      companies: [buildCompany({ id: HARBOR, name: "Harbor" })],
    }),
    silent: true,
  });
  return render(
    <StoryWrapper
      initialEntries={[path]}
      dataProvider={{
        ...crm,
        getOne: (resource: string, params: any) => {
          if (resource !== "contacts") return crm.getOne(resource, params);
          const { providerEdit, ...meta } = params.meta ?? {};
          const getContact = (contactParams: any) =>
            getProspectOne((rest) => crm.getOne(resource, rest), contactParams);
          return providerEdit
            ? getProvider(getContact, { ...params, meta })
            : getContact(params);
        },
        create: (resource: string, params: any) =>
          params.meta?.providerEdit
            ? createProvider(params)
            : crm.create(resource, params),
        update: (resource: string, params: any) =>
          params.meta?.providerEdit
            ? updateProvider(params)
            : crm.update(resource, params),
      }}
    >
      {null}
    </StoryWrapper>,
  );
};

type Screen = Awaited<ReturnType<typeof renderCrm>>;

const openEdit = (screen: Screen, width: number) =>
  width < 768
    ? screen.getByRole("button", { name: "Edit", exact: true }).click()
    : screen.getByRole("link", { name: "Edit contact" }).click();

const addChannel = async (
  screen: Screen,
  scope: string,
  kind: string,
  value: string,
) => {
  await screen.getByRole("button", { name: "Add email or phone" }).click();
  await screen.getByRole("radio", { name: scope }).click();
  await screen.getByRole("radio", { name: kind }).click();
  await screen.getByLabelText("Email or phone number").fill(value);
};

const save = (screen: Screen) =>
  screen.getByRole("button", { name: "Save", exact: true }).click();

describe.each(VIEWPORTS)("provider channels in the $surface", (viewport) => {
  const { width } = viewport;

  it("adds a shared channel and then a direct one without a reload in between", async () => {
    const { saves } = startServer();
    const screen = await renderCrm(viewport, "/contacts/1/show");

    await openEdit(screen, width);
    await expect.element(screen.getByText(NO_CHANNEL)).toBeVisible();
    await addChannel(screen, "Shared office", "Email", OFFICE_EMAIL);
    await save(screen);
    await expect.poll(() => saves.length).toBe(1);
    await expect.element(screen.getByText(NO_CHANNEL)).not.toBeInTheDocument();

    await openEdit(screen, width);
    const saved = screen.getByRole("list", {
      name: "Saved emails and phone numbers",
    });
    await expect
      .element(saved.getByRole("listitem"))
      .toHaveTextContent(`${OFFICE_EMAIL}Shared office`);
    await addChannel(screen, "Direct", "Phone", DIRECT_PHONE);
    await save(screen);

    await expect.poll(() => saves.length).toBe(2);
    expect(saves.map(({ channels_to_add }) => channels_to_add)).toEqual([
      [{ scope: "shared", kind: "email", value: OFFICE_EMAIL }],
      [{ scope: "direct", kind: "phone", value: DIRECT_PHONE }],
    ]);
  });

  it("offers a retry in place of the form when the channels cannot be read", async () => {
    startServer();
    const serve = answer.getMockImplementation()!;
    const screen = await renderCrm(viewport, "/contacts/1/show");
    await expect
      .element(screen.getByText("Avery Test").first())
      .toBeInTheDocument();
    answer.mockImplementation((path, body) =>
      path === "get_provider_revision" ? failure() : serve(path, body),
    );

    await openEdit(screen, width);
    await expect
      .element(screen.getByRole("alert"))
      .toMatchTextContent("Error loading contact");
    const saveButton = screen.getByRole("button", { name: "Save" });
    expect(saveButton.query()).toBeNull();

    answer.mockImplementation(serve);
    await screen.getByRole("button", { name: "Retry" }).click();

    await expect.element(screen.getByText(NO_CHANNEL)).toBeVisible();
    await expect.element(saveButton).toBeVisible();
  });

  it("keeps the form and its input when the server refuses the channel", async () => {
    const { saves } = startServer();
    const screen = await renderCrm(viewport, "/contacts/1/show");
    await openEdit(screen, width);
    await addChannel(screen, "Direct", "Phone", "555");

    await save(screen);

    await expect
      .element(screen.getByText(/phone number of 7 to 20 digits/))
      .toBeVisible();
    await expect
      .element(screen.getByLabelText("Email or phone number"))
      .toHaveValue("555");
    expect(saves).toEqual([]);
  });
});

it("creates a provider without a channel and drops a row left blank", async () => {
  const { saves } = startServer();
  const screen = await renderCrm(VIEWPORTS[0], "/contacts/create");
  await expect.element(screen.getByText(NO_CHANNEL)).toBeVisible();
  await screen.getByLabelText(/first name/i).fill("Avery");
  await screen.getByLabelText(/last name/i).fill("Test");
  await screen.getByRole("button", { name: "Add email or phone" }).click();

  await save(screen);

  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({
    first_name: "Avery",
    last_name: "Test",
    channels_to_add: [],
  });
});
