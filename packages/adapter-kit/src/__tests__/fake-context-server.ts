// A sidecar command of a test's own: `runSidecar` with a tool answering with
// the context it was called with. It imports the module, not the kit's
// entry, so the process does not load the protocol's schemas at start.
import { runSidecar } from "../internal/run-sidecar.ts";

await runSidecar({
  tools: [
    {
      name: "context",
      description: "context",
      inputSchema: {},
      handler: (_args, { context }) => JSON.stringify(context),
    },
    {
      name: "env",
      description: "the sidecar's environment",
      inputSchema: {},
      handler: () => JSON.stringify(process.env),
    },
  ],
});
