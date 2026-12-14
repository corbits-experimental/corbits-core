import { readlink, realpath } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { errorCode } from "./files.ts";

// The real path of `target`. For a path that does not exist yet, the real
// path of its deepest existing ancestor with the missing tail appended, so a
// file about to be created is checked too; a dangling symlink on the way is
// followed to where it points, since writing through it lands there.
async function realOrAncestor(target: string): Promise<string> {
  try {
    return await realpath(target);
  } catch (error) {
    const code = errorCode(error);
    // Anything else (ELOOP, EACCES) cannot be resolved, so nothing is allowed.
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
  }
  let link: string;
  try {
    link = await readlink(target);
  } catch {
    const parent = dirname(target);
    if (parent === target) return target;
    return join(await realOrAncestor(parent), basename(target));
  }
  return realOrAncestor(resolve(dirname(target), link));
}

// The real path `raw` names, relative to `realRoot` (a workdir's own real
// path) or absolute, or a throw when it lies outside. Containment is checked
// after symlinks resolve, so a link inside the workdir that points out of it
// is refused like `../`, and the real path is returned so the caller acts on
// what was checked. The path need not exist; the workdir itself is inside.
export async function resolveInside(
  realRoot: string,
  raw: string,
): Promise<string> {
  const real = await realOrAncestor(resolve(realRoot, raw));
  const rel = relative(realRoot, real);
  if (isAbsolute(rel) || rel.split(sep)[0] === "..") {
    throw new Error(`path is outside the working directory: ${raw}`);
  }
  return real;
}
