// The report a row runner writes, as JSON Lines: a header,
// then one line per row, so two implementations' reports diff line by line.
// A rule is judged from the lines of the rows citing it: `fail` if any
// failed, `pass` if one passed and none failed, `unproven` if every one was
// skipped. Skipped is never passed: an unproven rule is not part of an
// implementation's claim.

export interface ReportLine {
  readonly row: string;
  readonly rules: readonly string[];
  readonly result: "pass" | "fail" | "skipped";
  readonly reason?: string;
}

export interface ReportHeader {
  readonly report: 1;
  readonly corpus: { readonly format: number; readonly protocol: string };
  readonly implementation: string;
  readonly attachment: "in-process" | "stdio";
}

export type RuleVerdict = "pass" | "fail" | "unproven";

// Each cited rule's verdict, by id; a case `rule#key` counts for its rule.
export function verdictsByRule(
  lines: readonly ReportLine[],
): Map<string, RuleVerdict> {
  const verdicts = new Map<string, RuleVerdict>();
  for (const line of lines) {
    for (const cite of line.rules) {
      const id = cite.split("#")[0] ?? cite;
      const held = verdicts.get(id) ?? "unproven";
      verdicts.set(id, next(held, line.result));
    }
  }
  return verdicts;
}

function next(held: RuleVerdict, result: ReportLine["result"]): RuleVerdict {
  if (held === "fail" || result === "fail") return "fail";
  return result === "pass" ? "pass" : held;
}

const count = (of: string, among: Iterable<string>): number =>
  [...among].filter((one) => one === of).length;

// The report as its text: the header, the rows, then one summary line.
export function reportText(
  header: ReportHeader,
  lines: readonly ReportLine[],
): string {
  const rules = verdictsByRule(lines);
  const results = lines.map((line) => line.result);
  const summary = {
    summary: {
      rows: {
        pass: count("pass", results),
        fail: count("fail", results),
        skipped: count("skipped", results),
      },
      rules: {
        pass: count("pass", rules.values()),
        fail: count("fail", rules.values()),
        unproven: count("unproven", rules.values()),
      },
      unproven: [...rules].flatMap(([id, v]) => (v === "unproven" ? [id] : [])),
    },
  };
  return (
    [header, ...lines, summary].map((one) => JSON.stringify(one)).join("\n") +
    "\n"
  );
}
