import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const LANE_FILES = [
  "scripts/factory-setup.sh",
  ".env.e2e",
  "supabase/config.e2e.toml",
  "supabase/functions/.env",
];
// check-local-crm.test.ts runs beside this suite and takes slots from 7 and 8 down,
// so the fallbacks for slot 9 start at the other end.
const LANE_SLOTS = [9, 1, 2, 3];
const DOCKER_PORTS_PER_SLOT = 10;

const dockerPortBase = (slot: number) => 54340 + 20 * slot;
const previewPort = (slot: number) => 5175 + slot;

// Stands in for Vite: loads the config the build was given, then reports it.
const LOAD_BUILD_CONFIG = `
const { default: config } = await import(process.argv[2]);
console.log(JSON.stringify({ ...config, nodeEnv: process.env.NODE_ENV }));
`;

let laneSlot: number;
let lane: string;
let listener: Server | undefined;

const hold = (port: number, host: string) =>
  new Promise<void>((resolve, reject) => {
    listener = createServer();
    listener.once("error", reject);
    listener.listen({ port, host, ipv6Only: host.includes(":") }, resolve);
  });

const canListen = (port: number, host: string) =>
  new Promise<boolean>((resolve) => {
    const server = createServer();
    // A host without IPv6 fails the "::" probe with another code.
    server.once("error", ({ code }: NodeJS.ErrnoException) =>
      resolve(host === "::" && code !== "EADDRINUSE"),
    );
    server.listen({ port, host, ipv6Only: host === "::" }, () =>
      server.close(() => resolve(true)),
    );
  });

const isPortFree = async (port: number) =>
  (await canListen(port, "0.0.0.0")) && (await canListen(port, "::"));

// An outgoing connection of the machine may already use a port of any one slot.
const findFreeSlot = async () => {
  for (const slot of LANE_SLOTS) {
    const ports = Array.from(
      { length: DOCKER_PORTS_PER_SLOT },
      (_, index) => dockerPortBase(slot) + index,
    );
    const free = await Promise.all(
      [...ports, previewPort(slot)].map(isPortFree),
    );
    if (free.every(Boolean)) return slot;
  }
  throw new Error("Every lane slot has a port in use");
};

// Docker answers as a healthy empty daemon. npm and npx record that setup got
// past its guards, and an npm build also records the Vite config it would use.
const runSetup = (env: Record<string, string> = {}) => {
  const { status, stderr } = spawnSync("sh", ["scripts/factory-setup.sh"], {
    cwd: lane,
    encoding: "utf8",
    env: {
      PATH: [
        path.join(lane, "bin"),
        path.dirname(process.execPath),
        process.env.PATH,
      ].join(path.delimiter),
      FACTORY_LANE_SLOT: String(laneSlot),
      ...env,
    },
  });
  return { status, stderr, installed: existsSync(path.join(lane, "writes")) };
};

beforeAll(async () => {
  laneSlot = await findFreeSlot();
});

beforeEach(() => {
  lane = mkdtempSync(path.join(tmpdir(), "factory-setup-"));
  for (const file of LANE_FILES) cpSync(file, path.join(lane, file));
  mkdirSync(path.join(lane, "bin"));
  writeFileSync(
    path.join(lane, "vite.config.ts"),
    'export default { opensBrowser: process.env.NODE_ENV !== "CI" };\n',
  );
  writeFileSync(path.join(lane, "load-config.mjs"), LOAD_BUILD_CONFIG);
  for (const [name, body] of [
    ["docker", ""],
    [
      "npm",
      `echo "$@" >> writes
mkdir -p node_modules
[ "$1 $2" != "run build" ] ||
  node load-config.mjs "$PWD/\${5:-vite.config.ts}" > build.json`,
    ],
    ["npx", 'echo "$@" >> writes'],
  ]) {
    const stub = path.join(lane, "bin", name);
    writeFileSync(stub, `#!/bin/sh\n${body}\n`);
    chmodSync(stub, 0o755);
  }
});

