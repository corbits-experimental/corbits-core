import {
  policySetTextToParts,
  policyToJson,
  type DetailedError,
  type Policy,
} from "@cedar-policy/cedar-wasm/nodejs";

export interface PreparedPolicies {
  // Keyed by the id Cedar reports in `diagnostics.reason`.
  byId: Record<string, Policy>;
  asks: ReadonlySet<string>;
}

const messages = (errors: DetailedError[]): string =>
  errors.map((e) => e.message).join("; ");

const invalid = (reason: string): Error =>
  new Error(`cedar policies: ${reason}`);

// Cedar names policies parsed from one text `policy0`, `policy1`, … and
// ignores `@id`. Splitting the text first lets an `@id` become the grant id
// reported in `matched`, and lets us read each policy's `@ask` annotation.
// Throws for text Cedar rejects.
export function preparePolicies(text: string): PreparedPolicies {
  const parts = policySetTextToParts(text);
  if (parts.type === "failure") throw invalid(messages(parts.errors));
  if (parts.policy_templates.length > 0) {
    throw invalid("templates are not supported");
  }
  const byId: Record<string, Policy> = {};
  const asks = new Set<string>();
  for (const [index, policy] of parts.policies.entries()) {
    const json = policyToJson(policy);
    if (json.type === "failure") throw invalid(messages(json.errors));
    const annotations = json.json.annotations ?? {};
    const id = annotations["id"] ?? `policy${index}`;
    if (id in byId) throw invalid(`duplicate policy id "${id}"`);
    byId[id] = policy;
    if ("ask" in annotations && json.json.effect === "permit") asks.add(id);
  }
  return { byId, asks };
}
