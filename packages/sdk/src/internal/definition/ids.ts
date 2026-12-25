import {
  fnv1a64,
  isId,
  nameRefusal,
} from "@corbits-experimental/core-protocol";
import { refusal } from "./refusal.ts";

const MAX = 128;

// Director-minted ids are built from author strings (step ids, run ids) that
// may not fit the protocol's id charset or length once joined, so anything
// that does not fit is replaced by a readable prefix plus its hash. The
// result is deterministic, which recovery relies on to re-derive it.
export function safeId(raw: string): string {
  if (isId(raw)) return raw;
  const digest = fnv1a64(raw);
  const prefix = raw.replaceAll(/[^A-Za-z0-9_-]/gu, "_");
  // Within the id rules by construction: the charset is mapped and the
  // length capped.
  return `${prefix.slice(0, MAX - digest.length - 1)}_${digest}`;
}

// A child's run id: its parent's, its step's and `n`, joined by `-`. The
// step id is escaped so it holds no `-` (`_` doubled, `-` as `_h`), so the
// last two `-` split any child id back into its parts and no two children
// share one.
export function childRunId(runId: string, stepId: string, n: number): string {
  const step = stepId.replaceAll("_", "__").replaceAll("-", "_h");
  return safeId(`${runId}-${step}-${String(n)}`);
}

export function notAnId(what: string): string {
  return `${what} is not a protocol id: use 1 to 128 letters, digits, _ and -`;
}

// A director's ref is a name, and so is the id of an agent, a workflow or a
// director, which is its ref.
// Its code is `id-<reason>`, the name refusal's reason (r[sdk.agent.define.codes]).
export function checkName(what: string, value: string): void {
  const refused = nameRefusal(value);
  if (refused) {
    throw refusal(`${what} ${refused.message}`, `id-${refused.reason}`);
  }
}
