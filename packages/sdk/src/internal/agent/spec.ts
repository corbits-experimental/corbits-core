import {
  isId,
  nameRefusal,
  type CredentialHandle,
  type InferenceOptions,
  type InferenceSourceRef,
  type SidecarSpec,
  type Module,
  type OpHandle,
  type ToolDefinition,
} from "@corbits-experimental/core-protocol";
import type { RetryPolicy } from "../decision/draft.ts";
import { byKey, definitionOf, moduleRef } from "../definition/written.ts";
import { checkName, notAnId } from "../definition/ids.ts";
import { refusal } from "../definition/refusal.ts";
import { isHeld } from "../decision/children.ts";
import { isOpTool } from "./as-tool.ts";
import type {
  After,
  AgentContext,
  Before,
  Compactor,
  OfContext,
  SeamContext,
  Shown,
} from "./context.ts";
import { isSpawnTool, type Spawn } from "./spawn-tool.ts";

// What a request sends beside the system prompt, which the agent sets.
type Options = Omit<InferenceOptions, "systemPrompt">;

export interface AgentSpec<C = undefined> {
  readonly id: string;
  // Text, or a function of the context asked on every request, retries
  // included.
  readonly systemPrompt: string | OfContext<C, string>;
  // What the model may call, and all it may call; the tools port runs them,
  // or the sidecar when `isolation` is set. Left out: what the tools port
  // lists (`tools.list`) when the run starts.
  readonly tools?: readonly ToolDefinition[];
  // Which configured inference adapter answers, and with which model, or a
  // function of the context asked as `systemPrompt` is.
  // Default `{ sourceId: "default" }`: the adapter's own default model.
  readonly source?: InferenceSourceRef | OfContext<C, InferenceSourceRef>;
  // Sent with every inference request beside the system prompt, or a
  // function of the context asked as `source` is, whose answer is the whole
  // of the options sent.
  readonly inference?: Options | OfContext<C, Options>;
  // The model turns one answer may take (`usage.cycleTurns`: tool rounds
  // and replies `after` sends back, counted since the run last rested on a
  // reply) before the run fails. Default 50.
  readonly maxTurns?: number;
  // "single" (the default) completes the run with the first reply that asks
  // for no tool; "open" keeps the run live and waits for the next message;
  // `until` is open, and completes the run with its last reply once it holds
  // whenever the agent would wait.
  readonly conversation?:
    "single" | "open" | { until(ctx: AgentContext<C>): boolean };
  // Compact once a reply's input and output tokens reach this. Without it
  // the agent compacts only when the provider reports an overflow.
  readonly compactAtTokens?: number;
  // How it compacts. Default: a summary by the agent's own model.
  readonly compactor?: Compactor;
  // Retries of a failed inference. Default 3 attempts, 1000 ms backoff.
  readonly retry?: RetryPolicy;
  // Run every tool call inside a sidecar that holds these credentials (name
  // to handle), each delivered under its name for the tools to read.
  readonly isolation?: {
    readonly spec?: SidecarSpec;
    readonly credentials?: Readonly<Record<string, string>>;
  };
  // Modules the agent carries beyond its op tools': their inputs reach it
  // and their state is folded for it.
  readonly modules?: readonly Module[];
  // JSON the functions below are given as `ctx.config`; it is hashed, where
  // a constant a function closes over is not.
  readonly config?: C;
  // How long a call's gate waits for a person before the call is refused.
  // Default: it waits.
  readonly gateTimeoutMs?: number;
  // Asked before each new model request (not a retry or a summary).
  before?(ctx: SeamContext<C>): Before | undefined;
  // Asked when a reply that asks for no tool has joined the conversation,
  // before the run completes or rests (not for a superseded reply or a
  // summary).
  after?(ctx: SeamContext<C>): After | undefined;
  // How an input (a message, a signal, a module's input) is shown to the
  // model: undefined for the default, false for not at all.
  show?(ctx: AgentContext<C>): Shown | false | undefined;
}

