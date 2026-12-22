import { timingSafeEqual } from "node:crypto";
import {
  isBearerToken,
  type ExecutorCredential,
  type Presented,
} from "@corbits-experimental/core-protocol";
import {
  credentialRefusal,
  digestOf,
  knownTokens,
  type Caller,
  type HubTokens,
  type Known,
} from "./credentials.ts";

// An executor `authenticate` let in, with the credential the door holds it
// to.
export type ExecutorCaller = ExecutorCredential & { readonly role: "executor" };

// The hub's own view of a caller: an operator, or an executor and its
// credential.
export type Authenticated =
  (Caller & { readonly role: "operator" }) | ExecutorCaller;

// Why `authenticate` refused a request, which the 401 says to its caller.
// It is the caller's to read, so it says what they can fix (the request
// expired), never what the application checked it against.
export interface Refused {
  readonly refused: string;
}

type Answer = Caller | ExecutorCaller | Refused | undefined;

// Identifies the caller of a call the static tokens do not know, from what
// it presented, or refuses it: undefined for a bare 401, a `Refused` for
// one that says why. It is asked on every such call, whatever transport
// carried it, so a credential it stops answering for is refused at its
// holder's next call.
export type Authenticate = (presented: Presented) => Answer | Promise<Answer>;

// The bearer token of an Authorization header; one outside the bearer
// charset is no credential, whoever would vouch for it.
export function bearer(header: string | null): string | undefined {
  const match = /^Bearer (.+)$/u.exec(header ?? "");
  const token = match?.[1];
  return token !== undefined && isBearerToken(token) ? token : undefined;
}

// Comparing fixed-length digests keeps the comparison constant-time even
// when the presented token and a configured one differ in length; every
// one is compared, so timing does not reveal which matched.
function staticCaller(
  entries: readonly Known<Authenticated>[],
  presented: string | undefined,
): Authenticated | undefined {
  if (presented === undefined || presented === "") return undefined;
  const theirs = Buffer.from(digestOf(presented));
  let caller: Authenticated | undefined;
  for (const entry of entries) {
    for (const d of entry.digests) {
      const same = timingSafeEqual(Buffer.from(d), theirs);
      caller = same && caller === undefined ? entry.caller : caller;
    }
  }
  return caller;
}

// An executor `authenticate` returned is held to the rules a configured
// one is; one that breaks them is the application's mistake, a 500.
function checked(caller: Caller | ExecutorCaller): Authenticated {
  if (!("role" in caller) || caller.role !== "executor") {
    return { ...caller, role: "operator" };
  }
  const why = credentialRefusal("authenticate's executor", caller);
  if (why !== undefined) throw new Error(why);
  return caller;
}

// The caller of a call: a static token first, then `authenticate`.
export function authenticator(options: {
  readonly tokens?: HubTokens | undefined;
  readonly authenticate?: Authenticate | undefined;
}): (presented: Presented) => Promise<Authenticated | Refused | undefined> {
  const { tokens, authenticate } = options;
  if (tokens === undefined && authenticate === undefined) {
    throw new Error("a hub needs tokens, authenticate, or both");
  }
  const { operators, executors } = knownTokens(tokens ?? {});
  const entries: Known<Authenticated>[] = [
    ...operators.map(({ caller, digests }) => ({
      caller: { ...caller, role: "operator" as const },
      digests,
    })),
    ...executors.map(({ caller, digests }) => ({
      caller: { ...caller, role: "executor" as const },
      digests,
    })),
  ];
  return async (presented) => {
    const fixed = staticCaller(entries, presented.token);
    if (fixed !== undefined || authenticate === undefined) return fixed;
    const caller = await authenticate(presented);
    if (caller === undefined || "refused" in caller) return caller;
    return checked(caller);
  };
}

// Why the caller may not make this call, or undefined: an executor makes
// the binding's calls and reads `/work/directors` only, a scoped operator
// makes none of the binding's. What an executor may do there
// is the door's.
export function forbidden(
  caller: Authenticated,
  binding: boolean,
  path = "",
): string | undefined {
  if (caller.role === "executor") {
    return binding || path === "/work/directors"
      ? undefined
      : "an executor token makes the binding's calls and reads /work/directors only";
  }
  if (caller.scope !== undefined && binding) {
    return "a scoped caller calls no port: the ports reach every run";
  }
  return undefined;
}
