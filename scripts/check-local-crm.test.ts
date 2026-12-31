import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import {
  type AddressInfo,
  connect,
  createServer,
  type Server,
  type Socket,
} from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

type Env = Record<string, string>;

const COMMITTED_FILES = [
  ".gitignore",
  ".env.e2e",
  "scripts/check-local-crm.sh",
  "scripts/factory-setup.sh",
  "scripts/factory-boot.sh",
  "scripts/factory-claim.sh",
  "scripts/verify-task-persistence.sh",
  "scripts/renderRuntimeConfig.ts",
  "supabase/config.e2e.toml",
  "supabase/functions/.env",
  "supabase/seed.sql",
  "supabase/signing_keys.json",
];
const HOSTED_URL = "https://hosted.example.invalid";
const RAW_LOG = "raw-log-sentinel";
// Slot 0 is the QA lane. factory-setup.test.ts uses slot 9, or the first free one
// from 1 up.
const LANE_SLOTS = [7, 8, 6, 5, 4, 3, 2, 1];
const PORTS_BETWEEN_SLOTS = 20;
const PORTS_PER_STACK = 10;

const laneAt = (slot: number) => {
  const portBase = 54340 + PORTS_BETWEEN_SLOTS * slot;
  return {
    slot: String(slot),
    api: `http://127.0.0.1:${portBase + 1}`,
    app: 5175 + slot,
    stackPorts: Array.from(
      { length: PORTS_PER_STACK },
      (_, index) => portBase + index,
    ),
    reservationPort: portBase + PORTS_PER_STACK,
  };
};
type Lane = ReturnType<typeof laneAt>;

interface Reservation {
  lane: Lane;
  server: Server;
  shields: Socket[];
}

// Stands in for npm and npx. Like Docker, the API outlives the boot process
// group until "supabase stop". Servers close first: Linux may give a client a
// port inside the lane's range, and its TIME_WAIT would then block that lane.
const TOOLS = `
import { spawn } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";

const env = process.env;
const args = process.argv.slice(2);
const command = args.join(" ");
const pidFile = env.TEST_LANE_DIR + "/api.pid";
const apiPort = () =>
  Number(readFileSync(".supabase-e2e/supabase/config.toml", "utf8").match(/^port = (\\d+)/m)[1]);
const isFree = (port) =>
  new Promise((resolve) => {
    const probe = createServer().once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
const serve = (port, routes) =>
  createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", (request) => {
      const [status, body = "", header = ""] = routes(String(request).split(" ")[1]);
      socket.end(["HTTP/1.1 " + status, "Connection: close", header].join("\\r\\n").trim() + "\\r\\n\\r\\n" + body);
    });
  }).listen(port, "127.0.0.1", () => process.send?.("ready"));

if (args[0] !== "api") {
  appendFileSync(env.TEST_LANE_DIR + "/writes.log", command + "\\n");
  console.log("${RAW_LOG}");
  console.error("${RAW_LOG}");
}
if (env.TEST_LANE_FAILS && command.includes(env.TEST_LANE_FAILS)) process.exit(1);

if (command.startsWith("npm ci")) {
  mkdirSync("node_modules", { recursive: true });
} else if (command.startsWith("npm run build")) {
  mkdirSync("dist", { recursive: true });
  writeFileSync("dist/index.html", "");
} else if (command.includes("supabase start")) {
  cpSync(".supabase-e2e/supabase", env.TEST_LANE_DIR + "/booted", { recursive: true });
  const api = spawn(process.execPath, [import.meta.filename, "api", apiPort()], {
    detached: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  writeFileSync(pidFile, String(api.pid));
  api.once("message", () => process.exit());
} else if (command.includes("supabase stop") && existsSync(pidFile)) {
  process.kill(Number(readFileSync(pidFile, "utf8")));
  while (!(await isFree(apiPort()))) await new Promise((done) => setTimeout(done, 20));
  rmSync(pidFile);
} else if (command.includes("playwright test")) {
  const [status, message] = (env.TEST_LANE_SPEC ?? "expected").split("|");
  const annotations = [{ type: "receipt", description: "api=" + env.VITE_SUPABASE_URL }];
  const results = [{ errors: message ? [{ message }] : [] }];
  const tests = [{ projectName: "chromium", status, annotations, results }];
  const suites = [{ suites: [{ specs: [{ title: "synthetic case", tests }] }] }];
  writeFileSync(env.PLAYWRIGHT_JSON_OUTPUT_NAME, JSON.stringify({ suites, errors: [] }));
  process.exitCode = message ? 1 : 0;
} else if (args[0] === "api") {
  serve(Number(args[1]), (url) => [url === "/auth/v1/health" ? (env.TEST_LANE_API ?? 200) : 404]);
} else if (command.startsWith("npm run preview")) {
  const rendered = () => [200, readFileSync("dist/config.js", "utf8")];
  const config = env.TEST_LANE_CONFIG;
  serve(Number(args[args.indexOf("--port") + 1]), (url) => {
    if (url === "/") return [env.TEST_LANE_APP ?? 200];
    if (url === "/moved.js" || !config) return rendered();
    if (config === "redirect") return [302, "", "Location: /moved.js"];
    return [200, "window._atomicCrmConfig = " + config];
  });
}
`;

