// The hash reads one of these by its name, and nothing in it.
const isNamed = (value: object): boolean =>
  ("decide" in value && "hash" in value) ||
  ("module" in value && "kind" in value && "ref" in value);

// What `value` holds that the hash of an agent cannot say, and where.
function unsaid(
  at: string,
  value: unknown,
  above: readonly object[],
): string | undefined {
  if (typeof value === "bigint") return `${at} is a bigint`;
  if (typeof value !== "object" || value === null || isNamed(value)) {
    return undefined;
  }
  if (above.includes(value)) return `${at} holds itself`;
  if (value instanceof Map || value instanceof Set || value instanceof Date) {
    return `${at} is a ${value.constructor.name}`;
  }
  const holders = [...above, value];
  for (const [key, one] of Object.entries(value)) {
    const found = unsaid(`${at}.${key}`, one, holders);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Refuses a config whose content is no part of the agent's hash, so that two agents would pass for one. */
export function checkConfig(name: string, config: unknown): void {
  const found = unsaid("config", config, []);
  if (found === undefined) return;
  throw new TypeError(
    `agent ${name}: ${found}, and the agent's hash cannot tell what is in it: give text, numbers, lists and objects`,
  );
}
