// A screen the mind writes in OpenUI Lang (openui.com/docs/openui-lang/
// specification), restricted to a catalogue a body can draw beside Pip
// with the Clippy panel's Win95 widgets, and compiled to the compact tree
// the body renders.
//
// The subset: one `name = Expression` statement per line, `root` the entry
// (else the first statement calling Stack, with a `no-root` warning), a
// later statement of one name winning, forward references, positional
// arguments in the catalogue's parameter order, `null` skipping an
// optional one, excess arguments dropped with an `excess-args` warning,
// and string, number, boolean, null and list literals. A Button's action
// is `@ToAssistant("text")`: tapped, the body sends that text to the mind;
// a Button that names an icon is drawn as an option beside Pip too.
// `$variables`, conditionals, operators, objects, other functions and
// actions, Query and Mutation are outside the catalogue and refused.
import { statements, type Expr } from "./openui-lang.ts";

type Kind = "string" | "number" | "nodes" | "button" | "strings" | "enum";

interface Param {
  readonly name: string;
  readonly kind: Kind;
  readonly optional?: true;
  readonly values?: readonly string[];
}

// The icons the panel draws (Win95.h).
const ICONS = ["clock", "chart", "question", "information", "warning"];
const SIZES = ["small", "medium", "large"];

// The catalogue as data: each component's parameters in positional order,
// and the node type it compiles to.
export const CATALOGUE: Readonly<
  Record<string, { readonly node: string; readonly params: readonly Param[] }>
> = {
  Stack: { node: "stack", params: [{ name: "children", kind: "nodes" }] },
  Row: { node: "row", params: [{ name: "children", kind: "nodes" }] },
  Text: {
    node: "text",
    params: [
      { name: "text", kind: "string" },
      { name: "size", kind: "enum", optional: true, values: SIZES },
    ],
  },
  BigNumber: {
    node: "num",
    params: [
      { name: "value", kind: "number" },
      { name: "unit", kind: "string", optional: true },
      { name: "label", kind: "string", optional: true },
    ],
  },
  Gauge: {
    node: "gauge",
    params: [
      { name: "value", kind: "number" },
      { name: "min", kind: "number" },
      { name: "max", kind: "number" },
      { name: "label", kind: "string", optional: true },
      { name: "unit", kind: "string", optional: true },
    ],
  },
  Bar: {
    node: "bar",
    params: [
      { name: "value", kind: "number" },
      { name: "max", kind: "number" },
      { name: "label", kind: "string", optional: true },
    ],
  },
  List: { node: "list", params: [{ name: "items", kind: "strings" }] },
  Buttons: {
    node: "buttons",
    params: [
      { name: "left", kind: "button" },
      { name: "right", kind: "button" },
    ],
  },
  Icon: {
    node: "icon",
    params: [{ name: "name", kind: "enum", values: ICONS }],
  },
};

// A Button is a value of Buttons, never a node of its own.
const BUTTON = "Button";
const LIMITS = { nodes: 24, depth: 5, text: 60, items: 5 } as const;

const signature = (name: string, params: readonly Param[]): string =>
  `${name}(${params.map((p) => `${p.name}${p.optional ? "?" : ""}: ${p.values?.join("|") ?? p.kind}`).join(", ")})`;

// The catalogue as the model reads it, one signature per line.
export function catalogueText(): string {
  return [
    ...Object.entries(CATALOGUE).map(([n, c]) => signature(n, c.params)),
    `${BUTTON}(label: string, action: @ToAssistant("text"), icon?: ${ICONS.join("|")})`,
    'Example:\nroot = Stack([title, g])\ntitle = Text("Desk tilt")\ng = Gauge(1.8, -5, 5, "left/right", "deg")',
    'A choice:\nroot = Stack([ask, pick])\nask = Text("Pick a goal.")\npick = Buttons(a, b)\na = Button("Timer", @ToAssistant("Time my standing."), "clock")\nb = Button("Level", @ToAssistant("Is the desk level?"), "chart")',
  ].join("\n");
}

export type ScreenNode = Readonly<Record<string, unknown>>;
export type Compiled =
  | { ok: true; tree: { v: 1; root: ScreenNode }; warnings: string[] }
  | { ok: false; error: string };

class Compiler {
  private nodes = 0;
  private buttons = 0;
  private readonly resolving = new Set<string>();
  readonly warnings: string[] = [];

  constructor(private readonly defined: Map<string, Expr>) {}

  private deref(expr: Expr): Expr {
    if (expr.t !== "ref") return expr;
    const found = this.defined.get(expr.name);
    if (!found) throw new SyntaxError(`${expr.name} is not defined`);
    if (this.resolving.has(expr.name)) {
      throw new SyntaxError(`${expr.name} refers to itself`);
    }
    return found;
  }

  private within<T>(expr: Expr, fn: (e: Expr) => T): T {
    if (expr.t !== "ref") return fn(expr);
    const target = this.deref(expr);
    this.resolving.add(expr.name);
    try {
      return fn(target);
    } finally {
      this.resolving.delete(expr.name);
    }
  }

