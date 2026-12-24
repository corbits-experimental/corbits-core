// Which model answers an agent.
import { expect, test } from "bun:test";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { defineAgent } from "../../internal/lower.ts";
import {
  agent,
  anthropic,
  Failed,
  fallback,
  run,
  runtime,
  type Model,
} from "../../index.ts";
import { testRuntime } from "../../testing.ts";
import { clerk, code, model } from "./pieces.ts";

const asking = (m: Model): Promise<string> =>
  run(agent({ name: "f", instructions: "x", model: m }), "x");

test("a run chooses its own model, by who it is for", async () => {
  const free = agent({
    name: "free",
    instructions: "x",
    model: ({ state }) => model(state.status.labels?.["user"] ?? "", "theirs"),
  });
  await using app = runtime();
  const outs = await Promise.all(
    ["ann", "bob"].map(async (user) => {
      const one = await app.start(free, "x", { labels: { user } });
      return one.output();
    }),
  );
  expect(outs).toEqual(["ann", "bob"]);
});

test("fallback: the next answers where one is down or has no key", async () => {
  const noKey: Model = {
    source: { sourceId: "nokey", model: "n" },
    open: () => {
      throw new Failed({ code: "no-key", message: "set X" });
    },
  };
  const down: Model = {
    source: { sourceId: "down", model: "d" },
    open: (onDelta) =>
      createInferenceScripted({
        script: () => ({ code: "down", message: "x", retryable: true }),
        onDelta,
      }),
  };
  const gave = await Promise.all([
    asking(fallback(model("b"), noKey)),
    asking(fallback(noKey, model("b"))),
    asking(fallback(down, model("b"))),
  ]);
  expect(gave).toEqual(["b", "b", "b"]);
  expect(anthropic("x").source.sourceId).toBe("anthropic");
});

test("a failure of the model that may pass is asked again", async () => {
  const busy = new Failed({ code: "busy", message: "busy", retryable: true });
  await using app = testRuntime({ replies: [busy, "there"] });
  const patient = agent({
    name: "a",
    instructions: "x",
    retry: { attempts: 2, backoffMs: 1000 },
  });
  expect(await (await app.start(patient, "x")).output()).toBe("there");
});

test("an agent with no model says so", async () => {
  const none = agent({ name: "a", instructions: "x" });
  expect(await code(run(none, "x"))).toBe("no-model");
});

test("an inference port as it is, for any agent and a director of today's functions", async () => {
  await using app = runtime({
    inference: createInferenceScripted({ script: ["hello", "old"] }),
  });
  expect(await (await app.start(clerk, "x")).output()).toBe("hello");
  const today = defineAgent({ id: "old", systemPrompt: "x" });
  const one: unknown = await (await app.start(today, "hi")).output();
  expect(one).toBe("old");
});
