import { readManifest, valuesOf, type ManifestFile } from "./manifest.ts";
import { match } from "./match.ts";
import type { ReportLine } from "./report.ts";
import type { Testee } from "./rows.ts";

// Each golden log replayed as a row (spec: fixture.logs): the
// testee folds `golden/<log>.jsonl` one event at a time under subject
// `run.replay`, answering for each event its seq, whether it is a legal
// transition from the log before it, and the state after it as JSON; the
// answer must be `states/<log>.jsonl` exactly, each event legal and each
// state's `head` its event's seq. The rules it shows are the file's own, in
// the manifest.

export const REPLAY_SUBJECT = "run.replay";

interface StateLine {
  readonly seq: number;
  readonly state: Record<string, unknown>;
}

// What `run.replay` of the log beside `states` must answer.
export function replayExpected(states: readonly StateLine[]): unknown[] {
  return states.map(({ seq, state }) => ({
    seq,
    legal: true,
    state: { ...state, head: seq },
  }));
}

// The testee answers each call by its id, so every log is asked at once.
export function runReplayRows(testee: Testee): Promise<ReportLine[]> {
  const files = readManifest().files.filter((f) => f.family === "states");
  return Promise.all(files.map((file) => replayLine(testee, file)));
}

async function replayLine(
  testee: Testee,
  { path, rules = [] }: ManifestFile,
): Promise<ReportLine> {
  const name = path.replaceAll(/^states\/|\.jsonl$/gu, "");
  const line = { row: `states/${name}`, rules };
  const events = valuesOf(`golden/${name}.jsonl`);
  const want = replayExpected(valuesOf(path) as StateLine[]);
  const got = await testee(REPLAY_SUBJECT, { events });
  if ("unsupported" in got) {
    return { ...line, result: "skipped", reason: got.unsupported };
  }
  if ("died" in got) return { ...line, result: "fail", reason: got.died };
  const answered = "answer" in got ? got.answer : got;
  const miss = match(want, answered, { matching: "exact" });
  if (miss === undefined) return { ...line, result: "pass" };
  const [e, a] = [miss.expected, miss.actual].map((v) => JSON.stringify(v));
  const reason = `at ${miss.at || "/"} ${miss.why}: expected ${String(e)}, answered ${String(a)}`;
  return { ...line, result: "fail", reason };
}