const STUBS = {
  docker: `case "$1" in
  info) exit "\${TEST_LANE_DOCKER_STATUS:-0}" ;;
  ps) echo "\${TEST_LANE_CONTAINER:-}" ;;
  volume) echo "\${TEST_LANE_VOLUME:-}" ;;
esac`,
  npm: 'exec node "$TEST_LANE_DIR/tools.mjs" npm "$@"',
  npx: 'exec node "$TEST_LANE_DIR/tools.mjs" npx "$@"',
  sleep: "exec /bin/sleep 0.2",
};

let root: string;
let checkout: string;
let harness: string;
let otherRun: string;
let foreignListener: Server | undefined;
let reservations: Reservation[];
let lane: Lane;
let neighbor: Lane;

const inCheckout = (file: string) => path.join(checkout, file);
const slotClaim = ({ slot }: Lane) =>
  `/tmp/check-local-crm-atomic-crm-e2e-lane-${slot}.claim`;
const stackOf = ({ slot }: Lane) => `supabase_db_atomic-crm-e2e-lane-${slot}`;
const claimHolder = (claim: string) =>
  lstatSync(claim, { throwIfNoEntry: false }) ? readlinkSync(claim) : undefined;

const laneEnv = (env: Env = {}): Env => ({
  PATH: [
    path.join(harness, "bin"),
    path.dirname(process.execPath),
    process.env.PATH,
  ].join(path.delimiter),
  HOME: harness,
  TMPDIR: harness,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  CHECK_LOCAL_CRM_TIMEOUT: "40",
  TEST_LANE_DIR: harness,
  ...env,
});

const git = (...args: string[]) =>
  execFileSync("git", args, {
    cwd: checkout,
    encoding: "utf8",
    env: laneEnv(),
  }).trim();

const commit = (...files: string[]) => {
  git("add", ...files);
  git(
    ...["-c", "user.name=lane", "-c", "user.email=lane@example.invalid"],
    ...["commit", "-qm", "synthetic"],
  );
};

