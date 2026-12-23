// The companion's retention keeper: an operator process beside the runs
// that erases the person's recordings from the mind's run. A run does not
// erase its own values; erasing is an operator's act, under a credential
// granted it (`erase: true`, on the companion's runs alone).
//
// It follows run pip, and once a recording's transcript is recorded (the
// outcome of the `transcribe` call that heard it), it erases the
// recording's bytes by their blob, trying again while the run is busy or
// its state still holds a position listing them. The transcript, a value
// of its own, stays. Killed and started again, it reads the run from its
// first event; an erasure already recorded records nothing more.
//
//   HUB_URL=<endpoint> HUB_KEEPER_TOKEN=<token> bun demos/companion/mind/keeper.ts
import { createHubClient, HubError } from "@corbits-experimental/core-client";
import type { Event } from "@corbits-experimental/core-protocol";
import { MIND_RUN, TIMING, VOICE } from "./config.ts";
import { Transcribing } from "./voice-calls.ts";

const endpoint = process.env["HUB_URL"];
const token = process.env["HUB_KEEPER_TOKEN"];
if (endpoint === undefined || token === undefined) {
  throw new Error("HUB_URL and HUB_KEEPER_TOKEN must be set");
}
const client = createHubClient({ endpoint, token });

const codeOf = (error: unknown): string | undefined =>
  error instanceof HubError ? error.failure.code : undefined;

// An erasure is refused `run-busy` while a worker holds the run, and
// `value-in-use` while its state still holds a position listing the
// bytes, so it is tried again until the run is at rest and done with the
// recording.
async function erase(blob: string, deadline: number): Promise<void> {
  if (Date.now() >= deadline) {
    throw new Error(`run ${MIND_RUN} was never at rest to erase ${blob}`);
  }
  try {
    await client.erase(MIND_RUN, [{ blob }]);
    console.log(`erased ${blob}`);
    return;
  } catch (error) {
    const code = codeOf(error);
    if (code !== "run-busy" && code !== "value-in-use") throw error;
  }
  await Bun.sleep(200);
  await erase(blob, deadline);
}

// The recording each `transcribe` call was given, by the call's intent id.
const hearing = new Map<string, string>();
const erasing = new Set<string>();

function follow(event: Event): void {
  if (event.kind === "intent.tools.run") {
    const { call } = event.data.input;
    if (call.name === VOICE.transcribe) {
      const { recording } = Transcribing.assert(call.arguments);
      hearing.set(event.data.intentId, recording.blob);
    }
    return;
  }
  if (event.kind !== "outcome.tools.run") return;
  const blob = hearing.get(event.data.intentId);
  if (blob === undefined || erasing.has(blob)) return;
  erasing.add(blob);
  void erase(blob, Date.now() + TIMING.eraseWithinMs).catch(
    (error: unknown) => {
      console.error(
        `keeper: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
  );
}

const stopping = new AbortController();
const stop = (): void => {
  stopping.abort();
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);

console.log("keeper ready");
for await (const event of client.stream(MIND_RUN, {
  signal: stopping.signal,
})) {
  follow(event);
}
