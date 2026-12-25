import {
  classifyKind,
  type Cause,
  type Command,
  type Director,
  type Module,
  type RunState,
  type ToolDefinition,
} from "@corbits-experimental/core-protocol";
import { definitionHash, definitionJson } from "../definition/hash.ts";
import { checkName } from "../definition/ids.ts";
import { modulesOf } from "../definition/modules.ts";
import { definitionOf, moduleRef } from "../definition/written.ts";

// What `extend` is given: a layer around a director.
export interface Layer {
  // Names the layer's own ids (`<id>__<name>`); letters, digits and `_`.
  readonly id: string;
  // The new director's ref. Default: the wrapped director's.
  readonly ref?: string;
  // Modules the layer uses itself.
  readonly modules?: readonly Module[];
  // Directors the layer may hand a cause to beside the one it wraps.
  readonly directors?: readonly Director[];
  decide(ctx: LayerContext): Command[];
}

export interface LayerContext {
  readonly state: RunState;
  readonly cause: Cause;
  // The name the cause carries when it answers one of the layer's own ids
  // (an intent, a timer or a gate made with `id(name)`).
  readonly mine?: string;
  // The layer's own id for `name`.
  id(name: string): string;
  // What `director` (default the wrapped one) decides on `cause` (default
  // this one). It is never handed a cause of a module it does not carry, nor
  // one of the layer's own: for those it decides nothing. Its state holds
  // none of the layer's own timers, gates or intents in flight.
  inner(cause?: Cause, director?: Director): Command[];
}

// The layer ids each director built by `extend` mints under, its inner
// layers' included.
const prefixes = new WeakMap<Director, readonly string[]>();

const ID = /^[A-Za-z0-9_]+$/u;

function idOf(cause: Cause): string | undefined {
  if (cause.type === "started") return undefined;
  if (cause.type === "outcome") return cause.event.data.intentId;
  const { event } = cause;
  if (event.kind === "input.timer") return event.data.timerId;
  if (event.kind === "input.answer") return event.data.gateId;
  return undefined;
}

function carries(director: Director, cause: Cause): boolean {
  if (cause.type === "started") return true;
  const kind = classifyKind(cause.event.kind);
  if (kind.type !== "module") return true;
  return (director.modules ?? []).some((m) => m.name === kind.module);
}

// The layer's ids are `<id>__<name>`. Every id the SDK mints begins with a
// lower-case word and `-`, so an id without `-` cannot collide with one;
// what remains is a wrapped layer's prefix, or a tool, already under it.
function prefixesOf(layer: Layer, wrapped: readonly Director[]): string[] {
  const { id } = layer;
  if (!ID.test(id)) {
    throw new Error(
      `extend: id ${id} must be letters, digits and _, so no id the SDK mints starts with ${id}__`,
    );
  }
  const inner = wrapped.flatMap((d) => prefixes.get(d) ?? []);
  const overlaps = (other: string): boolean =>
    `${other}__`.startsWith(`${id}__`) || `${id}__`.startsWith(`${other}__`);
  const tools = wrapped.flatMap((d) => d.tools ?? []).map((t) => t.name);
  const clash =
    inner.find((other) => overlaps(other)) ??
    tools.find((name) => name.startsWith(`${id}__`));
  if (clash !== undefined) {
    throw new Error(
      `extend ${id}: ${clash} already uses ids that ${id}__ would mint; give the layer another id`,
    );
  }
  return [id, ...inner];
}

const same = (a: ToolDefinition, b: ToolDefinition): boolean =>
  definitionJson(definitionOf(a)) === definitionJson(definitionOf(b));

// Every tool of the directors, each once; two different tools of one name
// cannot both be offered.
function toolsOf(id: string, all: readonly Director[]): ToolDefinition[] {
  const byName = new Map<string, ToolDefinition>();
  for (const tool of all.flatMap((d) => d.tools ?? [])) {
    const known = byName.get(tool.name);
    if (known !== undefined && !same(known, tool)) {
      throw new Error(
        `extend ${id}: two different tools are named ${tool.name}`,
      );
    }
    byName.set(tool.name, known ?? tool);
  }
  return [...byName.values()];
}

// The state as the wrapped director sees it: the layer's own timers, gates
// and intents in flight are not its to wait on, so an agent that counts what
// is still in motion does not wait for them.
function withoutLayer(state: RunState, prefix: string): RunState {
  const theirs = (id: string): boolean => !id.startsWith(prefix);
  const timers = state.timers.filter((t) => theirs(t.timerId));
  const gates = state.gates.filter((g) => theirs(g.gateId));
  const inFlight = state.inFlight.filter((i) => theirs(i.data.intentId));
  if (
    timers.length === state.timers.length &&
    gates.length === state.gates.length &&
    inFlight.length === state.inFlight.length
  ) {
    return state;
  }
  return { ...state, timers, gates, inFlight };
}

function contextFor(
  layer: Layer,
  inner: Director,
  state: RunState,
  cause: Cause,
): LayerContext {
  const prefix = `${layer.id}__`;
  const own = idOf(cause);
  const mine = own?.startsWith(prefix) ? own.slice(prefix.length) : undefined;
  let theirState: RunState | undefined;
  return {
    state,
    cause,
    ...(mine === undefined ? {} : { mine }),
    id: (name) => `${prefix}${name}`,
    inner: (handed = cause, director = inner) => {
      const theirs = idOf(handed)?.startsWith(prefix) !== true;
      if (!theirs || !carries(director, handed)) return [];
      theirState ??= withoutLayer(state, prefix);
      return director.decide(theirState, handed);
    },
  };
}

// The one way to wrap a director: the layer decides every
// cause, handing what it does not take on to `ctx.inner`. The hash, tools,
// modules and child directors are derived from what it wraps and adds.
export function extend(director: Director, layer: Layer): Director {
  if (layer.ref !== undefined) checkName("extend: ref", layer.ref);
  const all = [director, ...(layer.directors ?? [])];
  const minted = prefixesOf(layer, all);
  const tools = toolsOf(layer.id, all);
  const modules = modulesOf(layer.id, [
    ...all.flatMap((d) => d.modules ?? []),
    ...(layer.modules ?? []),
  ]);
  const children = [...new Set(all.flatMap((d) => d.directors ?? []))];
  const extended: Director = {
    ref: layer.ref ?? director.ref,
    hash: definitionHash("extend", {
      ...layer,
      inner: director,
      modules: layer.modules?.map((m) => moduleRef(m)),
    }),
    ...(tools.length > 0 ? { tools } : {}),
    ...(modules.length > 0 ? { modules } : {}),
    ...(children.length > 0 ? { directors: children } : {}),
    decide: (state, cause) =>
      layer.decide(contextFor(layer, director, state, cause)),
  };
  prefixes.set(extended, minted);
  return extended;
}
