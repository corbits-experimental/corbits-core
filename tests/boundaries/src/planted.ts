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

// A copy of the repository's packages with files planted in it, and what
// dependency-cruiser says of it.

const repo = join(import.meta.dir, "..", "..", "..");
const depcruise = join(repo, "node_modules", ".bin", "depcruise");
const config = join(repo, ".dependency-cruiser.cjs");

const workspaces: string[] = [];

// Each test file asks for it after each test: a hook set here would be the
// first file's alone.
export function removeWorkspaces(): void {
  for (const dir of workspaces.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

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
export function copyWorkspace(files: Record<string, string>): string {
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
export function violations(dir: string): string[] {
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
