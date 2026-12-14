// One decision of the companion's layer: the body children it starts,
// where a child goes when its body stopped answering, and the calls that
// give Pip a voice and ears (voice.ts).
import {
  jsonRef,
  textOf,
  type Attachment,
  type Cause,
  type Command,
  type Turn,
} from "@corbits-experimental/core-protocol";
import type { LayerContext } from "@corbits-experimental/core";
import {
  bodyChildren,
  currentBody,
  isLastOf,
  type BodyChild,
} from "./bodies.ts";
import {
  bodyPool,
  EXPRESSIONS,
  GATE_PROMPTS,
  PERSON,
  SHOWN,
  SPEECH,
  TIMING,
  TOOLS,
  VOICE,
  type BodyRef,
} from "./config.ts";
import { sentences } from "./voice.ts";
import {
  argumentsOf,
  resultOf,
  soundOf,
  type Outcome,
  type Speaking,
} from "./voice-calls.ts";

const fill = (template: string, values: Record<string, unknown>): string =>
  template.replaceAll(/\{(\w+)\}/gu, (_, key: string) =>
    String(values[key] ?? ""),
  );

// `[happy] Hello` is said as "Hello" with the happy face.
function spoken(turn: Turn): { text: string; expression: string } | undefined {
  const text = textOf(turn).trim();
  if (text === "") return undefined;
  const tagged = /^\[(\w+)\]\s*(.*)$/su.exec(text);
  const named = tagged?.[1] ?? "";
  const expression = (EXPRESSIONS as readonly string[]).includes(named)
    ? named
    : "speaking";
  return { text: tagged ? (tagged[2] ?? "") : text, expression };
}

// One decision's worth of the layer's commands, with the body children it
// started so far, so the current body is read as the commands leave it.
export class Plan {
  readonly commands: Command[] = [];
  private readonly children: BodyChild[];
  private spawned = 0;
  private called = 0;
  private faced = false;

  constructor(
    private readonly ctx: LayerContext,
    private readonly seq: number,
  ) {
    this.children = bodyChildren(ctx.state);
  }

  current(): string | undefined {
    return currentBody(this.children);
  }

  spawn(ref: BodyRef, body: string, payload: Record<string, unknown>): void {
    const runId = this.ctx.state.status.runId ?? "";
    const childRunId = `${runId}-${ref}-${String(this.seq)}-${String(this.spawned++)}`;
    this.commands.push({
      type: "append",
      event: {
        kind: "child.spawned",
        data: {
          childRunId,
          directorRef: ref,
          input: jsonRef({ body, ...payload }),
          pool: bodyPool(body),
          scheduleToStartMs: TIMING.bodyWaitMs,
        },
      },
    });
    this.children.push({
      childRunId,
      ref,
      body,
      payload,
    });
    if (ref === "face") this.faced = true;
  }

  toCurrent(ref: BodyRef, payload: Record<string, unknown>): void {
    const body = this.current();
    if (body !== undefined) this.spawn(ref, body, payload);
  }

  // A tools call of the layer's own, under an id the agent never waits on.
  private call(name: string, args: object): void {
    const id = this.ctx.id(
      `${name}-${String(this.seq)}-${String(this.called++)}`,
    );
    this.commands.push({
      type: "issue",
      port: "tools",
      op: "run",
      input: { call: { id, name, arguments: { ...args } }, grants: [] },
      intentId: id,
    });
  }

  // A line Pip says: its first sentence made into sound, the rest after it.
  private speak(
    line: { text: string; expression: string },
    heard: number,
  ): void {
    const [text, ...rest] = sentences(line.text);
    if (text === undefined || this.current() === undefined) return;
    this.call(VOICE.speak, { text, expression: line.expression, rest, heard });
  }

  // A sentence made into sound goes to the body now current; the next is
  // made while it plays, unless the conversation has moved on since.
  spoke(cause: Outcome): void {
    const said = argumentsOf(cause) as unknown as Speaking;
    const audio = soundOf(cause);
    // When it was said, so a wake can tell how long Pip has been quiet.
    this.toCurrent("say", {
      text: said.text,
      expression: said.expression,
      saidAt: cause.event.at,
      ...(audio === undefined ? {} : { audio }),
    });
    const [next, ...rest] = said.rest;
    if (next === undefined) return;
    if (this.ctx.state.conversation.length > said.heard) return;
    this.call(VOICE.speak, { ...said, text: next, rest });
  }

  // The person spoke on a body: their recording is heard first.
  listen(recording: Attachment): void {
    const { blob, mediaType, size } = recording;
    this.call(VOICE.transcribe, { recording: { blob, mediaType, size } });
  }

