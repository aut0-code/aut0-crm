import {
  createFakeGmail,
  googleError,
  hang,
  SYNTHETIC_MARKER,
  SYNTHETIC_SENDER,
} from "./fakeGmail.ts";
import { createGmailReader } from "./gmailReader.ts";
import { GoogleConsentError } from "./googleConsent.ts";
import type {
  ReadPageRequest,
  ReadPageResult,
  SyncSelection,
} from "./googleSync.ts";

const NOW = new Date("2027-01-01T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const SHORT_TIMEOUT_MS = 40;
const SETTLE_MS = 80;
const ACCOUNT_ID = "synthetic-account";
const MESSAGE_PATH = /^messages\/./;
const CURSOR_STORE_TOKEN = /^[A-Za-z0-9._~+/=-]{1,900}$/;
const METADATA_HEADERS = [
  "From",
  "To",
  "Cc",
  "Bcc",
  "Message-ID",
  "In-Reply-To",
  "Auto-Submitted",
  "Precedence",
  "List-Id",
  "List-Unsubscribe",
  "Subject",
];
const CONSOLE_METHODS = ["debug", "error", "info", "log", "warn"] as const;

type FakeGmail = ReturnType<typeof createFakeGmail>;

const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY_MS);

const requestFor = (overrides: Partial<ReadPageRequest> = {}) => ({
  stream: {
    accountEmail: "sales@example.test",
    accountId: ACCOUNT_ID,
    source: "gmail" as const,
  },
  selection: selecting({ labelIds: ["INBOX", "SENT"] }),
  checkpoint: null,
  pageToken: null,
  ...overrides,
});

