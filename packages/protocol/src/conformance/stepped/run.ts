import { bytesFor, canonicalBytes, isObject, Scope } from "./bind.ts";
import { matcher } from "./expect.ts";
import type { Play } from "./play.ts";
import { pages } from "./pages.ts";
import {
  TesteeBroke,
  type AwaitStep,
  type CallStep,
  type Json,
  type Outcome,
  type RowReport,
  type Started,
  type Step,
  type SteppedRow,
  type Testee,
} from "./row.ts";

// The reference runner: plays a row's steps against a
// testee, one at a time, and judges each answer by the matching rule. A
// pending call is started and left running until an `await` of it; a race
// starts its calls at once and judges only the set of their answers.

// A row the testee cannot run: skipped, never passed.
export class Skip extends Error {}

// How long a pending call is given to reach the port before the next step,
// as a caller that starts a wait and then acts would give it: no outcome
// may depend on it (a pull woken by a push answers the same input whether
// the push lands before or after it waits).
const SETTLE_MS = 20;

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export async function judge(
  play: Play,
  outcome: Outcome,
  step: { answer?: Json; refused?: { code?: string }; saveAs?: string },
): Promise<void> {
  if ("unsupported" in outcome) throw new Skip(outcome.unsupported);
  if ("refused" in outcome) {
    const codes = outcome.refused.join(" or ");
    if (step.refused === undefined) throw new Error(`refused ${codes}`);
    const code = step.refused.code;
    if (code !== undefined && !outcome.refused.includes(code)) {
      throw new Error(`refused ${codes}, not ${code}`);
    }
    return;
  }
  if (step.refused !== undefined) {
    throw new Error(`answered ${JSON.stringify(outcome.answer)}, not refused`);
  }
  if (step.answer !== undefined) {
    const found = await play.m.match(outcome.answer, step.answer, "");
    if (found !== undefined) throw new Error(found);
  }
  if (step.saveAs !== undefined) play.m.scope.save(step.saveAs, outcome.answer);
}

// A timer may fire up to a millisecond before a finer clock says it is due.
const TIMER_GRAIN_MS = 1;

function timed(
  started: number,
  elapsed: CallStep["elapsed"] | undefined,
): void {
  const took = performance.now() - started;
  if (elapsed?.min !== undefined && took < elapsed.min - TIMER_GRAIN_MS) {
    throw new Error(
      `answered in ${took.toFixed(0)} ms, before ${String(elapsed.min)}`,
    );
  }
  if (elapsed?.max !== undefined && took > elapsed.max) {
    throw new Error(
      `answered in ${took.toFixed(0)} ms, after ${String(elapsed.max)}`,
    );
  }
}

export async function start(play: Play, step: CallStep): Promise<Started> {
  const { scope } = play.m;
  const request =
    step.with === undefined
      ? undefined
      : canonicalBytes(await scope.resolve(step.with));
  // `{ "fed": true }`: the bytes come later, by `feed` steps.
  const fed = isObject(step.bytes) && step.bytes["fed"] === true;
  const bytes = fed ? undefined : await bytesFor(scope, step.bytes);
  return play.testee.call(step.on ?? "main", step.call, request, bytes, {
    aborted: step.signal === "aborted",
    fed,
  });
}

async function call(play: Play, step: CallStep): Promise<void> {
  if (step.pages !== undefined) {
    return judge(play, await pages(play, step), step);
  }
  const at = performance.now();
  const started = await start(play, step);
  if (step.pending !== undefined) {
    play.pending.set(step.pending, started);
    await (started.reading ?? pause(SETTLE_MS));
    return;
  }
  const outcome = await started.outcome;
  timed(at, step.elapsed);
  return judge(play, outcome, step);
}

async function awaited(play: Play, step: AwaitStep): Promise<void> {
  const started = play.pending.get(step.await);
  if (started === undefined) throw new Error(`${step.await} is not pending`);
  play.pending.delete(step.await);
  const at = performance.now();
  const late = step.within === undefined ? undefined : pause(step.within);
  const outcome = await (late === undefined
    ? started.outcome
    : Promise.race([started.outcome, late.then((): undefined => {})]));
  if (outcome === undefined) {
    throw new Error(
      `${step.await} did not answer within ${String(step.within)} ms`,
    );
  }
  timed(at, step.elapsed);
  return judge(play, outcome, step);
}

async function raced(
  play: Play,
  calls: readonly CallStep[],
  answers: Json,
  saveAs: string | undefined,
): Promise<void> {
  const started = await Promise.all(calls.map((one) => start(play, one)));
  const outcomes = await Promise.all(started.map((one) => one.outcome));
  const values = outcomes.map((outcome): Json => {
    if ("unsupported" in outcome) throw new Skip(outcome.unsupported);
    return "answer" in outcome
      ? outcome.answer
      : { refused: [...outcome.refused] };
  });
  const found = await play.m.match(values, answers, "race");
  if (found !== undefined) throw new Error(found);
  if (saveAs !== undefined) play.m.scope.save(saveAs, values);
}

async function stepOnce(play: Play, step: Step): Promise<void> {
  if ("call" in step) return call(play, step);
  if ("await" in step) return awaited(play, step);
  if ("cancel" in step) {
    const started = play.pending.get(step.cancel);
    if (started === undefined) throw new Error(`${step.cancel} is not pending`);
    return play.testee.cancel(started);
  }
  if ("feed" in step) {
    const started = play.pending.get(step.feed);
    if (started === undefined) throw new Error(`${step.feed} is not pending`);
    const bytes = await bytesFor(play.m.scope, step.bytes);
    return play.testee.feed(started, bytes ?? null, step.end === "close");
  }
  if ("advance" in step) return play.testee.advance(step.advance);
  if ("open" in step) return play.testee.another(step.open);
  if ("race" in step) return raced(play, step.race, step.answers, step.saveAs);
  const value = await play.m.scope.resolve(step.check);
  const found = await play.m.match(value, step.answer, "check");
  if (found !== undefined) throw new Error(found);
}

async function prepare(testee: Testee, row: SteppedRow): Promise<Play> {
  const clock = row.requires?.includes("clock") ? row.given?.clock : undefined;
  const { fixture } = await testee.open(row.port, clock);
  const scope = new Scope(row.given, () => testee.now());
  await scope.makeKeys(row.given?.keys ?? []);
  if (fixture !== undefined) scope.save("fixture", fixture);
  return { testee, m: matcher(scope), pending: new Map() };
}

// Runs `row` on `testee`, which has already said what it offers, and
// reports how it went; it rejects only when the testee itself breaks.
export async function runRow(
  row: SteppedRow,
  testee: Testee,
  offers: readonly string[],
): Promise<RowReport> {
  const base = { row: row.id, rules: row.rules };
  const missing = (row.requires ?? []).filter((one) => !offers.includes(one));
  if (missing.length > 0) return { ...base, result: "skipped", missing };
  const play = await prepare(testee, row);
  const at = { step: 0 };
  try {
    await row.steps.reduce<Promise<void>>(async (previous, step, i) => {
      await previous;
      at.step = i;
      await stepOnce(play, step);
    }, Promise.resolve());
    return { ...base, result: "pass" };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof TesteeBroke) throw error;
    if (error instanceof Skip) return { ...base, result: "skipped", message };
    return { ...base, result: "fail", step: at.step, message };
  } finally {
    for (const started of play.pending.values()) testee.cancel(started);
    await testee.close();
  }
}
