import { spawn } from "node:child_process";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

const SCRIPT = path.join(import.meta.dirname, "acceptance.ts");
const FIXTURE_TEXT =
  /example\.invalid|\[TEST\]|agreement outline|Asked about|Discussed the/i;

interface Report {
  result: "PASS" | "FAIL";
  revision: string;
  clients: string;
  actual_grok_sign_off: string;
  read_back: { counts: Record<string, number> };
  failed_checks: { check: string; expected: unknown; actual: unknown }[];
  transcript: { client: string; request: string; [field: string]: unknown }[];
}

const runScript = (...args: string[]) =>
  new Promise<{ exitCode: number | null; stdout: string; stderr: string }>(
    (resolve, reject) => {
      const child = spawn(process.execPath, [SCRIPT, ...args]);
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => (stdout += chunk));
      child.stderr.on("data", (chunk) => (stderr += chunk));
      child.on("error", reject);
      child.on("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
    },
  );

async function runAcceptance(...args: string[]) {
  const { exitCode, stdout, stderr } = await runScript(...args);
  expect(stdout, stderr).not.toBe("");
  return { exitCode, stdout, report: JSON.parse(stdout) as Report };
}

type Run = Awaited<ReturnType<typeof runAcceptance>>;

describe("the acceptance workflow", () => {
  let run: Run;

  beforeAll(async () => {
    run = await runAcceptance();
  }, 60_000);

  it("saves one deal, both interests, the call, the follow-up and the draft", () => {
    expect(run.report.failed_checks).toEqual([]);
    expect(run.report.read_back.counts).toEqual({
      organizations: 3,
      providers: 3,
      deals: 1,
      activities: 3,
      interest_activities: 2,
      follow_ups: 1,
      drafts: 1,
      draft_revisions: 1,
      decisions: 0,
      delivery_attempts: 0,
    });
    expect(run).toMatchObject({ exitCode: 0, report: { result: "PASS" } });
  });

  it("shows the second client the draft of the first, without edit tools", () => {
    const requestsOf = (client: string) =>
      run.report.transcript.filter((step) => step.client === client);
    const prepared = requestsOf("grok").find(
      ({ request }) => request === "prepare_outreach",
    );
    const [discovery, ...reads] = requestsOf("claude");

    expect(discovery.tools).not.toContain("prepare_outreach");
    expect(reads).toContainEqual({
      client: "claude",
      request: "read_outreach_draft",
      draft_id: prepared?.draft_id,
      revision_id: prepared?.revision_id,
      content_hash: prepared?.content_hash,
    });
  });

  it("names the revision and never claims a Grok sign-off", () => {
    expect(run.report.revision).toMatch(/^[0-9a-f]{40}(-dirty)?$/);
    expect(run.report).toMatchObject({
      clients: "simulated",
      actual_grok_sign_off: "not covered by this run",
    });
  });

  it("keeps names, addresses and message text out of the evidence", () => {
    expect(run.stdout).not.toMatch(FIXTURE_TEXT);
  });
});

describe("a removed invariant", () => {
  it.concurrent.each([
    [
      "retry-key",
      [
        "a repeated interest returns the first deal and event",
        "the saved counts are exact",
      ],
    ],
    ["read-scope", ["claude: crm:read offers the read tools only"]],
    [
      "approver-check",
      ["grok: the database refuses its approval", "the saved counts are exact"],
    ],
  ])(
    "fails the run without %s",
    async (control, expectedFailures) => {
      const { exitCode, report } = await runAcceptance("--without", control);

      expect(report.failed_checks.map(({ check }) => check)).toEqual(
        expect.arrayContaining(expectedFailures),
      );
      expect({ exitCode, result: report.result }).toEqual({
        exitCode: 1,
        result: "FAIL",
      });
    },
    60_000,
  );
});

it.each([[["--without", "unknown"]], [["--without"]], [["extra"]]])(
  "refuses the arguments %j without running",
  async (args) => {
    const { exitCode, stdout, stderr } = await runScript(...args);

    expect({ exitCode, stdout }).toEqual({ exitCode: 2, stdout: "" });
    expect(stderr).toContain("Usage:");
  },
);
