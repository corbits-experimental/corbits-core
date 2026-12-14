// The sidecar of 06-secrets-in-a-sandbox: a process that holds the
// credentials sent to it and runs the agent's tools, which read those
// credentials by name. Run as a command, it calls `runSidecar`, which
// speaks the isolation protocol over stdio. Imported, it only lends the
// agent its tool.

import { defineTool, runSidecar } from "@corbits-experimental/core-adapter-kit";

export const forecast = defineTool({
  name: "forecast",
  description: "Tomorrow's weather, from a paid weather API.",
  handler: (_args, { credential }) =>
    credential("apiKey") === "sk-weather-7f3a" ? "Sunny, 24C." : "no key",
});

if (import.meta.main) await runSidecar({ tools: [forecast] });
