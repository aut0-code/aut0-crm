import type { SupabaseClient } from "@supabase/supabase-js";
import {
  onlineManager,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { ResourceContextProvider } from "ra-core";
import type { ReactNode } from "react";
import { render } from "vitest-browser-react";

import { createDataProvider } from "@/components/atomic-crm/providers/fakerest";
import { buildContact, createCrmDb, StoryWrapper } from "@/test/StoryWrapper";
import {
  getProspectList,
  getProspectOne,
} from "../providers/supabase/prospect-list";
import { ContactList, ContactListMobile } from "./ContactList";
import { ContactShow } from "./ContactShow";

const { mockIsMobile, readView } = vi.hoisted(() => ({
  mockIsMobile: vi.fn(),
  readView: vi.fn<(view: string) => Promise<Response>>(),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: mockIsMobile }));
vi.mock("../providers/supabase/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client: SupabaseClient = createClient("http://crm.invalid", "key", {
    auth: { persistSession: false },
    global: {
      fetch: (input) =>
        readView(new URL(String(input)).pathname.split("/").pop()!),
    },
  });
  return { getSupabaseClient: () => client };
});

const PHONE = "5550100140";
const contact = buildContact({
  id: 1,
  first_name: "Avery",
  last_name: "Test",
  email_jsonb: [],
  phone_jsonb: [{ number: PHONE, type: "Work" }],
});

const serveViews = ({ isRestricted = false } = {}) =>
  readView.mockImplementation(async (view) =>
    Response.json(
      view === "contact_restrictions"
        ? isRestricted
          ? [{ contact_id: 1 }]
          : []
        : [
            {
              contact_id: 1,
              scope: "direct",
              kind: "phone",
              value: PHONE,
              is_eligible: !isRestricted,
            },
          ],
    ),
  );

const failView = (failingView: string) => {
  serveViews({ isRestricted: true });
  const serve = readView.getMockImplementation()!;
  readView.mockImplementation(async (view) =>
    view === failingView
      ? Response.json({ message: "synthetic failure" }, { status: 500 })
      : serve(view),
  );
};

const failViewOnce = (failingView: string) => {
  failView(failingView);
  const fail = readView.getMockImplementation()!;
  let hasFailed = false;
  readView.mockImplementation((view) => {
    if (hasFailed) return new Promise(() => {});
    hasFailed = view === failingView;
    return fail(view);
  });
};

const mobileListPage = (
  <ResourceContextProvider value="contacts">
    <ContactListMobile />
  </ResourceContextProvider>
);
const desktopList = {
  surface: "desktop list",
  isMobile: false,
  failingView: "contact_outreach_eligibility",
  page: (
    <ResourceContextProvider value="contacts">
      <ContactList />
    </ResourceContextProvider>
  ),
  restrictedLabel: "Do not contact",
};
const mobileRecord = {
  restrictedLabel: "Blocked",
  surface: "mobile record",
  isMobile: true,
  failingView: "contact_restrictions",
  page: <ContactShow resource="contacts" id={1} />,
};
const desktopRecord = {
  ...mobileRecord,
  surface: "desktop record",
  isMobile: false,
  restrictedLabel: "Not contactable",
};

const renderContact = async (page: ReactNode, isMobile: boolean) => {
  mockIsMobile.mockReturnValue(isMobile);
  const crm = createDataProvider({
    db: createCrmDb({ contacts: [contact] }),
    silent: true,
  });
  let queryClient: QueryClient | null = null;
  const QueryClientListener = () => {
    queryClient = useQueryClient();
    return null;
  };
  const screen = await render(
    <StoryWrapper
      dataProvider={{
        ...crm,
        getList: (resource, params) =>
          resource === "contacts"
            ? getProspectList((rest) => crm.getList(resource, rest), params)
            : crm.getList(resource, params),
        getOne: (resource, params) =>
          resource === "contacts"
            ? getProspectOne((rest) => crm.getOne(resource, rest), params)
            : crm.getOne(resource, params),
      }}
      initialEntries={["/?tab=details"]}
    >
      <QueryClientListener />
      {page}
    </StoryWrapper>,
  );
  // The desktop header links the phone number a second time.
  const phoneLinks = () =>
    new Set(
      Array.from(screen.container.querySelectorAll('a[href^="tel:"]'), (link) =>
        link.getAttribute("href"),
      ),
    ).size;
  return {
    screen,
    phoneLinks,
    refresh: () =>
      queryClient!.refetchQueries({ queryKey: ["contacts"], type: "active" }),
  };
};

