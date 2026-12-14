// scripts/check-deps.ts on the repository, and on fixtures that each break
// one layering rule in package manifests or tsconfig references.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const repo = join(import.meta.dir, "..", "..", "..");
const checkDeps = join(repo, "scripts", "check-deps.ts");
const fixtures = join(import.meta.dir, "..", "fixtures");

function run(root: string): { exitCode: number; stderr: string } {
  const result = Bun.spawnSync(["bun", checkDeps, root], { stderr: "pipe" });
  return { exitCode: result.exitCode, stderr: result.stderr.toString() };
}

// What check-deps reports on a fixture it must fail.
function failing(fixture: string): string {
  const { exitCode, stderr } = run(join(fixtures, fixture));
  expect(exitCode).not.toBe(0);
  return stderr;
}

describe("check-deps", () => {
  test("the repository passes", () => {
    expect(run(repo).exitCode).toBe(0);
  });

  test("a workspace dependency outside the layer fails: @corbits-experimental/core-executor depending on a workspace package other than @corbits-experimental/core-protocol [executor.imports]", () => {
    const stderr = failing("forbidden-dep");
    expect(stderr).toContain(
      "packages/executor: workspace dependency @corbits-experimental/core is outside its layer",
    );
  });

  test("an exports key other than the public entry fails", () => {
    const stderr = failing("bad-export");
    expect(stderr).toContain(
      'packages/executor: exports key "./internal" is not allowed',
    );
  });

  test("adapters may depend on the kit; other packages and adapter-to-adapter may not", () => {
    const stderr = failing("kit-layer");
    expect(stderr).toContain(
      "packages/sdk: workspace dependency @corbits-experimental/core-adapter-kit is outside its layer",
    );
    expect(stderr).toContain(
      "packages/adapters/uses-adapter: workspace dependency @corbits-experimental/core-adapter-uses-kit is outside its layer",
    );
    expect(stderr).not.toContain("packages/adapters/uses-kit:");
  });

  test("a layered package listing @corbits-experimental/core-protocol outside dependencies fails [format.protocol-version.dependency]", () => {
    const stderr = failing("dev-protocol");
    expect(stderr).toContain(
      "packages/executor: @corbits-experimental/core-protocol must be under dependencies, not devDependencies",
    );
  });

  test("a tsconfig reference the manifest does not declare fails", () => {
    const stderr = failing("stray-reference");
    expect(stderr).toContain(
      "packages/executor: tsconfig references packages/sdk, which is not one of its workspace dependencies",
    );
  });
});

describe("check-deps: the composition layer", () => {
  test("@corbits-experimental/core-local and @corbits-experimental/core-worker may depend on the executor and adapters, nothing below may depend on them, and the hub client depends on the protocol alone [client.imports.protocol-alone]", () => {
    const stderr = failing("composition-layer");
    expect(stderr).toContain(
      "packages/hub: workspace dependency @corbits-experimental/core-local is outside its layer",
    );
    expect(stderr).toContain(
      "packages/local: workspace dependency @corbits-experimental/core is outside its layer",
    );
    expect(stderr).toContain(
      "packages/worker: workspace dependency @corbits-experimental/core-local is outside its layer",
    );
    expect(stderr).toContain(
      "packages/client: workspace dependency @corbits-experimental/core-hub is outside its layer",
    );
    expect(stderr).not.toContain(
      "@corbits-experimental/core-executor is outside",
    );
    expect(stderr).not.toContain(
      "@corbits-experimental/core-adapter-memory is outside",
    );
  });
});
