// Replays one synthetic Gmail thread, meeting update, shared address and unrelated
// item through the real google-sync handler, against a local Supabase stack.
//
//   node --env-file=.env.e2e scripts/fixtures/googleReplay.ts <marker> <at> [--late] [--as-member]
//
// <marker>     8 hexadecimal digits. The people of the run carry it: approver-, ordinary-,
//              jordan- and group-<marker>@example.invalid.
// <at>         ISO time in the last 7 days. The same marker and time send the same items.
// --late       Adds a new email and a new meeting.
// --as-member  Signs in as the ordinary member instead of the approver.
//
// Prints the handler's answer and the number of provider reads, never an item. Exit codes:
//   0  the handler answered, also when it refused
//   1  the stack is unreachable or the sign-in failed
//   2  bad usage: marker, time, option or API URL

import { once } from "node:events";
import { connect } from "node:net";
import { parseArgs } from "node:util";
import { createClient } from "@supabase/supabase-js";
import type {
  GoogleSyncReader,
  SyncItem,
  SyncReport,
} from "../../supabase/functions/_shared/googleSync.ts";
import { DEFAULT_API_URL, localDatabaseUrl, UsageError } from "./seedCRM.ts";

export type Replay = { marker: string; at: string; isLate: boolean };

export type ReplayAnswer = {
  status: number;
  code: string | null;
  reports: Pick<SyncReport, "source" | "outcome" | "items" | "errorCode">[];
  providerReads: number;
};

export const SALES_ACCOUNT = "sales@example.invalid";
export const PASSWORD = "synthetic-password";
export const REPLY_SUBJECT = "Re: Intro call";
export const HELD_SUBJECT = "Onboarding questions";
const LABEL_ID = "Label_sales";
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MAX_AGE_MS = 7 * DAY_MS;

const hoursBefore = (at: string, hours: number) =>
  new Date(Date.parse(at) - hours * HOUR_MS).toISOString();

export const daysAfter = (at: string, days: number) =>
  new Date(Date.parse(at) + days * DAY_MS).toISOString().slice(0, 10);

const secret = (marker: string, field: string) =>
  `SENTINEL-${marker}-${field} synthetic private detail`;

const base64 = (text: string) => Buffer.from(text).toString("base64url");

/** Returns each form of the run's private details that the text contains, plain or in base64. */
export const findSentinels = (marker: string, text: string): string[] => {
  const prefixes = [`SENTINEL-${marker}`, `sentinel-${marker}`];
  // Base64 depends on the offset modulo 3. The first and last digits also encode neighbouring bytes.
  const encoded = prefixes.flatMap((prefix) =>
    [0, 1, 2].map((offset) =>
      base64(" ".repeat(offset) + prefix).slice(offset && offset + 1, -1),
    ),
  );
  return [...prefixes, ...encoded].filter((form) => text.includes(form));
};

type Email = {
  id: string;
  from: string;
  to: string;
  sentAt: string;
  isReply?: boolean;
  subject?: string;
};

const toEmail = (
  marker: string,
  {
    id,
    from,
    to,
    sentAt,
    isReply,
    subject = `Patient name: ${secret(marker, "SUBJECT")}`,
  }: Email,
): SyncItem => {
  const messageId = (name: string) =>
    `<${name}-${marker}@mail.example.invalid>`;
  const header = (name: string, value: string) => ({ name, value });
  return {
    providerItemId: `${marker}${id}`,
    payload: {
      id: `${marker}${id}`,
      threadId: `${marker}${isReply ? "01" : id}`,
      labelIds: [from === SALES_ACCOUNT ? "SENT" : "INBOX", LABEL_ID],
      internalDate: String(Date.parse(sentAt)),
      snippet: secret(marker, "SNIPPET"),
      payload: {
        headers: [
          header("From", from),
          header("To", to),
          header("Message-ID", messageId(id)),
          header("Subject", subject),
          ...(isReply ? [header("In-Reply-To", messageId("01"))] : []),
        ],
        parts: [
          {
            mimeType: "text/plain",
            body: { data: base64(secret(marker, "BODY")) },
          },
          {
            mimeType: "application/pdf",
            filename: secret(marker, "FILENAME"),
            body: { data: base64(secret(marker, "ATTACHMENT")) },
          },
        ],
      },
    },
  };
};

