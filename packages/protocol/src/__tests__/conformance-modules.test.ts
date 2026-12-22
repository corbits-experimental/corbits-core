import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { type defineModule, moduleSchema } from "../index.ts";
import { MODULES } from "../conformance/subjects-modules.ts";

// The modules rows name are published as data (modules/registry.json) for a
// testee in another language; the reference's own, which it needs as code,
// are held to it here.

interface Written {
  readonly ops: Readonly<Record<string, { readonly idempotent: boolean }>>;
  readonly state: "default" | "versions" | "traps";
}

const registry = JSON.parse(
  readFileSync(
    new URL("../conformance/modules/registry.json", import.meta.url),
    "utf8",
  ),
) as Readonly<Record<string, Written>>;

type Held = ReturnType<typeof defineModule>;

const asData = (module: Held): unknown => JSON.parse(JSON.stringify(module));

test("the reference's modules are those of modules/registry.json, by name, shape and idempotence", () => {
  expect(Object.keys(MODULES).toSorted()).toEqual(
    Object.keys(registry).toSorted(),
  );
  for (const [name, written] of Object.entries(registry)) {
    const module = MODULES[name as keyof typeof MODULES] as unknown as Held;
    const { state: _state, ops, ...rest } = written;
    const shapes = Object.fromEntries(
      Object.entries(ops).map(([op, { idempotent: _, ...shape }]) => [
        op,
        shape,
      ]),
    );
    expect(asData(moduleSchema(module) as never)).toEqual({
      ...rest,
      ops: shapes,
    } as never);
    const held = module.ops as unknown as Written["ops"];
    for (const [op, { idempotent }] of Object.entries(ops)) {
      expect([name, op, held[op]?.idempotent ?? false]).toEqual([
        name,
        op,
        idempotent,
      ]);
    }
  }
});
