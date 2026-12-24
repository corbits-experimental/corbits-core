import { type, type Type } from "arktype";
import { CredentialHandle, SidecarId } from "../shapes/ids.ts";
import { Turn } from "../shapes/content.ts";
import {
  InferenceOptions,
  InferenceSourceRef,
  StopReason,
  TokenUsage,
  ToolCall,
  ToolDefinition,
  ToolResult,
} from "../shapes/inference.ts";
import { OutboundMessage, SendReceipt } from "../shapes/messages.ts";
import {
  Fields,
  GrantRef,
  objectOnly,
  safeInteger,
  SidecarSpec,
} from "../shapes/misc.ts";

interface OpSchema<S, I, O, R> {
  // What a director issues and the intent event records; differs from
  // `input` only where the port needs material the log must never carry.
  issued: Type<S>;
  input: Type<I>;
  output: Type<O>;
  // What the outcome event records; differs from `output` only where the
  // port returns secret material the log must never carry.
  recorded: Type<R>;
  idempotent: boolean;
}

function op<I, O>(
  input: Type<I>,
  output: Type<O>,
  idempotent: boolean,
): OpSchema<I, I, O, O> {
  return { issued: input, input, output, recorded: output, idempotent };
}

const empty = objectOnly(type({ "+": "reject" }));

// `served`: the source that answered, when an adapter answered from one
// other than the source asked (a fallback); usage is priced by it.
const InferenceOutput = type({
  "+": "reject",
  turn: Turn,
  usage: TokenUsage,
  stopReason: StopReason,
  "served?": InferenceSourceRef,
});

const SealInput = type({
  "+": "reject",
  credentialId: "string",
  version: "string",
  recipientPublicKey: "string",
  agent: "string",
});

// The one table every intent and outcome kind derives from.
export const PORT_OP_SCHEMAS = {
  inference: {
    // The intent says how much of the run's conversation it sends instead
    // of repeating it, so the log grows with the conversation and not with
    // its square; the executor hydrates the turns from the log
    // (hydrateInput).
    complete: {
      issued: type({
        "+": "reject",
        source: InferenceSourceRef,
        "conversation?": safeInteger(0),
        "turns?": Turn.array(),
        tools: ToolDefinition.array(),
        "options?": InferenceOptions,
      }),
      input: type({
        "+": "reject",
        source: InferenceSourceRef,
        turns: Turn.array(),
        tools: ToolDefinition.array(),
        "options?": InferenceOptions,
      }),
      output: InferenceOutput,
      recorded: InferenceOutput,
      idempotent: false,
    },
  },
  tools: {
    run: op(
      type({ "+": "reject", call: ToolCall, grants: GrantRef.array() }),
      type({ "+": "reject", result: ToolResult }),
      false,
    ),
    list: op(
      empty,
      type({ "+": "reject", tools: ToolDefinition.array() }),
      true,
    ),
  },
  messaging: {
    send: op(
      type({ "+": "reject", message: OutboundMessage }),
      type({ "+": "reject", receipt: SendReceipt }),
      false,
    ),
  },
  access: {
    decide: op(
      type({
        "+": "reject",
        agent: "string",
        action: "string",
        resource: "string",
        "context?": Fields,
      }),
      // `reason` says why it denies or asks, and the model reads a denial's;
      // `request` is what an approver is shown for an `ask`.
      type({
        "+": "reject",
        decision: "'allow' | 'deny' | 'ask'",
        "matched?": GrantRef.array(),
        "reason?": "string",
        "request?": "unknown",
      }),
      true,
    ),
  },
  secrets: {
    resolve: op(
      type({ "+": "reject", handle: CredentialHandle, agent: "string" }),
      type({ "+": "reject", credentialId: "string", version: "string" }),
      true,
    ),
    seal: {
      issued: SealInput,
      input: SealInput,
      output: type({
        "+": "reject",
        envelope: "string",
        envelopeHash: "string",
      }),
      // Closed, as every shape of the format is, so an unredacted envelope
      // fails validation instead of riding along into the log.
      recorded: type({ "+": "reject", envelopeHash: "string" }),
      idempotent: true,
    },
  },
  isolation: {
    // `publicKey` is the sidecar's sealing (X25519) public key: the
    // recipient key for `secrets.seal`.
    start: op(
      type({ "+": "reject", spec: SidecarSpec }),
      type({ "+": "reject", sidecarId: SidecarId, publicKey: "string" }),
      false,
    ),
    // The intent names the envelope by hash; the executor hydrates the
    // envelope from what it kept of the seal outcome (hydrateInput). `name`
    // is what the sidecar's tools read the material by.
    deliver: {
      issued: type({
        "+": "reject",
        sidecarId: SidecarId,
        envelopeHash: "string",
        name: "string > 0",
      }),
      input: type({
        "+": "reject",
        sidecarId: SidecarId,
        envelope: "string",
        name: "string > 0",
      }),
      output: type({ "+": "reject", envelopeHash: "string" }),
      recorded: type({ "+": "reject", envelopeHash: "string" }),
      idempotent: true,
    },
    // A tool call run inside the sidecar, under the same result rules as
    // `tools.run`.
    call: op(
      type({
        "+": "reject",
        sidecarId: SidecarId,
        call: ToolCall,
        grants: GrantRef.array(),
      }),
      type({ "+": "reject", result: ToolResult }),
      false,
    ),
    stop: op(type({ "+": "reject", sidecarId: SidecarId }), empty, true),
  },
} as const;

type Schemas = typeof PORT_OP_SCHEMAS;

export type DrivenPortName = keyof Schemas;
export type PortName =
  DrivenPortName | "logStore" | "lease" | "inbox" | "crypto" | "blobs";

export type OpName<P extends PortName> = P extends DrivenPortName
  ? keyof Schemas[P] & string
  : never;

type OpOf<P extends DrivenPortName, O extends OpName<P>> = Schemas[P][O &
  keyof Schemas[P]];

type Inferred<S, K extends string> =
  S extends Record<K, { infer: infer T }> ? T : never;

export type PortOps = {
  [P in DrivenPortName]: {
    [O in OpName<P>]: {
      issued: Inferred<OpOf<P, O>, "issued">;
      input: Inferred<OpOf<P, O>, "input">;
      output: Inferred<OpOf<P, O>, "output">;
      recorded: Inferred<OpOf<P, O>, "recorded">;
    };
  };
};

export type PortIssued<
  P extends DrivenPortName,
  O extends OpName<P>,
> = PortOps[P][O]["issued"];
export type PortInput<
  P extends DrivenPortName,
  O extends OpName<P>,
> = PortOps[P][O]["input"];
export type PortOutput<
  P extends DrivenPortName,
  O extends OpName<P>,
> = PortOps[P][O]["output"];
export type RecordedOutput<
  P extends DrivenPortName,
  O extends OpName<P>,
> = PortOps[P][O]["recorded"];

export type PortOpsTable = {
  readonly [P in DrivenPortName]: {
    readonly [O in OpName<P>]: { readonly idempotent: boolean };
  };
};

export const PORT_OPS: PortOpsTable = Object.fromEntries(
  Object.entries(PORT_OP_SCHEMAS).map(([port, ops]) => [
    port,
    Object.fromEntries(
      Object.entries(ops).map(([name, { idempotent }]) => [
        name,
        { idempotent },
      ]),
    ),
  ]),
) as PortOpsTable;
