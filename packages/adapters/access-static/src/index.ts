import {
  aborted,
  matchWord,
  wordPatternRefusal,
  type Access,
  type PortContext,
  type PortOutput,
} from "@corbits-experimental/core-protocol";

type Decision = PortOutput<"access", "decide">["decision"];

// The rule shape access-grants takes too, so moving between them is a
// factory swap. Each of `agent`, `action` and `resource` is an access word
// pattern matched against the request's own; an omitted
// `agent` is `"*"`. `principal`, when given, is the principal the run
// acts for: an id, or `"*"` for any run that has one. A
// run with no principal never matches a rule that names one.
export interface AccessRule {
  // Reported in `matched` as a `grantId`, so the grant can be passed on to
  // `tools.run`.
  id?: string;
  principal?: string;
  agent?: string;
  action: string;
  resource: string;
  decision: Decision;
  // Why, as the decision reports it: shown to whoever answers an `ask`, and
  // to the model on a `deny`.
  reason?: string;
}

// A request no rule matches is denied; allowing everything is the explicit
// rule `allowAll`.
export interface AccessStaticOptions {
  rules: readonly AccessRule[];
}

// What a node decides with when it is given no access port: everything
// allowed, under an id a decision's `matched` names, so a log shows which
// allow was the default.
export const allowAll: AccessRule = {
  id: "allow-all",
  action: "*",
  resource: "*",
  decision: "allow",
};

function principalMatches(
  rule: string | undefined,
  context: Pick<PortContext, "principal">,
): boolean {
  if (rule === undefined) return true;
  const { principal } = context;
  return principal !== undefined && (rule === "*" || rule === principal);
}

const FIELDS = ["agent", "action", "resource"] as const;
type Words = Readonly<Record<(typeof FIELDS)[number], string>>;

// A pattern no word can match would deny silently, so it stops the adapter
// from being built instead.
function checkRule(rule: AccessRule, index: number): void {
  if (rule.principal === "") {
    throw new Error(
      `access-static: rule ${String(index)} principal: empty; name a principal, or "*" for any`,
    );
  }
  for (const field of FIELDS) {
    const refusal = wordPatternRefusal(rule[field] ?? "*");
    if (refusal) {
      throw new Error(
        `access-static: rule ${String(index)} ${field}: ${refusal.message}`,
      );
    }
  }
}

const matches = (
  rule: AccessRule,
  request: Words,
  context: PortContext,
): boolean =>
  principalMatches(rule.principal, context) &&
  FIELDS.every((field) => matchWord(rule[field] ?? "*", request[field]));

// Its rules are there to be read, so that a runtime can say which of them names
// a tool that nobody carries.
export function createAccessStatic(
  options: AccessStaticOptions,
): Access & Pick<AccessStaticOptions, "rules"> {
  const { rules } = options;
  for (const [index, rule] of rules.entries()) checkRule(rule, index);
  return {
    rules: options.rules,
    decide(request, context, signal) {
      if (signal.aborted) return Promise.resolve(aborted());
      const rule = rules.find((r) => matches(r, request, context));
      if (rule === undefined) {
        return Promise.resolve({ ok: true, output: { decision: "deny" } });
      }
      const matched =
        rule.id === undefined ? {} : { matched: [{ grantId: rule.id }] };
      const why = rule.reason === undefined ? {} : { reason: rule.reason };
      return Promise.resolve({
        ok: true,
        output: { decision: rule.decision, ...matched, ...why },
      });
    },
  };
}
