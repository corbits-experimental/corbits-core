// Enforces the AGENTS.md layering on package manifests, so a forbidden
// dependency fails even before any code imports it. .dependency-cruiser.cjs
// enforces the same rules on imports. devDependencies are held to the layer
// too: a test that needs two layers lives in tests/*.
// Usage: bun scripts/check-deps.ts [workspace-root]

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

interface Manifest {
  name?: string;
  workspaces?: string[] | { packages?: string[] };
  exports?: unknown;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  [field: string]: unknown;
}

interface WorkspacePackage {
  dir: string;
  manifest: Manifest;
}

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
] as const;
const FORBIDDEN_FIELDS = ["main", "module", "types"];
const UI_PACKAGES = new Set(["react", "react-dom"]);
const PROTOCOL = "@corbits-experimental/core-protocol";
const KIT = "@corbits-experimental/core-adapter-kit";
// The sanctioned subpath exports: the port conformance cases and golden logs,
// and their bun:test binders, which adapters import in their tests.
const SANCTIONED_EXPORTS: Record<string, string[]> = {
  "packages/protocol": [".", "./conformance", "./conformance/bun"],
  "packages/sdk": [
    ".",
    "./testing",
    "./sqlite",
    "./stored",
    "./plan",
    "./node",
    "./lint",
  ],
  "packages/service": ["."],
};

// The RFC site renders the protocol's documentation with React. It is not
// code of the protocol, so the layering and no-UI rules do not apply to it.
const DOCS_SITE = "rfc";

function checkDeps(root: string): string[] {
  const rootManifest = readManifest(join(root, "package.json"));
  const packages = findPackages(root, rootManifest);
  const dirByName = new Map(
    packages.flatMap(({ dir, manifest }) =>
      manifest.name ? [[manifest.name, dir] as const] : [],
    ),
  );
  const problems = [...dependencySpecs(rootManifest).keys()]
    .filter((name) => UI_PACKAGES.has(name))
    .map((name) => `package.json: depends on ${name}; this repo has no UI`);
  // tsc -b builds only what the root tsconfig references.
  const built = readReferences(root, ".");
  for (const pkg of packages) {
    problems.push(...checkPackage(root, pkg, dirByName));
    if (built !== null && !built.has(pkg.dir)) {
      problems.push(`tsconfig.json: missing a reference to ${pkg.dir}`);
    }
  }
  problems.push(...findTsx(root, packages));
  return problems;
}

function checkPackage(
  root: string,
  pkg: WorkspacePackage,
  dirByName: Map<string, string>,
): string[] {
  const { dir, manifest } = pkg;
  const problems = checkExports(pkg);
  for (const field of FORBIDDEN_FIELDS) {
    if (field in manifest) {
      problems.push(`${dir}: "${field}" is not allowed; use exports`);
    }
  }
  const layer = layerOf(dir);
  const workspaceDeps: string[] = [];
  for (const [name, spec] of dependencySpecs(manifest)) {
    if (UI_PACKAGES.has(name)) {
      problems.push(`${dir}: depends on ${name}; this repo has no UI`);
    }
    const isWorkspace = spec.startsWith("workspace:") || dirByName.has(name);
    if (isWorkspace) workspaceDeps.push(name);
    if (isWorkspace && layer && !layer.allows(dirByName.get(name) ?? name)) {
      problems.push(
        `${dir}: workspace dependency ${name} is outside its layer (allowed: ${layer.allowed})`,
      );
    }
  }
  problems.push(
    ...checkDependencyField(dir, manifest),
    ...checkReferences(root, dir, workspaceDeps, dirByName),
  );
  return problems;
}

function readManifest(path: string): Manifest {
  return JSON.parse(readFileSync(path, "utf8")) as Manifest;
}

function workspaceGlobs(root: Manifest): string[] {
  const { workspaces } = root;
  if (Array.isArray(workspaces)) return workspaces;
  return workspaces?.packages ?? [];
}

function findPackages(
  root: string,
  rootManifest: Manifest,
): WorkspacePackage[] {
  const packages: WorkspacePackage[] = [];
  for (const pattern of workspaceGlobs(rootManifest)) {
    const glob = new Bun.Glob(`${pattern}/package.json`);
    for (const path of glob.scanSync({ cwd: root, onlyFiles: true })) {
      if (dirname(path) === DOCS_SITE) continue;
      packages.push({
        dir: dirname(path),
        manifest: readManifest(join(root, path)),
      });
    }
  }
  return packages.toSorted((a, b) => a.dir.localeCompare(b.dir));
}

interface Layer {
  // Whether a package in the layer may depend on the package in `depDir`.
  readonly allows: (depDir: string) => boolean;
  readonly allowed: string;
}

const PROTOCOL_DIR = "packages/protocol";
const KIT_DIR = "packages/adapter-kit";
// Core wires the executor to adapters; nothing below it may depend on it.
const CORE_DIR = "packages/sdk";