const selecting = (gmail: SyncSelection["gmail"]): SyncSelection => ({
  gmail,
  calendar: { calendarId: "synthetic-calendar" },
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const expectPage = (result: ReadPageResult) => {
  if (!result.ok) throw new Error(`Expected a page, got ${result.reason}`);
  return result;
};

const idsOf = (pages: { items: readonly { providerItemId: string }[] }[]) =>
  pages.flatMap(({ items }) => items.map((item) => item.providerItemId));

describe("createGmailReader", () => {
  let gmail: FakeGmail;
  let getAccess: ReturnType<typeof vi.fn<AccessFn>>;
  let consoleSpies: ReturnType<typeof vi.spyOn>[];

  type AccessFn = (
    accountId: string,
    rejectedToken?: string,
  ) => Promise<string>;

  const useMailbox = (options?: Parameters<typeof createFakeGmail>[0]) => {
    gmail = createFakeGmail(options);
  };

  const readPage = (overrides?: Partial<ReadPageRequest>, timeoutMs?: number) =>
    createGmailReader({
      getAccess,
      fetch: gmail.fetch,
      now: () => NOW,
      timeoutMs,
    }).readPage(requestFor(overrides));

  const readRun = async (overrides?: Partial<ReadPageRequest>) => {
    const pages = [expectPage(await readPage(overrides))];
    for (;;) {
      const { nextPageToken } = pages[pages.length - 1];
      if (nextPageToken === null) return pages;
      expect(nextPageToken).toMatch(CURSOR_STORE_TOKEN);
      pages.push(
        expectPage(await readPage({ ...overrides, pageToken: nextPageToken })),
      );
    }
  };

  beforeEach(() => {
    useMailbox();
    getAccess = vi.fn<AccessFn>(async (_accountId, rejectedToken) =>
      rejectedToken ? "token-2" : "token-1",
    );
    consoleSpies = CONSOLE_METHODS.map((method) => vi.spyOn(console, method));
  });

  afterEach(() => {
    const logged = JSON.stringify(consoleSpies.map(({ mock }) => mock.calls));
    consoleSpies.forEach((spy) => spy.mockRestore());
    expect(logged).not.toContain("@");
    expect(logged).not.toContain(SYNTHETIC_MARKER);

    gmail.requests.forEach(({ path, url }) => {
      expect(path).toMatch(/^(?:profile|history|messages(?:\/[0-9a-f]+)?)$/);
      if (!MESSAGE_PATH.test(path)) return;
      if (url.searchParams.get("format") === "minimal") {
        expect([...url.searchParams]).toEqual([
          ["format", "minimal"],
          ["fields", "labelIds"],
        ]);
        return;
      }
      expect(url.searchParams.getAll("format")).toEqual(["metadata"]);
      expect(url.searchParams.getAll("metadataHeaders").sort()).toEqual(
        [...METADATA_HEADERS].sort(),
      );
      expect(url.searchParams.get("fields")?.split(",").sort()).toEqual([
        "id",
        "internalDate",
        "labelIds",
        "payload/headers",
        "threadId",
      ]);
    });
  });

  describe("first run", () => {
    it("returns each message once over three pages with the checkpoint from before the first list", async () => {
      const inbox = Array.from({ length: 60 }, (_, index) =>
        gmail.deliver(["INBOX"], daysAgo(1 + index / 10)),
      ).flat();
      const sent = Array.from({ length: 48 }, (_, index) =>
        gmail.deliver(["SENT"], daysAgo(1 + index / 10)),
      ).flat();
      const [toSelf] = gmail.deliver(["INBOX", "SENT"], daysAgo(3));
      gmail.deliver(["INBOX"], daysAgo(31));
      gmail.deliver(["Label_other"], daysAgo(1));
      const startHistoryId = gmail.historyId;
      let arrived: string[] = [];
      gmail.onRequest(({ url }) => {
        if (url.searchParams.has("pageToken") && arrived.length === 0) {
          arrived = gmail.deliver(["INBOX"], NOW);
        }
      });

      const pages = await readRun();
      const nextRun = await readRun({ checkpoint: pages[2].checkpoint });

      expect(pages).toHaveLength(3);
      expect(idsOf(pages).sort()).toEqual([...inbox, ...sent, toSelf].sort());
      expect(pages[2].checkpoint).toBe(startHistoryId);
      expect(gmail.historyId).not.toBe(startHistoryId);
      expect(gmail.requests[0].path).toBe("profile");
      expect(gmail.requests.filter(({ path }) => path === "profile")).toEqual([
        gmail.requests[0],
      ]);
      expect(idsOf(nextRun)).toEqual(arrived);
    });

    it.each([
      {
        change: "loses another label",
        labelSets: [["INBOX", "SENT"]],
      },
      {
        change: "moves between selected labels",
        labelSets: [["INBOX"], ["SENT"]],
      },
    ])(
      "returns a message once when it $change before every list request",
      async ({ labelSets }) => {
        const inbox = gmail.deliver(["INBOX"], daysAgo(1), 51);
        const [changing] = gmail.deliver(["SENT", "UNREAD"], daysAgo(2));
        let lists = 0;
        gmail.onRequest(({ path }) => {
          if (path !== "messages") return;
          gmail.relabel(changing, labelSets[lists % labelSets.length]);
          lists += 1;
        });

        const pages = await readRun();

        expect(idsOf(pages).sort()).toEqual([...inbox, changing].sort());
      },
    );

    it("leaves out a message that leaves the selection before its headers are read", async () => {
      const [kept] = gmail.deliver(["INBOX"], daysAgo(1));
      const [archived] = gmail.deliver(["INBOX"], daysAgo(2));
      gmail.onRequest(({ path, url }) => {
        const isHeaderRequest = url.searchParams.has("metadataHeaders");
        if (path === `messages/${archived}` && isHeaderRequest) {
          gmail.relabel(archived, []);
        }
      });

      const pages = await readRun();

      expect(idsOf(pages)).toEqual([kept]);
    });

    it("reads trashed mail only when the trash is selected", async () => {
      const [trashed] = gmail.deliver(["SENT", "TRASH"], daysAgo(1));

      const unselected = await readRun();
      const selected = await readRun({
        selection: selecting({ labelIds: ["TRASH"] }),
      });

      expect(idsOf(unselected)).toEqual([]);
      expect(idsOf(selected)).toEqual([trashed]);
    });

    it("finishes an empty mailbox with a checkpoint", async () => {
      const pages = await readRun();

      expect(idsOf(pages)).toEqual([]);
      expect(pages.at(-1)?.checkpoint).toBe(gmail.historyId);
    });
  });

  describe("later runs", () => {
    it.each([{ hasHistoryLabels: false }, { hasHistoryLabels: true }])(
      "returns only the selected messages added since the checkpoint (%o)",
      async (options) => {
        useMailbox(options);
        gmail.deliver(["INBOX"], daysAgo(2));
        const checkpoint = gmail.historyId;
        const added = [
          ...gmail.deliver(["INBOX", "UNREAD"], NOW),
          ...gmail.deliver(["SENT"], NOW),
        ];
        gmail.deliver(["DRAFT"], NOW);

        const pages = await readRun({ checkpoint });

        expect(idsOf(pages)).toEqual(added);
        expect(pages.at(-1)?.checkpoint).toBe(gmail.historyId);
      },
    );

    it.each([{ hasHistoryLabels: false }, { hasHistoryLabels: true }])(
      "asks for no headers of a message outside the selection (%o)",
      async (options) => {
        useMailbox(options);
        const checkpoint = gmail.historyId;
        const [draft] = gmail.deliver(["DRAFT"], NOW);
        const [selected] = gmail.deliver(["INBOX"], NOW);

        await readRun({ checkpoint });

        const headerPaths = gmail.requests
          .filter(({ url }) => url.searchParams.has("metadataHeaders"))
          .map(({ path }) => path);
        expect(headerPaths).toEqual([`messages/${selected}`]);
        expect(headerPaths).not.toContain(`messages/${draft}`);
      },
    );

    it("ends with a checkpoint that covers mail that arrives while it pages", async () => {
      const checkpoint = gmail.historyId;
      Array.from({ length: 51 }, () => gmail.deliver(["INBOX"], NOW));
      const firstPageHistoryId = gmail.historyId;
      gmail.onRequest(({ url }) => {
        if (url.searchParams.has("pageToken")) gmail.deliver(["INBOX"], NOW);
      });

      const pages = await readRun({ checkpoint });

      expect(pages).toHaveLength(2);
      expect(pages[1].checkpoint).toBe(firstPageHistoryId);
    });
  });

  describe("limits", () => {
    it("returns at most 50 messages a page and keeps at most five requests in flight", async () => {
      Array.from({ length: 120 }, () => gmail.deliver(["INBOX"], daysAgo(1)));

      const pages = await readRun();

      expect(pages.map(({ items }) => items.length)).toEqual([50, 50, 20]);
      expect(gmail.peakInFlight).toBe(5);
    });

    it("splits a history record with more than 50 messages", async () => {
      const checkpoint = gmail.historyId;
      const added = [
        ...gmail.deliver(["INBOX"], NOW, 120),
        ...gmail.deliver(["INBOX"], NOW),
      ];

      const pages = await readRun({ checkpoint });

      expect(pages.map(({ items }) => items.length)).toEqual([50, 50, 21]);
      expect(idsOf(pages)).toEqual(added);
    });

    it("sends no further message request after one fails", async () => {
      gmail.deliver(["INBOX"], daysAgo(1), 50);
      gmail.interceptNext(MESSAGE_PATH, () => googleError(503));

      await readPage();
      const requestsAtFailure = gmail.requests.length;
      await wait(SETTLE_MS);

      expect(gmail.requests).toHaveLength(requestsAtFailure);
      expect(requestsAtFailure).toBeLessThan(15);
    });

    it("cancels the requests still in flight when one fails", async () => {
      gmail.deliver(["INBOX"], daysAgo(1), 10);
      gmail.interceptNext(MESSAGE_PATH, () => googleError(503));
      Array.from({ length: 4 }, () => gmail.interceptNext(MESSAGE_PATH, hang));

      const result = await readPage();

      expect(result).toEqual({ ok: false, reason: "provider_unavailable" });
      expect(gmail.inFlight).toBe(0);
    });

    it.each([
      { step: "is rejected", rejectionMs: 50, refreshMs: 0, refreshes: 0 },
      { step: "is refreshed", rejectionMs: 0, refreshMs: 50, refreshes: 1 },
    ])(
      "does not retry when the token $step after another request failed",
      async ({ rejectionMs, refreshMs, refreshes }) => {
        const failureMs = 10;
        gmail.deliver(["INBOX"], daysAgo(1), 5);
        gmail.interceptNext(MESSAGE_PATH, async () => {
          await wait(failureMs);
          return googleError(429, { headers: { "Retry-After": "120" } });
        });
        gmail.interceptNext(MESSAGE_PATH, async () => {
          await wait(rejectionMs);
          return googleError(401);
        });
        Array.from({ length: 3 }, () =>
          gmail.interceptNext(MESSAGE_PATH, hang),
        );
        getAccess.mockImplementation(async (_accountId, rejectedToken) => {
          if (!rejectedToken) return "token-1";
          await wait(refreshMs);
          return "token-2";
        });

        const result = await readPage();
        await wait(SETTLE_MS);

        expect(result).toEqual({
          ok: false,
          reason: "rate_limited",
          retryAfterSeconds: 120,
        });
        const messageRequests = gmail.requests.filter(({ path }) =>
          MESSAGE_PATH.test(path),
        );
        expect(messageRequests).toHaveLength(5);
        expect(getAccess).toHaveBeenCalledTimes(1 + refreshes);
      },
    );
  });

  describe("payload", () => {
    it("holds only the capture headers, the subject and the message metadata", async () => {
      const [id] = gmail.deliver(["INBOX"], daysAgo(1));

      const [{ items }] = await readRun();

      expect(items).toEqual([
        {
          providerItemId: id,
          payload: {
            id,
            threadId: id,
            labelIds: ["INBOX"],
            internalDate: String(daysAgo(1).getTime()),
            payload: {
              headers: [
                {
                  name: "From",
                  value: `Synthetic Person <${SYNTHETIC_SENDER}>`,
                },
                { name: "To", value: "sales@example.test" },
                { name: "Subject", value: `${SYNTHETIC_MARKER} subject` },
                { name: "Message-ID", value: `<${id}@mail.example.test>` },
              ],
            },
          },
        },
      ]);
    });

    it.each([
      { request: "label check", format: "minimal" },
      { request: "header request", format: "metadata" },
    ])(
      "leaves out a message deleted between the list and its $request",
      async ({ format }) => {
        const [kept] = gmail.deliver(["INBOX"], daysAgo(1));
        const [deleted] = gmail.deliver(["INBOX"], daysAgo(2));
        const answered: string[] = [];
        gmail.onRequest(({ path, url }) => {
          if (path !== `messages/${deleted}`) return;
          answered.push(url.searchParams.get("format") ?? "");
          if (answered.at(-1) === format) gmail.remove(deleted);
        });

        const pages = await readRun();

        expect(idsOf(pages)).toEqual([kept]);
        expect(answered.at(-1)).toBe(format);
      },
    );
  });

  describe("access", () => {
    it("refreshes a rejected token once for all parallel requests", async () => {
      const ids = gmail.deliver(["INBOX"], daysAgo(1), 10);
      gmail.onRequest(({ path }) => {
        if (MESSAGE_PATH.test(path)) gmail.acceptOnly("token-2");
      });

      const page = expectPage(await readPage());

      expect(idsOf([page]).sort()).toEqual(ids);
      expect(getAccess.mock.calls).toEqual([
        [ACCOUNT_ID],
        [ACCOUNT_ID, "token-1"],
      ]);
    });

    it("reports access_revoked when the refreshed token is rejected too", async () => {
      gmail.acceptOnly("token-3");

      const result = await readPage();

      expect(result).toEqual({ ok: false, reason: "access_revoked" });
      expect(getAccess).toHaveBeenCalledTimes(2);
    });

    it.each([
      ["reconnect_required", "access_revoked"],
      ["capability_missing", "access_revoked"],
      ["connection_missing", "access_revoked"],
      ["connection_disconnected", "access_revoked"],
      ["provider_unavailable", "provider_unavailable"],
      ["storage_error", "provider_unavailable"],
    ] as const)("maps the consent error %s to %s", async (code, reason) => {
      getAccess.mockRejectedValue(new GoogleConsentError(code));

      const result = await readPage();

      expect(result).toEqual({ ok: false, reason });
    });

    it("reports access_revoked when the grant is revoked before the refresh", async () => {
      gmail.acceptOnly("token-2");
      getAccess.mockImplementation(async (_accountId, rejectedToken) => {
        if (rejectedToken) throw new GoogleConsentError("reconnect_required");
        return "token-1";
      });

      const result = await readPage();

      expect(result).toEqual({ ok: false, reason: "access_revoked" });
    });
  });

  describe("provider failures", () => {
    const quota = (reason: string) => () =>
      googleError(403, { reason, headers: { "Retry-After": "30" } });
    const unavailable = { reason: "provider_unavailable" };

    const failures = [
      [
        "a 429 with a delay",
        () => googleError(429, { headers: { "Retry-After": "120" } }),
        { reason: "rate_limited", retryAfterSeconds: 120 },
      ],
      [
        "a 429 with a date",
        () =>
          googleError(429, {
            headers: { "Retry-After": "Fri, 01 Jan 2027 12:05:00 GMT" },
          }),
        { reason: "rate_limited", retryAfterSeconds: 300 },
      ],
      [
        "a 429 that names the time only in its message",
        () =>
          googleError(429, {
            message: "Retry after 2027-01-01T12:10:00.000Z",
          }),
        { reason: "rate_limited", retryAfterSeconds: 600 },
      ],
      [
        "a 429 without a time",
        () => googleError(429),
        { reason: "rate_limited" },
      ],
      ...[
        "rateLimitExceeded",
        "userRateLimitExceeded",
        "dailyLimitExceeded",
        "quotaExceeded",
      ].map(
        (reason) =>
          [
            `a 403 ${reason}`,
            quota(reason),
            { reason: "rate_limited", retryAfterSeconds: 30 },
          ] as const,
      ),
      [
        "a 403 for a missing scope",
        () => googleError(403, { reason: "insufficientPermissions" }),
        { reason: "access_revoked" },
      ],
      ["a 503", () => googleError(503), unavailable],
      [
        "a failed connection",
        () => Promise.reject(new TypeError(SYNTHETIC_MARKER)),
        unavailable,
      ],
      [
        "a page that is not JSON",
        () => new Response(SYNTHETIC_MARKER),
        unavailable,
      ],
      [
        "an unexpected JSON shape",
        () => new Response(JSON.stringify({ labelIds: SYNTHETIC_MARKER })),
        unavailable,
      ],
    ] as const;

    // A message goes straight to its header request when the history names its labels.
    describe.each([
      { request: "a label check", hasHistoryLabels: false },
      { request: "a header request", hasHistoryLabels: true },
    ])("on $request", ({ hasHistoryLabels }) => {
      it.each(failures)("maps %s", async (_name, handler, failure) => {
        useMailbox({ hasHistoryLabels });
        const checkpoint = gmail.historyId;
        gmail.deliver(["INBOX"], NOW, 3);
        gmail.interceptNext(MESSAGE_PATH, handler);

        const result = await readPage({ checkpoint });

        expect(result).toEqual({ ok: false, ...failure });
      });

      it("maps a hung request", async () => {
        useMailbox({ hasHistoryLabels });
        const checkpoint = gmail.historyId;
        gmail.deliver(["INBOX"], NOW);
        gmail.interceptNext(MESSAGE_PATH, hang);

        const result = await readPage({ checkpoint }, SHORT_TIMEOUT_MS);

        expect(result).toEqual({ ok: false, ...unavailable });
      });
    });

    it("reports cursor_expired when the history is gone", async () => {
      const checkpoint = gmail.historyId;
      gmail.expireHistory();

      const result = await readPage({ checkpoint });

      expect(result).toEqual({ ok: false, reason: "cursor_expired" });
    });

    it("reports cursor_expired when Google refuses a stored page token", async () => {
      Array.from({ length: 51 }, () => gmail.deliver(["INBOX"], daysAgo(1)));
      const { nextPageToken } = expectPage(await readPage());
      gmail.interceptNext(/^messages$/, () => googleError(400));

      const result = await readPage({ pageToken: nextPageToken });

      expect(result).toEqual({ ok: false, reason: "cursor_expired" });
    });

    describe("a Gmail page token near the limit of the cursor store", () => {
      const LONGEST_ENCODED_POSITION = 1024;
      const LONGEST_POSITION = (LONGEST_ENCODED_POSITION / 4) * 3;

      const readPageWithGmailToken = (length: number) => {
        gmail.interceptNext(/^messages$/, () =>
          Response.json({ nextPageToken: "t".repeat(length) }),
        );
        return readPage();
      };

      const findLongestGmailToken = async () => {
        const { nextPageToken } = expectPage(await readPageWithGmailToken(1));
        return LONGEST_POSITION - atob(nextPageToken ?? "").length + 1;
      };

      it("is returned while the stored position still fits", async () => {
        const longest = await findLongestGmailToken();

        const page = expectPage(await readPageWithGmailToken(longest));

        expect(page.nextPageToken).toHaveLength(LONGEST_ENCODED_POSITION);
      });

      it("reports provider_unavailable when the stored position is too long", async () => {
        const longest = await findLongestGmailToken();

        const result = await readPageWithGmailToken(longest + 1);

        expect(result).toEqual({ ok: false, reason: "provider_unavailable" });
      });
    });

    it.each(["not-a-token", btoa("{}")])(
      "reports cursor_expired for the unreadable page token %s",
      async (pageToken) => {
        const result = await readPage({ pageToken });

        expect(result).toEqual({ ok: false, reason: "cursor_expired" });
        expect(gmail.requests).toEqual([]);
      },
    );
  });

  describe("unsupported requests", () => {
    it.each([
      [
        "a search query, which the history API cannot apply",
        {
          selection: selecting({ labelIds: ["INBOX"], query: "newer_than:1d" }),
        },
      ],
      [
        "a calendar stream",
        { stream: { ...requestFor().stream, source: "calendar" as const } },
      ],
    ])("refuses %s", async (_name, overrides) => {
      const result = await readPage(overrides);

      expect(result).toEqual({ ok: false, reason: "provider_unavailable" });
      expect(gmail.requests).toEqual([]);
    });
  });
});
