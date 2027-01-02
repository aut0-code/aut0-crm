import { timingSafeEqual } from "node:crypto";

const SCHEDULE_SECRET_HEADER = "x-google-sync-secret";
const SCHEDULE_SECRET_ENV = "GOOGLE_SYNC_SCHEDULE_SECRET";
const MIN_SCHEDULE_SECRET_BYTES = 32;

export type ScheduleCaller = { kind: "schedule" };

const encoder = new TextEncoder();

const digest = async (value: Uint8Array<ArrayBuffer>): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", value));

export const hasScheduleHeader = (req: Request): boolean =>
  req.headers.has(SCHEDULE_SECRET_HEADER);

export const isScheduleCaller = async (
  req: Request,
  getEnv: (name: string) => string | undefined,
): Promise<boolean> => {
  const expected = encoder.encode(getEnv(SCHEDULE_SECRET_ENV)?.trim());
  if (expected.byteLength < MIN_SCHEDULE_SECRET_BYTES) return false;
  const received = encoder.encode(
    req.headers.get(SCHEDULE_SECRET_HEADER) ?? "",
  );
  // timingSafeEqual throws on unequal lengths, and digests always have the same.
  return timingSafeEqual(await digest(received), await digest(expected));
};
