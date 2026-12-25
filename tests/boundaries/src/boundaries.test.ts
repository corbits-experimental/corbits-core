import { afterEach, describe, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const repo = join(import.meta.dir, "..", "..", "..");
const depcruise = join(repo, "node_modules", ".bin", "depcruise");
const config = join(repo, ".dependency-cruiser.cjs");

const workspaces: string[] = [];

afterEach(() => {
  for (const dir of workspaces.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A directory with a package.json is a package; one without (such as
// packages/adapters/) is a layer that holds packages. Stray files such as
// Finder's .DS_Store are skipped.
function linkPackages(root: string, dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(dir, entry.name);
    if (!existsSync(join(path, "package.json"))) {
      linkPackages(root, path);
      continue;
    }
    const manifest = JSON.parse(
      readFileSync(join(path, "package.json"), "utf8"),
    ) as { name: string };
    symlinkSync(path, join(root, "node_modules", manifest.name));
  }
}

// A copy of the real packages/ tree, linked the way `bun install` links
// workspace packages, so each test cruises the scaffold plus one change.
function copyWorkspace(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "intx-boundaries-"));
  workspaces.push(dir);
  // Package node_modules hold relative links into the root node_modules/.bun
  // store, so they are copied as links and the store is linked back to the
  // real one; third-party imports then resolve as they do in the repository.
  cpSync(join(repo, "packages"), join(dir, "packages"), {
    recursive: true,
    verbatimSymlinks: true,
    filter: (source) => !/(^|\/)\.tsbuild$/u.test(source),
  });
  mkdirSync(join(dir, "node_modules"));
  symlinkSync(
    join(repo, "node_modules", ".bun"),
    join(dir, "node_modules", ".bun"),
  );
  for (const name of ["package.json", "tsconfig.json", "tsconfig.base.json"]) {
    cpSync(join(repo, name), join(dir, name));
  }
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  mkdirSync(join(dir, "node_modules", "@corbits-experimental"), {
    recursive: true,
  });
  linkPackages(dir, join(dir, "packages"));
  return dir;
}

interface Violation {
  rule: { name: string };
}

// With the JSON reporter depcruise exits 0 whatever it found and reports the
// violations in the summary, so any other exit, or no report, is a crash
// whose stderr says why; never an empty list of violations.
function violations(dir: string): string[] {
  const roots = ["packages", "examples"].filter((root) =>
    existsSync(join(dir, root)),
  );
  const result = Bun.spawnSync(
    [depcruise, ...roots, "--config", config, "--output-type", "json"],
    { cwd: dir, stderr: "pipe" },
  );
  const stdout = result.stdout.toString();
  if (result.exitCode !== 0 || stdout.trim() === "") {
    const why = result.stderr.toString();
    throw new Error(`depcruise exited ${String(result.exitCode)}: ${why}`);
  }
  const report = JSON.parse(stdout) as {
    summary: { violations: Violation[] };
  };
  return report.summary.violations.map((v) => v.rule.name);
}

const executorIndex = "packages/executor/src/index.ts";

// A workspace adapter with one source file.
function adapter(name: string, source: string): Record<string, string> {
  return {
    [`packages/adapters/${name}/package.json`]: `{ "name": "@corbits-experimental/core-adapter-${name}", "exports": { ".": "./src/index.ts" } }\n`,
    [`packages/adapters/${name}/src/index.ts`]: source,
  };
}

describe("dependency-cruiser", () => {
  test("the clean scaffold has no violations", () => {
    expect(violations(copyWorkspace({}))).toEqual([]);
  });

  test("a deep import into another package's src fails", () => {
    const dir = copyWorkspace({
      [executorIndex]: `import { PROTOCOL_VERSION } from "@corbits-experimental/core-protocol/src/internal/version.ts";\nexport const version = PROTOCOL_VERSION;\n`,
    });
    expect(violations(dir)).toContain("no-deep-imports");
  });

  test("protocol importing another workspace package fails", () => {
    const dir = copyWorkspace({
      "packages/protocol/src/index.ts": `import { createExecutor } from "@corbits-experimental/core-executor";\nexport { PROTOCOL_VERSION } from "./internal/version.ts";\nexport const executor = createExecutor;\n`,
    });
    expect(violations(dir)).toContain("protocol-imports-nothing");
  });

  test("a package other than protocol importing a sibling fails: @corbits-experimental/core-executor importing a workspace package other than @corbits-experimental/core-protocol [executor.imports]", () => {
    const dir = copyWorkspace({
      "packages/sdk/package.json": `{ "name": "@corbits-experimental/core", "exports": { ".": "./src/index.ts" } }\n`,
      "packages/sdk/src/index.ts": `export const sdk = "sdk";\n`,
      [executorIndex]: `import { sdk } from "@corbits-experimental/core";\nexport const name = sdk;\n`,
    });
    expect(violations(dir)).toContain("only-protocol");
  });

  test("a relative import across a package boundary fails", () => {
    const dir = copyWorkspace({
      [executorIndex]: `import { PROTOCOL_VERSION } from "../../protocol/src/index.ts";\nexport const version = PROTOCOL_VERSION;\n`,
    });
    expect(violations(dir)).toContain("no-relative-cross-package");
  });

  test("a circular import fails", () => {
    const dir = copyWorkspace({
      [executorIndex]: `export { a } from "./a.ts";\n`,
      "packages/executor/src/a.ts": `import { b } from "./b.ts";\nexport const a = (): number => b();\n`,
      "packages/executor/src/b.ts": `import { a } from "./a.ts";\nexport const b = (): number => a();\n`,
    });
    expect(violations(dir)).toContain("no-circular");
  });
});

describe("dependency-cruiser: dead code", () => {
  test("a module no entry point reaches fails", () => {
    const dir = copyWorkspace({
      "packages/executor/src/internal/dead.ts": `export const dead = 1;\n`,
    });
    expect(violations(dir)).toEqual(["reachable-from-an-entry"]);
  });
});

describe("dependency-cruiser: the adapter kit", () => {
  test("an adapter importing another adapter fails [adapter.package]", () => {
    const dir = copyWorkspace({
      ...adapter("first", `export const first = 1;\n`),
      ...adapter(
        "second",
        `import { first } from "@corbits-experimental/core-adapter-first";\nexport const second = first;\n`,
      ),
    });
    expect(violations(dir)).toContain("only-protocol-or-kit");
  });

  test("an adapter importing the adapter kit passes [adapter.package]", () => {
    const dir = copyWorkspace(
      adapter(
        "kit-user",
        `import { KIT_VERSION } from "@corbits-experimental/core-adapter-kit";\nexport const version = KIT_VERSION;\n`,
      ),
    );
    expect(violations(dir)).toEqual([]);
  });

  test("the adapter kit imports @corbits-experimental/core-protocol and nothing else from the workspace: its importing the executor fails [proto.kit.imports-protocol]", () => {
    const dir = copyWorkspace({
      "packages/adapter-kit/src/index.ts": `import { createExecutor } from "@corbits-experimental/core-executor";\nexport const executor = createExecutor;\n`,
    });
    expect(violations(dir)).toContain("only-protocol");
  });

  test("the hub client importing the hub fails", () => {
    const dir = copyWorkspace({
      "packages/client/src/index.ts": `import { createHub } from "@corbits-experimental/core-hub";\nexport const hub = createHub;\n`,
    });
    expect(violations(dir)).toContain("only-protocol");
  });
});

describe("dependency-cruiser: the SDK", () => {
  const engineFile = "packages/sdk/src/internal/lower.ts";

  test("the SDK's engine imports `@corbits-experimental/core-protocol` and nothing else from the workspace: its importing the adapter kit fails [sdk.package.imports]", () => {
    const dir = copyWorkspace({
      [engineFile]: `import { KIT_VERSION } from "@corbits-experimental/core-adapter-kit";\nexport const version = KIT_VERSION;\n`,
    });
    expect(violations(dir)).toContain("engine-only-protocol");
  });

  test("the SDK's engine importing the layer above it fails", () => {
    const dir = copyWorkspace({
      [engineFile]: `import { ms } from "./app/json.ts";\nexport const wait = ms;\n`,
    });
    expect(violations(dir)).toContain("engine-only-protocol");
  });

  test.each([
    ["definition/ids", "../decision/draft", "engine-definition-below"],
    ["decision/times", "../agent/define", "engine-decision-over-definition"],
    ["workflow/address", "../agent/define", "engine-directors-apart"],
    ["app/json", "../decision/draft", "engine-by-its-doors"],
  ])("inside the SDK, %s importing %s fails", (from, to, rule) => {
    const file = `packages/sdk/src/internal/${from}.ts`;
    const dir = copyWorkspace({ [file]: `export * from "${to}.ts";\n` });
    expect(violations(dir)).toContain(rule);
  });
});

describe("dependency-cruiser: the composition layer", () => {
  test("a lower layer importing @corbits-experimental/core fails", () => {
    const dir = copyWorkspace({
      "packages/client/src/index.ts": `import { run } from "@corbits-experimental/core";\nexport const go = run;\n`,
    });
    expect(violations(dir)).toContain("only-protocol");
  });

  test("an adapter importing @corbits-experimental/core fails", () => {
    const dir = copyWorkspace(
      adapter(
        "core-user",
        `import { run } from "@corbits-experimental/core";\nexport const go = run;\n`,
      ),
    );
    expect(violations(dir)).toContain("only-protocol-or-kit");
  });

  test("@corbits-experimental/core importing the hub fails", () => {
    const dir = copyWorkspace({
      "packages/sdk/src/plan.ts": `import { createHub } from "@corbits-experimental/core-hub";\nexport const hub = createHub;\n`,
    });
    expect(violations(dir)).toContain("composition-over-executor-and-adapters");
  });

  test("@corbits-experimental/core importing @corbits-experimental/core-service fails", () => {
    const dir = copyWorkspace({
      "packages/sdk/src/plan.ts": `import { hub } from "@corbits-experimental/core-service";\nexport const serve = hub;\n`,
    });
    expect(violations(dir)).toContain("composition-over-executor-and-adapters");
  });
});

describe("dependency-cruiser: examples", () => {
  test("an example importing its own companion passes", () => {
    const dir = copyWorkspace({
      "examples/01-first/01-one.ts": `import { directors } from "./01-one.directors.ts";\nconsole.log(directors);\n`,
      "examples/01-first/01-one.directors.ts": `export const directors = 1;\n`,
    });
    expect(violations(dir)).toEqual([]);
  });

  test("an example importing another example fails", () => {
    const dir = copyWorkspace({
      "examples/01-first/01-one.ts": `export const one = 1;\n`,
      "examples/02-second/01-two.ts": `import { one } from "../01-first/01-one.ts";\nconsole.log(one);\n`,
    });
    expect(violations(dir)).toEqual(["examples-stand-alone"]);
  });

  // No file imports a `.steps.ts`, and tests/examples runs it by its path.
  test("an example's .steps.ts is a program of its own, not dead code", () => {
    const dir = copyWorkspace({
      "examples/01-first/01-one.ts": `console.log(1);\n`,
      "examples/01-first/01-one.steps.ts": `console.log("one");\n`,
    });
    expect(violations(dir)).toEqual([]);
  });

  test("a .steps.ts importing another example's fails", () => {
    const dir = copyWorkspace({
      "examples/01-first/01-one.steps.ts": `export const one = 1;\n`,
      "examples/01-first/02-two.steps.ts": `import { one } from "./01-one.steps.ts";\nconsole.log(one);\n`,
    });
    expect(violations(dir)).toEqual(["examples-stand-alone"]);
  });
});
