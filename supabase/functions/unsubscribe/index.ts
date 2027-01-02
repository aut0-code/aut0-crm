import { db } from "../_shared/db.ts";
import { sql } from "../_vendor/esm/kysely.js";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MAX_BODY_BYTES = 1024;
const RATE_LIMIT_WINDOW_SECONDS = 3600;

const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

const STYLE = `
:root { color-scheme: light dark; --paper: #fcfcfa; --ink: #1a2e45; --button-ink: #ffffff; --ring: #2d6ae3; }
@media (prefers-color-scheme: dark) {
  :root { --paper: #0f1b2a; --ink: #f1f4f8; --button-ink: #1a2e45; --ring: #6f9ff0; }
}
body { margin: 0; background: var(--paper); color: var(--ink); font: 1rem/1.5 Outfit, system-ui, sans-serif; }
main { box-sizing: border-box; max-width: 28rem; margin: 0 auto; padding: 4rem 1.5rem; }
h1 { margin: 0 0 1rem; font-size: 1.5rem; }
p { margin: 0 0 1.5rem; }
button { min-height: 2.75rem; padding: 0 1.25rem; border: 0; border-radius: 0.5rem; background: var(--ink); color: var(--button-ink); font: inherit; cursor: pointer; }
button:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
`;

// Without an action the browser posts to the address it opened, so the page never repeats the token.
const CONFIRM_FORM = `<form method="post"><input type="hidden" name="List-Unsubscribe" value="One-Click"><button type="submit">Unsubscribe</button></form>`;

const respond = (
  status: number,
  sentence: string,
  { form = "", headers = {} }: { form?: string; headers?: HeadersInit } = {},
): Response =>
  new Response(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Unsubscribe | aut0</title>
<style>${STYLE}</style>
</head>
<body><main><h1>aut0</h1><p>${sentence}</p>${form}</main></body>
</html>
`,
    { status, headers: { ...PAGE_HEADERS, ...headers } },
  );

const refuseInput = (status = 400) =>
  respond(status, "This unsubscribe request is not valid.");

const readToken = (url: string): string | null => {
  const params = [...new URL(url).searchParams];
  return params.length === 1 && params[0][0] === "t" ? params[0][1] : null;
};

const readCappedBody = async (req: Request): Promise<Uint8Array | null> => {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of req.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return new Uint8Array(await new Blob(chunks as BlobPart[]).arrayBuffer());
};

// RFC 8058 prefers multipart/form-data and also allows a URL-encoded form.
const isOneClickForm = async (
  body: Uint8Array,
  contentType: string,
): Promise<boolean> => {
  const isMultipart = contentType.toLowerCase().startsWith("multipart/");
  try {
    const fields = isMultipart
      ? await new Response(body as BodyInit, {
          headers: { "Content-Type": contentType },
        }).formData()
      : new URLSearchParams(new TextDecoder().decode(body).trim());
    const entries = [...fields.entries()];
    return (
      entries.length === 1 &&
      entries[0][0] === "List-Unsubscribe" &&
      entries[0][1] === "One-Click"
    );
  } catch {
    return false;
  }
};

const hashToken = async (token: string): Promise<string> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

const countRequest = async (tokenHash: string): Promise<boolean> => {
  const { rows } = await sql<{ is_allowed: boolean }>`
    select crm_private.count_unsubscribe_request(${tokenHash}) as is_allowed
  `.execute(db);
  return rows[0].is_allowed;
};

const unsubscribe = async (token: string): Promise<Response> => {
  if (TOKEN_PATTERN.test(token)) {
    const tokenHash = await hashToken(token);
    if (!(await countRequest(tokenHash))) {
      return respond(
        429,
        "This link was used too many times. Try again in an hour.",
        { headers: { "Retry-After": String(RATE_LIMIT_WINDOW_SECONDS) } },
      );
    }
    await sql`select public.unsubscribe_campaign_person(${tokenHash})`.execute(
      db,
    );
  }
  return respond(200, "You will get no more campaign emails from aut0.");
};

const handleRequest = async (req: Request): Promise<Response> => {
  if (req.method !== "GET" && req.method !== "POST") {
    return respond(405, "This unsubscribe request is not valid.", {
      headers: { Allow: "GET, POST" },
    });
  }
  const token = readToken(req.url);
  if (token === null) return refuseInput();
  // Mail scanners open links, so a visit touches neither the records nor the rate limit.
  if (req.method === "GET") {
    return respond(200, "Stop getting campaign emails from aut0?", {
      form: CONFIRM_FORM,
    });
  }
  const body = await readCappedBody(req);
  if (body === null) return refuseInput(413);
  const contentType = req.headers.get("Content-Type") ?? "";
  if (body.byteLength > 0 && !(await isOneClickForm(body, contentType))) {
    return refuseInput();
  }
  return unsubscribe(token);
};

Deno.serve(async (req) => {
  try {
    return await handleRequest(req);
  } catch {
    // The error can quote the request, so only a fixed code is logged.
    console.error(
      "unsubscribe",
      JSON.stringify({ outcome: "error", code: "internal_error" }),
    );
    return respond(500, "Something went wrong. Try this link again later.");
  }
});
