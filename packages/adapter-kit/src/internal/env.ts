// An app's configuration: `process.env`, or a map a test builds.
export type Env = Readonly<Record<string, string | undefined>>;

// The variable's value, or a throw naming only the variable: the value may
// be a secret, and an empty one is as missing as an absent one.
export function required(env: Env, name: string): string {
  const value = env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} must be set`);
  }
  return value;
}

// A comma-separated list, items trimmed and empty ones dropped; empty when
// unset.
export function listOf(env: Env, name: string): string[] {
  return (env[name] ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
}
