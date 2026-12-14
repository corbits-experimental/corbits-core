// What the state copies diagram draws: the copies, who writes each,
// and which pairs code brings into agreement. Each line is from a read
// of Interchange at the revision Builder vendors.

export interface Writer {
  name: string;
  // A writer that also keeps its own copy of the state.
  keeps?: string;
  writes: [copy: number, what?: string][];
}

export const COPIES: [name: string, how: string][] = [
  ["hub rows", "runs, approvals: updated in place"],
  ["conversation rows", "in the hub: inserted"],
  ["turns.jsonl", "agent's repository: overwritten"],
  ["step state", "checkpoint and write-ahead log"],
  ["workflow event log", "appended"],
];

export const WRITERS: Writer[] = [
  { name: "hub-api", writes: [[0, "run, grants, answers"]] },
  {
    name: "hub-sessions",
    writes: [
      [0, "runs, approvals, waits"],
      [1, "turns, as events arrive"],
    ],
  },
  { name: "reactor", keeps: "turns in memory", writes: [[2, "every cycle"]] },
  {
    name: "conversation store",
    writes: [
      [2, "on restore"],
      [3, "every turn"],
    ],
  },
  {
    name: "workflow runtime",
    keeps: "run state in memory",
    writes: [[4, "step events"]],
  },
  {
    name: "supervisor",
    keeps: "waits in memory",
    writes: [[4, "RunFailed, CancelRequested"]],
  },
];

// Pairs of copies that Interchange has code to bring into agreement.
export const SYNCS: [a: number, b: number, how: string][] = [
  [0, 4, "the hub corrects its rows from the log"],
  [2, 3, "mirrored out, restored back"],
];