export interface Agent {
  readonly id: string;
  readonly systemPrompt: string | OfContext<unknown, string>;
  // Left out: listed by the tools port.
  readonly tools?: readonly ToolDefinition[];
  // The tools that are a module's ops (`asTool`), by tool name: the agent
  // calls the op for them, and the tools port never sees them.
  readonly ops?: Readonly<Record<string, OpHandle<unknown, unknown>>>;
  // The tools that start a run (`asTool` of a director), by tool name: the
  // agent asks access with the director's word and spawns the child.
  readonly spawns?: Readonly<Record<string, Spawn>>;
  // How the op tools that say so show their output, by tool name.
  readonly results?: Readonly<Record<string, (output: unknown) => Shown>>;
  readonly source: InferenceSourceRef | OfContext<unknown, InferenceSourceRef>;
  readonly inference: Options | OfContext<unknown, Options>;
  readonly maxTurns: number;
  readonly open: boolean;
  // An open conversation's end, when it has one.
  readonly conversation?: { until(ctx: AgentContext): boolean };
  readonly compactAtTokens?: number;
  readonly compactor?: Compactor;
  readonly retry: RetryPolicy;
  // Credentials sorted by name: the order they are delivered in, and the
  // index a credential's intent ids carry.
  readonly isolation?: {
    readonly spec: SidecarSpec;
    readonly credentials: readonly (readonly [string, CredentialHandle])[];
  };
  // The carried modules by ref, so the hash names them and holds no code.
  readonly modules?: readonly string[];
  readonly config?: unknown;
  readonly gateTimeoutMs?: number;
  before?(ctx: SeamContext): Before | undefined;
  after?(ctx: SeamContext): After | undefined;
  show?(ctx: AgentContext): Shown | false | undefined;
}

// Each refusal carries a code beside its message (r[sdk.agent.define.codes]).
function check(id: string, ok: boolean, problem: string, code: string): void {
  if (!ok) throw refusal(`agent ${id}: ${problem}`, code);
}

function positive(
  id: string,
  field: string,
  value: number,
  code: string,
): void {
  const ok = Number.isInteger(value) && value > 0;
  check(
    id,
    ok,
    `${field} must be a positive integer, got ${String(value)}`,
    code,
  );
}

function resolveIsolation(
  agent: AgentSpec<unknown>,
  isolation: NonNullable<AgentSpec<unknown>["isolation"]>,
): NonNullable<Agent["isolation"]> {
  const { id } = agent;
  // The isolation port has no op that lists a sidecar's tools.
  check(
    id,
    agent.tools !== undefined,
    "isolation needs tools: a sidecar's tools are not listed",
    "isolation-without-tools",
  );
  const credentials = Object.entries(isolation.credentials ?? {}).toSorted(
    byKey,
  );
  for (const [name, handle] of credentials) {
    check(
      id,
      name !== "",
      "name each of isolation.credentials as its tools read it",
      "credential-name",
    );
    const why = notAnId(`credential ${name}: handle ${handle}`);
    check(id, isId(handle), why, "credential-handle");
  }
  return {
    spec: isolation.spec ?? {},
    credentials: credentials as [string, CredentialHandle][],
  };
}

// What `held` finds in the tools, by tool name; none when no tool holds any.
function byTool<T>(
  tools: readonly ToolDefinition[] | undefined,
  held: (tool: ToolDefinition) => T | undefined,
): Record<string, T> | undefined {
  const found = (tools ?? []).flatMap((tool) => {
    const one = held(tool);
    return one ? [[tool.name, one] as const] : [];
  });
  return found.length > 0 ? Object.fromEntries(found) : undefined;
}