type Meeting = {
  id: string;
  guest: string;
  day: string;
  updated: string;
  visibility?: "private";
};

const toMeeting = (
  marker: string,
  { id, guest, day, updated, visibility }: Meeting,
): SyncItem => ({
  providerItemId: `${id}${marker}`,
  payload: {
    id: `${id}${marker}`,
    status: "confirmed",
    updated,
    visibility,
    // Capture may store the title of a meeting, but never that of a private one.
    summary: visibility ? secret(marker, "TITLE") : "Synthetic intro call",
    description: secret(marker, "DESCRIPTION"),
    location: secret(marker, "LOCATION"),
    htmlLink: `https://www.google.com/calendar/event?eid=${base64(id + marker)}`,
    organizer: { email: SALES_ACCOUNT, self: true },
    start: { dateTime: `${day}T14:00:00Z`, timeZone: "UTC" },
    end: { dateTime: `${day}T14:30:00Z`, timeZone: "UTC" },
    attendees: [{ email: guest, responseStatus: "accepted" }],
    attachments: [{ title: secret(marker, "FILENAME") }],
  },
});

export const buildItems = ({ marker, at, isLate }: Replay) => {
  const jordan = `jordan-${marker}@example.invalid`;
  const stranger = `sentinel-${marker}-stranger@example.invalid`;
  const emails: Email[] = [
    { id: "01", from: SALES_ACCOUNT, to: jordan, sentAt: hoursBefore(at, 5) },
    {
      id: "02",
      from: jordan,
      to: SALES_ACCOUNT,
      sentAt: hoursBefore(at, 4),
      isReply: true,
      subject: REPLY_SUBJECT,
    },
    {
      id: "03",
      from: `group-${marker}@example.invalid`,
      to: SALES_ACCOUNT,
      sentAt: hoursBefore(at, 3),
      subject: HELD_SUBJECT,
    },
    { id: "04", from: stranger, to: SALES_ACCOUNT, sentAt: hoursBefore(at, 2) },
  ];
  const lateEmail = { id: "05", from: jordan, to: SALES_ACCOUNT, sentAt: at };
  const visit = { id: "visit", guest: jordan };
  const meetings: Meeting[] = [
    { ...visit, day: daysAfter(at, 2), updated: hoursBefore(at, 3) },
    { ...visit, day: daysAfter(at, 3), updated: hoursBefore(at, 1) },
    {
      id: "private",
      guest: jordan,
      day: daysAfter(at, 4),
      updated: hoursBefore(at, 1),
      visibility: "private",
    },
  ];
  const lateMeeting = {
    id: "late",
    guest: jordan,
    day: daysAfter(at, 5),
    updated: at,
  };
  return {
    gmail: (isLate ? [...emails, lateEmail] : emails).map((email) =>
      toEmail(marker, email),
    ),
    calendar: (isLate ? [...meetings, lateMeeting] : meetings).map((meeting) =>
      toMeeting(marker, meeting),
    ),
  };
};

const connectTcp = async ({
  hostname,
  port,
}: {
  hostname: string;
  port: number;
}) => {
  const socket = connect({ host: hostname, port });
  await once(socket, "connect");
  const chunks = socket[Symbol.asyncIterator]();
  let unread = new Uint8Array();
  return {
    read: async (target: Uint8Array): Promise<number | null> => {
      if (unread.length === 0) {
        const { value, done } = await chunks.next();
        if (done) return null;
        unread = value;
      }
      const taken = unread.subarray(0, target.length);
      target.set(taken);
      unread = unread.subarray(taken.length);
      return taken.length;
    },
    write: (bytes: Uint8Array) =>
      new Promise<number>((resolve, reject) => {
        socket.write(bytes, (error) =>
          error ? reject(error) : resolve(bytes.length),
        );
      }),
    close: () => socket.destroy(),
  };
};

const installDenoStandIn = (env: Record<string, string>) =>
  Object.assign(globalThis, {
    Deno: {
      env: { get: (name: string) => env[name] },
      serve: () => {},
      build: { os: process.platform },
      errors: { InvalidData: class extends Error {} },
      connect: connectTcp,
    },
  });

