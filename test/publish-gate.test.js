import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The production job is allowed to start only for the explicit publish step.
// Expectations below are the current workflow, not a second copy of its if.

const DEV_PUSH_IS_ALLOWED = true;
const DISPATCH_OFF_MAIN_IS_ALLOWED = true;

const source = readFileSync(
  new URL("../.github/workflows/deploy.yml", import.meta.url),
  "utf8",
);

const CONDITIONS = {
  "github.event_name == 'workflow_dispatch' || github.ref_name != 'main'": (event, ref) =>
    event === "workflow_dispatch" || ref !== "main",
  "github.event_name == 'workflow_dispatch'": (event) => event === "workflow_dispatch",
  "github.event_name == 'workflow_dispatch' && github.ref_name == 'main'": (event, ref) =>
    event === "workflow_dispatch" && ref === "main",
};

function starts(text, event, ref) {
  const jobsAt = text.indexOf("\njobs:\n");
  if (jobsAt < 0) {
    throw new Error("deploy workflow has no jobs block");
  }
  const trigger = text.slice(0, jobsAt);
  if (!new RegExp("^ {2}" + event + ":", "m").test(trigger)) {
    return false;
  }
  if (event === "push") {
    const start = trigger.search(/^ {2}push:/m);
    const rest = trigger.slice(start);
    const boundary = rest.slice(1).search(/\n {2}[a-z]/);
    const block = boundary < 0 ? rest : rest.slice(0, boundary + 1);
    const bracket = block.match(/branches:\s*\[([^\]]+)\]/);
    if (!bracket) {
      throw new Error("push trigger has no branch list");
    }
    const names = bracket[1].split(",").map((name) => name.trim().replace(/['"]/g, ""));
    if (!names.includes(ref)) {
      return false;
    }
  }
  const jobs = text.slice(jobsAt);
  const deployAt = jobs.search(/^ {2}deploy:/m);
  const scoped = deployAt < 0 ? jobs : jobs.slice(deployAt);
  const conditionMatch = scoped.match(/\n {4}if: \$\{\{([^}]+)\}\}/);
  if (!conditionMatch) {
    return true;
  }
  const condition = conditionMatch[1].replace(/\s+/g, " ").trim().replaceAll('"', "'");
  const rule = CONDITIONS[condition];
  if (!rule) {
    throw new Error(`unrecognised publish condition: ${condition}`);
  }
  return rule(event, ref);
}

function usesPublishGate(text) {
  return (
    text.includes("require_publish_checks.py") ||
    text.includes("/.github/workflows/deploy-worker.yml@") ||
    text.includes("/.github/workflows/validate-static.yml@")
  );
}

const GATE_REF = "d1b1b308301c1413788a201bbcc128e117495f8d";
const OLD_GATE_REF = "c129326d68fcec0481eb475c4b101d6a3ffe7eb7";

const WAIT_EXPRESSIONS = {
  "github.event_name == 'workflow_dispatch' && '1800' || ''": (event) =>
    event === "workflow_dispatch" ? "1800" : "",
};

function jobSection(text, name) {
  const jobsAt = text.indexOf("\njobs:\n");
  if (jobsAt < 0) {
    return "";
  }
  const jobs = text.slice(jobsAt);
  const start = jobs.search(new RegExp(`^ {2}${name}:`, "m"));
  if (start < 0) {
    return "";
  }
  const rest = jobs.slice(start);
  const next = rest.slice(1).search(/\n {2}[a-z0-9-]+:/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

function waitSeconds(text, event) {
  const match = text.match(/ATLAS_PUBLISH_WAIT_SECONDS:\s*\$\{\{\s*([^}]+)\}\}/);
  if (!match) {
    return null;
  }
  const expression = match[1].replace(/\s+/g, " ").trim().replaceAll('"', "'");
  const rule = WAIT_EXPRESSIONS[expression];
  if (!rule) {
    throw new Error(`unrecognised wait expression: ${expression}`);
  }
  return rule(event);
}

function explicitPublishAllowed(text) {
  try {
    if (!starts(text, "workflow_dispatch", "main")) {
      return false;
    }
    if (starts(text, "push", "main")) {
      return false;
    }
    if (waitSeconds(text, "workflow_dispatch") !== "1800") {
      return false;
    }
    if (waitSeconds(text, "push") !== "") {
      return false;
    }
  } catch {
    return false;
  }
  const gate = jobSection(text, "checks-passed");
  if (!gate.includes("timeout-minutes: 35")) {
    return false;
  }
  if (!gate.includes(GATE_REF)) {
    return false;
  }
  if (gate.includes(OLD_GATE_REF)) {
    return false;
  }
  if (!gate.includes("require_publish_checks.py")) {
    return false;
  }
  if (
    !gate.includes(
      "github.event_name == 'workflow_dispatch' && github.ref_name == 'main' && steps.decide.outputs.decision != 'publish'",
    )
  ) {
    return false;
  }
  if (!gate.includes("exit 1")) {
    return false;
  }
  const deploy = jobSection(text, "deploy");
  if (!deploy.includes(`deploy-worker.yml@${GATE_REF}`)) {
    return false;
  }
  if (deploy.includes(OLD_GATE_REF)) {
    return false;
  }
  if (!deploy.includes("caller_event: ${{ github.event_name }}")) {
    return false;
  }
  return true;
}

test("a valid production publish is allowed", () => {
  assert.equal(starts(source, "workflow_dispatch", "main"), true);
  assert.equal(usesPublishGate(source), true);
  assert.equal(explicitPublishAllowed(source), true);
  assert.equal(waitSeconds(source, "workflow_dispatch"), "1800");
  assert.equal(waitSeconds(source, "push"), "");
});

test("a push to main is refused", () => {
  assert.equal(starts(source, "push", "main"), false);
});

test("any other main event is refused", () => {
  for (const event of ["pull_request", "workflow_run", "schedule"]) {
    assert.equal(starts(source, event, "main"), false, event);
  }
});

test("a dev push still publishes dev", () => {
  assert.equal(starts(source, "push", "dev"), DEV_PUSH_IS_ALLOWED);
});

test("a dispatch off main still starts the deploy job", () => {
  assert.equal(starts(source, "workflow_dispatch", "dev"), DISPATCH_OFF_MAIN_IS_ALLOWED);
});

test("an invalid explicit publish is refused", () => {
  const unconditionalWait = source.replace(
    "github.event_name == 'workflow_dispatch' && '1800' || ''",
    "'1800'",
  );
  const oldPin = source.replaceAll(GATE_REF, OLD_GATE_REF);
  const publishesOnPush = [
    "on:",
    "  workflow_dispatch:",
    "  push:",
    "    branches: [main]",
    "jobs:",
    "  checks-passed:",
    "    timeout-minutes: 10",
    "    steps:",
    "      - name: Decide whether production can publish",
    "        env:",
    "          ATLAS_PUBLISH_WAIT_SECONDS: \"1800\"",
    "        run: python3 .atlas-publish-gate/scripts/require_publish_checks.py",
    "  deploy:",
    `    uses: AtlasReaper311/atlas-infra/.github/workflows/deploy-worker.yml@${OLD_GATE_REF}`,
    "",
  ].join("\n");
  assert.equal(explicitPublishAllowed(unconditionalWait), false);
  assert.equal(explicitPublishAllowed(oldPin), false);
  assert.equal(explicitPublishAllowed(publishesOnPush), false);
  assert.equal(explicitPublishAllowed(source), true);
});

test("a push-to-main workflow is detected", () => {
  const invalid = [
    "on:",
    "  push:",
    "    branches: [main]",
    "jobs:",
    "  deploy:",
    "    uses: AtlasReaper311/atlas-infra/.github/workflows/deploy-worker.yml@example",
    "",
  ].join("\n");
  assert.equal(starts(invalid, "push", "main"), true);
  assert.equal(starts(source, "push", "main"), false);
});
