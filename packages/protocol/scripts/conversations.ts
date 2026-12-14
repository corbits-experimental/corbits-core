// The conversations half of `bun run conformance:rows`: the
// stepped rows, played on a conversation testee spawned from
// `--conversations "<command>"` (tests/e2e/src/conversation-testee.ts is the
// reference's), or in process on the one port this package holds a store
// for, the in-memory blobs; the rows of every other port are then skipped.

import { createBlobsMemory } from "../src/index.ts";
import type { ReportLine } from "../src/conformance/report.ts";
import { runConversations } from "../src/conformance/stepped/corpus.ts";
import { portsTestee } from "../src/conformance/stepped/ports.ts";
import { stdioTestee } from "../src/conformance/stepped/stdio.ts";

export async function conversations(
  args: readonly string[],
): Promise<ReportLine[]> {
  const at = args.indexOf("--conversations");
  const command = at >= 0 ? args[at + 1] : undefined;
  if (command === undefined) {
    const blobs = {
      make: () => {
        const port = createBlobsMemory();
        return Promise.resolve({ port, another: () => Promise.resolve(port) });
      },
    };
    return runConversations(portsTestee({ blobs }));
  }
  const testee = stdioTestee(command);
  try {
    return await runConversations(testee);
  } finally {
    testee.end();
  }
}
