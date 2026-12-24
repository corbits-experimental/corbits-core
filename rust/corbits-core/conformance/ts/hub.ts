// The TypeScript hub, in this process on memory adapters, served over HTTP,
// and one example of the crate at work as its executor. The tokens are made
// for this run alone and never printed.

import { createInboxMemory } from "../../../../packages/adapters/inbox-memory/src/index.ts";
import { createLeaseMemory } from "../../../../packages/adapters/lease-memory/src/index.ts";
import { createLogStoreMemory } from "../../../../packages/adapters/log-store-memory/src/index.ts";
import {
  createHubClient,
  type HubClient,
} from "../../../../packages/client/src/index.ts";
import {
  createHub,
  type ExecutorToken,
  type Hub,
} from "../../../../packages/hub/src/index.ts";
import {
  parseEvent,
  runState,
  validateTransition,
  type Event,
} from "../../../../packages/protocol/src/index.ts";

export const executorId = "rust-worker";

// Builds an example of the crate, and says where it is: that depends on the
// target, so cargo is asked.
function built(example: string): string {
  const core = new URL("../..", import.meta.url).pathname;
  const build = Bun.spawnSync(
    [
      "cargo",
      "build",
      "-q",
      "--package=corbits-core",
      `--example=${example}`,
      "--message-format=json",
    ],
    { cwd: core, stderr: "inherit" },
  );
  if (build.exitCode !== 0) throw new Error(`${example} did not build`);
  const binary = build.stdout
    .toString()
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map(
      (line) =>
        JSON.parse(line) as {
          target?: { name: string };
          executable?: string | null;
        },
    )
    .find(
      ({ target, executable }) => target?.name === example && executable,
    )?.executable;
  if (!binary) throw new Error(`cargo named no ${example} it built`);
  return binary;
}

// 256 random bits, in the b64token charset.
const token = (): string =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

export interface AtWork {
  readonly client: HubClient;
  // Writes the worker a line on its stdin, and reads the one it answers.
  tell(line: string): Promise<unknown>;
  // Stops the worker as ctrl-c does, and says how it exited.
  stop(): Promise<number>;
}

type Reach = Pick<ExecutorToken, "serves" | "spawns">;

function hubOf(operator: string, executor: string, reach: Reach): Hub {
  return createHub({
    ports: {
      logStore: createLogStoreMemory(),
      lease: createLeaseMemory(),
      inbox: createInboxMemory(),
    },
    tokens: {
      operator: [{ id: "tester", token: operator }],
      executor: [{ id: executorId, token: executor, ...reach }],
    },
    onError: (error, runId) => console.error(`hub: run ${runId}:`, error),
  });
}

// The lines of a stream, one each time it is called.
function lines(stream: ReadableStream<Uint8Array>): () => Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let read = "";
  const next = async (): Promise<string> => {
    const end = read.indexOf("\n");
    if (end >= 0) {
      const line = read.slice(0, end);
      read = read.slice(end + 1);
      return line;
    }
    const { value, done } = await reader.read();
    if (done) throw new Error("the worker is gone");
    read += decoder.decode(value, { stream: true });
    return next();
  };
  return next;
}

// Runs `work` while the example executes the hub's runs of the directors it
// may serve and spawn.
export async function withWorker(
  example: string,
  reach: Reach,
  work: (at: AtWork) => Promise<void>,
): Promise<void> {
  const binary = built(example);
  const [operatorToken, executorToken] = [token(), token()];
  await using hub = hubOf(operatorToken, executorToken, reach);
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => hub.fetch(request),
  });
  const endpoint = `http://127.0.0.1:${server.port}`;
  const worker = Bun.spawn([binary, endpoint], {
    env: { ...process.env, HUB_TOKEN: executorToken },
    stdin: "pipe",
    stderr: "inherit",
  });
  const answer = lines(worker.stdout);
  try {
    await work({
      client: createHubClient({ endpoint, token: operatorToken }),
      tell: async (line) => {
        worker.stdin.write(`${line}\n`);
        await worker.stdin.flush();
        return JSON.parse(await answer()) as unknown;
      },
      stop: () => {
        worker.kill("SIGINT");
        return worker.exited;
      },
    });
  } finally {
    worker.kill();
    await worker.exited;
    await server.stop(true);
  }
}

// What the reference finds wrong with a log that this worker wrote, and the
// status its events fold to.
export function judged(events: readonly Event[]): {
  readonly status: string;
  readonly problems: string[];
} {
  const { init, reduce } = runState;
  let state = init();
  const problems: string[] = [];
  for (const raw of events) {
    const parsed = parseEvent(JSON.parse(JSON.stringify(raw)));
    if (!parsed.ok) {
      problems.push(`seq ${raw.seq}: ${parsed.issues.join("; ")}`);
      break;
    }
    const valid = validateTransition(state, parsed.value);
    if (!valid.ok) {
      const { code, message } = valid.error;
      problems.push(`seq ${raw.seq}: ${code}: ${message}`);
      break;
    }
    state = reduce(state, parsed.value);
  }
  return { status: state.status.status, problems };
}
