import {
  acceptInput,
  answerInput,
  cancelInput,
  envelopeHash,
  hydrateInput,
  portContext,
  readRef,
  refValue,
  runState,
  transientOf,
  type Accepted,
  type DrivenPortName,
  type OpName,
  type PortIssued,
} from "../index.ts";
import { eventsOf, type TransitionGiven } from "./fixtures.ts";
import { plain } from "./subjects-reads.ts";

// The reference's answer to each pure subject over what a node checks
// before it pushes an input, what an executor
// hands a port and the values refs and envelopes name. A
// refusal is answered by its code alone.

type Subject = (given: never) => unknown;

const stateOf = (run: TransitionGiven | undefined) =>
  runState.fold(run === undefined ? [] : eventsOf("run", run));

const shown = (accepted: Accepted): unknown =>
  accepted.ok
    ? { input: accepted.input }
    : { refused: { code: accepted.error.code } };

// `input.accept`: whether a node may push `input` to `run`.
const accept = (given: { run?: TransitionGiven; input: unknown }) =>
  shown(acceptInput(stateOf(given.run), given.input));

// `input.answer`: the `input.answer` for an answer to a gate of `run`.
interface AnswerGiven {
  readonly run?: TransitionGiven;
  readonly gateId: string;
  readonly answer: unknown;
  readonly inputId: string;
}

const answer = ({ run, ...given }: AnswerGiven) =>
  shown(answerInput(stateOf(run), given));

// `input.cancel`: the operator's `input.cancel` for a reason.
interface CancelGiven {
  readonly run?: TransitionGiven;
  readonly reason: string;
  readonly principal?: string;
  readonly inputId: string;
}

const cancel = ({ run, ...given }: CancelGiven) =>
  shown(cancelInput(stateOf(run), given));

// `port.hydrate`: what the port is sent for what `intent.<port>.<op>`
// issued, given the run's state as of the intent and the envelopes the
// executor holds by hash; a failure by its code and whether it is
// retryable.
interface HydrateGiven {
  readonly port: DrivenPortName;
  readonly op: string;
  readonly issued: unknown;
  readonly run?: TransitionGiven;
  readonly envelopes?: Readonly<Record<string, string>>;
}

function hydrate(given: HydrateGiven): unknown {
  const envelopes = new Map(Object.entries(given.envelopes ?? {}));
  const result = hydrateInput(
    given.port,
    given.op as OpName<DrivenPortName>,
    given.issued as PortIssued<DrivenPortName, OpName<DrivenPortName>>,
    { transient: { envelopes }, state: stateOf(given.run) },
  );
  if (result.ok) return { input: result.output };
  const { code, retryable } = result.error;
  return { refused: { code }, retryable: retryable === true };
}

// `port.transient`: what the executor keeps beside the log of a port's
// output before the outcome records it.
interface TransientGiven {
  readonly port: DrivenPortName;
  readonly op: string;
  readonly output: unknown;
}

const transient = ({ port, op, output }: TransientGiven) =>
  transientOf(port, op as OpName<DrivenPortName>, output as never);

// `port.context`: what a port is told of the run beside an intent's input,
// but its byte reader, which no row can show.
function context(given: { run: TransitionGiven; intentId: string }): unknown {
  const { bytes: _bytes, ...told } = portContext(
    stateOf(given.run),
    given.intentId,
    { open: () => Promise.reject(new Error("no bytes")) },
  );
  return plain(told);
}

// `value.ref`: what `readRef` reads of a ref (only whether it reads it: its
// words are the reference's) and what `refValue` answers for it, the ref
// itself when unread; with no ref, `refValue` answers nothing.
function ref(given: { ref?: string }): unknown {
  if (given.ref === undefined) return { value: plain(refValue()) };
  const read = readRef(given.ref);
  const value = plain(refValue({ ref: given.ref }));
  return read.ok ? { read: plain(read.value), value } : { unread: true, value };
}

export const INPUT_SUBJECTS: Readonly<Record<string, Subject>> = {
  "input.accept": accept,
  "input.answer": answer,
  "input.cancel": cancel,
  "port.hydrate": hydrate,
  "port.transient": transient,
  "port.context": context,
  "value.ref": ref,
  "port.envelope-hash": (given: { envelope: string }) =>
    envelopeHash(given.envelope),
};