const renderReachable = async (page: ReactNode, isMobile: boolean) => {
  const rendered = await renderContact(page, isMobile);
  await expect.poll(rendered.phoneLinks).toBe(1);
  return rendered;
};

describe("outreach after a refresh of a reachable contact", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    serveViews();
    return () => {
      onlineManager.setOnline(true);
      vi.restoreAllMocks();
    };
  });

  it.each([mobileRecord])(
    "is withdrawn on the $surface when $failingView fails, until a read succeeds",
    async ({ page, isMobile, failingView }) => {
      const { screen, phoneLinks, refresh } = await renderReachable(
        page,
        isMobile,
      );

      failView(failingView);
      await refresh();

      await expect.poll(phoneLinks).toBe(0);
      await expect
        .element(screen.getByText("Avery Test").first())
        .toBeVisible();

      serveViews();
      await refresh();

      await expect.poll(phoneLinks).toBe(1);
    },
  );

  it.each([mobileRecord, desktopRecord])(
    "is withdrawn on the $surface while a failed check is retried",
    async ({ page, isMobile, failingView }) => {
      const { phoneLinks, refresh } = await renderReachable(page, isMobile);

      failViewOnce(failingView);
      void refresh();

      await expect.poll(phoneLinks).toBe(0);
    },
  );

  it.each([mobileRecord])(
    "is withdrawn on the $surface when the check cannot finish offline",
    async ({ page, isMobile, failingView }) => {
      const { phoneLinks, refresh } = await renderReachable(page, isMobile);

      onlineManager.setOnline(false);
      failView(failingView);
      void refresh();

      await expect.poll(phoneLinks).toBe(0);
    },
  );

  it.each([desktopList, mobileRecord, desktopRecord])(
    "is withdrawn on the $surface when the contact is now restricted",
    async ({ page, isMobile, restrictedLabel }) => {
      const { screen, phoneLinks, refresh } = await renderReachable(
        page,
        isMobile,
      );

      serveViews({ isRestricted: true });
      await refresh();

      await expect.element(screen.getByText(restrictedLabel)).toBeVisible();
      expect(phoneLinks()).toBe(0);
    },
  );
});

describe("the mobile list, which has no outreach links", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    serveViews();
    return () => {
      onlineManager.setOnline(true);
      vi.restoreAllMocks();
    };
  });

  it.each([
    { state: "online", isOnline: true },
    { state: "offline", isOnline: false },
  ])(
    "keeps its contacts readable when a refresh fails $state",
    async ({ isOnline }) => {
      const { screen, phoneLinks, refresh } = await renderContact(
        mobileListPage,
        true,
      );
      const row = screen.getByRole("link", { name: /^Avery Test/ });
      await expect.element(row).toMatchTextContent("Direct");

      onlineManager.setOnline(isOnline);
      failView("contact_outreach_eligibility");
      const refreshed = refresh();
      if (isOnline) await refreshed;

      await expect.element(row).toBeVisible();
      await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
      expect(phoneLinks()).toBe(0);
    },
  );

  it("marks a contact that is now restricted", async () => {
    const { screen, phoneLinks, refresh } = await renderContact(
      mobileListPage,
      true,
    );
    const row = screen.getByRole("link", { name: /^Avery Test/ });
    await expect.element(row).toMatchTextContent("Direct");

    serveViews({ isRestricted: true });
    await refresh();

    await expect.element(row).toMatchTextContent("Do not contact");
    expect(phoneLinks()).toBe(0);
  });
});
