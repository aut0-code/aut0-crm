#!/bin/sh
# Proves that a saved follow-up survives an app restart, and that the same check
# fails when the write is dropped.
#
# Run it from a clean, committed checkout on a disposable lane: the spec deletes
# all CRM data. The lane, evidence block and exit codes are those of
# check-local-crm.sh, where 7 means that a case did not pass.
set -eu
cd "$(dirname "$0")/.."
[ "${1:-}" = --on-lane ] || exec sh scripts/check-local-crm.sh sh scripts/verify-task-persistence.sh --on-lane

report=$(mktemp "${TMPDIR:-/tmp}/verify-task-persistence.XXXXXX")
trap 'rm -f "$report"' EXIT
set -- npx --no-install playwright test e2e/persistence.spec.ts --retries=0 --reporter=json
echo "proof=task-persistence"
echo "test_command=$*"
playwright=passed
PLAYWRIGHT_JSON_OUTPUT_NAME=$report "$@" >/dev/null 2>&1 || playwright=failed
node -e '
const { stripVTControlCharacters } = require("node:util");
const report = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
const firstLine = ({ message }) => stripVTControlCharacters(message).split("\n")[0];
const specsIn = ({ specs = [], suites = [] }) => [...specs, ...suites.flatMap(specsIn)];
const cases = specsIn(report).flatMap(({ title, tests }) => tests.map((test) => ({ title, ...test })));
cases.forEach(({ title, projectName, status, annotations, results }, index) => {
  const key = `case_${index + 1}`;
  console.log(`${key}=${status} | ${projectName} | ${title}`);
  const receipts = annotations.filter(({ type }) => type === "receipt").map(({ description }) => description);
  if (receipts.length) console.log(`${key}_receipt=${receipts.join("; ")}`);
  const [error] = results.flatMap(({ errors }) => errors);
  if (error) console.log(`${key}_error=${firstLine(error)}`);
});
if (report.errors.length) console.log(`playwright_error=${firstLine(report.errors[0])}`);
if (!cases.length || cases.some(({ status }) => status !== "expected")) process.exit(1);
' "$report"
[ "$playwright" = passed ]
