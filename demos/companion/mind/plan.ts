// One decision of the companion's layer: the body children it starts,
// where a child goes when its body stopped answering, and the calls that
// give Pip a voice and ears (voice.ts).
import type { LayerContext } from "@corbits-experimental/core";
import {
  jsonRef,
  textOf,
  type Attachment,
  type Cause,
  type Command,
  type Event,
  type Turn,
} from "@corbits-experimental/core-protocol";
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
  answeredCall,
  soundOf,
  Speaking,
  type Answered,
} from "./voice-calls.ts";

const fill = (template: string, values: Record<string, unknown>): string =>
  template.replaceAll(/\{(\w+)\}/gu, (_, key: string) =>
    String(values[key] ?? ""),
  );

type GateOpened = Extract<Event, { kind: "gate.opened" }>["data"];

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
  spoke(answered: Answered): void {
    const said = Speaking.assert(answered.call.arguments);
    const audio = soundOf(answered);
    // When it was said, so a wake can tell how long Pip has been quiet.
    this.toCurrent("say", {
      text: said.text,
      expression: said.expression,
      saidAt: answered.event.at,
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
  heard({ event, result }: Answered): Cause {
    const content = result ? textOf(result.content) : "";
    const text =
      result && !result.isError && content !== ""
        ? content
        : content.includes(SPEECH.noModel)
          ? SHOWN.noSpeechModel
          : SHOWN.unheard;
    // The message the agent is handed is the transcript's outcome read as
    // the person's words: the log holds the outcome, and the turn the agent
    // appends from it.
    const { v, runId, seq, id, at, actor } = event;
    return {
      type: "input",
      event: {
        v,
        runId,
        seq,
        id,
        at,
        actor,
        kind: "input.message",
        data: {
          inputId: `${id}-said`,
          principal: PERSON,
          message: { content: text },
        },
      },
    };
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
      const { event } = command;
      if (event.kind === "turn.appended") {
        const { turn } = event.data;
        const said = turn.role === "assistant" ? spoken(turn) : undefined;
        if (said) this.speak(said, heard);
      }
      if (event.kind === "gate.opened" && event.data.type === "approval") {
        this.toCurrent("gate", this.gatePrompt(event.data));
      }
    }
  }

  private gatePrompt({ gateId, call }: GateOpened): Record<string, unknown> {
    const template = call ? GATE_PROMPTS[call.name] : undefined;
    return {
      runId: this.ctx.state.status.runId,
      gateId,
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
  const answered = answeredCall(cause);
  if (answered?.call.name !== TOOLS.screen) return undefined;
  const { result } = answered;
  return result && !result.isError && typeof result.content === "string"
    ? JSON.parse(result.content)
    : undefined;
}
