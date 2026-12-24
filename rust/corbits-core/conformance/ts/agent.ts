// Asks the TypeScript SDK's agent for decisions: each line of the file is
// `{ agent, log, cause }`, as in the rows of agent/decide.jsonl, and each line
// printed is its commands, for the Rust tests to compare with their own
// agent's.
//
//   bun ts/agent.ts <file.jsonl>

import { AGENT_SUBJECTS } from "../../../../packages/sdk/src/internal/conformance/subjects-agent.ts";

const [path] = Bun.argv.slice(2);
const decide = AGENT_SUBJECTS["sdk.agent.decide"];
if (path === undefined || decide === undefined) {
  console.error("usage: bun ts/agent.ts <file.jsonl>");
  process.exit(2);
}
const text = await Bun.file(path).text();
const answers = text
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => JSON.stringify(decide(JSON.parse(line))));
console.log(answers.join("\n"));
