import type { Subprocess } from "bun";

export interface ProcessOptions {
  cwd: string;
  env: Record<string, string | undefined>;
  timeoutMs: number;
  maxOutputBytes: number;
  signal: AbortSignal;
}

export interface ProcessOutcome {
  // stdout and stderr interleaved in arrival order, cut at maxOutputBytes.
  output: string;
  exitCode: number;
  truncated: boolean;
}

// Why a process was killed before it finished.
export class ProcessStopped extends Error {
  constructor(
    readonly reason: "timeout" | "aborted",
    timeoutMs: number,
  ) {
    super(
      reason === "timeout"
        ? `command timed out after ${String(timeoutMs)}ms`
        : "command aborted",
    );
    this.name = "ProcessStopped";
  }
}

type Piped = Subprocess<"ignore", "pipe", "pipe">;

function collector(maxBytes: number): {
  drain(stream: ReadableStream<Uint8Array>): Promise<void>;
  result(): { output: string; truncated: boolean };
} {
  const chunks: Uint8Array[] = [];
  let kept = 0;
  let truncated = false;
  return {
    // Keeps reading past the limit so the child never blocks on a full pipe.
    async drain(stream) {
      for await (const chunk of stream) {
        const room = maxBytes - kept;
        if (chunk.byteLength > room) truncated = true;
        if (room <= 0) continue;
        const part = chunk.subarray(0, room);
        chunks.push(part);
        kept += part.byteLength;
      }
    },
    result: () => ({
      output: new TextDecoder().decode(Buffer.concat(chunks)),
      truncated,
    }),
  };
}

// Settles with the reason once the timeout passes or the signal aborts,
// having killed the child's whole process group. The timer outlives the
// shell's own exit on purpose: a backgrounded grandchild can hold the pipes
// open, and only the group kill frees them.
function watchdog(
  child: Piped,
  options: ProcessOptions,
): { stopped: Promise<ProcessStopped>; dispose(): void } {
  const { promise: stopped, resolve: onStop } =
    Promise.withResolvers<ProcessStopped>();
  const kill = (reason: "timeout" | "aborted"): void => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Already gone: the group exited between the check and the kill.
    }
    onStop(new ProcessStopped(reason, options.timeoutMs));
  };
  const timer = setTimeout(() => {
    kill("timeout");
  }, options.timeoutMs);
  const onAbort = (): void => {
    kill("aborted");
  };
  options.signal.addEventListener("abort", onAbort, { once: true });
  return {
    stopped,
    dispose() {
      clearTimeout(timer);
      options.signal.removeEventListener("abort", onAbort);
    },
  };
}

// Runs `argv` in its own process group so a timeout or abort kills the whole
// tree, not just the shell.
export async function runProcess(
  argv: readonly string[],
  options: ProcessOptions,
): Promise<ProcessOutcome> {
  if (options.signal.aborted) throw new ProcessStopped("aborted", 0);
  const child: Piped = Bun.spawn([...argv], {
    cwd: options.cwd,
    env: options.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
  });
  const output = collector(options.maxOutputBytes);
  const guard = watchdog(child, options);
  const finished = Promise.all([
    output.drain(child.stdout),
    output.drain(child.stderr),
    child.exited,
  ]);
  try {
    const first = await Promise.race([finished, guard.stopped]);
    if (first instanceof ProcessStopped) throw first;
    return { ...output.result(), exitCode: first[2] };
  } finally {
    guard.dispose();
  }
}

export function formatOutcome(outcome: ProcessOutcome): string {
  const note = outcome.truncated ? "\n[output truncated]" : "";
  const body = `${outcome.output}${note}`;
  return outcome.exitCode === 0
    ? body
    : `exit code ${String(outcome.exitCode)}\n${body}`;
}
