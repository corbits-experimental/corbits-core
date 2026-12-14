import { inProcessTestee, type Target } from "./in-process.ts";
import type { Testee } from "./row.ts";

// One testee for several ports, each its own in-process target: `open`
// picks the port a row names, so one process serves the whole corpus.
export function portsTestee(
  targets: Readonly<Record<string, Target>>,
  implementation = "in-process",
): Testee {
  const each = new Map(
    Object.entries(targets).map(([port, target]) => [
      port,
      inProcessTestee(target, implementation),
    ]),
  );
  let current: Testee | undefined;
  const on = (): Testee => {
    if (current === undefined) throw new Error("no port is open");
    return current;
  };
  return {
    hello: async () => {
      const hellos = await Promise.all(
        [...each.values()].map((t) => t.hello()),
      );
      const offers = new Set(hellos.flatMap((hello) => hello.offers));
      return { implementation, ports: [...each.keys()], offers: [...offers] };
    },
    open: (port, clock) => {
      current = each.get(port);
      if (current === undefined) throw new Error(`no port ${port}`);
      if (clock !== undefined && !targets[port]?.clocked) {
        throw new Error(`port ${port} has no injected clock`);
      }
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
