import type { EventId, IntentId } from "../shapes/ids.ts";
import type { Failure } from "../shapes/misc.ts";
import type { Envelope } from "./envelope.ts";
import type {
  DrivenPortName,
  OpName,
  PortIssued,
  RecordedOutput,
} from "./port-ops.ts";

export type IntentKind<
  P extends DrivenPortName = DrivenPortName,
  O extends OpName<P> = OpName<P>,
> = { [Q in P]: `intent.${Q}.${O & OpName<Q>}` }[P];

export type OutcomeKind<
  P extends DrivenPortName = DrivenPortName,
  O extends OpName<P> = OpName<P>,
> = { [Q in P]: `outcome.${Q}.${O & OpName<Q>}` }[P];

export type PortResult<T> =
  { ok: true; output: T } | { ok: false; error: Failure };

// The intent records what the director issued, which for
// `isolation.deliver` names the envelope by hash.
export type IntentEvent<
  P extends DrivenPortName = DrivenPortName,
  O extends OpName<P> = OpName<P>,
> = {
  [Q in P]: {
    [R in O & OpName<Q>]: Envelope & {
      kind: `intent.${Q}.${R}`;
      data: { intentId: IntentId; input: PortIssued<Q, R> };
    };
  }[O & OpName<Q>];
}[P];

// The outcome records the redacted output, so a sealed
// envelope has no field to land in.
export type OutcomeEvent<
  P extends DrivenPortName = DrivenPortName,
  O extends OpName<P> = OpName<P>,
> = {
  [Q in P]: {
    [R in O & OpName<Q>]: Envelope & {
      kind: `outcome.${Q}.${R}`;
      causationId: EventId;
      data: {
        intentId: IntentId;
        result: PortResult<RecordedOutput<Q, R>>;
      };
    };
  }[O & OpName<Q>];
}[P];
