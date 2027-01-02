import {
  AuthMiddleware,
  PrincipalMiddleware,
  UserMiddleware,
} from "../_shared/authentication.ts";
import {
  CalendarWriteError,
  cancelMeeting,
  checkAvailability,
  createGoogleCalendarClient,
  moveMeeting,
  parseCalendarWriteMode,
  requireHumanActor,
  type CalendarActor,
  type CalendarWriterDeps,
  type ChangeMeetingResult,
} from "../_shared/calendarWriter.ts";
import { corsHeaders, OptionsMiddleware } from "../_shared/cors.ts";
import { createMeeting } from "../_shared/createMeeting.ts";
import { CompiledQuery, db } from "../_shared/db.ts";
import {
  getGoogleAccess,
  GoogleConsentError,
  parseAccountEmail,
  type GoogleConnectConfig,
  type GoogleConsentDeps,
} from "../_shared/googleConsent.ts";
import { createVaultConsentStore } from "../_shared/googleConsentStore.ts";
import type { Principal } from "../_shared/principal.ts";
import { createErrorResponse } from "../_shared/utils.ts";
import { z } from "../_vendor/esm/zod.js";
import { createLiveGoogleProvider } from "../google-connect/liveProvider.ts";

const MAX_BODY_LENGTH = 8 * 1024;

const INTERNAL_ERROR = {
  status: 500,
  code: "internal_error",
  message: "The calendar request could not be processed",
};
const MEETING_CHANGED = {
  status: 409,
  code: "meeting_changed",
  message: "This meeting changed in the meantime. Check it and try again",
};

const localTimesShape = {
  start: z.string(),
  end: z.string(),
  timeZone: z.string(),
};
const shownMeetingShape = {
  requestId: z.string(),
  meetingId: z.number(),
  expectedVersion: z.number(),
  expectedEtag: z.string().optional(),
};

const commandSchema = z.discriminatedUnion("command", [
  z.strictObject({
    command: z.literal("availability"),
    timeMin: z.string(),
    timeMax: z.string(),
  }),
  z.strictObject({
    command: z.literal("create"),
    requestId: z.string(),
    title: z.string(),
    ...localTimesShape,
    guestContactIds: z.array(z.number()),
    addMeet: z.boolean(),
  }),
  z.strictObject({
    command: z.literal("move"),
    ...shownMeetingShape,
    ...localTimesShape,
  }),
  z.strictObject({ command: z.literal("cancel"), ...shownMeetingShape }),
]);

type Command = z.infer<typeof commandSchema>;

const parseCommand = async (req: Request): Promise<Command> => {
  const text = await req.text();
  if (text.length > MAX_BODY_LENGTH) {
    throw new CalendarWriteError("invalid_request");
  }
  try {
    return commandSchema.parse(JSON.parse(text));
  } catch {
    throw new CalendarWriteError("invalid_request");
  }
};

type GoogleCalendarDeps = Pick<CalendarWriterDeps, "getEnv" | "now"> & {
  fetch: typeof fetch;
};

const readList = (value = ""): string[] =>
  value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

const requireLiveConsentConfig = (
  getEnv: GoogleCalendarDeps["getEnv"],
): GoogleConnectConfig => {
  const accounts = readList(getEnv("GOOGLE_DESIGNATED_ACCOUNTS"));
  const designatedAccounts = accounts
    .map(parseAccountEmail)
    .filter((email) => email !== null);
  const allowedDomains = readList(getEnv("GOOGLE_ALLOWED_DOMAINS")).map(
    (domain) => domain.toLowerCase(),
  );
  const clientId = getEnv("GOOGLE_OAUTH_CLIENT_ID")?.trim();
  if (
    getEnv("GOOGLE_CONNECT_MODE")?.trim() !== "live" ||
    designatedAccounts.length !== accounts.length ||
    !allowedDomains.every((domain) => parseAccountEmail(`x@${domain}`)) ||
    designatedAccounts.length + allowedDomains.length === 0 ||
    !clientId ||
    !getEnv("GOOGLE_OAUTH_CLIENT_SECRET")?.trim()
  ) {
    throw new CalendarWriteError("config_invalid");
  }
  return {
    designatedAccounts,
    allowedDomains,
    clientId,
    allowedRedirectUris: [],
    authorizationEndpoint: "",
  };
};

