import { translateGmailPage } from "../_shared/gmailCapture.ts";
import {
  GoogleConsentError,
  type GoogleConsentErrorCode,
} from "../_shared/googleConsent.ts";
import { TransportRejectedError } from "../_shared/outbox.ts";
import {
  buildRawPlainTextEmail,
  createGmailSender,
  GmailDeliveryUnknownError,
  type FindSentMessageInput,
  type RawPlainTextEmailInput,
} from "./gmailSender.ts";

const MARKER = "SYNTH-SENSITIVE";
const ACCOUNT_ID = "synthetic-account";
const SALES = "sales@example.test";
const JANE = "jane@clinic.example.test";
const OMAR = "omar@clinic.example.test";
const SUBJECT = `${MARKER} follow-up`;
const CLAIMED_AT = new Date("2027-01-01T12:00:00.000Z");
const SENT_AT = CLAIMED_AT.getTime() + 2_000;
const NOW = new Date("2027-01-01T12:10:00.000Z");
const SHORT_TIMEOUT_MS = 40;
const API_PATH = "/gmail/v1/users/me/";
const REPLACED_MESSAGE_ID = "<CAReplaced+Id@mail.example.test>";
const SENT_ID = "18c00000000000aa";
const THREAD_ID = "18c00000000000bb";
const DELIVERY_KEY = "a".repeat(64);
const CONSOLE_METHODS = ["debug", "error", "info", "log", "warn"] as const;

const EMAIL: RawPlainTextEmailInput = {
  from: SALES,
  to: JANE,
  subject: SUBJECT,
  body: `${MARKER} body`,
  deliveryKey: DELIVERY_KEY,
};

type GmailHeader = { name: string; value: string };
type StoredMessage = {
  id: string;
  threadId: string;
  labelIds: string[];
  internalDate: string;
  payload: { headers: GmailHeader[] };
};
type FakeRequest = {
  method: string;
  path: string;
  url: URL;
  token: string;
  init: RequestInit;
};
type Answer = (signal: AbortSignal) => Response | Promise<Response>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

const googleError = (status: number) =>
  json({ error: { code: status, message: `${MARKER} ${JANE}` } }, status);

const hang: Answer = (signal) =>
  new Promise((_, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason)),
  );

const networkError: Answer = () => {
  throw new TypeError(`${MARKER} ${JANE} connection reset`);
};

const brokenBody = (status: number) =>
  new Response(
    new ReadableStream({
      start: (controller) => controller.error(new Error(MARKER)),
    }),
    { status },
  );

const decodeWords = (value: string) =>
  value
    .replace(/\?=\s+=\?/g, "?==?")
    .replace(/=\?UTF-8\?B\?([^?]*)\?=/g, (_, encoded: string) =>
      Buffer.from(encoded, "base64").toString("utf8"),
    );

const parseRaw = (raw: string) => {
  const mime = Buffer.from(raw, "base64url").toString("latin1");
  const [head, ...rest] = mime.split("\r\n\r\n");
  const headers = head
    .replace(/\r\n(?=[ \t])/g, "")
    .split("\r\n")
    .map((line) => {
      const separator = line.indexOf(": ");
      return {
        name: line.slice(0, separator),
        value: line.slice(separator + 2),
      };
    });
  return {
    head,
    headers,
    get: (name: string) =>
      decodeWords(headers.find((header) => header.name === name)?.value ?? ""),
    body: Buffer.from(rest.join("\r\n\r\n"), "base64").toString("utf8"),
  };
};

