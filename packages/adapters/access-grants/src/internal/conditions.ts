import { compileTimeWindow } from "./time-window.ts";

export type Condition = (
  now: Date,
  context: Record<string, unknown>,
) => boolean;

// `time_window` is checked against the clock; every other key is an equality
// on the request's `context`, such as `{ tool: "tool:pkg" }`. A key the
// request leaves out, or leaves empty, fails closed, so a scoped grant never
// authorizes an unscoped request.
function compileOne(key: string, value: unknown): Condition {
  if (key === "time_window") {
    const window = compileTimeWindow(value);
    return (now) => window.contains(now);
  }
  if (
    typeof value !== "string" &&
    typeof value !== "number" &&
    typeof value !== "boolean"
  ) {
    throw new TypeError(
      `condition "${key}": value must be a string, number or boolean`,
    );
  }
  return (_now, context) =>
    context[key] !== undefined && context[key] !== "" && context[key] === value;
}

export function compileConditions(
  conditions: Readonly<Record<string, unknown>> | undefined,
): Condition {
  const checks = Object.entries(conditions ?? {}).map(([k, v]) =>
    compileOne(k, v),
  );
  return (now, context) => checks.every((check) => check(now, context));
}
