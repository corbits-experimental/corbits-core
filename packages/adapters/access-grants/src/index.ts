import {
  aborted,
  matchWord,
  wordPatternRefusal,
  type Access,
  type Clock,
  type PortContext,
  type PortInput,
  type PortOutput,
} from "@corbits-experimental/core-protocol";
import { compileConditions, type Condition } from "./internal/conditions.ts";
import { patternSpecificity } from "./internal/pattern.ts";

type Decision = PortOutput<"access", "decide">["decision"];

// access-static's rule shape with two more fields, so moving between them is
// a factory swap. Each of `agent`, `action` and `resource` is an access word
// pattern matched against the request's own, `agent` the
// agent asking; an omitted `agent` is `"*"`. `principal`, when given, is the
// principal the run acts for: an id, or `"*"` for any run that has one; a
// run with no principal never matches a rule that names one.
export interface AccessRule {
  // Reported in `matched` as a `grantId`.
  id?: string;
  principal?: string;
  agent?: string;
  action: string;
  resource: string;
  decision: Decision;
  // `time_window` (see ./internal/time-window.ts) or a key/value that must
  // equal the same key in the request's `context`. All must hold.
  conditions?: Readonly<Record<string, unknown>>;
  // ISO 8601; a grant past it no longer matches.
  expiresAt?: string;
}

export interface AccessGrantsOptions {
  rules: readonly AccessRule[];
  clock?: Clock;
}

interface Compiled {
  id: string | undefined;
  principal: string | undefined;
  agent: string;
  action: string;
  resource: string;
  decision: Decision;
  holds: Condition;
  expiresAt: number;
  specificity: number;
}

// At equal specificity the stronger decision wins. `ask` above `allow` keeps
// a competing `allow` from talking its way under an approval gate.
const PRIORITY: Record<Decision, number> = { allow: 0, ask: 1, deny: 2 };

function principalMatches(
  rule: string | undefined,
  { principal }: PortContext,
): boolean {
  if (rule === undefined) return true;
  return principal !== undefined && (rule === "*" || rule === principal);
}

function compile(rule: AccessRule, index: number): Compiled {
  if (rule.principal === "") {
    throw new Error(
      `access-grants: rule ${String(index)} principal: empty; name a principal, or "*" for any`,
    );
  }
  const agent = rule.agent ?? "*";
  const patterns = { agent, action: rule.action, resource: rule.resource };
  for (const [field, pattern] of Object.entries(patterns)) {
    const refusal = wordPatternRefusal(pattern);
    if (refusal) {
      throw new Error(
        `access-grants: rule ${String(index)} ${field}: ${refusal.message}`,
      );
    }
  }
  return {
    id: rule.id,
    principal: rule.principal,
    ...patterns,
    decision: rule.decision,
    holds: compileConditions(rule.conditions),
    expiresAt:
      rule.expiresAt === undefined ? Infinity : Date.parse(rule.expiresAt),
    specificity: Object.values(patterns).reduce(
      (sum, pattern) => sum + patternSpecificity(pattern),
      // A rule naming one principal outranks one for any, as a literal
      // word outranks a pattern.
      patternSpecificity(rule.principal ?? "*"),
    ),
  };
}

const outranks = (a: Compiled, b: Compiled): boolean =>
  a.specificity === b.specificity
    ? PRIORITY[a.decision] > PRIORITY[b.decision]
    : a.specificity > b.specificity;

// Whether the grant is live and covers the request, its conditions last.
function covers(
  grant: Compiled,
  { agent, action, resource, context = {} }: PortInput<"access", "decide">,
  portContext: PortContext,
  now: Date,
): boolean {
  if (grant.expiresAt <= now.getTime()) return false;
  return (
    principalMatches(grant.principal, portContext) &&
    matchWord(grant.agent, agent) &&
    matchWord(grant.action, action) &&
    matchWord(grant.resource, resource) &&
    grant.holds(now, context)
  );
}

// Throws on a malformed grant: configuration errors surface at startup.
// Its rules are there to be read, so that a runtime can say which of them names
// a tool that nobody carries.
export function createAccessGrants(
  options: AccessGrantsOptions,
): Access & Pick<AccessGrantsOptions, "rules"> {
  const grants = options.rules.map((rule, index) => compile(rule, index));
  const clock = options.clock ?? ((): Date => new Date());
  return {
    rules: options.rules,
    decide(request, portContext, signal) {
      if (signal.aborted) return Promise.resolve(aborted());
      const now = clock();
      let winner: Compiled | undefined;
      for (const grant of grants) {
        if (!covers(grant, request, portContext, now)) continue;
        if (winner === undefined || outranks(grant, winner)) winner = grant;
      }
      const decision = winner?.decision ?? "deny";
      const matched = winner?.id === undefined ? [] : [{ grantId: winner.id }];
      return Promise.resolve({ ok: true, output: { decision, matched } });
    },
  };
}
