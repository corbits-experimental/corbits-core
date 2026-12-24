import { parseEvent, type Event } from "../internal/events/schema.ts";
import type {
  DoorFacts,
  ExecutorCall,
  ExecutorCredential,
} from "../internal/node/door.ts";
import type { UnservedSeen } from "../internal/node/unserved.ts";
import { goldenLogs } from "./golden.ts";

// What each pure-function vector file gives its function.

// transitions/*.jsonl: the first `length` events of the golden log `log`,
// when named, then `events`, every one accepted but the last, which is
// judged.
export interface TransitionGiven {
  readonly log?: string;
  readonly length?: number;
  readonly events: readonly unknown[];
}

// duties/node.jsonl: what `run` owes (`nodeDuties`), with `runs` the
// states, by run id, of the children and parent it reads; any other is a
// run not yet started.
export interface DutiesGiven {
  readonly run: TransitionGiven;
  readonly runs?: Readonly<Record<string, TransitionGiven>>;
}

// duties/unserved.jsonl: what a node settling `run` appends and acks
// (`unservedVerdict`), given what it saw of the run's wait (`seen`). The
// answer names each event appended by its kind, the input id it records
// and its failure code, and the input ids acked.
export interface UnservedGiven {
  readonly run: TransitionGiven;
  readonly seen: UnservedSeen;
}

// names/valid.jsonl and names/refused.jsonl.
export interface NameGiven {
  readonly grammar: "name" | "pattern" | "word pattern";
  readonly value: string;
}

// names/matches.jsonl: whether `pattern` covers `value`, a name or an
// access word. A refused pattern covers nothing.
export interface MatchGiven {
  readonly grammar: "name" | "word";
  readonly pattern: string;
  readonly value: string;
}

// hub/executor-access.jsonl: a call the door judges, by the executor
// operation it makes (`OPERATIONS`). One with `during`
// waits (a held pull or claim), which the door admits on
// `credential` and `facts` and judges again before it answers, on what
// `during` says changed while it waited: the answer is that second verdict.
export interface ExecutorAccessGiven {
  readonly credential: ExecutorCredential;
  readonly call: ExecutorCall;
  readonly facts: DoorFacts;
  readonly during?: {
    readonly credential?: ExecutorCredential;
    readonly facts?: DoorFacts;
  };
}

// transport/endpoints.jsonl: whether a client sends its credential to
// `endpoint`, `accepted` or the reason it refuses.
export interface EndpointGiven {
  readonly endpoint: string;
  readonly insecure?: boolean;
  readonly ca?: string;
  readonly pin?: string;
}

// A certificate a handshake row names: a leaf for `host`, signed by the
// authority `issuer`. A runner mints one key and leaf for each distinct
// pair, and the two authorities, `ca` and `rogue`, each self-signed.
export interface CertificateGiven {
  readonly issuer: "ca" | "rogue";
  readonly host: "localhost" | "other.test";
}

// transport/handshakes.jsonl: whether a client over `scheme` sends the
// canary credential to the peer (`sent`) or fails the call before it does
// (`withheld`). The client trusts the authority `ca`, dials localhost and
// pins the key of `pin`; the peer presents `peer`. With `redirect`, the
// peer answers by redirecting to a second peer presenting it (the row asks
// whether that one sees the credential); with `then`, the peer answers,
// stops, and one presenting `then` takes its port before the next call.
export interface HandshakeGiven {
  readonly scheme: "https" | "wss";
  readonly pin: CertificateGiven;
  readonly peer: CertificateGiven;
  readonly redirect?: CertificateGiven;
  readonly then?: CertificateGiven;
  // The latest TLS version `peer` speaks.
  readonly peerTls?: "1.1";
}

// codec/<id>.jsonl and transport/frames.jsonl: bytes, as lowercase hex.
export interface HexGiven {
  readonly hex: string;
}

// A transition row's events in order, its golden prefix first, each parsed.
export function eventsOf(name: string, given: TransitionGiven): Event[] {
  const prefix = given.log === undefined ? [] : (goldenLogs[given.log] ?? []);
  if (prefix.length < (given.length ?? 0)) {
    throw new Error(
      `${name}: no ${String(given.length)} events of ${String(given.log)}`,
    );
  }
  const own = given.events.map((value, i) => {
    const parsed = parseEvent(value);
    if (!parsed.ok) {
      throw new Error(`${name}, event ${String(i)}: ${parsed.issues[0]}`);
    }
    return parsed.value;
  });
  return [...prefix.slice(0, given.length ?? 0), ...own];
}
