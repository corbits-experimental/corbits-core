import {
  fetchJson,
  unexpectedAnswer,
  type Fetch,
} from "@corbits-experimental/core-adapter-kit";
import {
  aborted,
  type Access,
  type PortInput,
  type PortResult,
} from "@corbits-experimental/core-protocol";

export type AccessRequest = PortInput<"access", "decide">;

// An OpenFGA tuple key: `user` and `object` are `<type>:<id>`.
export interface OpenfgaTuple {
  user: string;
  relation: string;
  object: string;
}

export interface AccessOpenfgaOptions {
  // The server, e.g. http://localhost:8080.
  apiUrl: string;
  storeId: string;
  // Pins the check to one model; the store's latest otherwise.
  authorizationModelId?: string;
  // Sent only as the bearer header.
  token?: string;
  // The relation the default mapping checks; default `can_call`.
  relation?: string;
  // Checked on the same tuple when `relation` is denied: if it holds, the
  // decision is `ask`. No second check without it.
  askRelation?: string;
  // Replaces the default mapping; undefined is a request no tuple can
  // match, denied without a request.
  toTuple?: (request: AccessRequest) => OpenfgaTuple | undefined;
  fetch?: Fetch;
}

const typed = (value: string): boolean => /^[^:\s]+:[^\s]+$/u.test(value);

// The SDK's request reads as an OpenFGA question
// as it stands: may `agent:<id>` <relation> `tool:<name>`? The agent asking
// is OpenFGA's user. The resource (`run:<id>`) is not asked about: grants
// outlive a run.
function defaultTuple(relation: string) {
  return ({ agent, action }: AccessRequest): OpenfgaTuple | undefined =>
    typed(agent) && typed(action)
      ? { user: agent, relation, object: action }
      : undefined;
}

type Check = (
  tuple: OpenfgaTuple,
  signal: AbortSignal,
) => Promise<PortResult<boolean>>;

function checker(options: AccessOpenfgaOptions): Check {
  const send = options.fetch ?? ((url, init) => fetch(url, init));
  const base = options.apiUrl.replace(/\/+$/u, "");
  const { token, authorizationModelId: model } = options;
  const headers = {
    "content-type": "application/json",
    ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
  };
  return async (tuple, signal) => {
    const body = JSON.stringify({
      tuple_key: tuple,
      ...(model === undefined ? {} : { authorization_model_id: model }),
    });
    const answered = await fetchJson(
      {
        service: "openfga",
        fetch: send,
        url: `${base}/stores/${encodeURIComponent(options.storeId)}/check`,
        init: { method: "POST", headers, body },
      },
      signal,
    );
    if (!answered.ok) return answered;
    const { allowed } = answered.output as { allowed?: unknown };
    if (typeof allowed === "boolean") return { ok: true, output: allowed };
    return unexpectedAnswer("openfga");
  };
}

export function createAccessOpenfga(options: AccessOpenfgaOptions): Access {
  const check = checker(options);
  const toTuple =
    options.toTuple ?? defaultTuple(options.relation ?? "can_call");
  const { askRelation } = options;
  return {
    async decide(request, _context, signal) {
      if (signal.aborted) return aborted();
      const tuple = toTuple(request);
      if (tuple === undefined) {
        return { ok: true, output: { decision: "deny" } };
      }
      const allowed = await check(tuple, signal);
      if (!allowed.ok) return allowed;
      if (allowed.output) return { ok: true, output: { decision: "allow" } };
      if (askRelation === undefined) {
        return { ok: true, output: { decision: "deny" } };
      }
      const ask = await check({ ...tuple, relation: askRelation }, signal);
      if (!ask.ok) return ask;
      return { ok: true, output: { decision: ask.output ? "ask" : "deny" } };
    },
  };
}
