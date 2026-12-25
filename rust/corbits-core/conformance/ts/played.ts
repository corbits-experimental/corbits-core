// oxlint-disable
// (JSON of any shape, as in documents.ts.)

// A run of a random workflow as an executor plays it: its log, what of it is
// still open, and one after another the random things that may come to it.
// Every number is drawn from `g` in one order, so a seed says a run whole.

import { fnv1a64 } from "../../../../packages/protocol/src/index.ts";
import { VALS, type Json, type R } from "./random-documents.ts";

// What a run may be decided by: a document, its hash, and the hashes it takes
// over. The hashes are made up, since the log alone tells of them.
export interface Version {
  readonly document: Json;
  readonly hash: string;
  readonly takesOver: string[];
  readonly director: Json;
}

// How often each thing a test is after came up.
export interface Tally {
  changed: number;
  parked: number;
  wentOn: number;
  denied: number;
}

interface Intent {
  readonly id: string;
  readonly port: string;
  readonly op: string;
  // Of a module, and no port of the protocol's.
  readonly mod: boolean;
  readonly seq: number;
}

const PAYLOADS: Json[] = [
  ...VALS,
  { a: 1, list: [1, 2] },
  { a: 2, b: "x", list: ["q"] },
  { list: [{ a: 1 }], a: 1 },
];

const isChange = (gateId: unknown) =>
  String(gateId).startsWith("workflow-changed-");

// What a tool answers, in every form an output has.
const toolOutput = (g: R) => {
  const v = g.pick(VALS);
  switch (g.int(8)) {
    case 0:
      return {
        callId: "c",
        content: "",
        pending: { request: g.pick(["?", { q: 1 }]) },
      };
    case 1:
      return { callId: "c", content: "nope", isError: true };
    case 2:
      return { callId: "c", content: [{ type: "text", text: "hi" }] };
    case 3:
      return {
        callId: "c",
        content: [
          { type: "text", text: "a" },
          { type: "text", text: '{"x":1}' },
        ],
      };
    case 4:
      return { callId: "c", content: "plain" };
    case 5:
      return { callId: "c", content: "s" };
    case 6:
      return { callId: "c", content: '{"b":2,"a":1}' };
    default:
      return { callId: "c", content: JSON.stringify(v) };
  }
};

const failure = (g: R) =>
  g.pick([
    { message: "busy" },
    { message: "no", code: "declined" },
    { message: "slow", retryAfterMs: 7000 },
    { message: "gone", code: "interrupted" },
    { message: "x", code: "invalid-request" },
    { message: "p", code: "port-error" },
  ]);

// What a port or a module's op answers an intent it did.
function outputOf(g: R, { port, mod }: Intent): Json {
  if (port === "access") {
    return {
      decision: g.p(0.7) ? "allow" : g.pick(["deny", "ask"]),
      ...(g.p(0.3) ? { reason: "r" } : {}),
    };
  }
  if (port === "tools") return { result: toolOutput(g) };
  if (mod) return { chargeId: "ch" };
  return { receipt: { messageId: "m1", status: "queued" } };
}

// What someone answers a gate: a decision where it asks for one, else any
// message.
function answerTo(g: R, gateId: string): Json {
  if (/^(approval|workflow-changed)-/.test(gateId)) {
    return {
      decision: g.p(0.7) ? "approved" : "denied",
      ...(g.p(0.3) ? { reason: " no " } : {}),
    };
  }
  return g.pick([
    { content: "Ship." },
    { content: [{ type: "text", text: "t" }] },
    { decision: "denied" },
    { content: '{"a":1}' },
    { decision: "approved" },
  ]);
}

// How a child run ended.
function endOf(g: R): Json {
  const v = g.pick(VALS);
  if (g.p(0.75)) {
    if (!g.p(0.9)) return { status: "completed" };
    const asText = typeof v === "string" && g.p(0.8);
    const ref = asText ? `text:${v}` : `json:${JSON.stringify(v)}`;
    return { status: "completed", output: { ref } };
  }
  if (g.p(0.7)) return { status: "failed", error: failure(g) };
  return { status: g.pick(["cancelled", "failed"]) };
}

export class Played {
  private readonly log: Json[] = [];
  private readonly intents: Intent[] = [];
  private readonly timers = new Set<string>();
  private readonly gates = new Set<string>();
  private readonly children: string[] = [];
  private inputs = 0;
  private over = false;
  private now: Version;
  // The run names the director it was started with, whatever decides it.
  private readonly ref: string;

  // `decide` gives what a version decides on a cause of the log so far.
  constructor(
    private readonly g: R,
    private readonly versions: readonly Version[],
    private readonly tally: Tally,
    private readonly decide: (by: Version, log: Json[], cause: Json) => Json[],
  ) {
    this.now = versions[0]!;
    this.ref = this.now.document.id;
  }

