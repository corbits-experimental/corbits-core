// The sidecar the rows of port `sidecar` talk to: the kit's `runSidecar`
// with three tools, one for each thing a row looks at. `read` answers the
// material held under `name`, `context` the context its call was sent with,
// and `environment` its process's environment, as JSON text.

import { defineTool, runSidecar } from "@corbits-experimental/core-adapter-kit";

await runSidecar({
  tools: [
    defineTool({
      name: "read",
      handler: (args, { credential }) => credential(String(args["name"])) ?? "",
    }),
    defineTool({
      name: "context",
      handler: (_args, { context }) =>
        JSON.stringify({ runId: context.runId, intentId: context.intentId }),
    }),
    defineTool({
      name: "environment",
      handler: () => JSON.stringify(process.env),
    }),
  ],
});
