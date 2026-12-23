// The companion, live: the hub, two minds, the keeper and both bodies in
// emulator windows. Lines typed here are said to Pip from the laptop; what Pip says
// is printed as it is said. The conversation is kept between launches
// under .data/live, so Pip remembers the last one, and so are the tokens,
// so a Core2 built with its tokens works with every later launch.
//
//   bun demos/companion/run.ts [--new-tokens] [--without BODY]...
//
// --new-tokens makes new tokens for every credential, refusing the old
// ones from then on: a Core2 must be built again with its new two.
// --without BODY starts no emulator for BODY (core2 or basic), leaving its
// pool to a device.
import { relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { BODIES, MIND_RUN, SPEECH } from "./mind/config.ts";
import { bodyEntries, credentialsFile } from "./mind/credentials.ts";
import { buildBodies, Launch, startMind } from "./mind/launch.ts";
import { transcriberKind, whisperModel } from "./mind/voice.ts";

const dataDir = resolve(import.meta.dir, ".data", "live");
const launch = new Launch(dataDir, true);
const newTokens = process.argv.includes("--new-tokens");
const without = process.argv.flatMap((arg, at) =>
  arg === "--without" ? [process.argv[at + 1] ?? ""] : [],
);
for (const body of without) {
  if (!(BODIES as readonly string[]).includes(body)) {
    console.error(
      `--without ${body}: no such body; one of ${BODIES.join(", ")}`,
    );
    process.exit(2);
  }
}
const emulated = BODIES.filter((b) => !without.includes(b));

async function stop(): Promise<never> {
  await launch.stop();
  process.exit(0);
}
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());

await buildBodies();
const made = await launch.prepare({ newTokens });
const file = relative(process.cwd(), credentialsFile(dataDir));
console.log(
  made.length === 0
    ? `Tokens kept from the last launch, in ${file}.`
    : `New tokens for ${made.join(", ")}, in ${file}.`,
);
// Names only: a token is never printed.
for (const body of BODIES) {
  const device = bodyEntries(body);
  const settings =
    body === "core2" ? "body/device.env" : `body/device.${body}.env`;
  console.log(
    `A ${body} device needs ${device.executor} as BODY_EXECUTOR_TOKEN and ${device.principal} as BODY_PRINCIPAL_TOKEN in ${settings}${made.includes(device.executor) ? ", and to be built again with them" : ""} (README, Real devices).`,
  );
}
const client = await launch.hub();
await launch.minds();
try {
  await startMind(client);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  console.error(`The data directory is ${dataDir}.`);
  await launch.stop();
  process.exit(1);
}
await launch.keeper();
for (const body of emulated) launch.body(body, { headless: false });

console.log(
  `Pip is up (data in ${dataDir}). Type to talk; Ctrl-C stops everything.`,
);
if (whisperModel() === undefined) {
  console.log(`Pip has no speech model. ${SPEECH.enable}`);
} else {
  console.log(`Pip hears with ${transcriberKind()}.`);
}
const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  if (line.trim() !== "") void client.send(MIND_RUN, line.trim());
});
input.on("close", () => void stop());

const head = (await client.events(MIND_RUN)).at(-1)?.seq ?? 0;
for await (const event of client.stream(MIND_RUN, { from: head + 1 })) {
  if (event.kind !== "turn.appended" || event.data.turn.role !== "assistant")
    continue;
  for (const block of event.data.turn.content) {
    if (block.type === "text") console.log(`Pip: ${block.text}`);
  }
}
