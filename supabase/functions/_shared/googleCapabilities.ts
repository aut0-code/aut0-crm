export const GOOGLE_CAPABILITIES = {
  read_mail: "https://www.googleapis.com/auth/gmail.readonly",
  read_calendar: "https://www.googleapis.com/auth/calendar.readonly",
  send_mail: "https://www.googleapis.com/auth/gmail.send",
  write_calendar: "https://www.googleapis.com/auth/calendar.events",
  files: "https://www.googleapis.com/auth/drive.file",
} as const;

export type GoogleCapability = keyof typeof GOOGLE_CAPABILITIES;

export const DEFAULT_CAPABILITIES: readonly GoogleCapability[] = [
  "read_mail",
  "read_calendar",
];

export const GOOGLE_READ_SCOPES = [
  GOOGLE_CAPABILITIES.read_mail,
  GOOGLE_CAPABILITIES.read_calendar,
] as const;

const CAPABILITY_SCOPES: readonly string[] = Object.values(GOOGLE_CAPABILITIES);
export const REQUESTED_IDENTITY_SCOPES = ["openid", "email"];
// Google answers a request for `email` with its full scope URL.
const IDENTITY_SCOPES = [
  ...REQUESTED_IDENTITY_SCOPES,
  "https://www.googleapis.com/auth/userinfo.email",
];

export const isGoogleCapability = (value: unknown): value is GoogleCapability =>
  typeof value === "string" && Object.hasOwn(GOOGLE_CAPABILITIES, value);

export const isCapabilityScope = (scope: string): boolean =>
  CAPABILITY_SCOPES.includes(scope);

export const parseCapabilityScopes = (
  scopes: readonly string[],
): string[] | null =>
  scopes.every(
    (scope) => isCapabilityScope(scope) || IDENTITY_SCOPES.includes(scope),
  )
    ? CAPABILITY_SCOPES.filter((scope) => scopes.includes(scope))
    : null;