// The seams a spec sets, each only when given, so an agent that uses none
// hashes as one written before they existed.
function seams(spec: AgentSpec<unknown>): Partial<Agent> {
  const { id, conversation, compactor, gateTimeoutMs, modules, config } = spec;
  if (gateTimeoutMs !== undefined) {
    positive(id, "gateTimeoutMs", gateTimeoutMs, "gate-timeout");
  }
  const keep = compactor?.keep ?? 0;
  check(
    id,
    Number.isInteger(keep) && keep >= 0,
    `compactor.keep must be 0 or a positive integer, got ${String(keep)}`,
    "compactor-keep",
  );
  const results = byTool(spec.tools, (tool) =>
    isOpTool(tool) ? tool.result : undefined,
  );
  const until = typeof conversation === "object" ? conversation : undefined;
  return {
    ...(results ? { results } : {}),
    ...(until ? { open: true, conversation: until } : {}),
    ...(compactor ? { compactor } : {}),
    ...(gateTimeoutMs === undefined ? {} : { gateTimeoutMs }),
    ...(modules ? { modules: modules.map((m) => moduleRef(m)) } : {}),
    ...(config === undefined ? {} : { config }),
    ...(spec.before ? { before: spec.before } : {}),
    ...(spec.after ? { after: spec.after } : {}),
    ...(spec.show ? { show: spec.show } : {}),
  };
}

// Why a run tool's address cannot be, said when the agent is defined.
function checkSpawn(id: string, name: string, spawn: Spawn): void {
  const at = `tool ${name}`;
  const { child, pool, wait, scheduleToStartMs: ms } = spawn;
  const waits = typeof wait === "boolean";
  check(id, waits, `${at}: wait must be true or false`, "spawn-wait");
  check(
    id,
    ms === undefined || (Number.isSafeInteger(ms) && ms > 0),
    `${at}: scheduleToStartMs must be a positive integer, got ${String(ms)}`,
    "spawn-schedule",
  );
  for (const [field, value] of [
    ["ref", isHeld(child) ? undefined : child.ref],
    ["pool", pool],
  ] as const) {
    if (typeof value !== "string") continue;
    const why = nameRefusal(value);
    const problem = `${at}: ${field} ${String(why?.message)}`;
    check(id, why === undefined, problem, `spawn-${field}`);
  }
  check(
    id,
    isHeld(child) || typeof child.ref === "string" || child.hash === undefined,
    `${at}: a hash pins a ref written as a name; a ref the arguments give has none`,
    "spawn-hash",
  );
}

// The tools as the model sees them, and what some of them are made of.
function toolParts({ id, tools }: AgentSpec<unknown>): Partial<Agent> {
  if (!tools) return {};
  for (const tool of tools) {
    if (isSpawnTool(tool)) checkSpawn(id, tool.name, tool.spawn);
  }
  const ops = byTool(tools, (tool) => (isOpTool(tool) ? tool.op : undefined));
  const spawns = byTool(tools, (tool) =>
    isSpawnTool(tool) ? tool.spawn : undefined,
  );
  return {
    tools: tools.map((tool) => definitionOf(tool)),
    ...(ops ? { ops } : {}),
    ...(spawns ? { spawns } : {}),
  };
}

export function resolveAgent(spec: AgentSpec<unknown>): Agent {
  const { id, tools, compactAtTokens } = spec;
  checkName("defineAgent: id", id);
  const names = (tools ?? []).map((tool) => tool.name);
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  const named = `two tools are named ${String(twice)}`;
  check(id, twice === undefined, named, "tool-twice");
  const maxTurns = spec.maxTurns ?? 50;
  positive(id, "maxTurns", maxTurns, "max-turns");
  const retry = spec.retry ?? { attempts: 3, backoffMs: 1000 };
  positive(id, "retry.attempts", retry.attempts, "retry-attempts");
  const backoff = "retry.backoffMs must be 0 or more";
  check(id, retry.backoffMs >= 0, backoff, "retry-backoff");
  if (compactAtTokens !== undefined) {
    positive(id, "compactAtTokens", compactAtTokens, "compact-at-tokens");
  }
  return {
    id,
    systemPrompt: spec.systemPrompt,
    ...toolParts(spec),
    source: spec.source ?? { sourceId: "default" },
    inference: spec.inference ?? {},
    maxTurns,
    open: spec.conversation === "open",
    ...(compactAtTokens === undefined ? {} : { compactAtTokens }),
    retry,
    ...(spec.isolation
      ? { isolation: resolveIsolation(spec, spec.isolation) }
      : {}),
    ...seams(spec),
  };
}
