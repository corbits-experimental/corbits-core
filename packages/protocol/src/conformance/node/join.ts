import type { ReportLine } from "../report.ts";
import type { Testee } from "../stepped/row.ts";

// One testee for a corpus of port and node conversations: rows of port
// `node` go to `node`, every other row to `ports`. A process serving the
// stdio contract serves both through it.
export function withNode(ports: Testee, node: Testee): Testee {
  let current: Testee | undefined;
  const on = (): Testee => {
    if (current === undefined) throw new Error("no port is open");
    return current;
  };
  return {
    hello: async () => {
      const [a, b] = await Promise.all([ports.hello(), node.hello()]);
      const offers = [...new Set([...a.offers, ...b.offers])];
      return {
        implementation: `${a.implementation}; node ${b.implementation}`,
        ports: [...a.ports, ...b.ports],
        offers,
      };
    },
    open: (port, clock) => {
      current = port === "node" ? node : ports;
      return current.open(port, clock);
    },
    another: (handle) => on().another(handle),
    call: (...args) => on().call(...args),
    feed: (...args) => on().feed(...args),
    cancel: (started) => on().cancel(started),
    advance: (ms) => on().advance(ms),
    now: () => on().now(),
    close: () => on().close(),
  };
}

// The report's node line: the wiring the node rows ran
// against and how many of them passed. With no node row run, four
// conformant stores say nothing about the set, and the line says so.
export function nodeLine(wiring: string, lines: readonly ReportLine[]): string {
  const node = lines.filter((line) =>
    line.row.startsWith("conversations/node-"),
  );
  const ran = node.filter((line) => line.result !== "skipped");
  if (ran.length === 0) return "node  roles conformant, wiring unproven";
  const passed = ran.filter((line) => line.result === "pass").length;
  return `node  ${wiring}  ${String(passed)}/${String(node.length)}`;
}
