import { parse } from "../../internal/events/schema.ts";
import type { Module, ModuleAdapter } from "../../internal/modules/module.ts";
import { check, equal } from "./assert.ts";
import { expectAborted } from "./driven.ts";
import type { PortContext } from "../../internal/ports/driven.ts";
import { context as portContextOf, fresh, live, type Case } from "./support.ts";

// What a module's adapter must do, for any module: `calls`
// holds, for each op, an input the adapter answers without error.
export interface ModuleFixture {
  readonly module: Module;
  readonly calls: Readonly<Record<string, unknown>>;
}

function context(): PortContext & { key: string } {
  const intentId = fresh("intent");
  return { ...portContextOf(), intentId, key: intentId };
}

function opsOf(adapter: ModuleAdapter, fixture: ModuleFixture) {
  return Object.entries(fixture.module.ops).map(([name, op]) => {
    const call = adapter[name];
    if (call === undefined) throw new Error(`the adapter has no ${name} op`);
    return { name, op, call, input: fixture.calls[name] };
  });
}

type Op = ReturnType<typeof opsOf>[number];

// Each op checked by `checkOp`, side by side.
async function eachOp(
  adapter: ModuleAdapter,
  fixture: ModuleFixture,
  checkOp: (op: Op) => Promise<void>,
): Promise<void> {
  await Promise.all(opsOf(adapter, fixture).map((op) => checkOp(op)));
}

export const moduleAdapterCases: readonly Case<ModuleAdapter, ModuleFixture>[] =
  [
    {
      name: "each op answers its call with an output its schema takes",
      rules: ["port.module.output"],
      run: (adapter, fixture) =>
        eachOp(adapter, fixture, async ({ name, op, call, input }) => {
          const result = await call(input, context(), live());
          check(result.ok, `${name} failed: ${JSON.stringify(result)}`);
          const output = parse(op.output, result.ok ? result.output : null);
          const why = output.ok ? "" : output.issues.join("; ");
          check(output.ok, `${name}'s output does not fit: ${why}`);
        }),
    },
    {
      name: "each op called with an aborted signal answers aborted",
      rules: ["port.module.aborted"],
      run: (adapter, fixture) =>
        eachOp(adapter, fixture, async ({ name, call, input }) => {
          const answer = await call(input, context(), AbortSignal.abort());
          expectAborted(answer, name);
        }),
    },
    {
      name: "an idempotent op called again with the same key answers the same",
      rules: ["port.module.idempotent"],
      run: (adapter, fixture) =>
        eachOp(adapter, fixture, async ({ name, op, call, input }) => {
          if (!op.idempotent) return;
          const same = context();
          const first = await call(input, same, live());
          const retried = { ...same, intentId: fresh("intent") };
          equal(await call(input, retried, live()), first, `${name} again`);
        }),
    },
  ];
