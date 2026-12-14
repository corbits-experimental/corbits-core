// Publishes every workspace package that is not private, dependencies first,
// so a package never reaches the registry before what it depends on. A
// version already on the registry is skipped, which makes a rerun after a
// failure pick up where it stopped.
// Usage: bun scripts/publish.ts [--dry-run]

import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { Glob } from "bun";

interface Manifest {
  name: string;
  version: string;
  private?: boolean;
  workspaces?: string[] | { packages?: string[] };
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

interface Publishable {
  dir: string;
  manifest: Manifest;
}

const ROOT = join(import.meta.dir, "..");
const DRY_RUN = process.argv.includes("--dry-run");

function readManifest(path: string): Manifest {
  return JSON.parse(readFileSync(path, "utf8")) as Manifest;
}

function publishables(): Publishable[] {
  const root = readManifest(join(ROOT, "package.json"));
  const patterns = Array.isArray(root.workspaces)
    ? root.workspaces
    : (root.workspaces?.packages ?? []);
  const found: Publishable[] = [];
  for (const pattern of patterns) {
    for (const path of new Glob(`${pattern}/package.json`).scanSync(ROOT)) {
      const manifest = readManifest(join(ROOT, path));
      if (manifest.private !== true) {
        found.push({ dir: join(ROOT, dirname(path)), manifest });
      }
    }
  }
  return found;
}

// Every dependency field counts: a published package's dev and peer
// dependencies on the workspace must resolve on the registry too.
function workspaceDependencies(
  manifest: Manifest,
  names: ReadonlySet<string>,
): string[] {
  const fields = [
    manifest.dependencies,
    manifest.devDependencies,
    manifest.peerDependencies,
  ];
  return fields
    .flatMap((field) => Object.keys(field ?? {}))
    .filter((name) => names.has(name));
}

function inDependencyOrder(packages: Publishable[]): Publishable[] {
  const byName = new Map(packages.map((pkg) => [pkg.manifest.name, pkg]));
  const names = new Set(byName.keys());
  const ordered: Publishable[] = [];
  const done = new Set<string>();
  const visiting = new Set<string>();
  const visit = (name: string): void => {
    if (done.has(name)) return;
    if (visiting.has(name)) {
      throw new Error(`dependency cycle through ${name}`);
    }
    visiting.add(name);
    const pkg = byName.get(name)!;
    for (const dependency of workspaceDependencies(pkg.manifest, names)) {
      visit(dependency);
    }
    visiting.delete(name);
    done.add(name);
    ordered.push(pkg);
  };
  for (const name of [...names].toSorted()) visit(name);
  return ordered;
}

// `npm view` prints the version when it exists and fails with E404 when the
// package or that version does not; any other failure is a real one.
function isPublished(name: string, version: string): boolean {
  const view = Bun.spawnSync(["npm", "view", `${name}@${version}`, "version"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (view.exitCode === 0) {
    return view.stdout.toString().trim() === version;
  }
  const error = view.stderr.toString();
  if (error.includes("E404")) return false;
  throw new Error(`npm view ${name}@${version} failed:\n${error}`);
}

function publish(pkg: Publishable): boolean {
  const args = ["bun", "publish", "--access", "public"];
  if (DRY_RUN) args.push("--dry-run");
  // The registry may ask for a browser sign-in, so the terminal is passed
  // through: the prompt has to be seen and answered.
  const run = Bun.spawnSync(args, {
    cwd: pkg.dir,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  return run.exitCode === 0;
}

const ordered = inDependencyOrder(publishables());
for (const pkg of ordered) {
  const { name, version } = pkg.manifest;
  const label = `${name}@${version} (${relative(ROOT, pkg.dir)})`;
  if (isPublished(name, version)) {
    console.log(`skip     ${label}: already on the registry`);
    continue;
  }
  if (!publish(pkg)) {
    console.log(`failed   ${label}`);
    process.exit(1);
  }
  console.log(`${DRY_RUN ? "packed  " : "published"} ${label}`);
}
