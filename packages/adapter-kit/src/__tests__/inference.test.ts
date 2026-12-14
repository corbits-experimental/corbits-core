import { expect, test } from "bun:test";
import {
  failed,
  failure,
  type Failure,
  type Inference,
  type PortInput,
} from "@corbits-experimental/core-protocol";
import {
  context,
  live,
  replayFetch,
  type ReplayOptions,
} from "@corbits-experimental/core-protocol/conformance";
import { framed } from "../internal/fault.ts";
import { createInferenceRouted, Fault, providerCall } from "../index.ts";

const unexpected = (cause: unknown): Failure =>
  failure({
    message: `failed: ${String(cause)}`,
    code: "provider-error",
    retryable: true,
  });

test("framed turns Faults into Failures and scrubs secrets", async () => {
  expect(
    await framed(live(), { secrets: ["k3y"], unexpected }, () =>
      Promise.reject(
        new Fault(
          failure({
            message: "bad k3y",
            code: "invalid-request",
            retryable: false,
          }),
        ),
      ),
    ),
  ).toEqual({
    ok: false,
    error: {
      code: "invalid-request",
      message: "bad [redacted]",
      retryable: false,
    },
  });
  expect(
    await framed(live(), { unexpected }, () =>
      Promise.reject(new Error("boom")),
    ),
  ).toEqual({
    ok: false,
    error: {
      code: "provider-error",
      message: "failed: Error: boom",
      retryable: true,
    },
  });
  expect(
    await framed(AbortSignal.abort(), { unexpected }, () => Promise.resolve(1)),
  ).toEqual({ ok: false, error: { code: "aborted", message: "aborted" } });
});

const input = (model?: string): PortInput<"inference", "complete"> => ({
  source: { sourceId: "acme", ...(model === undefined ? {} : { model }) },
  turns: [],
  tools: [],
});

const emptyReply = (model: string) => ({
  turn: {
    role: "assistant" as const,
    content: [],
    model,
    at: "1970-01-01T00:00:00.000Z",
  },
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0 },
  stopReason: "end" as const,
});

// A provider whose every data payload is a model name; "end" finishes it.
// It answers by replaying `wire`. How the provider adapters built on
// `providerCall` classify each answer is their transcripts' (the conformance
// corpus's providers/inference/failures.jsonl); here only what is the kit's
// own wording and timing.
function provider(
  wire: string,
  replay: ReplayOptions = {},
): { complete: ReturnType<typeof providerCall> } {
  const { fetch } = replayFetch(wire, replay);
  const complete = providerCall({
    provider: "acme",
    url: "https://acme.invalid/v1",
    headers: {},
    secrets: ["k3y"],
    defaultModel: "m-default",
    fetch,
    body: (_input, model) => ({ model }),
    stream: (model) => {
      let ended = false;
      return {
        push: (data) => !(ended = data === "end"),
        output: () => (ended ? emptyReply(model) : undefined),
      };
    },
  });
  return { complete };
}

test("providerCall makes a plain-text error body the message", async () => {
  const wire = "<html>Bad Gateway</html>";
  const result = await provider(wire, { status: 502 }).complete(
    input(),
    context(),
    live(),
  );
  expect(result.ok || result.error.message).toBe(`acme 502: ${wire}`);
});

test("providerCall answers aborted when aborted mid-stream", async () => {
  const controller = new AbortController();
  const pending = provider("data: more\n\n", { hang: true }).complete(
    input(),
    context(),
    controller.signal,
  );
  await Bun.sleep(10);
  controller.abort();
  expect(await pending).toEqual({
    ok: false,
    error: { message: "aborted", code: "aborted" },
  });
});

// An adapter that answers with its name, and what a routed port answers a
// source with.
const named = (name: string): Inference => ({
  complete: () => Promise.resolve(failed({ message: name, code: "x" })),
});
async function answer(
  routed: Inference,
  sourceId: string,
): Promise<string | undefined> {
  const req = { ...input(), source: { sourceId } };
  const result = await routed.complete(req, context(), live());
  return result.ok ? undefined : result.error.message;
}

test("`createInferenceRouted({ adapters, fallback? })` is one `Inference` that answers a request by the adapter registered under its `source.sourceId`, by `fallback` for a source none is registered under, and without a `fallback` by the Failure `invalid-request` naming the source [port.inference.source][adapter.inference.routed][adapter.inference.routed.unregistered]", async () => {
  const adapters = { main: named("main"), spare: named("spare") };
  const routed = createInferenceRouted({
    adapters,
    fallback: named("fallback"),
  });
  expect(await answer(routed, "main")).toBe("main");
  expect(await answer(routed, "spare")).toBe("spare");
  expect(await answer(routed, "toString")).toBe("fallback");
  const other = { ...input(), source: { sourceId: "other" } };
  const bare = createInferenceRouted({ adapters });
  expect(await bare.complete(other, context(), live())).toEqual(
    failed({
      message: "no inference adapter for source other",
      code: "invalid-request",
    }),
  );
});
