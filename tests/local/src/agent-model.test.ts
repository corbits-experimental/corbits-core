// What an agent's model is asked with: a source and prompt that are
// functions of the run, a compactor of its own, how an input is shown and
// how an op tool's output reads.

import { expect, test } from "bun:test";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { createIntegritySha256 } from "@corbits-experimental/core-adapter-integrity-sha256";
import {
  callTool,
  createLocalRuntime,
  runLocal,
  say,
} from "@corbits-experimental/core-local";
import {
  bytes,
  defineModule,
  ofKind,
  textOf,
  toolResults,
  verifyLog,
} from "@corbits-experimental/core-protocol";
import { asTool, defineAgent } from "@corbits-experimental/core";
import { type } from "arktype";

test("a source chosen by the failed attempts so far fails over, and usage names the model that answered", async () => {
  const chain = ["bolt", "spare"];
  const agent = defineAgent({
    id: "failover",
    systemPrompt: ({ runId }) => `Run ${runId}.`,
    source: ({ state }) => ({
      sourceId: chain[state.usage.attempts] ?? "spare",
    }),
    retry: { attempts: 2, backoffMs: 1 },
  });
  const busy = { message: "overloaded", code: "overloaded", retryable: true };
  const inference = createInferenceScripted({ script: [busy, "Fine."] });
  const result = await runLocal(agent, {
    input: "Hi.",
    ports: { inference },
  });
  expect(result.reply).toBe("Fine.");
  expect(inference.requests.map((r) => r.source.sourceId)).toEqual([
    "bolt",
    "spare",
  ]);
  expect(inference.requests[0]?.options?.systemPrompt).toBe(
    `Run ${result.runId}.`,
  );
  expect(result.state.usage.bySource.map((r) => r.sourceId)).toEqual(["spare"]);
});

const open = { conversation: "open", compactAtTokens: 100 } as const;
const big = (text: string) => say(text, { usage: { input: 100 } });

test("a `compactor` with `prompt` and `source` has that model summarize under that prompt; its `name` is recorded on `turn.compacted`, and its last `keep` turns are left [sdk.agent.seam.compactor.model][sdk.agent.compaction.applied][sdk.agent.seam.compactor.range]", async () => {
  const agent = defineAgent({
    id: "notes",
    systemPrompt: "Chat.",
    ...open,
    compactor: {
      name: "bullets",
      keep: 2,
      prompt: "Summarize as bullets.",
      source: { sourceId: "small" },
    },
  });
  const inference = createInferenceScripted({
    script: ["One.", big("Two."), "- a\n- b", "Three."],
  });
  await using runtime = createLocalRuntime({ ports: { inference } });
  const { runId } = await runtime.run(agent, { input: "a" });
  await runtime.send(runId, "b");
  await runtime.run(runId);
  await runtime.send(runId, "c");
  const { state } = await runtime.run(runId);
  const summary = inference.requests[2];
  expect(summary?.source).toEqual({ sourceId: "small" });
  expect(summary?.options?.systemPrompt).toBe("Summarize as bullets.");
  const events = await runtime.events(runId);
  const compacted = ofKind(events, "turn.compacted").map(
    (e) => e.data.compactor,
  );
  expect(compacted).toEqual(["bullets"]);
  expect(state.conversation.map(({ turn }) => textOf(turn))).toEqual([
    "Summary of the conversation so far:\n- a\n- b",
    "Two.",
    "c",
    "Three.",
  ]);
});

test("a `compactor` with `summarize(turns)` replaces the default summary when the agent compacts: the summary is that function's text, a user turn appended at once, and no model is asked [conversation.compacted][sdk.agent.seam.compactor.pure][sdk.agent.seam.compactor.replaces]", async () => {
  const agent = defineAgent({
    id: "notes",
    systemPrompt: "Chat.",
    ...open,
    compactor: {
      name: "count",
      summarize: (turns) => `${String(turns.length)} turns before.`,
    },
  });
  const inference = createInferenceScripted({ script: [big("One."), "Two."] });
  await using runtime = createLocalRuntime({ ports: { inference } });
  const { runId } = await runtime.run(agent, { input: "a" });
  await runtime.send(runId, "b");
  const { state } = await runtime.run(runId);
  expect(inference.requests).toHaveLength(2);
  expect(state.conversation.map(({ turn }) => textOf(turn))).toEqual([
    "2 turns before.",
    "b",
    "Two.",
  ]);
});

