// OpenUI Lang's statements, read: one `name = Expression` per line, a
// later statement of one name winning. What the statements mean is the
// catalogue's business (openui.ts). A source this reader cannot read is
// refused with a SyntaxError naming the line and column.

export type Expr =
  | { readonly t: "lit"; readonly v: string | number | boolean | null }
  | { readonly t: "list"; readonly items: readonly Expr[] }
  | { readonly t: "ref"; readonly name: string }
  | { readonly t: "call"; readonly name: string; readonly args: Expr[] }
  | { readonly t: "action"; readonly name: string; readonly args: Expr[] };

// One line's expression, read left to right.
class Reader {
  private at = 0;
  constructor(private readonly text: string) {}

  private skip(): void {
    while (/\s/u.test(this.text[this.at] ?? "")) this.at += 1;
  }

  private fail(what: string): never {
    throw new SyntaxError(`${what} at column ${String(this.at + 1)}`);
  }

  end(): void {
    this.skip();
    if (this.at < this.text.length) this.fail("unexpected text");
  }

  expr(): Expr {
    this.skip();
    const c = this.text[this.at] ?? "";
    if (c === '"') return { t: "lit", v: this.string() };
    if (c === "[") return { t: "list", items: this.args("[", "]") };
    if (/[-0-9]/u.test(c)) return this.number();
    if (c === "@") {
      this.at += 1;
      const name = this.ident();
      return { t: "action", name, args: this.args("(", ")") };
    }
    if (c === "$") this.fail("$variables are not in this catalogue");
    if (c === "{") this.fail("objects are not in this catalogue");
    const name = this.ident();
    if (name === "true" || name === "false") {
      return { t: "lit", v: name === "true" };
    }
    if (name === "null") return { t: "lit", v: null };
    this.skip();
    if (this.text[this.at] === "(") {
      return { t: "call", name, args: this.args("(", ")") };
    }
    return { t: "ref", name };
  }

  ident(): string {
    const found = /^[A-Za-z_][A-Za-z0-9_]*/u.exec(this.text.slice(this.at));
    if (!found) this.fail("expected a name");
    this.at += found[0].length;
    return found[0];
  }

  private number(): Expr {
    const found = /^-?\d+(\.\d+)?/u.exec(this.text.slice(this.at));
    if (!found) this.fail("expected a number");
    this.at += found[0].length;
    return { t: "lit", v: Number(found[0]) };
  }

  private string(): string {
    let out = "";
    for (this.at += 1; this.at < this.text.length; this.at += 1) {
      const c = this.text[this.at];
      if (c === '"') {
        this.at += 1;
        return out;
      }
      if (c === "\\") {
        this.at += 1;
        const e = this.text[this.at] ?? "";
        out += e === "n" ? "\n" : e;
      } else out += c;
    }
    return this.fail("unterminated string");
  }

  private args(open: string, close: string): Expr[] {
    this.at += open.length;
    const out: Expr[] = [];
    this.skip();
    if (this.text[this.at] === close) {
      this.at += 1;
      return out;
    }
    for (;;) {
      out.push(this.expr());
      this.skip();
      const c = this.text[this.at];
      this.at += 1;
      if (c === close) return out;
      if (c !== ",") this.fail(`expected , or ${close}`);
    }
  }
}

// The statements of a source, by name.
export function statements(source: string): Map<string, Expr> {
  const out = new Map<string, Expr>();
  for (const [i, line] of source.split("\n").entries()) {
    if (line.trim() === "") continue;
    const eq = line.indexOf("=");
    const name = line.slice(0, eq).trim();
    if (eq < 0 || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name)) {
      throw new SyntaxError(
        `line ${String(i + 1)}: expected name = expression`,
      );
    }
    try {
      const reader = new Reader(line.slice(eq + 1));
      const expr = reader.expr();
      reader.end();
      out.set(name, expr);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      throw new SyntaxError(`line ${String(i + 1)} (${name}): ${why}`);
    }
  }
  return out;
}
