import { HttpError } from "ra-core";

import { fetchCampaign, fetchCampaignSummaries } from "./campaigns";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));

vi.mock("./supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: { fetch: fetchMock },
  });
  return { getSupabaseClient: () => client };
});

type Answer = (url: URL, method: string) => Response | undefined;

const answerWith = (answers: Record<string, Answer>) =>
  fetchMock.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const name = url.pathname.split("/").at(-1)!;
    const answer = answers[name]?.(url, init?.method ?? "GET");
    if (!answer) throw new Error(`Unexpected request ${url}`);
    return answer;
  });

const readRequestedTables = () =>
  fetchMock.mock.calls.map(([input]) =>
    new URL(String(input)).pathname.split("/").at(-1),
  );

const CAMPAIGN = {
  id: 7,
  name: "Anesthesia groups, January",
  goal: "Anesthesiology, 10 or more people",
  status: "needs_approval",
  owner_sales_id: 2,
  updated_at: "2027-01-02T10:00:00Z",
  preparers: [{ actor_id: "grok", sales_id: 3 }],
};
const SALES = [{ id: 3, first_name: "Grok", last_name: "Bot" }];
const SUMMARY = {
  id: 7,
  name: "Anesthesia groups, January",
  goal: "Anesthesiology, 10 or more people",
  status: "needs_approval",
  ownerSalesId: 2,
  preparedBy: "Grok Bot",
  updatedAt: "2027-01-02T10:00:00Z",
  peopleCount: 48,
  messageCount: 125,
  sentCount: null,
  repliesCount: null,
  meetingsCount: null,
};

beforeEach(() => {
  fetchMock.mockReset();
});

describe("fetchCampaignSummaries", () => {
  it("reads the counts of every campaign in one request, and names who prepared it, not its owner", async () => {
    answerWith({
      crm_campaigns: (url) => {
        expect(url.searchParams.get("people.state")).toBe("eq.included");
        expect(url.searchParams.get("status")).toBe("in.(needs_approval)");
        return Response.json([
          {
            ...CAMPAIGN,
            people: [{ count: 48 }],
            steps: [
              { messages: [{ count: 77 }] },
              { messages: [{ count: 48 }] },
            ],
          },
        ]);
      },
      sales: () => Response.json(SALES),
    });

    const campaigns = await fetchCampaignSummaries({
      statuses: ["needs_approval"],
    });

    expect(campaigns).toEqual([SUMMARY]);
    expect(readRequestedTables()).toEqual(["crm_campaigns", "sales"]);
  });

  it("counts campaign by campaign when the server refuses the embedded counts", async () => {
    const countAnswer = (count: number) =>
      new Response(null, { headers: { "Content-Range": `*/${count}` } });
    answerWith({
      crm_campaigns: (url) =>
        url.searchParams.get("select")?.includes("count")
          ? Response.json(
              { code: "PGRST200", message: "no relationship" },
              { status: 400 },
            )
          : Response.json([CAMPAIGN]),
      crm_campaign_people: (url, method) =>
        method === "HEAD" && url.searchParams.get("state") === "eq.included"
          ? countAnswer(48)
          : undefined,
      crm_campaign_messages: (_, method) =>
        method === "HEAD" ? countAnswer(125) : undefined,
      sales: () => Response.json(SALES),
    });

    expect(await fetchCampaignSummaries()).toEqual([SUMMARY]);
  });

  it.each([401, 403, 500])(
    "reports a %s at once, with its status and without a second request",
    async (status) => {
      answerWith({
        crm_campaigns: () =>
          Response.json({ code: "PGRST301", message: "refused" }, { status }),
      });

      const failure = await fetchCampaignSummaries().catch((error) => error);

      expect(failure).toBeInstanceOf(HttpError);
      expect(failure.status).toBe(status);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it("reports a lost connection without retrying", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));

    await expect(fetchCampaignSummaries()).rejects.toBeInstanceOf(HttpError);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("fetchCampaign", () => {
  it("reads the version, then every message beyond the server's page size", async () => {
    const messages = Array.from({ length: 1001 }, (_, index) => ({
      id: index + 1,
      personId: 30,
      stepId: 20,
      subject: "Hello",
      body: "Synthetic",
    }));
    const step = { id: 20, stepOrder: 1, dayOffset: 0, purpose: "Introduce" };
    const person = {
      id: 30,
      contactId: 1,
      chosenAddress: "jordan@example.invalid",
      assignedAccountId: null,
      state: "included",
      stopReason: null,
    };
    answerWith({
      campaign_version: () => Response.json("version-1"),
      crm_campaigns: () =>
        Response.json([
          {
            ...CAMPAIGN,
            audience_filter: { q: "anesthesia" },
            time_zone: "UTC",
          },
        ]),
      crm_campaign_steps: () => Response.json([step]),
      crm_campaign_people: () => Response.json([person]),
      crm_campaign_messages: ({ searchParams }) => {
        const offset = Number(searchParams.get("offset"));
        const limit = Number(searchParams.get("limit"));
        return Response.json(messages.slice(offset, offset + limit));
      },
      sales: () => Response.json(SALES),
    });

    const campaign = await fetchCampaign(7);

    expect(readRequestedTables()[0]).toBe("campaign_version");
    expect(campaign).toMatchObject({
      id: 7,
      version: "version-1",
      preparedBy: "Grok Bot",
      audienceFilter: { q: "anesthesia" },
      timeZone: "UTC",
      steps: [step],
      people: [person],
    });
    expect(campaign?.messages).toEqual(messages);
  });

  it("returns null for a campaign that does not exist", async () => {
    answerWith({
      campaign_version: () =>
        Response.json(
          { code: "P0002", hint: "crm_campaign_not_found", message: "" },
          { status: 500 },
        ),
    });

    expect(await fetchCampaign(404)).toBeNull();
  });
});
