import { render } from "vitest-browser-react";
import { page as browserPage, userEvent } from "vitest/browser";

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
import type { Contact } from "../types";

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
const LAKESIDE = 11;
const OFFICE_EMAIL = "office@example.invalid";
const DIRECT_PHONE = "202-555-0101";
const SAVE = /^Save( contact)?$/;
const NO_CHANNEL = "No email or phone number yet. You can save without one.";

const VIEWPORTS = [
  { surface: "desktop page", width: 1280, height: 800 },
  { surface: "mobile sheet", width: 390, height: 844 },
];

const failure = (hint?: string) =>
  Response.json({ message: "synthetic failure", hint }, { status: 400 });

const startServer = () => {
  let channels: ProviderChannelDraft[] = [];
  let otherSaves = 0;
  const saves: Record<string, any>[] = [];
  const revision = () => `revision-${saves.length}-${otherSaves}`;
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
  return {
    saves,
    saveElsewhere: async (
      { crm }: Pick<Screen, "crm">,
      data: Partial<Contact>,
      channel?: ProviderChannelDraft,
    ) => {
      await crm.update("contacts", { id: 1, data, previousData: { id: 1 } });
      if (channel) channels = [...channels, channel];
      otherSaves += 1;
    },
  };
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
          tags: [1],
        }),
      ],
      tags: [
        { id: 1, name: "Owner operator", color: "#eddcd2" },
        { id: 2, name: "Colorado", color: "#fff1e6" },
        { id: 3, name: "Second site", color: "#fde2e4" },
      ],
      companies: [
        buildCompany({ id: HARBOR, name: "Harbor" }),
        buildCompany({ id: LAKESIDE, name: "Lakeside" }),
      ],
    }),
    silent: true,
  });
  const screen = await render(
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
  return { ...screen, crm };
};

type Screen = Awaited<ReturnType<typeof renderCrm>>;

const openEdit = async (screen: Screen) => {
  await screen.getByRole("button", { name: "More contact actions" }).click();
  await screen.getByRole("menuitem", { name: "Edit contact" }).click();
};

const VALUE_LABELS = { email: "Email address", phone: "Phone number" };

const addChannel = async (
  screen: Screen,
  scope: "Direct" | "Shared office",
  kind: keyof typeof VALUE_LABELS,
  value: string,
) => {
  await screen.getByRole("button", { name: `Add ${kind}` }).click();
  const type = screen.getByRole("combobox", { name: "Type" });
  await expect.element(type).toHaveTextContent("Direct");
  if (scope !== "Direct") {
    await type.click();
    await screen.getByRole("option", { name: scope }).click();
    await expect.element(type).toHaveTextContent(scope);
  }
  await screen.getByLabelText(VALUE_LABELS[kind]).fill(value);
};

const toggleTag = async (screen: Screen, name: string) => {
  await screen.getByRole("combobox", { name: "Tags" }).click();
  await screen.getByRole("option", { name }).click();
  await userEvent.keyboard("{Escape}");
};

const save = (screen: Screen) =>
  screen.getByRole("button", { name: SAVE }).click();