  // What the person said, as their message to the agent: the words stay in
  // the conversation, and the keeper (keeper.ts) erases the voice.
  heard(cause: Outcome): Cause {
    const out = resultOf(cause);
    const content = typeof out?.content === "string" ? out.content : "";
    const text =
      out && !out.isError && content !== ""
        ? content
        : content.includes(SPEECH.noModel)
          ? SHOWN.noSpeechModel
          : SHOWN.unheard;
    const { event } = cause;
    // The message the agent is handed is the transcript's outcome read as
    // the person's words: the log holds the outcome, and the turn the agent
    // appends from it.
    const message = {
      ...event,
      kind: "input.message",
      data: {
        inputId: `${event.id}-said`,
        principal: PERSON,
        message: { content: text },
      },
    };
    return { type: "input", event: message } as unknown as Cause;
  }

  // A gate answered withdraws its question from the body that still shows
  // it: one answered on that body has ended its child already (body/src/
  // link.hpp, Link::answer).
  withdraw(gateId: string): void {
    const asking = this.children.filter(
      (c) =>
        c.ref === "gate" &&
        c.payload["gateId"] === gateId &&
        c.status === undefined &&
        !this.ctx.state.children[c.childRunId]?.cancelRequested,
    );
    for (const child of asking) this.cancel(child.childRunId);
  }

  cancel(childRunId: string): void {
    this.commands.push({
      type: "append",
      event: { kind: "child.cancelRequested", data: { childRunId } },
    });
  }

  // A child its body did not run: what the person must still see goes to
  // the body now current, and a body newly lost hands over its screen too.
  recover(child: BodyChild): void {
    const next = this.current();
    if (next === undefined || next === child.body) return;
    const open = (gateId: unknown): boolean =>
      this.ctx.state.gates.some((g) => g.gateId === gateId);
    if (child.ref === "gate" && !open(child.payload["gateId"])) return;
    if (child.ref !== "face") this.spawn(child.ref, next, child.payload);
    if (child.ref === "screen" || !isLastOf(this.children, child)) return;
    const screen = this.children.findLast((c) => c.ref === "screen");
    if (screen) this.spawn("screen", next, screen.payload);
  }

  // The agent's commands, and what the person should see of them.
  follow(commands: readonly Command[], cause: Cause): void {
    this.commands.push(...commands);
    const asked =
      cause.type === "input" &&
      ["input.message", "input.signal", "input.answer"].includes(
        cause.event.kind,
      );
    const thinks = commands.some(
      (c) => c.type === "issue" && c.port === "inference",
    );
    if (asked && thinks && !this.faced) {
      this.toCurrent("face", { expression: "thinking" });
    }
    const screen = screenOf(cause);
    if (screen !== undefined) this.toCurrent("screen", { tree: screen });
    const turns = commands.filter(
      (c) => c.type === "append" && c.event.kind === "turn.appended",
    ).length;
    const heard = this.ctx.state.conversation.length + turns;
    for (const command of commands) {
      if (command.type !== "append") continue;
      const { kind, data } = command.event as {
        kind: string;
        data: Record<string, unknown>;
      };
      if (kind === "turn.appended") {
        const turn = data["turn"] as Turn;
        const said = turn.role === "assistant" ? spoken(turn) : undefined;
        if (said) this.speak(said, heard);
      }
      if (kind === "gate.opened" && data["type"] === "approval") {
        this.toCurrent("gate", this.gatePrompt(data));
      }
    }
  }

  private gatePrompt(data: Record<string, unknown>): Record<string, unknown> {
    const call = data["call"] as
      { name: string; arguments: Record<string, unknown> } | undefined;
    const template = call ? GATE_PROMPTS[call.name] : undefined;
    return {
      runId: this.ctx.state.status.runId,
      gateId: data["gateId"],
      ...(template && call
        ? {
            prompt: fill(template.prompt, call.arguments),
            details: fill(template.details, call.arguments),
          }
        : { prompt: `Allow ${call?.name ?? "this"}?` }),
    };
  }
}

// The compiled tree of a screen the show_screen tool just compiled.
function screenOf(cause: Cause): unknown {
  if (cause.type !== "outcome" || cause.event.kind !== "outcome.tools.run") {
    return undefined;
  }
  const input = cause.intent.data.input as { call?: { name?: string } };
  const { result } = cause.event.data as {
    result: {
      ok: boolean;
      output?: { result?: { content?: unknown; isError?: boolean } };
    };
  };
  const out = result.ok ? result.output?.result : undefined;
  if (input.call?.name !== TOOLS.screen || !out || out.isError) {
    return undefined;
  }
  return typeof out.content === "string" ? JSON.parse(out.content) : undefined;
}
