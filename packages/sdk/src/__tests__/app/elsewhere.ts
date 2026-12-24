import {
  allowAll,
  createAccessStatic,
} from "@corbits-experimental/core-adapter-access-static";
import { directorTools } from "@corbits-experimental/core-adapter-kit";
import { createExecutor } from "@corbits-experimental/core-executor";
import {
  directorRegistry,
  readState,
  runReport,
  startRequest,
  startRequested,
  type Director,
  type ExecutorOptions,
  type Inference,
  type RunReport,
} from "@corbits-experimental/core-protocol";
import { memory } from "../../index.ts";

/** One cycle of a run at a node that knows nothing of this package: whoever builds one of the executor and the kit has no more. */
export async function elsewhere(
  director: Director,
  input: unknown = {},
  inference?: Inference,
): Promise<RunReport> {
  const node: ExecutorOptions & { ports: ReturnType<typeof memory> } = {
    executorId: "elsewhere",
    directors: directorRegistry([director]),
    ports: {
      ...memory(),
      tools: directorTools([director]).port,
      access: createAccessStatic({ rules: [allowAll] }),
      ...(inference ? { inference } : {}),
    },
  };
  const asked = startRequest(director.ref, { input });
  const started = await startRequested(node, asked);
  if (!started.ok) throw new Error(started.error.message);
  const { runId } = started;
  await createExecutor(node).run(runId);
  return runReport(await readState(node.ports.logStore, { runId }));
}
