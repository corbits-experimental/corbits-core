import { expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sidecarChildSource } from "@corbits-experimental/core-adapter-kit";
import {
  context,
  isolationCases,
  isolationReaderTool,
  live,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createIsolationDocker, type IsolationDockerOptions } from "./index.ts";

async function docker(
  ...args: string[]
): Promise<{ ok: boolean; out: string }> {
  const proc = Bun.spawn(["docker", ...args], {
    stdout: "pipe",
    stderr: "ignore",
  });
  const out = await new Response(proc.stdout).text();
  return { ok: (await proc.exited) === 0, out: out.trim() };
}

const enabled = process.env["DOCKER_TEST"] === "1" && (await docker("info")).ok;

// Containers this adapter started, by the name prefix it gives them.
const running = async (): Promise<string[]> =>
  (await docker("ps", "-q", "--filter", "name=intx-sidecar-")).out
    .split("\n")
    .filter((id) => id !== "");

// A sidecar that says hello and dies as the first message reaches it.
const DYING = `console.log(JSON.stringify({ type: "hello", publicKey: "k" })); process.stdin.on("data", () => process.exit(1));`;

async function started(
  isolation: ReturnType<typeof createIsolationDocker>,
): Promise<{ sidecarId: never; publicKey: string }> {
  const result = await isolation.start({ spec: {} }, context(), live());
  if (!result.ok) throw new Error(result.error.message);
  return result.output as { sidecarId: never; publicKey: string };
}

if (enabled) {
  const image = `oven/bun:${Bun.version}`;
  await docker("pull", "-q", image);

  // The reader is a sidecar command of the test's own, run from this
  // checkout mounted at its own path, so its imports resolve as they do here.
  const root = resolve(import.meta.dir, "../../../..");
  const reader = join(import.meta.dir, "__tests__", "fake-reader-server.ts");

  conformance(
    "isolation-docker [adapter.isolation.launcher][adapter.sidecar.run]",
    () => {
      const port = createIsolationDocker({ mounts: [`${root}:${root}:ro`] });
      return Promise.resolve({
        port,
        dispose: async () => {
          await port[Symbol.asyncDispose]();
        },
      });
    },
    isolationCases,
    {
      spec: { command: ["bun", reader] },
      reader: isolationReaderTool.name,
      dying: { command: ["bun", "-e", DYING] },
    },
  );

  test("stop removes the container [adapter.isolation.docker.run]", async () => {
    const isolation = createIsolationDocker();
    const { sidecarId } = await started(isolation);
    expect(await running()).toHaveLength(1);
    expect((await isolation.stop({ sidecarId }, context(), live())).ok).toBe(
      true,
    );
    expect(await running()).toEqual([]);
  }, 60_000);

  test("the workdir, image and env options reach the container [sidecar.spec.options]", async () => {
    const isolation = createIsolationDocker({ image, workdir: "/tmp" });
    const report = `console.log(JSON.stringify({ type: "hello", publicKey: process.cwd() + ":" + process.env.GREETING }))`;
    const result = await isolation.start(
      { spec: { command: ["bun", "-e", report], env: { GREETING: "hi" } } },
      context(),
      live(),
    );
    expect(result.ok && result.output.publicKey).toBe("/tmp:hi");
    await isolation[Symbol.asyncDispose]();
  }, 60_000);
} else {
  test.skip("isolation-docker needs DOCKER_TEST=1 and a reachable docker daemon", () => {});
}

// The arguments the adapter gives the docker CLI to run a sidecar: a CLI of
// the test's own writes them down and says hello, so no daemon is needed.
async function runArguments(
  options: IsolationDockerOptions,
  spec: { image?: string; env?: Record<string, string> },
): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "isolation-docker-"));
  const cli = join(dir, "docker");
  const hello = JSON.stringify({ type: "hello", publicKey: "k" });
  const script = `#!/bin/sh\n[ "$1" = run ] || exit 0\nprintf '%s\\n' "$@" > "$0.args"\necho '${hello}'\ncat > /dev/null\n`;
  await writeFile(cli, script);
  await chmod(cli, 0o755);
  const isolation = createIsolationDocker({ ...options, docker: cli });
  const result = await isolation.start({ spec }, context(), live());
  expect(result.ok).toBe(true);
  await isolation[Symbol.asyncDispose]();
  const args = (await readFile(`${cli}.args`, "utf8")).trimEnd();
  await rm(dir, { recursive: true });
  const source = `\n${sidecarChildSource().trimEnd()}`;
  expect(args.endsWith(source)).toBe(true);
  return args.slice(0, -source.length).split("\n");
}

test("isolation-docker runs a sidecar with `docker run -i --rm`, the control channel on the CLI's stdio, on `--network=none` and the image `oven/bun:<this Bun>`, the reference sidecar under `bun -e`; an env value reaches the container by name only (`-e KEY`), and nothing of the adapter's own environment is named [adapter.isolation.docker.run][adapter.isolation.docker.image][adapter.isolation.docker.network][adapter.isolation.docker.env-by-name][adapter.isolation.env.not-inherited]", async () => {
  const args = await runArguments({}, { env: { GREETING: "hi-value" } });
  const name = expect.stringMatching(/^--name=intx-sidecar-/u) as string;
  const run = ["run", "-i", "--rm", name, "--network=none", "-e", "GREETING"];
  expect(args).toEqual([...run, `oven/bun:${Bun.version}`, "bun", "-e"]);
});

test("the `network` and `image` options of isolation-docker replace `none` and the default image, and a spec `image` overrides the option's [adapter.isolation.docker.network][adapter.isolation.docker.image]", async () => {
  const options = { network: "bridge", image: "option:1" };
  const optioned = await runArguments(options, {});
  expect(optioned.slice(4)).toEqual([
    "--network=bridge",
    "option:1",
    "bun",
    "-e",
  ]);
  const specced = await runArguments(options, { image: "spec:2" });
  expect(specced.slice(4)).toEqual(["--network=bridge", "spec:2", "bun", "-e"]);
});