describe.each(VIEWPORTS)("provider channels in the $surface", (viewport) => {
  it("adds a shared channel and then a direct one without a reload in between", async () => {
    const { saves } = startServer();
    const screen = await renderCrm(viewport, "/contacts/1/show");

    await openEdit(screen);
    await expect.element(screen.getByText(NO_CHANNEL)).toBeVisible();
    await addChannel(screen, "Shared office", "email", OFFICE_EMAIL);
    await save(screen);
    await expect.poll(() => saves.length).toBe(1);
    await expect.element(screen.getByText(NO_CHANNEL)).not.toBeInTheDocument();

    await openEdit(screen);
    const saved = screen.getByRole("list", {
      name: "Saved emails and phone numbers",
    });
    await expect
      .element(saved.getByRole("listitem"))
      .toHaveTextContent(`${OFFICE_EMAIL}Shared office`);
    await addChannel(screen, "Direct", "phone", DIRECT_PHONE);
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

    await openEdit(screen);
    await expect
      .element(screen.getByRole("alert"))
      .toMatchTextContent("Error loading contact");
    const saveButton = screen.getByRole("button", { name: SAVE });
    expect(saveButton.query()).toBeNull();

    answer.mockImplementation(serve);
    await screen.getByRole("button", { name: "Retry" }).click();

    await expect.element(screen.getByText(NO_CHANNEL)).toBeVisible();
    await expect.element(saveButton).toBeVisible();
  });

  it("marks an invalid channel in its row, keeps the input and sends nothing", async () => {
    const { saves } = startServer();
    const screen = await renderCrm(viewport, "/contacts/1/show");
    const email = screen.getByLabelText("Email address");
    const phone = screen.getByLabelText("Phone number");
    await openEdit(screen);
    await addChannel(screen, "Direct", "email", "not-an-email");

    await save(screen);
    await expect
      .element(email)
      .toHaveAccessibleDescription("Enter a valid email address.");
    await expect.element(email).toHaveValue("not-an-email");

    await screen.getByRole("button", { name: "Remove email" }).click();
    await addChannel(screen, "Direct", "phone", "555");
    await expect
      .element(phone)
      .toHaveAccessibleDescription("Enter a phone number of 7 to 20 digits.");
    expect(saves).toEqual([]);

    await screen.getByLabelText("Close toast").click();
    await phone.fill(DIRECT_PHONE);
    await save(screen);

    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0].channels_to_add).toEqual([
      { scope: "direct", kind: "phone", value: DIRECT_PHONE },
    ]);
  });

  it("sends only the rows left after one is removed", async () => {
    const { saves } = startServer();
    const screen = await renderCrm(viewport, "/contacts/1/show");
    const email = screen.getByLabelText("Email address");
    await openEdit(screen);
    await addChannel(screen, "Direct", "phone", DIRECT_PHONE);
    await screen.getByRole("button", { name: "Add email" }).click();
    await email.fill("not-an-email");

    await screen.getByRole("button", { name: "Remove email" }).click();
    await expect.element(email).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Add email" }))
      .toHaveFocus();
    await save(screen);

    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0].channels_to_add).toEqual([
      { scope: "direct", kind: "phone", value: DIRECT_PHONE },
    ]);
  });

  it("keeps the chosen tags and writes none when the save is refused", async () => {
    const { saves } = startServer();
    const serve = answer.getMockImplementation()!;
    answer.mockImplementation((path, body) =>
      path === "save_provider_edit" ? failure() : serve(path, body),
    );
    const screen = await renderCrm(viewport, "/contacts/1/show");
    const tags = screen.getByRole("combobox", { name: "Tags" });
    await openEdit(screen);
    await expect.element(tags).toHaveTextContent("Owner operator");
    await toggleTag(screen, "Colorado");

    await save(screen);

    await expect
      .element(screen.getByText("The provider could not be saved. Try again."))
      .toBeVisible();
    await expect.element(tags).toHaveTextContent("Owner operator, Colorado");
    expect(saves).toEqual([]);
    expect(answer.mock.calls.map(([path]) => path)).not.toContain("contacts");
  });

  it("names the tags someone else changed and saves them with the user's own", async () => {
    const { saves, saveElsewhere } = startServer();
    const screen = await renderCrm(viewport, "/contacts/1/show");
    const alert = screen.getByRole("alert");
    const tags = screen.getByRole("combobox", { name: "Tags" });
    await openEdit(screen);
    await expect.element(tags).toHaveTextContent("Owner operator");
    await toggleTag(screen, "Colorado");
    await saveElsewhere(screen, { tags: [3] });

    await save(screen);

    await expect
      .element(alert)
      .toMatchTextContent("Tags added by someone else: Second site");
    await expect
      .element(alert)
      .toMatchTextContent("Tags removed by someone else: Owner operator");
    await expect.element(tags).toHaveTextContent("Second site, Colorado");
    expect(saves).toEqual([]);

    await save(screen);

    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0]).toMatchObject({
      expected_revision: "revision-0-1",
      tags: [3, 2],
    });
  });

  it.each([
    {
      change: "removes and then adds back a tag",
      first: [],
      second: [1],
      firstReport: "Tags removed by someone else: Owner operator",
      secondReport: "Tags added by someone else: Owner operator",
      saved: [1, 2],
    },
    {
      change: "adds and then removes a tag",
      first: [1, 3],
      second: [1],
      firstReport: "Tags added by someone else: Second site",
      secondReport: "Tags removed by someone else: Second site",
      saved: [1, 2],
    },
  ])(
    "reports each conflict's own tag changes when someone else $change",
    async ({ first, second, firstReport, secondReport, saved }) => {
      const { saves, saveElsewhere } = startServer();
      const screen = await renderCrm(viewport, "/contacts/1/show");
      const alert = screen.getByRole("alert");
      await openEdit(screen);
      await screen.getByLabelText("Title or specialty").fill("My title");
      await toggleTag(screen, "Colorado");
      await saveElsewhere(screen, { tags: first });
      await save(screen);
      await expect.element(alert).toMatchTextContent(firstReport);

      await saveElsewhere(screen, { tags: second, background: "Second" });
      await save(screen);

      await expect
        .element(screen.getByLabelText("Background"))
        .toHaveValue("Second");
      await expect.element(alert).toMatchTextContent(secondReport);
      await expect.element(alert).not.toMatchTextContent(firstReport);
      await save(screen);
      await expect.poll(() => saves.length).toBe(1);
      expect(saves[0]).toMatchObject({
        expected_revision: "revision-0-2",
        title: "My title",
        tags: saved,
      });
    },
  );

  it("sends no gender after the select is cleared", async () => {
    const { saves } = startServer();
    const screen = await renderCrm(viewport, "/contacts/1/show");
    const gender = screen.getByRole("combobox", { name: "Gender" });
    await openEdit(screen);
    await expect.element(gender).toHaveTextContent("She/Her");

    await screen.getByRole("button", { name: "Clear value" }).click();
    await save(screen);

    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0].gender).toBeNull();
  });

  it("merges a concurrent change into the form and saves on the next press", async () => {
    const { saves, saveElsewhere } = startServer();
    const screen = await renderCrm(viewport, "/contacts/1/show");
    const alert = screen.getByRole("alert");
    const title = screen.getByLabelText("Title or specialty");
    await openEdit(screen);
    await title.fill("My title");
    await addChannel(screen, "Shared office", "email", OFFICE_EMAIL);
    await saveElsewhere(
      screen,
      {
        title: "Their title",
        background: "Their background",
        company_id: LAKESIDE,
      },
      { scope: "direct", kind: "phone", value: DIRECT_PHONE },
    );

    await save(screen);

    await expect.element(alert).toMatchTextContent("Someone else changed");
    await expect.element(alert).toHaveFocus();
    await expect
      .element(alert.getByRole("listitem"))
      .toHaveTextContent("Title: Their title");
    await expect.element(title).toHaveValue("My title");
    await expect
      .element(screen.getByLabelText("Email address"))
      .toHaveValue(OFFICE_EMAIL);
    await expect
      .element(screen.getByLabelText("Background"))
      .toHaveValue("Their background");
    await expect
      .element(screen.getByRole("combobox", { name: "Practice" }))
      .toHaveTextContent("Lakeside");
    await expect
      .element(
        screen
          .getByRole("list", { name: "Saved emails and phone numbers" })
          .getByRole("listitem"),
      )
      .toHaveTextContent(`${DIRECT_PHONE}Direct`);
    expect(saves).toEqual([]);

    await save(screen);

    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0]).toMatchObject({
      expected_revision: "revision-0-1",
      title: "My title",
      background: "Their background",
      company_id: LAKESIDE,
      channels_to_add: [
        { scope: "shared", kind: "email", value: OFFICE_EMAIL },
      ],
    });
  });

  it("keeps the input of both rounds when a second change is refused", async () => {
    const { saves, saveElsewhere } = startServer();
    const screen = await renderCrm(viewport, "/contacts/1/show");
    const conflicts = screen.getByRole("alert").getByRole("listitem");
    await openEdit(screen);
    await screen.getByLabelText("Title or specialty").fill("My title");
    await toggleTag(screen, "Owner operator");
    await toggleTag(screen, "Colorado");
    await saveElsewhere(screen, {
      title: "Their title",
      background: "First",
      tags: [1, 3],
    });
    await save(screen);
    await expect.element(conflicts).toHaveTextContent("Title: Their title");

    await saveElsewhere(screen, { company_id: LAKESIDE, background: "Second" });
    await save(screen);

    await expect
      .element(screen.getByLabelText("Background"))
      .toHaveValue("Second");
    await expect.element(conflicts).toHaveTextContent("Title: Their title");
    await expect
      .element(screen.getByLabelText("Title or specialty"))
      .toHaveValue("My title");
    await save(screen);
    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0]).toMatchObject({
      expected_revision: "revision-0-2",
      title: "My title",
      background: "Second",
      company_id: LAKESIDE,
      tags: [3, 2],
    });
  });

  it("keeps the input and offers a retry when the latest record cannot be read", async () => {
    const { saves, saveElsewhere } = startServer();
    const serve = answer.getMockImplementation()!;
    const screen = await renderCrm(viewport, "/contacts/1/show");
    const alert = screen.getByRole("alert");
    await openEdit(screen);
    await screen.getByLabelText("Title or specialty").fill("My title");
    await addChannel(screen, "Direct", "phone", DIRECT_PHONE);
    await saveElsewhere(screen, { background: "Their background" });
    answer.mockImplementation((path, body) =>
      path === "get_provider_revision" ? failure() : serve(path, body),
    );

    await save(screen);
    await expect
      .element(alert)
      .toMatchTextContent("The latest values could not be loaded.");
    await expect
      .element(screen.getByLabelText("Title or specialty"))
      .toHaveValue("My title");
    await expect
      .element(screen.getByLabelText("Phone number"))
      .toHaveValue(DIRECT_PHONE);

    answer.mockImplementation(serve);
    await alert.getByRole("button", { name: "Retry" }).click();
    await expect
      .element(screen.getByLabelText("Background"))
      .toHaveValue("Their background");
    await expect.element(alert).toHaveFocus();
    await save(screen);

    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0]).toMatchObject({
      expected_revision: "revision-0-1",
      title: "My title",
      background: "Their background",
      channels_to_add: [
        { scope: "direct", kind: "phone", value: DIRECT_PHONE },
      ],
    });
  });
});

