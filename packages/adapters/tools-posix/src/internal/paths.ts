import { relative } from "node:path";

export function relativeTo(realRoot: string, path: string): string {
  return relative(realRoot, path) || ".";
}
