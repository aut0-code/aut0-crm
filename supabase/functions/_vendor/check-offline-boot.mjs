import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const MISSING_AUTHORIZATION = {
  status: 401,
  message: "Missing authorization header",
};
const EXPECTED_ANSWERS = {
  "google-connect": MISSING_AUTHORIZATION,
  "google-sync": { status: 404, message: "Google sync is not enabled" },
  users: MISSING_AUTHORIZATION,
  merge_contacts: MISSING_AUTHORIZATION,
  update_password: MISSING_AUTHORIZATION,
};
const BOOT_TIMEOUT_MS = 15_000;
const POLL_INTERVAL_MS = 100;

const functionsDir = path.resolve(
  process.argv[2] ?? path.join(import.meta.dirname, ".."),
);

const listen = async () => {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
};

const findFreePort = async () => {
  const server = await listen();
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
};

const requestWhenBooted = async (url, isRunning) => {
  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  while (isRunning() && Date.now() < deadline) {
    try {
      return await fetch(url, { method: "OPTIONS" });
    } catch {
      await sleep(POLL_INTERVAL_MS);
    }
  }
  return null;
};

const checkFunction = async (name, expected, databasePort) => {
  const port = await findFreePort();
  const denoDir = mkdtempSync(path.join(tmpdir(), "offline-boot-"));
  const child = spawn(
    "deno",
    [
      "run",
      "--no-config",
      "--no-remote",
      "--no-npm",
      "--allow-env",
      "--allow-net=127.0.0.1",
      path.join(functionsDir, name, "index.ts"),
    ],
    {
      env: {
        PATH: process.env.PATH,
        HOME: denoDir,
        DENO_DIR: denoDir,
        DENO_NO_UPDATE_CHECK: "1",
        NO_COLOR: "1",
        DENO_SERVE_ADDRESS: `tcp:127.0.0.1:${port}`,
        SUPABASE_URL: "http://127.0.0.1:1",
        SUPABASE_SECRET_KEYS: '{"default":"synthetic"}',
        SB_PUBLISHABLE_KEY: "synthetic",
        SUPABASE_DB_URL: `postgresql://synthetic:synthetic@127.0.0.1:${databasePort}/postgres`,
      },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  const exited = once(child, "exit");
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  try {
    const url = `http://127.0.0.1:${port}/${name}`;
    const preflight = await requestWhenBooted(
      url,
      () => child.exitCode === null,
    );
    if (!preflight) return { name, isBooted: false, detail: stderr.trim() };
    const response = await fetch(url, { method: "POST" });
    const body = await response.text();
    return {
      name,
      isBooted:
        preflight.status === 204 &&
        preflight.headers.get("Access-Control-Allow-Origin") === "*" &&
        response.status === expected.status &&
        body.includes(expected.message),
      detail: `OPTIONS ${preflight.status}, POST ${response.status} ${body}`,
    };
  } finally {
    child.kill();
    await exited;
    rmSync(denoDir, { recursive: true, force: true });
  }
};

// The Postgres pool connects at boot, so give it a database that never replies.
const silentDatabase = await listen();
const results = await Promise.all(
  Object.entries(EXPECTED_ANSWERS).map(([name, expected]) =>
    checkFunction(name, expected, silentDatabase.address().port),
  ),
);
silentDatabase.close();
for (const { name, isBooted, detail } of results) {
  console.warn(`${isBooted ? "ok  " : "FAIL"} ${name}: ${detail}`);
}
process.exitCode = results.every(({ isBooted }) => isBooted) ? 0 : 1;