const stub = (name: string, body: string) => {
  const file = path.join(harness, "bin", name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
};

const listen = async (port: number, host: string, answer?: string) => {
  const server = createServer((socket) => {
    socket.on("error", () => {});
    if (answer) socket.end(answer);
  });
  await once(server.listen(port, host), "listening");
  return server;
};

const close = (server: Server) => new Promise((done) => server.close(done));

const occupy = async (port: number) => {
  foreignListener = await listen(port, "0.0.0.0", otherRun);
};

const heldPort = () => lane.stackPorts[6];

const answerFrom = (port: number) => text(connect(port, "127.0.0.1"));

const release = async ({ server, shields }: Reservation) => {
  for (const shield of shields) shield.resetAndDestroy();
  await close(server);
};

// Linux gives clients local ports from the lanes' range, and one of those would
// block a lane in the middle of a test. It skips a port that a socket is bound
// to, while SO_REUSEADDR still lets the guards and the stubs listen there.
const shieldPorts = async ({ lane, server, shields }: Reservation) => {
  if (process.platform !== "linux") return;
  const { port } = server.address() as AddressInfo;
  for (const localPort of lane.stackPorts) {
    const shield = connect({
      port,
      host: "127.0.0.1",
      localAddress: "127.0.0.1",
      localPort,
    });
    shields.push(shield);
    await once(shield, "connect");
  }
};

const preflightRefusal = ({ slot }: Lane) => {
  const { status, stderr } = spawnSync(
    "sh",
    ["scripts/factory-setup.sh", "--preflight"],
    {
      cwd: checkout,
      encoding: "utf8",
      env: laneEnv({ FACTORY_LANE_SLOT: slot }),
      timeout: 10_000,
    },
  );
  return status === 0 ? undefined : stderr.trim() || "Preflight failed.";
};

const claimRefusal = (lane: Lane) =>
  claimHolder(slotClaim(lane)) ? "Claimed by another run." : undefined;

const refusalOf = async (reservation: Reservation) => {
  const claimed = claimRefusal(reservation.lane);
  if (claimed) return claimed;
  await shieldPorts(reservation);
  return preflightRefusal(reservation.lane);
};

const portInUse = (error: NodeJS.ErrnoException) => {
  if (error.code !== "EADDRINUSE") throw error;
  return error.message;
};

const reserve = async (candidate: Lane) => {
  const server = await listen(candidate.reservationPort, "127.0.0.1").catch(
    portInUse,
  );
  if (typeof server === "string") return claimRefusal(candidate) ?? server;
  const reservation: Reservation = { lane: candidate, server, shields: [] };
  reservations.push(reservation);
  const refusal = await refusalOf(reservation).catch(portInUse);
  if (refusal) await release(reservation);
  return refusal;
};

const reserveLanePair = async (slots = LANE_SLOTS) => {
  const pair: Lane[] = [];
  const refusals: string[] = [];
  for (const candidate of slots.map(laneAt)) {
    const refusal = await reserve(candidate);
    if (refusal) refusals.push(`Slot ${candidate.slot}: ${refusal}`);
    else pair.push(candidate);
    if (pair.length === 2) return pair;
  }
  throw new Error(["No two free lane slots.", ...refusals].join("\n"));
};

const check = (env: Env = {}, script = "scripts/check-local-crm.sh") => {
  const { status, stdout, stderr } = spawnSync("sh", [script], {
    cwd: checkout,
    encoding: "utf8",
    env: laneEnv({ FACTORY_LANE_SLOT: lane.slot, ...env }),
    timeout: 50_000,
  });
  const evidence: Env = Object.fromEntries(
    stdout
      .trim()
      .split("\n")
      .map((line) => line.split(/=(.*)/s, 2)),
  );
  return { status, evidence, output: stdout + stderr };
};

const toolCalls = () => {
  const log = path.join(harness, "writes.log");
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
};

const leftovers = () =>
  [
    inCheckout(".supabase-e2e"),
    inCheckout(".factory-lane.lock"),
    slotClaim(lane),
  ].filter((file) => lstatSync(file, { throwIfNoEntry: false }));

const passingEvidence = ({ slot, api, app }: Lane) => ({
  check: "local-crm-boot",
  result: "PASS",
  exit_code: "0",
  revision: git("rev-parse", "HEAD"),
  fixture: `supabase/seed.sql@${git("rev-parse", "HEAD:supabase/seed.sql")}`,
  node: process.version,
  lane_slot: slot,
  api_health: `${api}/auth/v1/health 200`,
  app: `http://127.0.0.1:${app}/ 200`,
  config_supabase_url: api,
  teardown: "stopped",
  started_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/),
  finished_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/),
});

const failingEvidence = (exitCode: number, failure: string) => ({
  status: exitCode,
  evidence: { result: "FAIL", exit_code: String(exitCode), failure },
});

const expectRefusal = (
  { status, evidence, output }: ReturnType<typeof check>,
  failure: string,
  reason: string,
) => {
  expect({ status, evidence }).toMatchObject(failingEvidence(2, failure));
  expect(evidence.teardown).toBe("not-started");
  expect(output).toContain(reason);
  expect(output).not.toMatch(/hosted\.example|synthetic-secret/);
  expect(toolCalls()).toEqual([]);
};

const expectBootedFor = ({ slot, api, app }: Lane) => {
  const booted = (file: string) =>
    readFileSync(path.join(harness, "booted", file), "utf8");
  const config = booted("config.toml");
  expect(config).toContain(`project_id = "atomic-crm-e2e-lane-${slot}"`);
  expect(config).toContain(`site_url = "http://localhost:${app}"`);
  expect(config).not.toMatch(/\b5434\d\b|:5175/);
  expect(booted("functions/.env")).toContain(`SB_JWT_ISSUER=${api}/auth/v1\n`);
};

