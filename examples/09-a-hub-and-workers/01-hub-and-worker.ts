// A hub and a worker, in one process for the example. The hub keeps the
// runs, here in sqlite, and serves them over HTTP. The worker claims work
// from the hub and runs the agent. Everything else goes through the hub's
// typed client: start a run, wait on it while its log streams in, approve
// the call it waits on, and read who answered. Each caller shows a token:
// an `operator` token for people and apps, an `executor` token for
// workers.

import { Database } from "bun:sqlite";
import { createAccessStatic } from "@corbits-experimental/core-adapter-access-static";
import { createInboxSqlite } from "@corbits-experimental/core-adapter-inbox-sqlite";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { createLeaseSqlite } from "@corbits-experimental/core-adapter-lease-sqlite";
import { createLogStoreSqlite } from "@corbits-experimental/core-adapter-log-store-sqlite";
import { createHubClient } from "@corbits-experimental/core-client";
import { createHub } from "@corbits-experimental/core-hub";
import { callTool, defineTool } from "@corbits-experimental/core-local";
import { answers } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";
import { createWorker } from "@corbits-experimental/core-worker";

const deploy = defineTool({
  name: "deploy",
  description: "Deploy the site.",
  handler: () => "Deployed v42.",
});
const agent = defineAgent({
  id: "deployer",
  systemPrompt: "Deploy when asked.",
  tools: [deploy],
});

using database = new Database(":memory:");
await using hub = createHub({
  ports: {
    logStore: createLogStoreSqlite({ database }),
    lease: createLeaseSqlite({ database }),
    inbox: createInboxSqlite({ database }),
  },
  // Who may call the hub. The worker's credential names its executor and
  // the directors whose runs it serves, here every one.
  tokens: {
    operator: [{ id: "pat", token: "op" }],
    executor: [{ id: "worker", token: "ex", serves: ["*"] }],
  },
});
// In one process, `hub.connect` gives what a worker or a client needs to
// reach the hub with a token, the network left out.
await using worker = createWorker({
  ...hub.connect("ex"),
  directors: [agent],
  ports: {
    inference: createInferenceScripted({
      script: [callTool("deploy"), "Deployed v42."],
    }),
    access: createAccessStatic({
      rules: [{ action: "tool:deploy", resource: "*", decision: "ask" }],
    }),
  },
});

const client = createHubClient(hub.connect("op"));
// `run` starts the run, then follows its stream until it ends or waits on
// a person.
const {
  runId,
  gates: [deployGate],
} = await client.run(agent, { input: "Ship it." });
console.log(deployGate?.type, deployGate?.call?.name); // "approval deploy"
await client.answer(deployGate, { decision: "approved" });

const finished = await client.run(runId);
console.log(finished.status, finished.output); // "completed Deployed v42."
// The hub takes who answered from the token: "pat" is the id that the
// operator token was given.
console.log(answers(await client.events(runId))[0]?.answer.principal); // "pat"