const signIn = async (
  apiUrl: string,
  publishableKey: string,
  email: string,
) => {
  const client = createClient(apiUrl, publishableKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data, error } = await client.auth.signInWithPassword({
    email,
    password: PASSWORD,
  });
  if (error) throw new Error(`Sign-in failed for ${email}: ${error.message}`);
  return data.session.access_token;
};

const readKey = (name: string) => {
  const value = process.env[name];
  if (!value)
    throw new UsageError(`${name} is missing. Use --env-file=.env.e2e.`);
  return value;
};

const replayGoogle = async (
  replay: Replay,
  asMember: boolean,
): Promise<ReplayAnswer> => {
  const apiUrl = process.env.VITE_SUPABASE_URL || DEFAULT_API_URL;
  const databaseUrl = localDatabaseUrl(apiUrl);
  const publishableKey = readKey("VITE_SB_PUBLISHABLE_KEY");
  installDenoStandIn({
    SUPABASE_URL: apiUrl,
    SUPABASE_DB_URL: databaseUrl,
    SB_PUBLISHABLE_KEY: publishableKey,
    SUPABASE_SECRET_KEYS: JSON.stringify({
      default: readKey("SERVICE_ROLE_KEY"),
    }),
  });
  const { createGoogleSyncHandler } =
    await import("../../supabase/functions/google-sync/index.ts");

  const items = buildItems(replay);
  let providerReads = 0;
  const reader: GoogleSyncReader = {
    readPage: async ({ stream }) => {
      providerReads += 1;
      return {
        ok: true,
        items: items[stream.source],
        nextPageToken: null,
        checkpoint: "synthetic-replay",
      };
    },
  };
  const env: Record<string, string> = {
    GOOGLE_SYNC_MODE: "replay",
    GOOGLE_DESIGNATED_ACCOUNTS: SALES_ACCOUNT,
    GOOGLE_SYNC_GMAIL_LABEL_IDS: LABEL_ID,
    GOOGLE_SYNC_CALENDAR_ID: "synthetic-calendar",
  };
  const handle = createGoogleSyncHandler({
    getEnv: (name) => env[name],
    reader,
    now: () => new Date(),
  });

  const role = asMember ? "ordinary" : "approver";
  const token = await signIn(
    apiUrl,
    publishableKey,
    `${role}-${replay.marker}@example.invalid`,
  );
  const response = await handle(
    new Request(`${apiUrl}/functions/v1/google-sync`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    }),
  );
  const body: { code?: string; data?: { reports: SyncReport[] } } =
    await response.json();
  return {
    status: response.status,
    code: body.code ?? null,
    reports: (body.data?.reports ?? []).map(
      ({ source, outcome, items, errorCode }) => ({
        source,
        outcome,
        items,
        errorCode,
      }),
    ),
    providerReads,
  };
};

const parseCommand = (args: string[]) => {
  const usage = new UsageError(
    "Usage: googleReplay.ts <marker> <at> [--late] [--as-member], with 8 hexadecimal digits and an ISO time in the last 7 days.",
  );
  const options = {
    late: { type: "boolean" },
    "as-member": { type: "boolean" },
  } as const;
  let parsed;
  try {
    parsed = parseArgs({ args, options, allowPositionals: true });
  } catch {
    throw usage;
  }
  const {
    positionals: [marker = "", at = "", ...rest],
    values,
  } = parsed;
  const age = Date.now() - Date.parse(at);
  if (
    rest.length > 0 ||
    !/^[0-9a-f]{8}$/.test(marker) ||
    !(age >= 0 && age <= MAX_AGE_MS)
  ) {
    throw usage;
  }
  return {
    replay: { marker, at, isLate: values.late ?? false },
    asMember: values["as-member"] ?? false,
  };
};

const main = async (args: string[]): Promise<number> => {
  try {
    const { replay, asMember } = parseCommand(args);
    const answer = await replayGoogle(replay, asMember);
    process.stdout.write(`${JSON.stringify(answer)}\n`);
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    return error instanceof UsageError ? 2 : 1;
  }
};

// The handler's connection pool stays open, so the process has to be ended.
if (import.meta.main) process.exit(await main(process.argv.slice(2)));