afterEach(async () => {
  await new Promise((resolve) =>
    listener ? listener.close(resolve) : resolve(undefined),
  );
  listener = undefined;
  rmSync(lane, { recursive: true, force: true });
});

// Lanes run on Linux. Other systems lack 127.0.0.2.
describe.runIf(process.platform === "linux")("factory-setup.sh", () => {
  it("installs on a free lane with the committed settings", () => {
    expect(runSetup()).toEqual({ status: 0, stderr: "", installed: true });
  });

  it.each<Record<string, string>>([{}, { NODE_ENV: "CI" }])(
    "builds for production without opening a browser when the caller sets %o",
    (env) => {
      expect(runSetup(env)).toMatchObject({ status: 0 });

      const build = readFileSync(path.join(lane, "build.json"), "utf8");
      expect(JSON.parse(build)).toEqual({
        opensBrowser: false,
        nodeEnv: "production",
      });
    },
  );

  it.each(["127.0.0.1", "127.0.0.2", "0.0.0.0", "::1"])(
    "stops before install when a Docker port is held on %s",
    async (host) => {
      const apiPort = dockerPortBase(laneSlot) + 1;
      await hold(apiPort, host);

      const result = runSetup();

      expect(result).toMatchObject({ status: 1, installed: false });
      expect(result.stderr).toContain(`Port ${apiPort} is unavailable`);
    },
  );

  it("checks the preview port only on the address it serves", async () => {
    await hold(previewPort(laneSlot), "127.0.0.2");

    expect(runSetup()).toMatchObject({ status: 0, installed: true });
  });

  it("stops before install when the preview port is held", async () => {
    await hold(previewPort(laneSlot), "127.0.0.1");

    expect(runSetup()).toMatchObject({ status: 1, installed: false });
  });

  it.each([
    [".env.e2e", "VITE_SUPABASE_URL=https://example.invalid"],
    ["supabase/functions/.env", "CRM_BASE_URL='https://example.invalid'"],
    ["supabase/config.e2e.toml", 'site_url = "https://example.invalid"'],
  ])("stops before install when %s has a hosted URL", (file, line) => {
    appendFileSync(path.join(lane, file), `\n${line}\n`);

    const result = runSetup();

    expect(result).toMatchObject({ status: 1, installed: false });
    expect(result.stderr).toContain(file);
  });

  it.each([
    ["DATABASE_URL", "postgresql://user:hunter2@db.example.invalid/app"],
    ["DATABASE_URL", "postgresql://127.0.0.1/app?host=db.example.invalid"],
    ["DATABASE_URL", "postgresql://127.0.0.1.example.invalid/app"],
    ["READ_REPLICA", "postgres://db.example.invalid/app"],
    ["POSTGRES_URL", "not a url"],
    ["PGHOST", "db.example.invalid"],
    ["SUPABASE_AUTH_SITE_URL", "https://example.invalid"],
  ])("stops before install when %s is %s", (name, value) => {
    const result = runSetup({ [name]: value });

    expect(result).toMatchObject({ status: 1, installed: false });
    expect(result.stderr).toContain(name);
    expect(result.stderr).not.toContain("hunter2");
  });

  it.each([
    ["DATABASE_URL", "postgresql://postgres@127.0.0.1:5432/app"],
    ["DATABASE_URL", "postgresql://postgres@[::1]:5432/app"],
    ["PGHOST", "/var/run/postgresql"],
    ["SUPABASE_INTERNAL_IMAGE_REGISTRY", "ghcr.io"],
    ["HTTPS_PROXY", "http://proxy.example.invalid:3128"],
  ])("still installs when %s is %s", (name, value) => {
    expect(runSetup({ [name]: value })).toMatchObject({
      status: 0,
      installed: true,
    });
  });
});