const createFakeMailbox = () => {
  const stored = new Map<string, StoredMessage>();
  const requests: FakeRequest[] = [];
  let answers: { route: string; answer: Answer }[] = [];
  let acceptedToken = "token-1";

  const store = (message: StoredMessage) => stored.set(message.id, message);

  const accept = (init: RequestInit) => {
    const { raw } = JSON.parse(String(init.body)) as { raw: string };
    const { headers } = parseRaw(raw);
    store({
      id: SENT_ID,
      threadId: THREAD_ID,
      labelIds: ["SENT"],
      internalDate: String(SENT_AT),
      payload: {
        headers: [
          ...headers,
          { name: "Message-Id", value: ` ${REPLACED_MESSAGE_ID} ` },
        ],
      },
    });
    return json({ id: SENT_ID, threadId: THREAD_ID, labelIds: ["SENT"] });
  };

  const list = ({ searchParams }: URL) => {
    const [, to, after] =
      /^to:(\S+) after:(\d+)$/.exec(searchParams.get("q") ?? "") ?? [];
    if (!to) return googleError(400);
    const matches = [...stored.values()]
      .filter(({ labelIds }) =>
        searchParams
          .getAll("labelIds")
          .every((label) => labelIds.includes(label)),
      )
      .filter(({ internalDate }) => Number(internalDate) > Number(after) * 1000)
      .filter(({ payload }) =>
        payload.headers.some(({ name, value }) => {
          return name === "To" && value.toLowerCase().includes(to);
        }),
      )
      .sort((a, b) => Number(b.internalDate) - Number(a.internalDate));
    const start = Number(searchParams.get("pageToken") ?? 0);
    const end = start + Number(searchParams.get("maxResults"));
    const page = matches.slice(start, end);
    return json({
      ...(page.length > 0 && { messages: page.map(({ id }) => ({ id })) }),
      ...(end < matches.length && { nextPageToken: String(end) }),
    });
  };

  const get = (id: string, { searchParams }: URL) => {
    const message = stored.get(id);
    if (!message) return googleError(404);
    const wanted = searchParams
      .getAll("metadataHeaders")
      .map((name) => name.toLowerCase());
    return json({
      ...message,
      payload: {
        headers: message.payload.headers.filter(({ name }) =>
          wanted.includes(name.toLowerCase()),
        ),
      },
    });
  };

  const routeOf = ({ method, path }: FakeRequest) =>
    method === "POST" ? "send" : path === "messages" ? "list" : "get";

  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const request = {
      method: init.method ?? "GET",
      path: url.pathname.replace(API_PATH, ""),
      url,
      token: (new Headers(init.headers).get("Authorization") ?? "").replace(
        "Bearer ",
        "",
      ),
      init,
    };
    requests.push(request);
    init.signal?.throwIfAborted();
    if (request.token !== acceptedToken) return googleError(401);
    const route = routeOf(request);
    const next = answers.find((entry) => entry.route === route);
    if (next) {
      answers = answers.filter((entry) => entry !== next);
      return next.answer(init.signal ?? new AbortController().signal);
    }
    if (route === "send") return accept(init);
    if (route === "list") return list(url);
    return get(request.path.replace("messages/", ""), url);
  };

  return {
    fetch: fakeFetch,
    requests,
    stored,
    store,
    acceptOnly: (token: string) => {
      acceptedToken = token;
    },
    answerNext: (route: "send" | "list" | "get", answer: Answer) => {
      answers = [...answers, { route, answer }];
    },
    countOf: (route: string) =>
      requests.filter((request) => routeOf(request) === route).length,
  };
};

const failureOf = async (run: () => unknown): Promise<unknown> => {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("Expected a failure");
};

const expectRejected = (error: unknown, failureCode: string) => {
  expect(error).toBeInstanceOf(TransportRejectedError);
  expect((error as TransportRejectedError).failureCode).toBe(failureCode);
};

const expectUnknown = (error: unknown) => {
  expect(error).toBeInstanceOf(GmailDeliveryUnknownError);
  expect(error).not.toBeInstanceOf(TransportRejectedError);
  const { message, stack, cause } = error as Error;
  const text = `${message} ${stack} ${String(cause)}`;
  [MARKER, JANE, SALES, "token-1", "token-2"].forEach((secret) =>
    expect(text).not.toContain(secret),
  );
};

