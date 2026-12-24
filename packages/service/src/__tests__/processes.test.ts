// A hub and two workers, each a process of its own: one worker is killed in a step, and the other goes on.
import { expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "../index.ts";
import { claim } from "./programs/claims.ts";

type Program = Bun.Subprocess<"ignore", "pipe", "inherit">;
const spawn = (file: string, env: Record<string, string>): Program =>
  Bun.spawn([process.execPath, join(import.meta.dir, "programs", file)], {
    env: { ...process.env, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  });

test("a killed worker's run goes on in the other, asks its person, and is erased", async () => {
  const dir = await mkdtemp(join(tmpdir(), "claims-"));
  const hub = spawn("hub.ts", { DB: join(dir, "claims.db") });
  const { value } = await hub.stdout.getReader().read();
  const HUB = new TextDecoder().decode(value).trim();
  const first = spawn("worker.ts", { HUB, TOKEN: "a-secret" });
  const app = connect({ hub: HUB, token: "front-secret" });
  const letter = "My roof leaks";
  const run = await app.start(
    claim,
    { person: "ada", amount: 9000, letter },
    { labels: { person: "ada" } },
  );
  for await (const e of run.events()) {
    if (e.kind === "step.started" && e.data.stepId === "score") break;
  }
  first.kill("SIGKILL");
  const second = spawn("worker.ts", { HUB, TOKEN: "b-secret" });
  const gate = await run.gate("adjuster");
  expect(gate.request).toMatchObject({ person: "ada", summary: "A claim." });
  await gate.approve();
  expect(await run.output()).toEqual({ paid: 9000 });
  const { erased } = await app.operator.eraseRuns({
    labels: { person: "ada" },
  });
  expect(erased.length).toBeGreaterThan(0);
  second.kill("SIGTERM");
  hub.kill("SIGTERM");
  expect(await Promise.all([second.exited, hub.exited])).toEqual([0, 0]);
  const files = await Promise.all(
    (await readdir(dir)).map((name) => readFile(join(dir, name), "latin1")),
  );
  expect(files.some((text) => text.includes(letter))).toBe(false);
  await rm(dir, { recursive: true });
}, 30_000);
