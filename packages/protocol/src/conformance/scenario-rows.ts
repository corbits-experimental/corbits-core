import { readManifest } from "./manifest.ts";
import { match, type Matching } from "./match.ts";
import type { ReportLine } from "./report.ts";
import type { Testee } from "./rows.ts";
import {
  executorScenarios,
  type Scenario,
  type ScenarioCallRecord,
  type ScenarioEvent,
} from "./scenarios.ts";

// A scenario as a row: the testee is an
// executor given a scripted world, subject `executor.scenario`. It is asked
// with the scenario's world, everything but what the scenario expects, and
// answers what its executors did there; the runner compares that with the
// scenario's `expect` by the corpus's matching rule (match.ts), the same in
// every language.

export const SCENARIO_SUBJECT = "executor.scenario";

// A `run` step as the testee is given it: the result is the runner's to
// compare.
export type WorldStep =
  | { readonly run: string }
  | Exclude<Scenario["steps"][number], { readonly run: string }>;

// What a testee is given: the starting log, the director's decisions, the
// executors, the port scripts and the steps.
export interface ScenarioWorld {
  readonly clock: string;
  readonly leaseTtlMs?: number;
  readonly log: Scenario["log"];
  readonly director: Scenario["director"];
  readonly blobs?: Scenario["blobs"];
  readonly executors: Scenario["executors"];
  readonly calls?: Scenario["calls"];
  readonly steps: readonly WorldStep[];
}

// What a testee answers: each run's result in step order, the events
// appended after the starting log, every driven call in the log order of
// its intent (the order calls start is the executor's), every release, the
// ids still queued, what they did at their ports in order, and the problems its world recorded (a breach of an
// ordering, an unscripted call or decision).
export interface ScenarioAnswer {
  readonly results: readonly unknown[];
  readonly log: readonly ScenarioEvent[];
  readonly calls: readonly Required<ScenarioCallRecord>[];
  readonly releases: readonly { executor: string; unfinished: boolean }[];
  readonly inbox: readonly string[];
  readonly order: readonly string[];
  readonly problems: readonly string[];
}

export function worldOf(scenario: Scenario): ScenarioWorld {
  const { clock, leaseTtlMs, log, director, blobs, executors, calls } =
    scenario;
  const steps = scenario.steps.map((step) =>
    "run" in step ? { run: step.run } : step,
  );
  return {
    clock,
    ...(leaseTtlMs === undefined ? {} : { leaseTtlMs }),
    log,
    director,
    ...(blobs === undefined ? {} : { blobs }),
    executors,
    ...(calls === undefined ? {} : { calls }),
    steps,
  };
}

// An expected call, each field it names to be matched exactly.
const exactly = (call: ScenarioCallRecord): object =>
  Object.fromEntries(
    Object.entries(call).map(([key, value]) => [key, { $exact: value }]),
  );

// Each part of the answer the scenario pins, and how it is matched: lists
// exactly, but the calls, a set (r[scenario.calls.set]) whose entries are
// compared exactly on the fields each names (r[scenario.compare.calls]).
function expected(
  scenario: Scenario,
): [keyof ScenarioAnswer, unknown, Matching][] {
  const { expect, steps } = scenario;
  const results = steps.flatMap((s) => ("run" in s ? [s.result] : []));
  const parts: [keyof ScenarioAnswer, unknown, Matching][] = [
    ["results", results, "exact"],
    ["log", expect.log, "exact"],
  ];
  if (expect.calls) {
    parts.push(["calls", { $set: expect.calls.map(exactly) }, "subset"]);
  }
  if (expect.releases) parts.push(["releases", expect.releases, "exact"]);
  if (expect.inbox) parts.push(["inbox", expect.inbox, "exact"]);
  if (expect.order) parts.push(["order", expect.order, "exact"]);
  return parts;
}

// Every way `answer` strays from `scenario`: its problems first
// (r[scenario.compare.problems]), then each part that does not match.
export function scenarioMisses(
  scenario: Scenario,
  answer: ScenarioAnswer,
): string[] {
  // An answer that is no world's (a testee that threw) has no problems list.
  const misses = Array.isArray(answer.problems)
    ? [...answer.problems]
    : [`answered no scenario: ${JSON.stringify(answer).slice(0, 300)}`];
  for (const [part, want, matching] of expected(scenario)) {
    const miss = match(want, answer[part], { matching });
    if (miss === undefined) continue;
    const [e, a] = [miss.expected, miss.actual].map((v) => JSON.stringify(v));
    misses.push(
      `${part}${miss.at} ${miss.why}: expected ${String(e)}, answered ${String(a)}`,
    );
  }
  return misses;
}

// One report line per scenario the manifest lists, the testee asked for
// each in turn: the reference tells a rest by its own event loop, so two
// worlds in one process must not overlap.
export function runScenarioRows(testee: Testee): Promise<ReportLine[]> {
  const listed = new Set(
    readManifest()
      .files.filter((file) => file.family === "scenario")
      .map((file) => file.path),
  );
  const scenarios = executorScenarios.filter((s) =>
    listed.has(`scenarios/${s.id}.json`),
  );
  return scenarios.reduce<Promise<ReportLine[]>>(
    async (done, scenario) => [
      ...(await done),
      await scenarioLine(testee, scenario),
    ],
    Promise.resolve([]),
  );
}

async function scenarioLine(
  testee: Testee,
  scenario: Scenario,
): Promise<ReportLine> {
  const line = { row: `scenarios/${scenario.id}`, rules: rulesOf(scenario) };
  const got = await Promise.resolve(
    testee(SCENARIO_SUBJECT, worldOf(scenario)),
  ).catch((error: unknown) => ({ unsupported: `threw: ${String(error)}` }));
  if ("unsupported" in got) {
    return { ...line, result: "skipped", reason: got.unsupported };
  }
  if ("died" in got) return { ...line, result: "fail", reason: got.died };
  if ("refused" in got) {
    const reason = `refused ${got.refused.code}`;
    return { ...line, result: "fail", reason };
  }
  const misses = scenarioMisses(scenario, got.answer as ScenarioAnswer);
  if (misses.length === 0) return { ...line, result: "pass" };
  return { ...line, result: "fail", reason: misses.join("; ") };
}

const rulesOf = (scenario: Scenario): string[] => [...(scenario.rules ?? [])];
