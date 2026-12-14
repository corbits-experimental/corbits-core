import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Clock, type NewInput } from "@corbits-experimental/core-protocol";
import {
  inboxCases,
  inboxClockCases,
  inboxNodeCases,
  inboxSharedCases,
  live,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createInboxFs } from "./index.ts";

const root = await mkdtemp(join(tmpdir(), "inbox-fs-"));
afterAll(() => rm(root, { recursive: true, force: true }));

let dirs = 0;
const freshDir = (): string => {
  dirs += 1;
  return join(root, String(dirs));
};

conformance(
  "inbox-fs",
  () => {
    const dir = freshDir();
    return Promise.resolve({
      port: createInboxFs({ dir }),
      another: () => Promise.resolve(createInboxFs({ dir })),
    });
  },
  [...inboxCases, ...inboxNodeCases, ...inboxSharedCases],
);

const runId = "run";
const input = (inputId: string): NewInput => ({
  kind: "input.cancel",
  data: { inputId, reason: "test", origin: "operator" },
});

// An input id need not be a file name: "a/b" is kept and acked as one.
test("a file beside the run directories is not taken for a run; an ack deletes the input's file [adapter.store.backing]", async () => {
  const dir = freshDir();
  const inbox = createInboxFs({ dir });
  await inbox.push({ runId, input: input("a/b") }, live());
  await writeFile(join(dir, "README"), "");
  const listed = await inbox.waiting({ limit: 5 }, live());
  expect(listed.map((run) => run.runId)).toEqual([runId]);
  expect(await inbox.pull({ runId, max: 5 }, live())).toEqual([input("a/b")]);
  await inbox.ack({ runId, inputIds: ["a/b"] }, live());
  expect(await readdir(join(dir, runId, "inbox"))).toEqual([]);
});

// When a delayed input falls due, by the clock the inbox is given.
conformance(
  "inbox-fs at a clock",
  () =>
    Promise.resolve({
      port: (clock: Clock) => createInboxFs({ dir: freshDir(), clock }),
    }),
  inboxClockCases,
);