  // The run from its start until it ends, nothing more can come to it, or
  // enough has.
  play(): void {
    const trigger = { type: "manual", payload: this.g.pick(PAYLOADS) };
    const data = { directorRef: this.ref, trigger };
    this.add({ kind: "run.started", data });
    this.resolved("e1");
    this.decided({ type: "started", at: "2026-11-24T10:00:01.000Z" }, "e1");
    for (let t = 0; t < 18 && !this.over; t++) {
      const next = this.mayCome();
      if (next.length === 0) return;
      this.g.pick(next)();
    }
  }

  private add(event: Json): number {
    this.log.push({ ...event });
    return this.log.length;
  }

  private resolved(by: string): void {
    this.add({
      kind: "director.resolved",
      data: {
        directorRef: this.ref,
        directorHash: this.now.hash,
        modules: [{ name: "payments", version: 1 }],
      },
      causationId: by,
    });
  }

  // Everything that may come next, each with what it does when it is picked:
  // what it says is drawn only then.
  private mayCome(): (() => void)[] {
    const { g } = this;
    const next = [
      ...this.intents.map((intent) => () => this.answered(intent)),
      ...[...this.timers].map((id) => () => this.fired(id)),
      ...[...this.gates].map((id) => () => {
        const inputId = this.nextId("a");
        const answer = answerTo(g, id);
        this.came("input.answer", { inputId, gateId: id, answer });
      }),
      ...this.children.map((id) => () => this.ended(id)),
    ];
    if (g.p(0.3)) {
      next.push(() => {
        const inputId = this.nextId("i");
        const data = { chargeId: g.pick(["ch", "zz"]) };
        this.came("input.payments:receipt", { inputId, data });
      });
    }
    if (g.p(0.03)) {
      next.push(() => {
        const inputId = this.nextId("c");
        this.came("input.cancel", {
          inputId,
          reason: "stop",
          origin: "operator",
        });
      });
    }
    return next;
  }

  private nextId(prefix: string): string {
    this.inputs += 1;
    return `${prefix}${this.inputs}`;
  }

  private answered(intent: Intent): void {
    const { g } = this;
    this.intents.splice(this.intents.indexOf(intent), 1);
    const ok = g.p(0.75);
    const output = outputOf(g, intent);
    const result = ok ? { ok, output } : { ok, error: failure(g) };
    const { id: intentId, mod, port, op, seq } = intent;
    const kind = `outcome.${mod ? "payments:charge" : `${port}.${op}`}`;
    const data = { intentId, result };
    this.goOn("outcome", { kind, data, causationId: `e${seq}` });
  }

  private fired(timerId: string): void {
    this.timers.delete(timerId);
    this.came("input.timer", { inputId: `_timer-${timerId}`, timerId });
  }

  private ended(childRunId: string): void {
    this.children.splice(this.children.indexOf(childRunId), 1);
    const inputId = `_child-${fnv1a64(childRunId)}`;
    this.came("input.childEnded", { inputId, childRunId, end: endOf(this.g) });
  }

  private came(kind: string, data: Json): void {
    this.goOn("input", { kind, data });
  }

  // An executor names the director that decides, when it is another, before
  // it decides on what came.
  private goOn(type: string, event: Json): void {
    const seq = this.add(event);
    const other = this.g.pick(this.versions);
    if (other !== this.now && this.g.p(0.4)) {
      this.now = other;
      this.tally.changed++;
      this.resolved(`e${seq}`);
    }
    this.decided({ type, seq }, `e${seq}`);
  }

  private decided(cause: Json, by: string): void {
    for (const command of this.decide(this.now, this.log, cause)) {
      if (this.over) return;
      this.carryOut(command, by);
    }
  }

  // A command as an executor writes it in the log.
  private carryOut(c: Json, by: string): void {
    const { intentId } = c;
    switch (c.type) {
      case "append":
        this.add({ ...c.event, causationId: by });
        this.noted(c.event);
        break;
      case "issue":
        this.asked({ port: c.port, op: c.op, mod: false }, intentId, {
          kind: `intent.${c.port}.${c.op}`,
          data: { intentId, input: c.input },
        });
        break;
      case "module":
        this.asked({ port: "payments", op: "charge", mod: true }, intentId, {
          kind: c.kind,
          data: { intentId, input: c.data },
        });
        break;
      case "fail":
        if (c.error.code === "workflow-changed") this.tally.denied++;
        this.over = true;
        break;
      case "complete":
        this.over = true;
    }
  }

  private asked(
    what: Pick<Intent, "port" | "op" | "mod">,
    id: string,
    event: Json,
  ): void {
    this.intents.push({ ...what, id, seq: this.add(event) });
  }

  // What an event of the director's opens or closes.
  private noted({ kind, data }: Json): void {
    switch (kind) {
      case "timer.set":
        this.timers.add(data.timerId);
        break;
      case "timer.cleared":
        this.timers.delete(data.timerId);
        break;
      case "gate.opened":
        this.gates.add(data.gateId);
        if (isChange(data.gateId)) this.tally.parked++;
        break;
      case "gate.cleared":
        this.gates.delete(data.gateId);
        if (isChange(data.gateId)) this.tally.wentOn++;
        break;
      case "child.spawned":
        this.children.push(data.childRunId);
    }
  }
}