describe("buildRawPlainTextEmail", () => {
  const build = (overrides: Partial<RawPlainTextEmailInput> = {}) =>
    buildRawPlainTextEmail({ ...EMAIL, ...overrides });

  it("builds a base64url message with only the expected headers", () => {
    const raw = build({ fromName: "Synthetic Sales", toName: "Jane Doe" });

    const { headers, body } = parseRaw(raw);
    expect(raw).toMatch(/^[\w-]+$/);
    expect(headers).toEqual([
      { name: "From", value: `Synthetic Sales <${SALES}>` },
      { name: "To", value: `Jane Doe <${JANE}>` },
      { name: "Subject", value: SUBJECT },
      { name: "X-Aut0-Ref", value: DELIVERY_KEY },
      { name: "MIME-Version", value: "1.0" },
      { name: "Content-Type", value: 'text/plain; charset="UTF-8"' },
      { name: "Content-Transfer-Encoding", value: "base64" },
    ]);
    expect(body).toBe(EMAIL.body);
  });

  it.each([
    ["CRLF", "\r\n"],
    ["LF", "\n"],
    ["CR", "\r"],
    ["an empty line", "\r\n\r\n"],
  ])("keeps %s in a subject or name from adding a header", (_, lineBreak) => {
    const text = `Hello${lineBreak}Bcc: attacker@example.test`;

    const mail = parseRaw(
      build({ subject: text, fromName: text, toName: text }),
    );

    const flattened = "Hello Bcc: attacker@example.test";
    expect(mail.headers.map(({ name }) => name)).toEqual([
      "From",
      "To",
      "Subject",
      "X-Aut0-Ref",
      "MIME-Version",
      "Content-Type",
      "Content-Transfer-Encoding",
    ]);
    expect(mail.get("Subject")).toBe(flattened);
    expect(mail.get("From")).toBe(`"${flattened}" <${SALES}>`);
    expect(mail.get("To")).toBe(`"${flattened}" <${JANE}>`);
    expect(mail.body).toBe(EMAIL.body);
  });

  it("drops other control characters from a subject and a name", () => {
    const mail = parseRaw(
      build({ subject: "A\u0000B\u007fC\u0085D", toName: "J\u001bane" }),
    );

    expect(mail.get("Subject")).toBe("ABCD");
    expect(mail.get("To")).toBe(`Jane <${JANE}>`);
  });

  it.each([
    ["accents", "Café à Zürich"],
    ["CJK", "診療所のご案内".repeat(12)],
    ["four-byte emoji", `a${"🩺👩‍⚕️".repeat(20)}`],
    ["a Unicode line separator", "One\u2028Two"],
    ["a literal encoded-word", "=?UTF-8?B?QmNjOg==?="],
    ["long ASCII", "Quarterly visit summary ".repeat(12).trim()],
  ])("carries %s unchanged in short ASCII lines", (_, text) => {
    const mail = parseRaw(
      build({ subject: text, fromName: text, toName: text }),
    );

    expect(mail.head).toMatch(/^[\x20-\x7e\r\n]+$/);
    expect(mail.head).not.toMatch(/.{77}/);
    const words = mail.head.match(/=\?UTF-8\?B\?[^?]*\?=/g) ?? [];
    expect(words.length).toBeGreaterThan(0);
    words.forEach((word) => {
      expect(word.length).toBeLessThanOrEqual(75);
      expect(decodeWords(word)).not.toContain("\ufffd");
    });
    expect(mail.get("Subject")).toBe(text);
    expect(mail.get("From")).toBe(`${text} <${SALES}>`);
    expect(mail.get("To")).toBe(`${text} <${JANE}>`);
  });

  it("quotes a name that holds address syntax", () => {
    const mail = parseRaw(build({ toName: 'Doe, "J" \\ <x@example.test>' }));

    expect(mail.get("To")).toBe(
      `"Doe, \\"J\\" \\\\ <x@example.test>" <${JANE}>`,
    );
  });

  it("sends a bare address when a name has no visible text", () => {
    expect(parseRaw(build({ toName: " \r\n " })).get("To")).toBe(JANE);
  });

  it("carries a long UTF-8 body unchanged in lines of 76 characters", () => {
    const body = "Grüße 🩺\r\n.\r\nBcc: x@example.test\n".repeat(10_000);

    const raw = build({ body });

    expect(parseRaw(raw).body).toBe(body);
    expect(Buffer.from(raw, "base64url").toString()).not.toMatch(/.{77}/);
  });

  it.each([
    "",
    "jane",
    "jane@localhost",
    `${JANE}\r\nBcc: attacker@example.test`,
    `${JANE}\n`,
    ` ${JANE}`,
    "ja ne@example.test",
    "jane\u0000@example.test",
    `${JANE},${OMAR}`,
    `<${JANE}>`,
    `group:${JANE}`,
    `"jane"@example.test`,
    "jane(x)@example.test",
    "jane@[127.0.0.1]",
    "jäne@example.test",
    `${"j".repeat(250)}@example.test`,
  ])("refuses the address %j", async (address) => {
    for (const field of ["from", "to"]) {
      const error = await failureOf(() => build({ [field]: address }));
      expectRejected(error, "invalid_message");
    }
  });
});

