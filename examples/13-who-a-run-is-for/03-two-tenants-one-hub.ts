// One hub, two tenants. The application in front of the hub already knows
// who is calling, from its own sessions. `authenticate` passes that on to
// the hub: the caller's id, and a `scope` of labels. Every run a caller
// starts carries its scope as labels, and the caller can see, answer and
// cancel only runs that carry it. To that caller, any other run does not
// exist.

import { agent, memory } from "@corbits-experimental/core";
import { scripted } from "@corbits-experimental/core/testing";
import { connect, hub, worker } from "@corbits-experimental/core-service";

// The application's sessions: whatever identifies a person in your product.
const sessions = new Map([
  ["session-ann", { id: "ann", tenant: "acme" }],
  ["session-gus", { id: "gus", tenant: "globex" }],
]);

const greeter = agent({ name: "greeter", instructions: "Be brief." });
await using node = hub({
  stores: memory(),
  // The worker still holds a static token; people come through sessions.
  workers: { worker: { token: "ex", serves: [greeter] } },
  authenticate: ({ token }) => {
    const session = sessions.get(token ?? "");
    if (session === undefined) return { refused: "the session has ended" };
    return { id: session.id, scope: { tenant: session.tenant } };
  },
});
await using helper = worker({
  hub: node.url,
  token: "ex",
  uses: [greeter],
  inference: scripted(["Hello, Ann!"]),
});

const ann = connect({ hub: node.url, token: "session-ann" });
const gus = connect({ hub: node.url, token: "session-gus" });

const run = await ann.start(greeter, "Hi.", { runId: "ann-1" });
console.log(await run.output()); // "Hello, Ann!"
const { principal, labels } = (await run.state()).status;
console.log(principal); // "ann"
console.log(labels); // {"tenant":"acme","run.root":"ann-1"}

// To the other tenant the run is not there. `operator` lists the runs that
// have ended too.
console.log((await gus.operator.runs()).runs.length); // 0
const notFound = await gus
  .open(run.id)
  .state()
  .catch((error: Error) => error.message);
console.log(notFound); // "no such run ann-1"
const posingAsAcme = gus.start(greeter, "Hi.", { labels: { tenant: "acme" } });
console.log(await posingAsAcme.catch((error: Error) => error.message)); // "label tenant is globex for this caller"

// A session the application does not know is refused with the reason that
// `authenticate` gave. If it returned nothing, the hub would answer a bare
// 401.
const endedSession = await connect({ hub: node.url, token: "session-old" })
  .live()
  .catch((error: Error) => error);
console.log(endedSession instanceof Error && endedSession.message); // "the session has ended"
