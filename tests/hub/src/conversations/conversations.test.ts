// The hub conversations (conformance hub/http-*.jsonl, stepped rows of
// port `hub`), played by the corpus's stepped runner against the TypeScript
// hub, in process and behind a localhost socket: every row passes on both.

import { expect, test } from "bun:test";
import {
  readManifest,
  runConversations,
} from "@corbits-experimental/core-protocol/conformance";
import { hubTestee } from "./hub-testee.ts";
import { typescriptHub } from "./target.ts";

const HUB_FILES = new Set(
  readManifest()
    .files.filter((file) => file.family === "stepped")
    .filter((file) => file.path.startsWith("hub/"))
    .map((file) => file.path),
);

const targets = [
  ["in process", typescriptHub(false)],
  ["over a localhost socket", typescriptHub(true)],
] as const;

const played = await Promise.all(
  targets.map(async ([how, target]) => ({
    how,
    lines: await runConversations(
      hubTestee(target, "typescript-hub"),
      HUB_FILES,
    ),
  })),
);

for (const { how, lines } of played) {
  test(`there are hub conversations to play (${how})`, () => {
    expect(lines.length).toBeGreaterThan(0);
  });
  for (const line of lines) {
    test(`${line.row} (${how})`, () => {
      expect(line).toMatchObject({ result: "pass" });
    });
  }
}
