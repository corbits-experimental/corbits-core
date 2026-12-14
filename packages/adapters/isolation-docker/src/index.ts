import {
  createIsolationFromLauncher,
  sidecarChildSource,
  type SidecarProcess,
} from "@corbits-experimental/core-adapter-kit";
import type {
  Isolation,
  SidecarSpec,
} from "@corbits-experimental/core-protocol";

export interface IsolationDockerOptions {
  // The image a spec without its own runs. A spec without `command` runs the
  // kit's reference sidecar with `bun -e`, so this image needs bun; the
  // default is the oven/bun image of the Bun running this adapter.
  image?: string;
  docker?: string;
  // "none" unless set: a sidecar needs no network to hold material.
  network?: string;
  // `docker run -v` values.
  mounts?: string[];
  // `docker run --cpus`, `--memory` (in MiB) and `-w`, for every sidecar.
  cpus?: number;
  memoryMb?: number;
  workdir?: string;
}

// Env values reach the container by name only (`-e KEY`, value in the CLI's
// environment), so they never appear in a process listing.
function runArgs(
  options: IsolationDockerOptions,
  name: string,
  spec: SidecarSpec,
): string[] {
  const { cpus, memoryMb, workdir } = options;
  return [
    "run",
    "-i",
    "--rm",
    `--name=${name}`,
    `--network=${options.network ?? "none"}`,
    ...(options.mounts ?? []).flatMap((mount) => ["-v", mount]),
    ...Object.keys(spec.env ?? {}).flatMap((key) => ["-e", key]),
    ...(workdir === undefined ? [] : ["-w", workdir]),
    ...(cpus === undefined ? [] : [`--cpus=${String(cpus)}`]),
    ...(memoryMb === undefined ? [] : [`--memory=${String(memoryMb)}m`]),
    spec.image ?? options.image ?? `oven/bun:${Bun.version}`,
    ...(spec.command ?? ["bun", "-e", sidecarChildSource()]),
  ];
}

// A sidecar in a container, its control channel on `docker run -i`'s stdio.
export function createIsolationDocker(
  options: IsolationDockerOptions = {},
): Isolation & AsyncDisposable {
  const docker = options.docker ?? "docker";

  return createIsolationFromLauncher({
    launch: (spec): SidecarProcess => {
      const name = `intx-sidecar-${crypto.randomUUID()}`;
      const proc = Bun.spawn([docker, ...runArgs(options, name, spec)], {
        env: { ...process.env, ...spec.env },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "inherit",
      });
      return {
        stdin: proc.stdin,
        stdout: proc.stdout,
        exited: proc.exited,
        // The CLI is only a pipe to the container: killing it leaves the
        // container running, so the container is stopped by name first.
        terminate: async () => {
          await Bun.spawn([docker, "stop", "--time=1", name], {
            stdio: ["ignore", "ignore", "ignore"],
          }).exited;
          proc.kill();
          await proc.exited;
        },
      };
    },
    // An image may have to be pulled before the sidecar says hello.
    helloTimeoutMs: 30_000,
    stopGraceMs: 2000,
  });
}