// null means any workspace package is allowed: apps/*, examples/ and
// tests/* may depend on anything in the workspace.
function layerOf(dir: string): Layer | null {
  if (dir === PROTOCOL_DIR) return { allows: () => false, allowed: "none" };
  // The service stands over every other package.
  if (dir === "packages/service") return null;
  if (dir === CORE_DIR) {
    return {
      allows: (dep) =>
        [PROTOCOL_DIR, "packages/executor", KIT_DIR].includes(dep) ||
        dep.startsWith("packages/adapters/"),
      allowed: `${PROTOCOL}, @corbits-experimental/core-executor, ${KIT}, adapters`,
    };
  }
  if (dir.startsWith("packages/adapters/")) {
    return {
      allows: (dep) => dep === PROTOCOL_DIR || dep === KIT_DIR,
      allowed: `${PROTOCOL}, ${KIT}`,
    };
  }
  if (dir.startsWith("packages/")) {
    return { allows: (dep) => dep === PROTOCOL_DIR, allowed: PROTOCOL };
  }
  return null;
}

// A layered package runs against its workspace dependencies, so it lists
// them where an installer of the package gets them.
function checkDependencyField(dir: string, manifest: Manifest): string[] {
  if (!dir.startsWith("packages/")) return [];
  return (["devDependencies", "peerDependencies"] as const).flatMap((field) =>
    Object.entries(manifest[field] ?? {})
      .filter(([, spec]) => spec.startsWith("workspace:"))
      .map(
        ([name]) => `${dir}: ${name} must be under dependencies, not ${field}`,
      ),
  );
}

function dependencySpecs(manifest: Manifest): Map<string, string> {
  const names = new Map<string, string>();
  for (const field of DEPENDENCY_FIELDS) {
    for (const [name, spec] of Object.entries(manifest[field] ?? {})) {
      names.set(name, spec);
    }
  }
  return names;
}

function checkExports(pkg: WorkspacePackage): string[] {
  const { dir, manifest } = pkg;
  const problems: string[] = [];
  if (manifest.exports === undefined) {
    if (dir.startsWith("packages/")) {
      problems.push(`${dir}: must declare exports with a "." entry`);
    }
    return problems;
  }
  if (typeof manifest.exports !== "object" || manifest.exports === null) {
    return [`${dir}: exports must be an object of subpath to ./src/ file`];
  }
  const allowed = SANCTIONED_EXPORTS[dir] ?? ["."];
  const entries = Object.entries(manifest.exports);
  if (!entries.some(([key]) => key === ".")) {
    problems.push(`${dir}: exports must have a "." entry`);
  }
  for (const [key, target] of entries) {
    if (!allowed.includes(key)) {
      problems.push(
        `${dir}: exports key "${key}" is not allowed (allowed: ${allowed.join(", ")})`,
      );
    }
    if (typeof target !== "string" || !target.startsWith("./src/")) {
      problems.push(
        `${dir}: exports["${key}"] must be a single path under ./src/`,
      );
    }
  }
  return problems;
}

// TypeScript 7 compiles a sibling reached through its node_modules symlink
// even without a project reference, so the compiler does not hold the
// layering on its own: references must mirror the workspace dependencies.
function readReferences(root: string, dir: string): Set<string> | null {
  const path = join(root, dir, "tsconfig.json");
  if (!existsSync(path)) return null;
  const { references = [] } = JSON.parse(readFileSync(path, "utf8")) as {
    references?: { path: string }[];
  };
  return new Set(
    references.map((ref) => relative(root, resolve(root, dir, ref.path))),
  );
}

function checkReferences(
  root: string,
  dir: string,
  workspaceDeps: string[],
  dirByName: Map<string, string>,
): string[] {
  const referenced = readReferences(root, dir);
  if (referenced === null) return [];
  const expected = new Set(
    workspaceDeps.flatMap((name) => dirByName.get(name) ?? []),
  );
  const problems: string[] = [];
  for (const ref of referenced) {
    if (!expected.has(ref)) {
      problems.push(
        `${dir}: tsconfig references ${ref}, which is not one of its workspace dependencies`,
      );
    }
  }
  for (const dep of expected) {
    if (!referenced.has(dep)) {
      problems.push(`${dir}: tsconfig is missing a reference to ${dep}`);
    }
  }
  return problems;
}

function findTsx(root: string, packages: WorkspacePackage[]): string[] {
  const glob = new Bun.Glob("**/*.tsx");
  return packages.flatMap(({ dir }) =>
    [...glob.scanSync({ cwd: join(root, dir), onlyFiles: true })]
      .filter((path) => !path.split("/").includes("node_modules"))
      .map(
        (path) =>
          `${join(dir, path)}: .tsx files are not allowed; this repo has no UI`,
      ),
  );
}

const root = resolve(process.argv[2] ?? join(import.meta.dir, ".."));
const problems = checkDeps(root);
if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  console.error(
    `check-deps: ${problems.length} problem(s) in ${relative(process.cwd(), root) || "."}`,
  );
  process.exit(1);
}
console.log("check-deps: ok");