describe("createGmailSender", () => {
  type AccessFn = (
    accountId: string,
    rejectedAccessToken?: string,
  ) => Promise<string>;

  let mailbox: ReturnType<typeof createFakeMailbox>;
  let getAccess: ReturnType<typeof vi.fn<AccessFn>>;
  let consoleSpies: ReturnType<typeof vi.spyOn>[];

  const sender = (timeoutMs?: number) =>
    createGmailSender({
      getAccess,
      fetch: mailbox.fetch,
      now: () => NOW,
      timeoutMs,
    });
  const send = (signal?: AbortSignal, timeoutMs?: number) =>
    sender(timeoutMs).sendMessage({ accountId: ACCOUNT_ID, ...EMAIL }, signal);

  beforeEach(() => {
    mailbox = createFakeMailbox();
    getAccess = vi.fn<AccessFn>(async (_accountId, rejected) =>
      rejected ? "token-2" : "token-1",
    );
    consoleSpies = CONSOLE_METHODS.map((method) => vi.spyOn(console, method));
  });

  afterEach(() => {
    consoleSpies.forEach((spy) => {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    });
    mailbox.requests
      .filter(({ method }) => method === "GET")
      .forEach(({ url }) =>
        expect(url.searchParams.get("fields")).not.toMatch(/snippet|body|raw/),
      );
  });

  describe("sendMessage", () => {
    it("posts the raw message once to the sender's own mailbox", async () => {
      await send();

      const [post] = mailbox.requests;
      expect(post.method).toBe("POST");
      expect(post.url.href).toBe(
        "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
      );
      expect(post.token).toBe("token-1");
      expect(JSON.parse(String(post.init.body))).toEqual({
        raw: buildRawPlainTextEmail(EMAIL),
      });
      expect(mailbox.countOf("send")).toBe(1);
    });

    it("refreshes the token once after a 401", async () => {
      mailbox.acceptOnly("token-2");

      const { messageId } = await send();

      expect(messageId).toBe(SENT_ID);
      expect(getAccess.mock.calls).toEqual([
        [ACCOUNT_ID],
        [ACCOUNT_ID, "token-1"],
      ]);
      expect(mailbox.requests.map(({ token }) => token)).toEqual([
        "token-1",
        "token-2",
        "token-2",
      ]);
    });

    it("reports a rejection after a second 401", async () => {
      mailbox.acceptOnly("no-such-token");

      expectRejected(await failureOf(send), "gmail_unauthorized");

      expect(mailbox.countOf("send")).toBe(2);
    });

    it.each([
      [400, "gmail_bad_request"],
      [403, "gmail_forbidden"],
      [404, "gmail_not_found"],
      [422, "gmail_unprocessable"],
      [429, "gmail_rate_limited"],
    ])("reports HTTP %i as a definite rejection", async (status, code) => {
      mailbox.answerNext("send", () => googleError(status));

      expectRejected(await failureOf(send), code);

      expect(mailbox.countOf("send")).toBe(1);
    });

    it("keeps a refusal definite when its text breaks off", async () => {
      mailbox.answerNext("send", () => brokenBody(403));

      expectRejected(await failureOf(send), "gmail_forbidden");
    });

    it.each<[string, Answer]>([
      ["HTTP 500", () => googleError(500)],
      ["HTTP 503", () => googleError(503)],
      ["HTTP 408", () => googleError(408)],
      ["HTTP 409", () => googleError(409)],
      ["HTTP 204", () => new Response(null, { status: 204 })],
      ["a timeout", hang],
      ["a network error", networkError],
      ["text that is not JSON", () => new Response(`${MARKER} <html>`)],
      ["no thread ID", () => json({ id: SENT_ID })],
      ["an unsafe ID", () => json({ id: "../x", threadId: THREAD_ID })],
      ["a body that breaks off", () => brokenBody(200)],
    ])("reports %s as unknown acceptance, sent once", async (_, answer) => {
      mailbox.answerNext("send", answer);

      expectUnknown(await failureOf(() => send(undefined, SHORT_TIMEOUT_MS)));

      expect(mailbox.countOf("send")).toBe(1);
    });

    it("reports an abort while sending as unknown acceptance", async () => {
      const controller = new AbortController();
      mailbox.answerNext("send", (signal) => {
        queueMicrotask(() => controller.abort());
        return hang(signal);
      });

      expectUnknown(await failureOf(() => send(controller.signal)));
    });

    it("sends nothing when the signal aborts during the token request", async () => {
      const controller = new AbortController();
      getAccess.mockImplementation(async () => {
        controller.abort();
        return "token-1";
      });

      expectUnknown(await failureOf(() => send(controller.signal)));

      expect(mailbox.requests).toEqual([]);
    });

    it.each<GoogleConsentErrorCode>([
      "connection_missing",
      "reconnect_required",
      "capability_missing",
    ])("reports %s as a definite rejection", async (code) => {
      getAccess.mockRejectedValue(new GoogleConsentError(code));

      expectRejected(await failureOf(send), "google_access_revoked");

      expect(mailbox.requests).toEqual([]);
    });

    it("reports access revoked during the refresh as a rejection", async () => {
      mailbox.acceptOnly("token-2");
      getAccess.mockImplementation(async (_accountId, rejected) => {
        if (rejected) throw new GoogleConsentError("reconnect_required");
        return "token-1";
      });

      expectRejected(await failureOf(send), "google_access_revoked");
    });

    it.each([
      new GoogleConsentError("provider_unavailable"),
      new Error(`${MARKER} ${JANE}`),
    ])("does not call another token failure a rejection", async (failure) => {
      getAccess.mockRejectedValue(failure);

      expectUnknown(await failureOf(send));
    });

    it("refuses an unsafe address before it asks for a token", async () => {
      const error = await failureOf(() =>
        sender().sendMessage({
          accountId: ACCOUNT_ID,
          ...EMAIL,
          to: `${JANE}\r\nBcc: ${OMAR}`,
        }),
      );

      expectRejected(error, "invalid_message");
      expect(getAccess).not.toHaveBeenCalled();
    });
  });

  describe("sendMessage read-back", () => {
    it("returns the event ID, time and link that capture computes", async () => {
      const result = await send();

      const [payload] = mailbox.stored.values();
      const { activities } = await translateGmailPage(
        {
          stream: {
            accountEmail: SALES,
            accountId: ACCOUNT_ID,
            source: "gmail",
          },
          events: [{ providerItemId: SENT_ID, eventKey: "unused", payload }],
          designatedAccounts: [SALES],
        },
        async (text) => ({
          rows: text.includes("email_reply_matches")
            ? [{ email: JANE, contact_id: 101 }]
            : [{ email: SALES, id: 201 }],
        }),
      );
      expect(activities).toHaveLength(1);
      const [{ source_event_id, occurred_at, source_url }] = activities;
      expect(result).toEqual({
        messageId: SENT_ID,
        threadId: THREAD_ID,
        metadata: {
          rfcMessageId: REPLACED_MESSAGE_ID,
          internalDate: String(SENT_AT),
          sourceEventId: source_event_id,
          occurredAt: occurred_at,
          sourceUrl: source_url,
        },
      });
    });

    it("asks only for the Message-ID header", async () => {
      await send();

      const [, { path, url }] = mailbox.requests;
      expect(path).toBe(`messages/${SENT_ID}`);
      expect([...url.searchParams]).toEqual([
        ["format", "metadata"],
        ["metadataHeaders", "Message-ID"],
        ["fields", "id,threadId,internalDate,payload/headers"],
      ]);
    });

    const readBack = (overrides: object) => () =>
      json({
        id: SENT_ID,
        threadId: THREAD_ID,
        internalDate: String(SENT_AT),
        payload: {
          headers: [{ name: "Message-ID", value: REPLACED_MESSAGE_ID }],
        },
        ...overrides,
      });

    it.each<[string, Answer]>([
      ["HTTP 500", () => googleError(500)],
      ["HTTP 403", () => googleError(403)],
      ["HTTP 404", () => googleError(404)],
      ["a timeout", hang],
      ["a network error", networkError],
      ["text that is not JSON", () => new Response("<html>")],
      ["no Message-ID", readBack({ payload: { headers: [] } })],
      ["an invalid time", readBack({ internalDate: "soon" })],
      ["a time far ahead", readBack({ internalDate: "9999999999999" })],
      ["another message", readBack({ id: "18c00000000000cc" })],
      ["another thread", readBack({ threadId: "18c00000000000cc" })],
    ])("keeps the send accepted when it gets %s", async (_, answer) => {
      mailbox.answerNext("get", answer);

      const result = await send(undefined, SHORT_TIMEOUT_MS);

      expect(result).toEqual({
        messageId: SENT_ID,
        threadId: THREAD_ID,
        metadata: null,
      });
      expect(mailbox.countOf("send")).toBe(1);
    });
  });

  describe("findSentMessage", () => {
    const find = (overrides: Partial<FindSentMessageInput> = {}) =>
      sender(SHORT_TIMEOUT_MS).findSentMessage({
        accountId: ACCOUNT_ID,
        to: JANE,
        subject: SUBJECT,
        deliveryKey: DELIVERY_KEY,
        claimedAt: CLAIMED_AT,
        ...overrides,
      });

    const storeSent = ({
      id = SENT_ID,
      to = JANE,
      subject = SUBJECT,
      at = SENT_AT,
      labelIds = ["SENT"],
      messageId = "<sent@mail.example.test>",
      deliveryKey = DELIVERY_KEY,
      extraHeaders = [] as GmailHeader[],
    } = {}) =>
      mailbox.store({
        id,
        threadId: THREAD_ID,
        labelIds,
        internalDate: String(at),
        payload: {
          headers: [
            { name: "To", value: to },
            { name: "Subject", value: subject },
            { name: "Message-ID", value: messageId },
            { name: "X-Aut0-Ref", value: deliveryKey },
            ...extraHeaders,
          ],
        },
      });

    afterEach(() => {
      expect(mailbox.countOf("send")).toBe(0);
    });

    it.each([
      ["a plain subject", { subject: SUBJECT, toName: "Jane" }],
      [
        "a folded non-ASCII subject",
        { subject: "Grüße 🩺 ".repeat(15), toName: "Jané, Dr" },
      ],
      ["a subject with a line break", { subject: "Visit\r\nplan", toName: "" }],
      [
        "a subject with a byte order mark between encoded-words",
        { subject: `${"a".repeat(39)}\ufeff${"b".repeat(39)}`, toName: "" },
      ],
      [
        "a subject that looks encoded",
        { subject: "=?UTF-8?B?QmNj?=", toName: 'Doe, "J" <x@example.test>' },
      ],
    ])(
      "finds %s that Gmail accepted without an answer",
      async (_, { subject, toName }) => {
        const email = { ...EMAIL, subject, toName };
        const { metadata } = await sender().sendMessage({
          accountId: ACCOUNT_ID,
          ...email,
        });
        mailbox.requests.length = 0;

        const match = await find({ subject });

        expect(match).toEqual({
          messageId: SENT_ID,
          threadId: THREAD_ID,
          metadata,
        });
        expect(metadata).not.toBeNull();
      },
    );

    it("matches a subject and recipient that Gmail returns decoded", async () => {
      storeSent({ to: `Jané <${JANE.toUpperCase()}>`, subject: "Grüße 🩺" });

      expect(await find({ subject: "Grüße 🩺" })).toMatchObject({
        messageId: SENT_ID,
      });
    });

    it.each([
      ["plain", "Spring visit", "Spring  visit"],
      ["encoded", "Visite d'été", "Visite  d'été"],
      ["no-break", "Spring visit", "Spring\u00a0visit"],
    ])(
      "tells %s subjects apart by their inner spaces",
      async (_, single, other) => {
        const encode = (text: string) =>
          parseRaw(
            buildRawPlainTextEmail({ ...EMAIL, subject: text }),
          ).headers.find(({ name }) => name === "Subject")?.value;
        storeSent({ id: "aa01", subject: encode(single) });
        storeSent({ id: "bb02", subject: encode(other), at: SENT_AT + 200 });

        expect(await find({ subject: single })).toMatchObject({
          messageId: "aa01",
        });
        expect(await find({ subject: other })).toMatchObject({
          messageId: "bb02",
        });
      },
    );

    it.each([
      ["folded plain text", "Spring\r\n  visit", "Spring  visit"],
      [
        "folded encoded-words",
        "=?UTF-8?B?w4l0w6kg?=\r\n =?UTF-8?B?IHZpc2l0?=",
        "Été  visit",
      ],
    ])("unfolds %s without changing its spaces", async (_, stored, subject) => {
      storeSent({ subject: stored });

      expect(await find({ subject })).toMatchObject({ messageId: SENT_ID });
      expect(await find({ subject: subject.replace("  ", " ") })).toBeNull();
    });

    it.each([
      ["a comma in a quoted name", `"Doe, Jane" <${JANE}>`],
      ["a quoted address as the name", `"${OMAR}" <${JANE}>`],
      ["a decoded name with a comma", `Jané, Dr <${JANE}>`],
      ["a decoded name with an at sign", `Jané @ Clinic <${JANE}>`],
      ["angle brackets only", `<${JANE}>`],
    ])("matches one recipient written with %s", async (_, to) => {
      storeSent({ to });

      expect(await find()).toMatchObject({ messageId: SENT_ID });
    });

    it("searches Sent mail by recipient and time and reads only headers", async () => {
      storeSent();

      await find({ to: JANE.toUpperCase() });

      const [list, get] = mailbox.requests;
      expect(Object.fromEntries(list.url.searchParams)).toMatchObject({
        labelIds: "SENT",
        q: `to:${JANE} after:${CLAIMED_AT.getTime() / 1000 - 6}`,
        maxResults: "100",
      });
      expect(get.url.searchParams.get("format")).toBe("metadata");
      expect(get.url.searchParams.getAll("metadataHeaders")).toEqual([
        "To",
        "Cc",
        "Bcc",
        "Subject",
        "Message-ID",
        "X-Aut0-Ref",
      ]);
    });

    it.each<
      [string, Parameters<typeof storeSent>[0], Partial<FindSentMessageInput>?]
    >([
      [
        "sent after windowEnd",
        { at: SENT_AT + 5_001 },
        { windowEnd: new Date(SENT_AT) },
      ],
      ["sent before the window", { at: CLAIMED_AT.getTime() - 5_001 }],
      ["sent after the window", { at: NOW.getTime() + 5_001 }],
      ["to a longer address", { to: `x${JANE}` }],
      ["to two people", { to: `${JANE}, ${OMAR}` }],
      [
        "to a second person with a quoted local part",
        { to: `${JANE}, "west coast"@example.invalid` },
      ],
      [
        "to a second person with a comment in the address",
        { to: `${JANE}, omar(work)@clinic.example.test` },
      ],
      [
        "to a second person with spaces in the address",
        { to: `omar @ clinic.example.test, Jane <${JANE}>` },
      ],
      ["to a second person without a domain", { to: `${JANE}, postmaster` }],
      ["to the same person twice", { to: `${JANE}, ${JANE}` }],
      ["with a Cc", { extraHeaders: [{ name: "Cc", value: OMAR }] }],
      ["with a Bcc", { extraHeaders: [{ name: "bcc", value: OMAR }] }],
      ["with a second To", { extraHeaders: [{ name: "To", value: OMAR }] }],
      [
        "only copied to the recipient",
        { to: "", extraHeaders: [{ name: "Cc", value: JANE }] },
      ],
      ["with a longer subject", { subject: `Re: ${SUBJECT}` }],
      ["outside Sent", { labelIds: ["INBOX"] }],
      ["without a Message-ID", { messageId: "" }],
      ["without a delivery key", { deliveryKey: "" }],
      ["with the key of another attempt", { deliveryKey: "b".repeat(64) }],
    ])("does not match a message %s", async (_, message, overrides) => {
      storeSent(message);

      expect(await find(overrides)).toBeNull();
    });

    it("does not trust a list entry that is not labelled Sent", async () => {
      storeSent({ labelIds: ["DRAFT"] });
      mailbox.answerNext("list", () => json({ messages: [{ id: SENT_ID }] }));

      expect(await find()).toBeNull();
    });

    it("returns the earliest of several matches", async () => {
      storeSent({ id: "18c1", at: SENT_AT + 5_000 });
      storeSent({ id: "18c2", at: SENT_AT });
      storeSent({ id: "18c3", at: SENT_AT + 9_000 });

      expect(await find()).toMatchObject({ messageId: "18c2" });
    });

    it("skips a message deleted after it was listed", async () => {
      storeSent({ id: "18c1", at: SENT_AT + 1 });
      storeSent();
      mailbox.answerNext("get", () => googleError(404));

      expect(await find()).toMatchObject({ messageId: SENT_ID });
    });

    it("survives a broken encoded-word in another subject", async () => {
      storeSent({ id: "18c1", subject: "=?UTF-8?B?A?=" });
      storeSent();

      expect(await find()).toMatchObject({ messageId: SENT_ID });
    });

    it.each<["list" | "get", string, Answer]>([
      ["list", "HTTP 500", () => googleError(500)],
      ["list", "HTTP 403", () => googleError(403)],
      ["list", "HTTP 400", () => googleError(400)],
      ["list", "a timeout", hang],
      ["get", "HTTP 503", () => googleError(503)],
      ["get", "a network error", networkError],
      ["get", "text that is not JSON", () => new Response("<html>")],
    ])("fails when a %s request gets %s", async (route, _, answer) => {
      storeSent();
      mailbox.answerNext(route, answer);

      expectUnknown(await failureOf(find));
    });

    it("never reports missing access as a rejected send", async () => {
      getAccess.mockRejectedValue(new GoogleConsentError("reconnect_required"));

      expectUnknown(await failureOf(find));
    });

    it("fails rather than report no match from an incomplete list", async () => {
      storeSent();
      storeSent({ id: "18c1", subject: "Other", at: SENT_AT + 1_000 });

      expectUnknown(await failureOf(() => find({ maxCandidates: 1 })));
    });

    it("finds the earliest match behind many later messages", async () => {
      storeSent({ id: "aa01" });
      Array.from({ length: 19 }, (_, index) =>
        storeSent({
          id: `cc${index}`,
          subject: "Other",
          at: SENT_AT + (index + 1) * 1_000,
        }),
      );
      storeSent({ id: "bb02", at: SENT_AT + 20_000 });

      expect(await find()).toMatchObject({ messageId: "aa01" });
    });

    it("reads every page before it picks a match", async () => {
      storeSent({ id: "aa01" });
      storeSent({ id: "bb02", at: SENT_AT + 1_000 });
      mailbox.answerNext("list", () =>
        json({ messages: [{ id: "bb02" }], nextPageToken: "1" }),
      );

      expect(await find()).toMatchObject({ messageId: "aa01" });
      expect(mailbox.countOf("list")).toBe(2);
    });

    it("fails rather than return a later match from an incomplete list", async () => {
      storeSent({ id: "aa01" });
      storeSent({ id: "bb02", at: SENT_AT + 1_000 });

      expectUnknown(await failureOf(() => find({ maxCandidates: 1 })));
    });

    it("fails on an empty page that promises more", async () => {
      mailbox.answerNext("list", () => json({ nextPageToken: "0" }));

      expectUnknown(await failureOf(find));
      expect(mailbox.countOf("list")).toBe(1);
    });

    it("refuses an address that holds search syntax", async () => {
      expectUnknown(
        await failureOf(() => find({ to: `${JANE} OR to:${OMAR}` })),
      );
      expect(mailbox.requests).toEqual([]);
    });
  });
});
