// Inputs a hub spilled, pulled by a worker that reaches the hub only over
// its HTTP binding: the worker decides on each filled and records it as
// the hub stored it, so the run goes on and the value is spilled once.

import { expect, test } from "bun:test";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import {
  createHubClient,
  type HubClient,
} from "@corbits-experimental/core-client";
import {
  createBlobsMemory,
  type Event,
} from "@corbits-experimental/core-protocol";
import {
  EXECUTOR,
  memoryHub,
  memoryPorts,
  OPERATOR,
} from "@corbits-experimental/core-tests-hub";
import {
  defineAgent,
  defineWorkflow,
  from,
  run,
} from "@corbits-experimental/core";
import { createWorker } from "@corbits-experimental/core-worker";

// Answers the message it starts on and one more, then completes.
const listener = defineAgent({
  id: "listener",
  systemPrompt: "l",
  conversation: {
    until: ({ state }) =>
      state.conversation.filter(({ turn }) => turn.role === "assistant")
        .length >= 2,
  },
});

// The kind of the last event of a run's stream, which ends with the run.
async function ending(client: HubClient, runId: string): Promise<string> {
  let last = "";
  for await (const event of client.stream(runId)) last = event.kind;
  return last;
}

const ofKind = (events: readonly Event[], kind: string): Event | undefined =>
  events.find((e) => e.kind === kind);

for (const [what, spill, content] of [
  ["over the default threshold", {}, "x".repeat(20_000)],
  ["of any size, every payload spilled", { over: 0 }, "My PIN is 4921."],
] as const) {
  test(`an input a worker records is appended as it was pulled, its spilled value empty and named in its \`blobs\`, which the node leaves as they are: the hub spilled it, ${what}, the log names every blob put once and reads the input whole [blob.spill.input-as-pulled]`, async () => {
    const blobs = createBlobsMemory();
    const put: string[] = [];
    const { hub } = memoryHub({
      spill,
      ports: {
        ...memoryPorts(),
        blobs: {
          ...blobs,
          put: async (req, signal) => {
            const named = await blobs.put(req, signal);
            put.push(named.blob);
            return named;
          },
        },
      },
    });
    await using worker = createWorker({
      ...hub.connect(EXECUTOR),
      directors: [listener],
      backoffMs: 5,
      ports: {
        inference: createInferenceScripted({ script: ["One.", "Two."] }),
      },
    });
    const client = createHubClient(hub.connect(OPERATOR));
    const { runId, waitingOn } = await client.run(listener, { input: "hi" });
    expect(waitingOn).toBe("message");
    await client.send(runId, content);
    expect(await ending(client, runId)).toBe("run.completed");

    const stored = await client.events(runId, { stored: true });
    const input = ofKind(stored, "input.message");
    expect(input?.blobs).toEqual([
      expect.objectContaining({ path: "/message/content" }),
    ]);
    expect(input?.data).toMatchObject({ message: { content: "" } });
    // Every blob the hub put is named once in the log: none was put twice.
    const named = stored.flatMap((e) => (e.blobs ?? []).map((b) => b.blob));
    expect(named.toSorted()).toEqual(put.toSorted());
    const whole = await client.events(runId);
    expect(ofKind(whole, "input.message")?.data).toMatchObject({
      message: { content },
    });
  });
}

// A step that runs a child agent, whose reply is its output.
const writer = defineAgent({ id: "writer", systemPrompt: "w" });
const commission = defineWorkflow({
  id: "commission",
  steps: { write: run(writer, { input: from("input") }) },
});

for (const [what, spill] of [
  ["over the default threshold", {}],
  ["every payload spilled", { over: 0 }],
] as const) {
  test(`a child's large output handed to its parent, ${what}, is spilled again into the parent, whose log names it at \`/end/output/ref\` and reads it whole; the parent's worker pulls it and the parent completes [blob.hand-off.spilled]`, async () => {
    const { hub } = memoryHub({ spill });
    const output = "x".repeat(20_000);
    await using worker = createWorker({
      ...hub.connect(EXECUTOR),
      directors: [commission, writer],
      backoffMs: 5,
      ports: { inference: createInferenceScripted({ script: [output] }) },
    });
    const client = createHubClient(hub.connect(OPERATOR));
    const done = await client.run(commission, { input: "go" });
    expect(done.status).toBe("completed");
    const stored = await client.events(done.runId, { stored: true });
    expect(ofKind(stored, "input.childEnded")?.blobs).toEqual([
      expect.objectContaining({ path: "/end/output/ref" }),
    ]);
    const whole = await client.events(done.runId);
    expect(JSON.stringify(ofKind(whole, "input.childEnded"))).toContain(output);
  });
}