const queryOn =
  (executor: Pick<typeof db, "executeQuery">): CalendarWriterDeps["query"] =>
  (text, params) =>
    executor.executeQuery(CompiledQuery.raw(text, params));

const createWriterDeps = ({
  getEnv,
  now,
  fetch,
}: GoogleCalendarDeps): CalendarWriterDeps => {
  const consent: GoogleConsentDeps = {
    config: requireLiveConsentConfig(getEnv),
    store: createVaultConsentStore(),
    provider: createLiveGoogleProvider({ fetch, getEnv, now }),
    now,
  };
  return {
    query: queryOn(db),
    transaction: (run) =>
      db.transaction().execute((transaction) => run(queryOn(transaction))),
    calendarFor: (capability) =>
      createGoogleCalendarClient({
        getAccess: async (accountId, rejectedAccessToken) => {
          const { accessToken } = await getGoogleAccess(
            accountId,
            capability,
            consent,
            { rejectedAccessToken },
          );
          return accessToken;
        },
        fetch,
      }),
    getEnv,
    designatedAccounts: consent.config.designatedAccounts,
    now,
  };
};

type Answer = { status: number; outcome: string; body: object };

const toAnswer = (result: ChangeMeetingResult): Answer => {
  const { outcome } = result;
  switch (outcome) {
    case "succeeded":
      return { status: 200, outcome, body: { data: result } };
    case "unknown":
      return { status: 202, outcome, body: { data: result } };
    case "conflict":
      return {
        status: MEETING_CHANGED.status,
        outcome,
        body: { ...MEETING_CHANGED, current: result.current },
      };
  }
};

const runCommand = async (
  command: Command,
  person: CalendarActor,
  deps: GoogleCalendarDeps,
): Promise<Answer> => {
  if (command.command !== "availability") parseCalendarWriteMode(deps.getEnv);
  const writerDeps = createWriterDeps(deps);
  switch (command.command) {
    case "availability": {
      const data = await checkAvailability(person, command, writerDeps);
      return { status: 200, outcome: "succeeded", body: { data } };
    }
    case "create":
      return toAnswer(await createMeeting(person, command, writerDeps));
    case "move":
      return toAnswer(await moveMeeting(person, command, writerDeps));
    case "cancel":
      return toAnswer(await cancelMeeting(person, command, writerDeps));
  }
};

const toRedactedError = (error: unknown) =>
  error instanceof CalendarWriteError || error instanceof GoogleConsentError
    ? { status: error.status, code: error.code, message: error.message }
    : INTERNAL_ERROR;

const reply = (status: number, body: object): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...corsHeaders,
    },
  });

const respond = async (
  req: Request,
  principal: Principal,
  deps: GoogleCalendarDeps,
): Promise<Response> => {
  let command: Command["command"] | undefined;
  const toLogLine = (result: { outcome: string; code?: string }) =>
    JSON.stringify({
      command,
      ...result,
      actorUserId: principal.userId,
      occurredAt: deps.now().toISOString(),
    });
  try {
    const person = requireHumanActor(principal);
    const input = await parseCommand(req);
    command = input.command;
    const { status, outcome, body } = await runCommand(input, person, deps);
    console.warn("google-calendar", toLogLine({ outcome }));
    return reply(status, body);
  } catch (error) {
    const refusal = toRedactedError(error);
    console.error(
      "google-calendar",
      toLogLine({ outcome: "refused", code: refusal.code }),
    );
    return reply(refusal.status, refusal);
  }
};

export const createGoogleCalendarHandler =
  (deps: GoogleCalendarDeps) =>
  async (req: Request): Promise<Response> =>
    OptionsMiddleware(req, (req) =>
      AuthMiddleware(req, (req) =>
        UserMiddleware(req, async (req, user) => {
          if (req.method !== "POST") {
            return createErrorResponse(405, "Method Not Allowed");
          }
          return PrincipalMiddleware("edit")(req, user, (req, principal) =>
            respond(req, principal, deps),
          );
        }),
      ),
    );

Deno.serve(
  createGoogleCalendarHandler({
    getEnv: (name) => Deno.env.get(name),
    now: () => new Date(),
    fetch: globalThis.fetch,
  }),
);
