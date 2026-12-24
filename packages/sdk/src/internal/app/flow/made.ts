import { Mistake } from "./mistake.ts";

/** What a workflow's function yields its way through: written by the engine, awaited with `yield*`. */
export type Flowing<T> = Generator<number | void, T, void>;

interface Mark {
  /** The steps that were open already as the list was begun. */
  readonly before: ReadonlySet<object>;
}

/** The steps a run of the function has made and not yet waited for. */
export class Made {
  private readonly open = new Map<object, string>();
  private readonly marks = new Set<Mark>();
  private mistake: Mistake | undefined;

  make(step: object, name: string): void {
    this.open.set(step, name);
  }

  use(step: unknown): void {
    this.open.delete(step as object);
  }

  /** A list of steps is being made: until `end`, an error in it leaves steps that nobody forgot. */
  begin(): Mark {
    const mark = { before: new Set(this.open.keys()) };
    this.marks.add(mark);
    return mark;
  }

  end(mark: Mark): void {
    this.marks.delete(mark);
  }

  wrong(code: string, message: string): never {
    throw (this.mistake ??= new Mistake(code, message));
  }

  /** Throws the mistake that a `catch` held up, if there is one. */
  rethrow(): void {
    if (this.mistake) throw this.mistake;
  }

  check(): void {
    this.rethrow();
    this.letGo();
    const [first] = this.open.values();
    if (first === undefined) return;
    this.open.clear();
    this.wrong(
      "never-waited-for",
      `"${first}" was made and is not waited for: write yield* before it, or give it to flow.all`,
    );
  }

  private letGo(): void {
    for (const { before } of this.marks) {
      for (const step of this.open.keys()) {
        if (!before.has(step)) this.open.delete(step);
      }
    }
    this.marks.clear();
  }
}
