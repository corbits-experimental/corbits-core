import { Failed } from "../failed.ts";
import type { Given, StartOptions } from "../run/types.ts";
import type { Typed } from "../typed.ts";
import type { RuntimeOptions } from "./options.ts";
import { runtime } from "./runtime.ts";

/** Runs one definition in memory to its end and gives what it gave. */
export async function run<In, Out>(
  director: Typed<In, Out>,
  ...given: Given<In, RuntimeOptions & StartOptions>
): Promise<Out> {
  const [, options = {}] = given;
  await using here = runtime(options);
  const one = await here.start(director, ...(given as Given<In, StartOptions>));
  const at = await one.settled();
  if (at.status === "completed") return at.output;
  if (at.error) throw at.error;
  if (at.waitingOn === "message" && at.reply !== undefined && director.read) {
    return director.read(at.reply);
  }
  const [gate] = at.gates;
  const where = gate ? ` (${gate.name})` : "";
  const message = `${director.ref} waits for ${at.waitingOn}${where}, and run() has nobody to ask: use runtime() and answer it`;
  throw new Failed({ code: "waits", message }, one.id);
}
