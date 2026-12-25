import { matchWord, type Access } from "@corbits-experimental/core-protocol";

const PREFIX = "tool:";
// What access-static and access-grants let be read of themselves; another access port has no rules to look at.
type Ruled = Access & {
  readonly rules?: readonly { readonly action: string }[];
};

// How many letters have to change for one word to be the other.
function apart(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (const [i, x] of [...a].entries()) {
    const next = [i + 1];
    for (const [j, y] of [...b].entries()) {
      const swap = (row[j] ?? 0) + (x === y ? 0 : 1);
      next.push(Math.min((row[j + 1] ?? 0) + 1, (next[j] ?? 0) + 1, swap));
    }
    row = next;
  }
  return row.at(-1) ?? 0;
}

/** `isAll`: no other tool can come. Until then only a name close to one that is there is spoken of. */
export type RuleCheck = (names: readonly string[], isAll: boolean) => void;

/** Says once of each rule that it names a tool nobody carries. */
export function ruleCheck(
  access: Access | undefined,
  warn: (message: string) => void,
): RuleCheck {
  const { rules = [] } = (access ?? {}) as Ruled;
  const left = new Set(
    rules.map((r) => r.action).filter((a) => a.startsWith(PREFIX)),
  );
  return (names, isAll) => {
    for (const action of left) {
      const word = action.slice(PREFIX.length);
      if (names.some((n) => matchWord(action, PREFIX + n))) {
        left.delete(action);
        continue;
      }
      const near = names.find((n) => apart(n, word) <= 2);
      // One that is close to nothing here may still come.
      if (near === undefined && !isAll) continue;
      left.delete(action);
      const hint = near === undefined ? "" : `: did you mean ${PREFIX}${near}?`;
      warn(
        `access: a rule names ${action}, and no tool here is called ${word}, so it never applies${hint}`,
      );
    }
  };
}