test("compaction of a conversation is an event appended after the others, which rewrites none: the log read whole still holds every event from before it, and the run's chain verifies as before [integrity.limits.compaction][conversation.compacted.stays]", async () => {
  const compactor = { name: "count", summarize: () => "Earlier turns." };
  const agent = defineAgent({
    id: "notes",
    systemPrompt: "Chat.",
    ...open,
    compactor,
  });
  const inference = createInferenceScripted({ script: [big("One."), "Two."] });
  const integrity = createIntegritySha256();
  await using runtime = createLocalRuntime({ ports: { inference }, integrity });
  const { runId } = await runtime.run(agent, { input: "a" });
  const before = await runtime.events(runId);
  await runtime.send(runId, "b");
  await runtime.run(runId);
  const events = await runtime.events(runId);
  expect(events.map((e) => e.kind)).toContain("turn.compacted");
  expect(events.slice(0, before.length)).toEqual([...before]);
  expect(await verifyLog(events, { schemes: [integrity] })).toMatchObject({
    ok: true,
    scheme: "sha256",
  });
});

const alerts = defineModule({
  name: "alerts",
  inputs: { raised: type({ text: "string" }) },
});

// A mail with an image and a text file, handed to the run as bytes.
const mailWithAttachments = {
  from: "ada",
  subject: "Disk",
  content: "Full?",
  attachments: [
    { name: "a.png", ...bytes(Uint8Array.fromBase64("iVBO"), "image/png") },
    {
      name: "notes.txt",
      ...bytes(new TextEncoder().encode("hi"), "text/plain"),
    },
  ],
};

test("`show` is asked for a carried module's input, and its text is shown; returning undefined for a message shows the default: `From:` and `Subject:` lines, a blank line, its `content`, and `Attachments:` naming each attachment and its media type, an image following as an `image` block [sdk.agent.seam.show.default][sdk.agent.seam.show.asked][sdk.agent.show.default]", async () => {
  const agent = defineAgent({
    id: "watch",
    systemPrompt: "Watch.",
    conversation: "open",
    modules: [alerts],
    show: ({ cause }) => {
      const alert = alerts.inputs.raised.read(cause);
      return alert
        ? `Alert from ${alert.principal ?? "?"}: ${alert.data.text}`
        : undefined;
    },
  });
  const inference = createInferenceScripted({
    script: ["Ok.", "Seen.", "Read."],
  });
  await using runtime = createLocalRuntime({ ports: { inference } });
  const { runId } = await runtime.run(agent, { input: "Start." });
  await runtime.push(
    runId,
    alerts.inputs.raised({ text: "disk" }, { id: "a1", principal: "ops" }),
  );
  await runtime.run(runId);
  await runtime.push(runId, {
    kind: "input.message",
    data: { inputId: "m1", message: mailWithAttachments },
  });
  await runtime.run(runId);
  const [, alert, mail] = inference.requests.map((r) => r.turns.at(-1));
  expect(alert && textOf(alert)).toBe("Alert from ops: disk");
  expect(mail?.content).toEqual([
    {
      type: "text",
      text: "From: ada\nSubject: Disk\n\nFull?\n\nAttachments: a.png (image/png), notes.txt (text/plain)",
    },
    {
      type: "image",
      source: {
        kind: "blob",
        blob: expect.stringMatching(/^sha256-[0-9a-f]{64}$/u),
        mediaType: "image/png",
        size: 3,
      },
    },
  ]);
});

const memory = defineModule({
  name: "memory",
  ops: {
    recall: {
      input: type({ topic: "string" }),
      output: type({ facts: "string[]" }),
    },
  },
});

test("allowed, an op tool's call issues the module's op, served by the adapter under the module's name, and the call is answered as `result(output)` says [sdk.agent.op-tool.answer][sdk.agent.op-tool.issues]", async () => {
  const clerk = defineAgent({
    id: "clerk",
    systemPrompt: "Recall.",
    tools: [
      asTool(memory.ops.recall, {
        description: "Recall facts.",
        result: ({ facts }) => facts.join("\n"),
      }),
    ],
  });
  const result = await runLocal(clerk, {
    input: "Tea?",
    ports: {
      memory: memory.adapter({
        recall: () => ({ ok: true, output: { facts: ["green", "hot"] } }),
      }),
    },
    script: [callTool("recall", { topic: "tea" }), "Green, hot."],
  });
  expect(toolResults(result.state).map((r) => r.text)).toEqual(["green\nhot"]);
});
