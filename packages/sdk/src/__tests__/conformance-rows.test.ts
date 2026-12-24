import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import {
  readManifest,
  runRows,
} from "@corbits-experimental/core-protocol/conformance";
import { sdkTestee } from "../internal/conformance/subjects.ts";

// The SDK against every row of the corpus that needs it (manifest.json
// files that require "sdk"), run as any other implementation's testee is:
// by the manifest, through the one matching rule, a line of the report each.

const files = readManifest().files.filter((file) =>
  file.requires?.some((need) => need === "sdk" || need === "durable"),
);
const lines = await runRows(sdkTestee, new Set(files.map((f) => f.path)));

for (const line of lines) {
  test(line.row, () => {
    expect(line.reason ?? line.result).toBe("pass");
  });
}

const ROOT = new URL("../../../../", import.meta.url);

test("every committed fixture a row names is the one its manifest entry pins by hash", () => {
  const pinned = files.flatMap((file) => file.fixtures ?? []);
  const changed = pinned.filter(
    ({ path, sha256 }) =>
      createHash("sha256")
        .update(readFileSync(new URL(path, ROOT)))
        .digest("hex") !== sha256,
  );
  expect(changed).toEqual([]);
});

test("every example library under examples/rust is pinned for the fuel rows, so each has calls to check its meter by [sdk.wasm.fuel.same]", () => {
  const crates = readdirSync(new URL("examples/rust/", ROOT)).toSorted();
  const fuel = files.find((file) => file.path === "wasm/fuel.jsonl");
  const pinned = new Set((fuel?.fixtures ?? []).map(({ path }) => path));
  const unpinned = crates.filter(
    (crate) => !pinned.has(`examples/rust/${crate}/${crate}.wasm`),
  );
  expect(unpinned).toEqual([]);
});
