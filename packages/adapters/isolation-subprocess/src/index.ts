import {
  createIsolationFromLauncher,
  sidecarChildSource,
  type SidecarProcess,
} from "@corbits-experimental/core-adapter-kit";
import type { Isolation } from "@corbits-experimental/core-protocol";

export interface IsolationSubprocessOptions {
  spawn?: typeof Bun.spawn;
  // Where every sidecar runs; defaults to this process's directory.
  workdir?: string;
  // The base environment of every sidecar, under the spec's own `env`. The
  // adapter's own environment is not inherited: it may hold secrets.
  env?: Record<string, string>;
  helloTimeoutMs?: number;
  stopGraceMs?: number;
}

// A sidecar process on this machine. A spec's `command` is the sidecar,
// speaking the sidecar wire on its stdin and stdout (the kit's `runSidecar`
// with tools of its own); without one, the kit's reference sidecar runs
// under this Bun.
export function createIsolationSubprocess(
  options: IsolationSubprocessOptions = {},
): Isolation & AsyncDisposable {
  const spawn = options.spawn ?? Bun.spawn;
  const baseEnv = options.env ?? { PATH: process.env["PATH"] ?? "" };
  const { workdir } = options;

  return createIsolationFromLauncher({
    launch: (spec): SidecarProcess => {
      const proc = spawn(
        spec.command ?? [process.execPath, "-e", sidecarChildSource()],
        {
          env: { ...baseEnv, ...spec.env },
          ...(workdir === undefined ? {} : { cwd: workdir }),
          stdin: "pipe",
          stdout: "pipe",
          stderr: "inherit",
        },
      );
      return {
        stdin: proc.stdin,
        stdout: proc.stdout,
        exited: proc.exited,
        terminate: async () => {
          proc.kill("SIGKILL");
          await proc.exited;
        },
      };
    },
    helloTimeoutMs: options.helloTimeoutMs ?? 10_000,
    stopGraceMs: options.stopGraceMs ?? 1000,
  });
}