it("creates a provider without a channel and drops a row left blank", async () => {
  const { saves } = startServer();
  const screen = await renderCrm(VIEWPORTS[0], "/contacts/create");
  await expect.element(screen.getByText(NO_CHANNEL)).toBeVisible();
  await screen.getByLabelText(/first name/i).fill("Avery");
  await screen.getByLabelText(/last name/i).fill("Test");
  await screen.getByRole("button", { name: "Add email" }).click();

  await save(screen);

  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({
    first_name: "Avery",
    last_name: "Test",
    channels_to_add: [],
  });
});

it("lists saved channels with their label and nothing to edit or remove", async () => {
  const { saveElsewhere } = startServer();
  const screen = await renderCrm(VIEWPORTS[0], "/contacts/1/show");
  await saveElsewhere(
    screen,
    {},
    { scope: "shared", kind: "email", value: OFFICE_EMAIL },
  );

  await openEdit(screen);

  const saved = screen.getByRole("list", {
    name: "Saved emails and phone numbers",
  });
  await expect
    .element(saved.getByRole("listitem"))
    .toHaveTextContent(`${OFFICE_EMAIL}Shared office`);
  expect(saved.getByRole("button").query()).toBeNull();
  expect(screen.getByLabelText("Email address").query()).toBeNull();
});

it("asks for a company before a shared office channel can be saved", async () => {
  const { saves } = startServer();
  const screen = await renderCrm(VIEWPORTS[0], "/contacts/create");
  await screen.getByLabelText(/first name/i).fill("Avery");
  await screen.getByLabelText(/last name/i).fill("Test");
  await addChannel(screen, "Shared office", "email", OFFICE_EMAIL);

  await save(screen);

  const value = screen.getByLabelText("Email address");
  await expect
    .element(value)
    .toHaveAccessibleDescription(
      "Choose a company before you add its shared channel.",
    );
  await expect.element(value).toHaveValue(OFFICE_EMAIL);
  expect(saves).toEqual([]);
});
