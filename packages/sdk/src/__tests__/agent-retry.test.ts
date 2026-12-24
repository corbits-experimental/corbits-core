// An agent's retries are data (agent/decide.jsonl). This case stays: its
// log holds a `retryAfterMs` of three days, which the published schema's
// `Failure` refuses (at most a day), so no valid row can give it.

import { expect, test } from "bun:test";
import { timerInput } from "@corbits-experimental/core-protocol";
import { defineAgent } from "../internal/lower.ts";
import { begun, empty, source, tools, ts } from "./agent-fixtures.ts";
import { append, at } from "./log.ts";

const DAY_MS = 86_400_000;
const busy = { message: "busy", retryable: true };

test("the retry timer's `at` is never more than a day after the cause, however long a `retryAfterMs` is [sdk.agent.retry.at]", () => {
  const patient = defineAgent({
    id: "editor",
    systemPrompt: "Be brief.",
    tools,
    source,
    retry: { attempts: 4, backoffMs: 100 },
  });
  const { log, first } = begun();
  log.outcome(first, { ok: false, error: busy });
  log.decision({ kind: "timer.set", data: { timerId: "retry-5", at: at(6) } });
  log.cause(timerInput("retry-5"));
  const again = log.intent("inference", "complete", empty, "infer-7");
  const error = { ...busy, retryAfterMs: 3 * DAY_MS };
  const cause = log.outcome(again, { ok: false, error });
  expect(patient.decide(log.state(), cause)).toEqual([
    append({
      kind: "timer.set",
      data: { timerId: "retry-9", at: new Date(ts(9) + DAY_MS).toISOString() },
    }),
  ]);
});
