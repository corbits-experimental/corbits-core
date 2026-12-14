import {
  isAuthorized,
  type Context,
  type Entities,
  type Schema,
} from "@cedar-policy/cedar-wasm/nodejs";
import {
  aborted,
  failed,
  type Access,
  type PortInput,
  type PortOutput,
  type PortResult,
} from "@corbits-experimental/core-protocol";
import { preparePolicies, type PreparedPolicies } from "./internal/policies.ts";

// Cedar entity types the request's strings are wrapped in, e.g. agent
// "alice" becomes the principal `Principal::"alice"`. Cedar requires an
// action's type to be `Action`, optionally namespaced (`App::Action`).
export interface CedarEntityTypes {
  principal?: string;
  action?: string;
  resource?: string;
}

export interface AccessCedarOptions {
  // Cedar policy text. A `permit` annotated `@ask` turns an allow it takes
  // part in into `ask`; `@id("…")` names the policy in `matched`.
  policies: string;
  // Cedar JSON entities and schema, passed through unchanged.
  entities?: unknown[];
  schema?: unknown;
  types?: CedarEntityTypes;
}

interface Engine {
  policies: PreparedPolicies;
  entities: Entities;
  schema: Schema | undefined;
  types: Required<CedarEntityTypes>;
}

type Input = PortInput<"access", "decide">;
type Result = PortResult<PortOutput<"access", "decide">>;

// What Cedar rejects at decide time (entities, schema, a request or context
// that does not fit them) fails closed with the adapter's own code.
const cedarError = (message: string): PortResult<never> =>
  failed({
    message: `cedar: ${message}`,
    code: "cedar-error",
    retryable: false,
  });

function evaluate(engine: Engine, input: Input): Result {
  const { policies, types } = engine;
  const answer = isAuthorized({
    // The agent asking is Cedar's principal.
    principal: { type: types.principal, id: input.agent },
    action: { type: types.action, id: input.action },
    resource: { type: types.resource, id: input.resource },
    context: (input.context ?? {}) as Context,
    policies: { staticPolicies: policies.byId },
    entities: engine.entities,
    ...(engine.schema === undefined ? {} : { schema: engine.schema }),
  });
  if (answer.type === "failure") {
    return cedarError(answer.errors.map((e) => e.message).join("; "));
  }
  const { decision, diagnostics } = answer.response;
  const matched = diagnostics.reason.map((grantId) => ({ grantId }));
  if (decision === "deny") {
    return { ok: true, output: { decision: "deny", matched } };
  }
  // Any `@ask` permit among the reasons gates the request, so a second,
  // plain permit cannot lift an approval requirement.
  const ask = diagnostics.reason.some((id) => policies.asks.has(id));
  return { ok: true, output: { decision: ask ? "ask" : "allow", matched } };
}

// Throws for policies Cedar cannot parse: a wiring mistake, caught at
// construction. Entities, schema and context are checked per request.
export function createAccessCedar(options: AccessCedarOptions): Access {
  const engine: Engine = {
    policies: preparePolicies(options.policies),
    entities: (options.entities ?? []) as Entities,
    schema: options.schema as Schema | undefined,
    types: {
      principal: options.types?.principal ?? "Principal",
      action: options.types?.action ?? "Action",
      resource: options.types?.resource ?? "Resource",
    },
  };
  return {
    decide(input, _context, signal) {
      if (signal.aborted) return Promise.resolve(aborted());
      try {
        return Promise.resolve(evaluate(engine, input));
      } catch (error) {
        // The wasm boundary throws on values it cannot serialize.
        return Promise.resolve(cedarError(String(error)));
      }
    },
  };
}
