// The fake MCP server over stdio: one JSON-RPC message per line. `crash` as
// a tool name exits mid-call, to test a lost process.
import { answer } from "./fake-mcp.ts";

let pending = "";
for await (const chunk of Bun.stdin
  .stream()
  .pipeThrough(new TextDecoderStream())) {
  const lines = (pending + chunk).split("\n");
  pending = lines.pop() ?? "";
  for (const line of lines) {
    const message = JSON.parse(line) as Parameters<typeof answer>[0];
    if (message.params?.["name"] === "crash") process.exit(1);
    const reply = answer(message);
    if (reply !== undefined) process.stdout.write(`${JSON.stringify(reply)}\n`);
  }
}
