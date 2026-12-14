import { expect, test } from "bun:test";
import { goldenLogs } from "../conformance/index.ts";
import { ofKind, parseLog } from "../index.ts";

test("ofKind keeps the events of one kind, in order", () => {
  const log = goldenLogs["approval-gate"] ?? [];
  const opened = ofKind(log, "gate.opened");
  expect(opened.map((event) => event.data.gateId)).toEqual(["gate-deploy"]);
  expect(ofKind(log, "input.answer")).toHaveLength(1);
  expect(ofKind(log, "step.skipped")).toEqual([]);
});

test("parseLog reads every line of a log, or names the first that is not an event", () => {
  const log = goldenLogs["approval-gate"] ?? [];
  const jsonl = log.map((event) => JSON.stringify(event)).join("\n");
  expect(parseLog(`${jsonl}\n\n`)).toEqual({ ok: true, value: [...log] });
  expect(parseLog(`${jsonl}\n{`)).toEqual({
    ok: false,
    issues: [`line ${String(log.length + 1)}: not JSON`],
  });
  const broken = parseLog(`${jsonl}\n{"kind":"checkpoint"}`);
  expect(broken.ok).toBe(false);
  expect(broken.ok ? [] : broken.issues[0]).toStartWith(
    `line ${String(log.length + 1)}: `,
  );
});