  node(expr: Expr, depth: number): ScreenNode {
    return this.within(expr, (e) => {
      if (e.t !== "call") throw new SyntaxError("expected a component");
      if (e.name === BUTTON) {
        throw new SyntaxError("a Button goes inside Buttons");
      }
      const component = CATALOGUE[e.name];
      if (!component) {
        throw new SyntaxError(
          `${e.name} is not in the catalogue (${Object.keys(CATALOGUE).join(", ")})`,
        );
      }
      this.nodes += 1;
      if (this.nodes > LIMITS.nodes || depth > LIMITS.depth) {
        throw new SyntaxError("the screen is too big for the body");
      }
      if (e.name === "Buttons" && ++this.buttons > 1) {
        throw new SyntaxError("a screen holds one Buttons");
      }
      return { t: component.node, ...this.args(e, component.params, depth) };
    });
  }

  private args(
    call: Extract<Expr, { t: "call" }>,
    params: readonly Param[],
    depth: number,
  ): Record<string, unknown> {
    if (call.args.length > params.length) {
      this.warnings.push(`excess-args: ${call.name}`);
    }
    const out: Record<string, unknown> = {};
    for (const [i, param] of params.entries()) {
      const arg = call.args[i];
      const value = arg === undefined ? undefined : this.within(arg, (a) => a);
      if (value === undefined || (value.t === "lit" && value.v === null)) {
        if (!param.optional) {
          throw new SyntaxError(`${call.name} needs ${param.name}`);
        }
        continue;
      }
      out[param.name] = this.value(call.name, param, value, depth);
    }
    return out;
  }

  private value(owner: string, p: Param, e: Expr, depth: number): unknown {
    const where = `${owner} ${p.name}`;
    if (p.kind === "nodes") {
      if (e.t !== "list") throw new SyntaxError(`${where} must be a list`);
      return e.items.map((item) => this.node(item, depth + 1));
    }
    if (p.kind === "button") return this.button(where, e);
    if (p.kind === "strings") {
      if (e.t !== "list" || e.items.length > LIMITS.items) {
        throw new SyntaxError(
          `${where}: a list of at most ${String(LIMITS.items)}`,
        );
      }
      return e.items.map((item) => this.text(where, this.deref(item)));
    }
    if (p.kind === "number") {
      if (e.t !== "lit" || typeof e.v !== "number") {
        throw new SyntaxError(`${where} must be a number`);
      }
      return e.v;
    }
    const text = this.text(where, e);
    if (p.values && !p.values.includes(text)) {
      throw new SyntaxError(`${where} must be one of ${p.values.join(", ")}`);
    }
    return text;
  }

  private text(where: string, e: Expr): string {
    if (e.t !== "lit" || typeof e.v !== "string") {
      throw new SyntaxError(`${where} must be a string`);
    }
    if (e.v.length > LIMITS.text) {
      throw new SyntaxError(
        `${where} is over ${String(LIMITS.text)} characters`,
      );
    }
    return e.v;
  }

  private button(where: string, expr: Expr): ScreenNode {
    return this.within(expr, (e) => {
      if (e.t !== "call" || e.name !== BUTTON || e.args.length < 2) {
        throw new SyntaxError(`${where} must be Button(label, action)`);
      }
      const [label, action, icon] = e.args.map((a) => this.deref(a));
      if (action?.t !== "action" || action.name !== "ToAssistant") {
        throw new SyntaxError(
          `${where}: the one action is @ToAssistant("text")`,
        );
      }
      if (e.args.length > 3) this.warnings.push(`excess-args: ${BUTTON}`);
      const said = action.args[0] && this.deref(action.args[0]);
      const named =
        icon === undefined || (icon.t === "lit" && icon.v === null)
          ? undefined
          : this.text(where, icon);
      if (named !== undefined && !ICONS.includes(named)) {
        throw new SyntaxError(
          `${where} icon must be one of ${ICONS.join(", ")}`,
        );
      }
      return {
        label: this.text(where, label ?? { t: "lit", v: null }),
        say: this.text(where, said ?? { t: "lit", v: null }),
        ...(named === undefined ? {} : { icon: named }),
      };
    });
  }
}

// The root statement, or the first that calls Stack.
function entry(defined: Map<string, Expr>, warnings: string[]): Expr {
  const root = defined.get("root");
  if (root) return { t: "ref", name: "root" };
  for (const [name, expr] of defined) {
    if (expr.t === "call" && expr.name === "Stack") {
      warnings.push("no-root");
      return { t: "ref", name };
    }
  }
  throw new SyntaxError("no root statement");
}

export function compileScreen(source: string): Compiled {
  try {
    const defined = statements(source);
    const compiler = new Compiler(defined);
    const top = compiler.node(entry(defined, compiler.warnings), 1);
    const root = top["t"] === "stack" ? top : { t: "stack", children: [top] };
    return { ok: true, tree: { v: 1, root }, warnings: compiler.warnings };
  } catch (error) {
    // Anything else is a fault of this compiler, not of the source.
    if (!(error instanceof SyntaxError)) throw error;
    return { ok: false, error: error.message };
  }
}