beforeEach(async () => {
  foreignListener = undefined;
  reservations = [];
  root = mkdtempSync(path.join(tmpdir(), "check-local-crm-test-"));
  checkout = path.join(root, "checkout");
  harness = path.join(root, "harness");
  otherRun = `other-run-${path.basename(root)}`;
  mkdirSync(path.join(harness, "bin"), { recursive: true });
  writeFileSync(path.join(harness, "tools.mjs"), TOOLS);
  for (const [name, body] of Object.entries(STUBS)) stub(name, body);

  for (const file of COMMITTED_FILES) cpSync(file, inCheckout(file));
  for (const folder of ["migrations", "schemas", "templates"]) {
    mkdirSync(inCheckout(`supabase/${folder}`));
    writeFileSync(inCheckout(`supabase/${folder}/.keep`), "");
  }
  git("init", "-q");
  commit(".");
  [lane, neighbor] = await reserveLanePair();
}, 90_000);

afterEach(async () => {
  const apiPid = path.join(harness, "api.pid");
  if (existsSync(apiPid)) {
    try {
      process.kill(Number(readFileSync(apiPid, "utf8")), "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
  const ownClaims = [otherRun, claimHolder(inCheckout(".factory-lane.lock"))];
  for (const claim of reservations.map(({ lane }) => slotClaim(lane))) {
    const holder = claimHolder(claim);
    if (holder && ownClaims.includes(holder)) rmSync(claim);
  }
  if (foreignListener) await close(foreignListener);
  await Promise.all(reservations.map(release));
  rmSync(root, { recursive: true, force: true });
});

describe("check-local-crm.sh", { timeout: 110_000 }, () => {
  it("boots a clean checkout twice with the same sanitized evidence", () => {
    const first = check();
    const second = check();

    expect(first.evidence, first.output).toEqual(passingEvidence(lane));
    expect(second.evidence, second.output).toEqual(passingEvidence(lane));
    expect([first.status, second.status]).toEqual([0, 0]);
    expect(first.output + second.output).not.toContain(RAW_LOG);
    expectBootedFor(lane);
    expect(leftovers()).toEqual([]);
  });

  it("boots a second lane while the first one is claimed and running", () => {
    symlinkSync(otherRun, slotClaim(lane));

    const { evidence, output } = check({
      FACTORY_LANE_SLOT: neighbor.slot,
      TEST_LANE_CONTAINER: stackOf(lane),
    });

    expect(evidence, output).toEqual(passingEvidence(neighbor));
    expectBootedFor(neighbor);
    expect(claimHolder(slotClaim(lane))).toBe(otherRun);
  });

  describe("with lanes taken by another run", () => {
    const claimFor = (taken: Lane) => symlinkSync(otherRun, slotClaim(taken));
    const expectListening = async () =>
      expect(await answerFrom(heldPort())).toBe(otherRun);
    const expectClaimed = (taken: Lane) =>
      expect(claimHolder(slotClaim(taken))).toBe(otherRun);

    // One taken lane per case: two copies of the suite need three slots each,
    // which still fit when something else holds one of the eight.
    it.each([
      {
        obstacle: "port is held",
        take: () => occupy(heldPort()),
        expectUntouched: expectListening,
      },
      {
        obstacle: "slot is claimed",
        take: async () => claimFor(lane),
        expectUntouched: async () => expectClaimed(lane),
      },
    ])(
      "reserves and boots other lanes when one lane's $obstacle",
      async ({ take, expectUntouched }) => {
        await take();
        await Promise.all(reservations.map(release));

        const pair = await reserveLanePair();

        expect(pair.map(({ slot }) => slot)).not.toContain(lane.slot);
        for (const free of pair) {
          const { evidence, output } = check({ FACTORY_LANE_SLOT: free.slot });
          expect(evidence, output).toEqual(passingEvidence(free));
        }
        await expectUntouched();
      },
    );

    it("names every refusal when no pair is free", async () => {
      const [laneReservation] = reservations.filter(
        (reservation) => reservation.lane === lane,
      );
      await occupy(heldPort());
      claimFor(neighbor);
      await release(laneReservation);
      const slots = [lane, neighbor].map(({ slot }) => Number(slot));

      await expect(reserveLanePair(slots)).rejects.toThrow(
        new RegExp(
          `^No two free lane slots\\.
Slot ${lane.slot}: .*EADDRINUSE.*
Slot ${neighbor.slot}: Claimed by another run\\.$`,
        ),
      );
      await expectListening();
      expectClaimed(neighbor);
    });
  });

  describe("before any write", () => {
    it.each<[string, string, string, Env]>([
      [
        "a malformed timeout",
        "timeout:invalid",
        "CHECK_LOCAL_CRM_TIMEOUT",
        { CHECK_LOCAL_CRM_TIMEOUT: "010" },
      ],
      [
        "an unreachable Docker daemon",
        "lane:refused",
        "Docker daemon unreachable",
        { TEST_LANE_DOCKER_STATUS: "1" },
      ],
      [
        "a hosted API URL",
        "lane:refused",
        "VITE_SUPABASE_URL is set",
        { VITE_SUPABASE_URL: HOSTED_URL },
      ],
      [
        "an injected service key",
        "lane:refused",
        "SERVICE_ROLE_KEY is set",
        { SERVICE_ROLE_KEY: "synthetic-secret" },
      ],
    ])("refuses %s", (_case, failure, reason, env) => {
      expectRefusal(check(env), failure, reason);
      expect(leftovers()).toEqual([]);
    });

    it.each([
      ["container", "TEST_LANE_CONTAINER"],
      ["data volume", "TEST_LANE_VOLUME"],
    ])("refuses an existing %s", (_case, variable) => {
      expectRefusal(
        check({ [variable]: stackOf(lane) }),
        "lane:refused",
        `Existing atomic-crm-e2e-lane-${lane.slot} stack`,
      );
      expect(leftovers()).toEqual([]);
    });

    it("refuses a port another process holds and keeps its listener and claim", async () => {
      await occupy(heldPort());
      symlinkSync(otherRun, slotClaim(lane));

      expectRefusal(
        check(),
        "lane:refused",
        `Port ${heldPort()} is unavailable`,
      );
      expect(await answerFrom(heldPort())).toBe(otherRun);
      expect(leftovers()).toEqual([slotClaim(lane)]);
    });

    it("refuses another Node major version", () => {
      const asNode22 =
        'Object.defineProperty(process, "versions", { value: { node: "22.0.0" } });';
      stub(
        "node",
        `[ "$1" = -e ] || exec "${process.execPath}" "$@"
code=$2
shift 2
exec "${process.execPath}" -e '${asNode22}'"$code" "$@"`,
      );

      const result = check();

      expect(result).toMatchObject(failingEvidence(2, "lane:refused"));
      expect(result.output).toContain("Use Node 24.");
      expect(toolCalls()).toEqual([]);
    });

    it("refuses uncommitted changes", () => {
      appendFileSync(inCheckout("supabase/seed.sql"), "-- edited\n");

      expect(check()).toMatchObject(failingEvidence(2, "tree:dirty"));
      expect(toolCalls()).toEqual([]);
    });

    it.each([".env.local", ".supabase-e2e/sentinel"])(
      "refuses an existing %s and keeps it",
      (file) => {
        mkdirSync(path.dirname(inCheckout(file)), { recursive: true });
        writeFileSync(inCheckout(file), "kept");

        expect(check()).toMatchObject(failingEvidence(2, "lane:refused"));
        expect(readFileSync(inCheckout(file), "utf8")).toBe("kept");
        expect(toolCalls()).toEqual([]);
      },
    );

    it("refuses a slot another run holds and keeps that run's claim", () => {
      symlinkSync(otherRun, slotClaim(lane));

      expect(check()).toMatchObject(failingEvidence(2, "lane:claimed"));
      expect(toolCalls()).toEqual([]);
      expect(claimHolder(slotClaim(lane))).toBe(otherRun);
      expect(leftovers()).toEqual([slotClaim(lane)]);
    });
  });

  it.each<[string, number, string, string, Env]>([
    [
      "a failed install",
      3,
      "setup:failed",
      "not-started",
      { TEST_LANE_FAILS: "npm ci" },
    ],
    [
      "a stack that does not start",
      4,
      "boot:exited",
      "stopped",
      { TEST_LANE_FAILS: "supabase start" },
    ],
  ])(
    "reports %s without raw logs and frees the lane",
    (_case, exitCode, failure, teardown, env) => {
      const result = check(env);

      expect(result).toMatchObject(failingEvidence(exitCode, failure));
      expect(result.evidence.teardown).toBe(teardown);
      expect(result.output).not.toContain(RAW_LOG);
      expect(leftovers()).toEqual([]);
    },
  );

  it.each([
    ["api", { TEST_LANE_API: "503" }, "503", "200"],
    ["app", { TEST_LANE_APP: "503" }, "200", "503"],
  ])("reports an unhealthy %s and frees the lane", (name, env, api, app) => {
    const result = check({ ...env, CHECK_LOCAL_CRM_TIMEOUT: "8" });

    expect(result).toMatchObject(failingEvidence(4, `${name}:unhealthy`));
    expect(result.evidence).toMatchObject({
      api_health: `${lane.api}/auth/v1/health ${api}`,
      app: `http://127.0.0.1:${lane.app}/ ${app}`,
      teardown: "stopped",
    });
    expect(leftovers()).toEqual([]);
  });

  it.each<[string, () => string]>([
    ["a hosted API", () => JSON.stringify({ supabaseUrl: HOSTED_URL })],
    [
      "another lane's API",
      () => JSON.stringify({ supabaseUrl: "http://127.0.0.1:54341" }),
    ],
    [
      "another hosted URL",
      () => JSON.stringify({ supabaseUrl: lane.api, inboundEmail: HOSTED_URL }),
    ],
    ["a redirect", () => "redirect"],
  ])("rejects a served /config.js with %s", (_case, config) => {
    const result = check({ TEST_LANE_CONFIG: config() });

    expect(result).toMatchObject(failingEvidence(5, "config:nonlocal"));
    expect(result.evidence).not.toHaveProperty("config_supabase_url");
    expect(result.evidence.teardown).toBe("stopped");
    expect(result.output).not.toContain("hosted.example");
    expect(leftovers()).toEqual([]);
  });

  it("keeps its claims when the stack does not stop", () => {
    const result = check({ TEST_LANE_FAILS: "supabase stop" });

    expect(result).toMatchObject(failingEvidence(6, "teardown:failed"));
    expect(result.evidence.teardown).toBe("failed");
    expect(claimHolder(slotClaim(lane))).toMatch(/^check-local-crm\./);
    expect(leftovers()).toHaveLength(3);
  });

  describe("verify-task-persistence.sh", () => {
    const verify = (env: Env = {}) =>
      check(env, "scripts/verify-task-persistence.sh");

    it("adds each case to the evidence of the revision it ran on", () => {
      const { status, evidence, output } = verify();

      expect(evidence, output).toEqual({
        ...passingEvidence(lane),
        proof: "task-persistence",
        test_command:
          "npx --no-install playwright test e2e/persistence.spec.ts --retries=0 --reporter=json",
        case_1: "expected | chromium | synthetic case",
        case_1_receipt: `api=${lane.api}`,
      });
      expect(status).toBe(0);
      expect(output).not.toContain(RAW_LOG);
    });

    it.each([
      ["a failed case", "unexpected", "Error: no row"],
      ["a skipped case", "skipped", undefined],
      ["a flaky case", "flaky", undefined],
    ])("fails on %s and frees the lane", (_case, outcome, error) => {
      const result = verify({
        TEST_LANE_SPEC: error ? `${outcome}|${error}\n${RAW_LOG}` : outcome,
      });

      expect(result).toMatchObject(failingEvidence(7, "command:failed"));
      expect(result.evidence.case_1).toBe(
        `${outcome} | chromium | synthetic case`,
      );
      expect(result.evidence.case_1_error).toBe(error);
      expect(result.evidence.teardown).toBe("stopped");
      expect(result.output).not.toContain(RAW_LOG);
      expect(leftovers()).toEqual([]);
    });
  });

  describe("negative controls", () => {
    it.each([
      {
        guard: "hosted-endpoint",
        file: "scripts/factory-setup.sh",
        code: "if (hosted.length) {",
        removed: "if (false) {",
        env: { DATABASE_URL: HOSTED_URL },
        refusal: failingEvidence(2, "lane:refused"),
      },
      {
        guard: "/config.js locality",
        file: "scripts/check-local-crm.sh",
        code: "serves_local_config || fail 5",
        removed: "true || fail 5",
        env: { TEST_LANE_CONFIG: JSON.stringify({ supabaseUrl: HOSTED_URL }) },
        refusal: failingEvidence(5, "config:nonlocal"),
      },
      {
        guard: "clean-tree",
        file: "scripts/check-local-crm.sh",
        code: '[ -z "$changes" ] || fail 2',
        removed: "true || fail 2",
        env: {},
        edit: "supabase/seed.sql",
        refusal: failingEvidence(2, "tree:dirty"),
      },
    ])(
      "falsely passes an unsafe lane without the $guard guard",
      ({ file, code, removed, env, edit, refusal }) => {
        if (edit) appendFileSync(inCheckout(edit), "-- edited\n");
        expect(check(env)).toMatchObject(refusal);

        const script = readFileSync(inCheckout(file), "utf8");
        expect(script.split(code)).toHaveLength(2);
        writeFileSync(inCheckout(file), script.replace(code, removed));
        commit(file);

        const { evidence, output } = check(env);
        expect(evidence, output).toEqual(passingEvidence(lane));
      },
    );
  });
});
